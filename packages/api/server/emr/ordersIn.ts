import { createHash } from 'node:crypto';
import type { Types } from 'mongoose';
import { components, Hl7Error, parseMessage, repetitions, value, hl7Date, type Encoding, type Message as Hl7Message, type Segment } from '@scopex/shared/hl7/message';
import type { PushedMessage } from '@scopex/shared/bridge/contract';
import Message, { contentKey } from '../models/Message.ts';
import Endpoint from '../models/Endpoint.ts';
import Order from '../models/Order.js';
import Patient from '../models/Patient.js';
import Panel from '../models/Panel.js';
import Report from '../models/Report.js';
import { findPanel, norm } from '../catalogue/match.ts';
import { keyOf } from '../imports/hl7.ts';
import { sameName } from '../imports/common.ts';
import { buildPatient } from '../routes/patients.js';
import { createOrder, placerKey } from '../orders/create.ts';
import { audit } from '../audit.js';
import { Problem, type Actor } from '../problem.ts';
import type { IngestOutcome } from '../bridge/ingest.ts';

// Orders from an EMR (ORM^O01, OML^O21), sent to the lab bridge over MLLP.
// The bridge acknowledged the EMR once the message was safe on its disk, so
// nothing here can ask the EMR to send again: every message is recorded,
// and one that couldn't be used waits in the message log (and is counted
// beside the worklist) for someone to fix the cause and process it again.
//
// One Scopex order per message: the new tests (ORC-1 NW) for its patient.
// Each test is known by its placer order number (OBR-2, else ORC-2): a test
// the EMR sends again is never ordered twice. Cancels (CA, OC, DC) cancel an
// order only when they name every test on it; Scopex can't cancel part of an
// order.

type EndpointDoc = NonNullable<Awaited<ReturnType<typeof loadEndpoint>>>;
const loadEndpoint = (id: unknown) => Endpoint.findById(id).lean();

export const endpointActor = (e: { _id: Types.ObjectId; name: string }): Actor => ({ id: `endpoint:${String(e._id)}`, name: `${e.name} (EMR interface)` });

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

export interface OrderItem {
    control: string;
    placer: string;
    code: string;
    altCode: string;
    urgent: boolean;
    clinician: string;
}

export interface OrderMessage {
    type: string;
    sender: { app: string; facility: string };
    patient: { mrn: string; familyName: string; givenName: string; dob: string; sex: 'F' | 'M' | 'O' | 'U' };
    items: OrderItem[];
}

const SEXES = new Set(['F', 'M', 'O', 'U']);

function mrnOf(pid: Segment | undefined, enc: Encoding): string {
    const reps = repetitions(pid, 3, enc);
    const index = reps.findIndex((_, i) => value(pid, 3, enc, { rep: i, component: 5 }).toUpperCase() === 'MR');
    return value(pid, 3, enc, { rep: Math.max(index, 0) }).trim();
}

const nameOf = (parts: string[]) => [parts[2], parts[1]].filter(Boolean).join(' ').trim() || (parts[0] ?? '');

