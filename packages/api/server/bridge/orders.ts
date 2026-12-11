import { createHash } from 'node:crypto';
import type { Types } from 'mongoose';
import type { CachedOrder } from '@scopex/shared/bridge/contract';
import Instrument from '../models/Instrument.ts';
import Order from '../models/Order.js';
import Specimen from '../models/Specimen.js';
import Patient from '../models/Patient.js';
import { normalizeBarcode } from '../orders/numbers.js';
import { Problem } from '../problem.ts';

// Host query: ASTM analyzers that ask which tests to run for a tube. A
// bridge gets only what its own host-query analyzers can run: open orders
// with a specimen collected or received in the last 7 days, for the tests
// in those analyzers' code maps, and only the fields an analyzer needs. This
// sits on the lab computer's disk, so nothing more.

const WINDOW_MS = 7 * 86_400_000;
const OPEN = ['ordered', 'in_progress'];
const TAKEN = ['collected', 'received'];

type InstrumentDoc = { _id: Types.ObjectId; codeMap?: { code?: string | null; panel?: string | null; analyte?: string | null }[] | null };

const hostQueryInstruments = (bridgeId: Types.ObjectId) => Instrument.find({ bridge: bridgeId, driver: 'astm', hostQuery: true, active: true }, { codeMap: 1 }).lean();

// The catalogue tests an analyzer runs: those in its code map.
export const mappedPanels = (instruments: InstrumentDoc[]) => new Set(instruments.flatMap((i) => (i.codeMap ?? []).map((e) => String(e.panel ?? '')).filter(Boolean)));

// The analyzer's codes to ask for a catalogue test, from its code map: the
// codes mapped to the whole test, in the map's order; else the codes of its
// results. One rule, so the same order always asks for the same codes.
export function orderCodes(instrument: InstrumentDoc): Record<string, string[]> {
    const whole: Record<string, string[]> = {};
    const parts: Record<string, string[]> = {};
    for (const e of instrument.codeMap ?? []) {
        if (!e.code || !e.panel) continue;
        const into = e.analyte ? parts : whole;
        (into[e.panel] ??= []).push(e.code);
    }
    return { ...parts, ...whole };
}

type SpecimenDoc = { _id: Types.ObjectId; barcode: string; order: Types.ObjectId; panelCodes?: string[] | null };

async function toCached(specimens: SpecimenDoc[], panels: Set<string>, asked?: Map<string, string>): Promise<CachedOrder[]> {
    if (!specimens.length) return [];
    const orders = new Map(
        (await Order.find({ _id: { $in: specimens.map((s) => s.order) }, status: { $in: OPEN }, source: { $ne: 'historical' } }, { accession: 1, patient: 1, priority: 1 }).lean()).map((o) => [String(o._id), o]),
    );
    const patients = new Map(
        (await Patient.find({ _id: { $in: [...orders.values()].map((o) => o.patient) } }, { mrn: 1, familyName: 1, givenName: 1, dob: 1, sex: 1 }).lean()).map((p) => [String(p._id), p]),
    );
    const out: CachedOrder[] = [];
    for (const s of specimens) {
        const order = orders.get(String(s.order));
        const patient = order && patients.get(String(order.patient));
        const tests = (s.panelCodes ?? []).filter((p) => panels.has(p));
        if (!order || !patient || !tests.length) continue;
        const ids = [s.barcode, order.accession];
        const extra = asked?.get(String(s._id));
        if (extra && !ids.includes(extra)) ids.push(extra);
        out.push({
            ids,
            accession: order.accession,
            panels: tests,
            priority: order.priority === 'urgent' ? 'urgent' : 'routine',
            patient: { mrn: patient.mrn, familyName: patient.familyName ?? '', givenName: patient.givenName ?? '', dob: patient.dob ?? '', sex: patient.sex ?? 'U' },
        });
    }
    return out;
}

const recent = () => {
    const since = new Date(Date.now() - WINDOW_MS);
    return { status: { $in: TAKEN }, $or: [{ collectedAt: { $gte: since } }, { receivedAt: { $gte: since } }] };
};

// Every open order this bridge's host-query analyzers may be asked about.
export async function openOrders(bridgeId: Types.ObjectId): Promise<CachedOrder[]> {
    const panels = mappedPanels(await hostQueryInstruments(bridgeId));
    if (!panels.size) return [];
    const specimens = await Specimen.find({ ...recent(), panelCodes: { $in: [...panels] } }, { barcode: 1, order: 1, panelCodes: 1 }).lean();
    return toCached(specimens, panels);
}

// Changes whenever the open orders might have: a bridge with no host-query
// analyzer gets none, and holds no orders. The day is part of it, so orders
// leave the cache when they pass 7 days.
export async function ordersStamp(bridgeId: Types.ObjectId): Promise<string | undefined> {
    const instruments = await hostQueryInstruments(bridgeId);
    if (!instruments.length) return undefined;
    const latest = async (model: typeof Order | typeof Specimen | typeof Patient) =>
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        ((await (model as any).findOne({}, { updatedAt: 1 }).sort({ updatedAt: -1 }).lean()) as { updatedAt?: Date } | null)?.updatedAt?.toISOString() ?? '';
    const parts = [
        new Date().toISOString().slice(0, 10),
        [...mappedPanels(instruments)].sort().join(','),
        await latest(Order),
        await latest(Specimen),
        await latest(Patient),
    ];
    return createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 16);
}

// A live query from one analyzer: its specimens by barcode, or by accession
// (then each specimen of the order).
export async function queryOrders(bridgeId: Types.ObjectId, instrumentId: string, ids: string[]): Promise<CachedOrder[]> {
    const instrument = await Instrument.findOne({ _id: instrumentId, bridge: bridgeId, driver: 'astm', hostQuery: true, active: true }, { codeMap: 1 }).lean();
    if (!instrument) throw new Problem(404, 'not_found', 'This instrument doesn’t use host query on this bridge');
    const panels = mappedPanels([instrument]);
    if (!panels.size) return [];
    const asked = new Map<string, string>();
    const specimens: SpecimenDoc[] = [];
    for (const id of ids) {
        const text = id.trim();
        const barcode = normalizeBarcode(text);
        let found = barcode ? await Specimen.find({ ...recent(), barcode }, { barcode: 1, order: 1, panelCodes: 1 }).lean() : [];
        if (!found.length) {
            const order = await Order.findOne({ accession: text }, { _id: 1 }).lean();
            if (order) found = await Specimen.find({ ...recent(), order: order._id }, { barcode: 1, order: 1, panelCodes: 1 }).lean();
        }
        for (const s of found) {
            if (specimens.some((x) => String(x._id) === String(s._id))) continue;
            specimens.push(s);
            asked.set(String(s._id), text);
        }
    }
    return toCached(specimens, panels, asked);
}
