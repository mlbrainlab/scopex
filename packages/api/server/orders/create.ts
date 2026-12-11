import mongoose from 'mongoose';
import Order from '../models/Order.js';
import Patient from '../models/Patient.js';
import Panel from '../models/Panel.js';
import Specimen from '../models/Specimen.js';
import { getSettings } from '../models/Settings.js';
import { barcodeFor, nextAccession } from './numbers.js';
import { Problem, type Actor } from '../problem.ts';

export type OrderSource = 'manual' | 'bulk' | 'historical' | 'import' | 'hl7' | 'fhir';

export interface CreateOrderInput {
    // A saved patient, or a new one (not yet saved) that is saved with the order.
    patient: InstanceType<typeof Patient>;
    panels: string[];
    clinician?: string;
    priority?: 'routine' | 'urgent';
    notes?: string;
    source?: OrderSource;
    // The order's number in the system it came from, unique per source.
    externalId?: string;
    // From an EMR interface: the endpoint and each test's placer number.
    endpoint?: mongoose.Types.ObjectId;
    placerTests?: { panel: string; placer: string; code: string }[];
    actor: Actor;
}

// The unique key of a test an EMR ordered.
export const placerKey = (endpoint: unknown, placer: string) => `${String(endpoint)}:${placer}`;

// Collections must exist before they're written inside a transaction.
let collectionsReady: Promise<unknown> | undefined;
const ensureCollections = () => (collectionsReady ??= Promise.all([Patient.init(), Order.init(), Specimen.init()]));

// The active panels for these codes, in the order given. Throws on any
// unknown or inactive code.
export async function resolvePanels(codes: string[]) {
    const unique = [...new Set(codes)];
    const panels = await Panel.find({ code: { $in: unique }, active: true }).lean();
    if (panels.length !== unique.length) {
        const found = new Set(panels.map((p) => p.code));
        throw new Problem(400, 'unknown_panel', 'Unknown or inactive panel', { panels: unique.filter((c) => !found.has(c)) });
    }
    return panels.sort((a, b) => unique.indexOf(a.code) - unique.indexOf(b.code));
}

// Creates an order with one specimen per container type, and the patient if
// new, in one transaction: a failure leaves nothing behind except a gap in
// the accession numbers. Returns the accession. It does not audit.
export async function createOrder(input: CreateOrderInput): Promise<string> {
    const panels = await resolvePanels(input.panels);
    const { patient } = input;
    const source = input.source ?? 'manual';
    if (input.externalId && (await Order.exists({ source, externalId: input.externalId }))) {
        throw new Problem(409, 'duplicate_external_id', 'An order with this external ID was already imported');
    }

    const settings = await getSettings();
    // Numbers are taken outside the transaction (see Counter.js).
    const accession = await nextAccession(settings.timezone);

    // One specimen per container type, in the order the panels were picked.
    const containers = new Map<string, string[]>();
    for (const p of panels) {
        if (!containers.has(p.containerType)) containers.set(p.containerType, []);
        containers.get(p.containerType)!.push(p.code);
    }

    await ensureCollections();
    const session = await mongoose.startSession();
    try {
        await session.withTransaction(async () => {
            if (patient.isNew) await patient.save({ session });
            const [order] = await Order.create(
                [
                    {
                        accession,
                        patient: patient._id,
                        panels: panels.map((p) => ({ code: p.code, name: p.name, color: p.color })),
                        clinician: input.clinician ?? '',
                        priority: input.priority ?? 'routine',
                        notes: input.notes ?? '',
                        source,
                        ...(input.externalId ? { externalId: input.externalId } : {}),
                        ...(input.endpoint
                            ? { endpoint: input.endpoint, placerTests: input.placerTests ?? [], placerKeys: (input.placerTests ?? []).map((t) => placerKey(input.endpoint, t.placer)) }
                            : {}),
                        createdBy: input.actor,
                    },
                ],
                { session },
            );
            let index = 0;
            await Specimen.create(
                [...containers].map(([containerType, panelCodes]) => {
                    index += 1;
                    return { barcode: barcodeFor(accession, index), order: order!._id, accession, index, containerType, panelCodes };
                }),
                { session, ordered: true },
            );
        });
    } catch (err) {
        if ((err as { code?: number }).code === 11000 && (err as { keyPattern?: object }).keyPattern && 'externalId' in (err as { keyPattern: object }).keyPattern) {
            throw new Problem(409, 'duplicate_external_id', 'An order with this external ID was already imported');
        }
        if ((err as { code?: number }).code === 11000 && (err as { keyPattern?: object }).keyPattern && 'placerKeys' in (err as { keyPattern: object }).keyPattern) {
            throw new Problem(409, 'duplicate_placer', 'One of these tests was already ordered by this EMR');
        }
        throw err;
    } finally {
        await session.endSession();
    }
    return accession;
}