// What an order message says. Throws Hl7Error when it isn't one.
export function readOrderMessage(msg: Hl7Message): OrderMessage {
    const enc = msg.encoding;
    const msh = msg.segments[0];
    const [kind = '', event = ''] = components(msh, 9, enc);
    const type = [kind, event].filter(Boolean).join('^');
    if (!((kind === 'ORM' && event === 'O01') || (kind === 'OML' && event === 'O21'))) {
        throw new Hl7Error('not_order', `Only orders (ORM^O01, OML^O21) are read here; this is ${type || 'not marked'}`);
    }
    const pid = msg.segments.find((s) => s.name === 'PID');
    if (!pid) throw new Hl7Error('no_patient', 'The message has no PID segment');
    const sex = value(pid, 8, enc).toUpperCase();
    const patient = {
        mrn: mrnOf(pid, enc),
        familyName: value(pid, 5, enc).trim(),
        givenName: value(pid, 5, enc, { component: 2 }).trim(),
        dob: hl7Date(value(pid, 7, enc)) ?? '',
        sex: (SEXES.has(sex) ? sex : 'U') as OrderMessage['patient']['sex'],
    };
    const items: OrderItem[] = [];
    let orc: Segment | undefined;
    let tq1: Segment | undefined;
    for (const seg of msg.segments) {
        if (seg.name === 'ORC') {
            orc = seg;
            tq1 = undefined;
        } else if (seg.name === 'TQ1') tq1 = seg;
        else if (seg.name === 'OBR') {
            const priority = (value(tq1, 9, enc) || value(seg, 27, enc, { component: 6 }) || value(orc, 7, enc, { component: 6 })).toUpperCase();
            items.push({
                control: (value(orc, 1, enc) || 'NW').toUpperCase(),
                placer: (value(seg, 2, enc) || value(orc, 2, enc)).trim(),
                code: value(seg, 4, enc).trim(),
                altCode: value(seg, 4, enc, { component: 4 }).trim(),
                urgent: priority === 'S' || priority === 'A',
                clinician: nameOf(components(orc, 12, enc).length ? components(orc, 12, enc) : components(seg, 16, enc)),
            });
        }
    }
    if (!items.length) throw new Hl7Error('no_tests', 'The message orders no tests (no OBR segments)');
    return { type, sender: { app: value(msh, 3, enc), facility: value(msh, 4, enc) }, patient, items };
}

interface ItemProblem {
    code: string;
    reason: string;
}

const firstOf = (problems: ItemProblem[]) => problems[0];

const sameMrn = (mrn: unknown) => String(mrn ?? '').trim().toLowerCase();
const mrnOfOrder = async (patient: unknown) => sameMrn((await Patient.findById(patient, { mrn: 1 }).lean())?.mrn);

export const senderMatches = (endpoint: Pick<EndpointDoc, 'senderApp' | 'senderFacility'>, sender: OrderMessage['sender']) =>
    (!endpoint.senderApp || sameName(endpoint.senderApp, sender.app)) && (!endpoint.senderFacility || sameName(endpoint.senderFacility, sender.facility));

const cataloguePanels = () => Panel.find({ active: true }, { code: 1, codes: 1 }).lean();

function panelFor(item: OrderItem, endpoint: EndpointDoc, panels: Awaited<ReturnType<typeof cataloguePanels>>): string | null {
    for (const code of [item.code, item.altCode].filter(Boolean)) {
        const mapped = (endpoint.codeMap ?? []).find((m) => norm(m.code) === norm(code));
        if (mapped?.panel && panels.some((p) => p.code === mapped.panel)) return mapped.panel;
        const found = findPanel(panels.map((p) => ({ ...p, analytes: [] })), code);
        if (found) return found.code;
    }
    return null;
}

async function patientFor(fields: OrderMessage['patient'], actor: Actor) {
    if (!fields.mrn) throw new Problem(400, 'no_mrn', 'The message gives no patient ID (PID-3)');
    if (!fields.familyName) throw new Problem(400, 'no_name', 'The message gives no patient name (PID-5)');
    const found = await Patient.findOne({ mrn: fields.mrn });
    if (found) {
        const differs = !sameName(fields.familyName, found.familyName) || (fields.givenName && !sameName(fields.givenName, found.givenName)) || (fields.dob && found.dob && fields.dob !== found.dob);
        if (differs) throw new Problem(409, 'patient_mismatch', 'A patient with this MRN is on file with a different name or date of birth');
        return found;
    }
    return buildPatient({ mrn: fields.mrn, familyName: fields.familyName, givenName: fields.givenName, dob: fields.dob, sex: fields.sex }, actor);
}

export interface OrdersResult {
    status: 'matched' | 'partial' | 'error';
    accessions: string[];
    created: number;
    cancelled: number;
    problem?: ItemProblem;
    counts: { results: number; matched: number; unmatched: number; qc: number };
}

// Creates and cancels what a stored order message asks. Running it again
// (after fixing a code map, say) does only what is still to do.
export async function processOrders(doc: { _id: Types.ObjectId; raw?: string | null }, endpoint: EndpointDoc): Promise<OrdersResult> {
    const msg = parseMessage(String(doc.raw));
    const order = readOrderMessage(msg);
    const actor = endpointActor(endpoint);
    const problems: ItemProblem[] = [];
    const accessions: string[] = [];
    let done = 0;
    let created = 0;
    let cancelled = 0;

    // The interface may name its EMR: another sender's message is never used.
    if (!senderMatches(endpoint, order.sender)) {
        const n = order.items.length;
        return {
            status: 'error',
            accessions: [],
            created: 0,
            cancelled: 0,
            problem: { code: 'wrong_sender', reason: `The message names ${[order.sender.app, order.sender.facility].filter(Boolean).join(' / ') || 'no sender'}, not this interface’s EMR` },
            counts: { results: n, matched: 0, unmatched: n, qc: 0 },
        };
    }

    const wanted = order.items.filter((i) => i.control === 'NW');
    const cancels = order.items.filter((i) => ['CA', 'OC', 'DC'].includes(i.control));
    for (const i of order.items.filter((x) => !['NW', 'CA', 'OC', 'DC'].includes(x.control))) {
        problems.push({ code: 'unsupported_control', reason: `Order control ${i.control} isn’t handled; only NW (new) and CA, OC, DC (cancel)` });
    }

    // New tests.
    const panels = await cataloguePanels();
    const fresh: { item: OrderItem; panel: string }[] = [];
    for (const item of wanted) {
        if (!item.placer) {
            problems.push({ code: 'no_placer', reason: `Test ${item.code || '?'} has no placer order number (OBR-2 or ORC-2)` });
            continue;
        }
        // Ordered before: the same test for the same patient is done; the
        // number on another patient or test is the EMR reusing it, which
        // someone has to look at.
        const existing = await Order.findOne({ placerKeys: placerKey(endpoint._id, item.placer) }, { patient: 1, placerTests: 1, accession: 1 }).lean();
        if (existing) {
            const code = existing.placerTests?.find((t) => t.placer === item.placer)?.code;
            if ((await mrnOfOrder(existing.patient)) === sameMrn(order.patient.mrn) && norm(code) === norm(item.code)) done += 1;
            else problems.push({ code: 'placer_reused', reason: `Placer number ${item.placer} is already on ${existing.accession}, for another patient or test` });
            continue;
        }
        const panel = panelFor(item, endpoint, panels);
        if (!panel) {
            problems.push({ code: 'unknown_test', reason: `The EMR’s test ${item.code || '?'} isn’t in the catalogue or this interface’s code map` });
            continue;
        }
        fresh.push({ item, panel });
    }
    if (fresh.length) {
        try {
            const patient = await patientFor(order.patient, actor);
            const accession = await createOrder({
                patient,
                panels: [...new Set(fresh.map((f) => f.panel))],
                priority: fresh.some((f) => f.item.urgent) ? 'urgent' : 'routine',
                clinician: fresh.find((f) => f.item.clinician)?.item.clinician ?? '',
                source: 'hl7',
                endpoint: endpoint._id,
                placerTests: fresh.map((f) => ({ panel: f.panel, placer: f.item.placer, code: f.item.code })),
                actor,
            });
            accessions.push(accession);
            done += fresh.length;
            created += 1;
            await audit({ actor, ip: undefined, action: 'order.create', entity: 'order', entityId: accession, details: { panels: [...new Set(fresh.map((f) => f.panel))], source: 'hl7', endpoint: String(endpoint._id) } });
        } catch (err) {
            if (!(err instanceof Problem)) throw err;
            for (const _ of fresh) problems.push({ code: err.code, reason: err.message });
        }
    }

    // Cancels: whole orders only.
    const keys = new Set(cancels.filter((c) => c.placer).map((c) => placerKey(endpoint._id, c.placer)));
    for (const c of cancels.filter((x) => !x.placer)) problems.push({ code: 'no_placer', reason: `A cancel for ${c.code || '?'} has no placer order number` });
    const affected = keys.size ? await Order.find({ placerKeys: { $in: [...keys] } }) : [];
    const known = new Set(affected.flatMap((o) => o.placerKeys ?? []));
    for (const key of keys) if (!known.has(key)) problems.push({ code: 'unknown_order', reason: 'A cancel names a test Scopex has no order for' });
    for (const o of affected) {
        const mine = (o.placerKeys ?? []).filter((k) => keys.has(k)).length;
        if (o.status === 'cancelled') {
            done += mine;
            continue;
        }
        if ((await mrnOfOrder(o.patient)) !== sameMrn(order.patient.mrn)) {
            problems.push({ code: 'patient_mismatch', reason: `The EMR cancelled ${o.accession}, but for another patient` });
            continue;
        }
        if (!(o.placerKeys ?? []).every((k) => keys.has(k))) {
            problems.push({ code: 'partial_cancel', reason: `The EMR cancelled some tests on ${o.accession}; Scopex cancels whole orders, so cancel it there by hand if that is right` });
            continue;
        }
        if (o.status === 'completed' || (await Report.exists({ order: o._id, releasedAt: { $exists: true } }))) {
            problems.push({ code: 'has_results', reason: `The EMR cancelled ${o.accession}, but results on it were already released` });
            continue;
        }
        o.set({ status: 'cancelled', cancelReason: `Cancelled by ${endpoint.name}`, cancelledAt: new Date(), cancelledBy: actor });
        await o.save();
        accessions.push(o.accession);
        done += mine;
        cancelled += 1;
        await audit({ actor, ip: undefined, action: 'order.cancel', entity: 'order', entityId: o.accession, details: { source: 'hl7' } });
    }

    const status = problems.length ? (done ? 'partial' : 'error') : 'matched';
    return {
        status,
        accessions,
        created,
        cancelled,
        ...(problems.length ? { problem: firstOf(problems) } : {}),
        counts: { results: order.items.length, matched: done, unmatched: problems.length, qc: 0 },
    };
}

async function settle(doc: { _id: Types.ObjectId; raw?: string | null; accessions?: string[] | null }, endpoint: EndpointDoc) {
    const result = await processOrders(doc, endpoint);
    const accessions = [...new Set([...(doc.accessions ?? []), ...result.accessions])];
    await Message.updateOne(
        { _id: doc._id },
        {
            $set: { status: result.status, accessions, counts: result.counts, ...(result.problem ? { code: result.problem.code, reason: result.problem.reason } : {}) },
            ...(result.problem ? {} : { $unset: { code: 1, reason: 1 } }),
        },
    );
    return result;
}

// Processes a stored EMR order message again: after the cause of a problem
// was fixed (a code map, a patient record).
export async function reprocessOrders(messageId: Types.ObjectId) {
    const doc = await Message.findById(messageId).lean();
    if (!doc?.endpoint) throw new Problem(400, 'not_emr', 'Only orders from an EMR interface can be processed again');
    // Only a message that still waits: one set aside (ordered by hand, say)
    // or already done would order its tests twice.
    if (doc.status !== 'error' && doc.status !== 'partial') throw new Problem(409, 'not_open', 'Only messages that still wait for someone can be processed again');
    const endpoint = await loadEndpoint(doc.endpoint);
    if (!endpoint) throw new Problem(409, 'no_endpoint', 'The EMR interface for this message was removed');
    try {
        return await settle(doc, endpoint);
    } catch (err) {
        if (err instanceof Hl7Error) throw new Problem(400, err.code, err.message);
        throw err;
    }
}

export interface EmrIngestOutcome extends IngestOutcome {
    orders?: { created: number; cancelled: number; problems: number };
}

// One delivered order message. A re-sent delivery returns its outcome; the
// EMR sending the same message again is a duplicate, unless the first copy
// couldn't be used, when the first copy is processed again.
export async function ingestOrders(bridge: { _id: Types.ObjectId }, pushed: PushedMessage, retried = false): Promise<EmrIngestOutcome> {
    const { queueId } = pushed;
    try {
        const earlier = await Message.findOne({ bridge: bridge._id, queueId }).lean();
        if (earlier && earlier.status !== 'received') return { queueId, status: earlier.status as EmrIngestOutcome['status'], ...(earlier.code ? { code: earlier.code } : {}) };
        const endpoint = await Endpoint.findOne({ _id: pushed.instrument, bridge: bridge._id }).lean();
        if (earlier) {
            // Stored, then processing stopped half way: done again once it is
            // clearly not still running.
            if (!endpoint || Date.now() - new Date(earlier.createdAt as Date).getTime() < 60_000) return { queueId, status: 'received' };
            const result = await settle(earlier, endpoint);
            return { queueId, status: result.status };
        }
        const base = { direction: 'in' as const, channel: 'mllp' as const, protocol: 'hl7' as const, bridge: bridge._id, queueId, endpoint: endpoint?._id, receivedAt: new Date(pushed.receivedAt) };
        const store = (raw: string, fields: Record<string, unknown>) => Message.create({ ...base, sha256: sha256(raw), raw, ...fields });
        const error = async (code: string, reason: string, raw = pushed.raw, extra: Record<string, unknown> = {}) => {
            await store(raw, { status: 'error', code, reason, ...extra });
            return { queueId, status: 'error' as const, code, message: reason, orders: { created: 0, cancelled: 0, problems: 1 } };
        };
        if (!endpoint) return await error('unknown_endpoint', 'This EMR interface isn’t set up for this bridge');

        let msg: Hl7Message;
        let read: OrderMessage;
        let key: ReturnType<typeof keyOf>;
        try {
            msg = parseMessage(pushed.raw);
            read = readOrderMessage(msg);
            key = keyOf(msg, msg.encoding);
        } catch (err) {
            if (err instanceof Hl7Error || err instanceof Problem) return await error(err.code, err.message);
            throw err;
        }
        const fields = { ...key, type: read.type, specimenIds: [...new Set(read.items.map((i) => i.placer).filter(Boolean))] };
        if (!senderMatches(endpoint, read.sender)) {
            return await error('wrong_sender', `The message names ${[read.sender.app, read.sender.facility].filter(Boolean).join(' / ') || 'no sender'}, not this interface’s EMR`, msg.text, fields);
        }
        const ck = contentKey('in', key);
        const seen = await Message.findOne({ contentKey: ck }).lean();
        if (seen) {
            const same = seen.sha256 === sha256(msg.text);
            await store(msg.text, {
                ...fields,
                status: same ? 'duplicate' : 'error',
                duplicateOf: seen._id,
                ...(same ? {} : { code: 'message_differs', reason: 'A different message with the same sender, control ID and time was already received.' }),
            });
            // The EMR sent again a message that couldn't be used: try it again.
            if (same && (seen.status === 'error' || seen.status === 'partial') && String(seen.endpoint) === String(endpoint._id)) await settle(seen, endpoint);
            return { queueId, status: same ? 'duplicate' : 'error', orders: { created: 0, cancelled: 0, problems: same ? 0 : 1 } };
        }
        const doc = await store(msg.text, { ...fields, contentKey: ck, status: 'received' });
        const result = await settle(doc, endpoint);
        return {
            queueId,
            status: result.status,
            ...(result.problem ? { code: result.problem.code, message: result.problem.reason } : {}),
            orders: { created: result.created, cancelled: result.cancelled, problems: result.counts.unmatched },
        };
    } catch (err) {
        if ((err as { code?: number }).code === 11000 && !retried) return ingestOrders(bridge, pushed, true);
        throw err;
    }
}
