import { createHash, randomBytes } from 'node:crypto';
import mongoose, { type ClientSession, type Types } from 'mongoose';
import type { Delivery as DeliveryPayload, DeliveryAck } from '@scopex/shared/bridge/contract';
import { buildOru } from '@scopex/shared/hl7/oru';
import Delivery from '../models/Delivery.ts';
import Endpoint from '../models/Endpoint.ts';
import Message from '../models/Message.ts';
import Order from '../models/Order.js';
import Patient from '../models/Patient.js';
import Panel from '../models/Panel.js';
import Report, { releasedVersion } from '../models/Report.js';
import Specimen from '../models/Specimen.js';
import { getSettings } from '../models/Settings.js';
import { audit } from '../audit.js';
import { bridgeActor } from '../bridge/auth.ts';
import { Problem, type Actor } from '../problem.ts';

// Results out: released results for EMR interfaces, sent by their bridges.
// As with print jobs, nothing runs on a timer: leases and retries are dealt
// with when a bridge polls. Unlike labels, results never go stale: an EMR
// that was down for a day still needs them.

// Changeable for tests.
export const deliveryTimings = {
    leaseMs: 10 * 60_000,
    // After a failed attempt: retryMs, doubling, at most maxRetryMs.
    retryMs: 30_000,
    maxRetryMs: 10 * 60_000,
    // The EMR answered badly, or not at all, this many times: failed.
    maxAttempts: 10,
    // The EMR couldn't be reached at all: tried again until the results are
    // this old (an EMR down for a weekend still gets them), then failed.
    maxAgeMs: 72 * 60 * 60_000,
    perPoll: 10,
};

// Why one failed, for the audit log and every role's lists: fixed words,
// never the EMR's own text (which may name the patient).
const REASONS = {
    refused: 'The EMR refused them',
    unreachable: 'The EMR couldn’t be reached',
    no_answer: 'The EMR didn’t answer properly',
    turned_off: 'The EMR interface was turned off, removed or moved to another bridge',
    not_released: 'These results are no longer released',
    historical: 'Historical records aren’t sent: exporting them is off in lab settings',
} as const;
type Reason = keyof typeof REASONS;

type Bridge = { _id: Types.ObjectId; name: string };
type OrderLike = { _id: Types.ObjectId; accession: string; source?: string | null; endpoint?: Types.ObjectId | null };
const OPEN: ('pending' | 'leased' | 'failed' | 'rejected')[] = ['pending', 'leased', 'failed', 'rejected'];

const newControlId = () => `SX${randomBytes(6).toString('hex').toUpperCase()}`;

// Historical records go out only while the lab exports them: checked when
// queued, again when sent, and when sent again.
async function historicalBlocked(orderId: unknown) {
    const order = await Order.findById(orderId, { source: 1 }).lean();
    return order?.source === 'historical' && !(await getSettings()).exportHistorical;
}

// The interfaces an order's results go to: those that send results, for
// every order or for the orders they sent. Historical records only when
// the lab chose to export them.
async function targetsFor(order: OrderLike, session?: ClientSession) {
    if (order.source === 'historical' && !(await getSettings()).exportHistorical) return [];
    const endpoints = await Endpoint.find({ active: true, 'resultsOut.enabled': true }, null, { session }).lean();
    return endpoints.filter((e) => e.resultsOut?.scope === 'all' || (order.endpoint && String(order.endpoint) === String(e._id)));
}

// Queues one report version for its interfaces. Earlier versions not yet
// delivered are superseded: the newer one is what the EMR should have.
async function queue(order: OrderLike, report: { _id: Types.ObjectId; panel?: { code?: string | null } | null }, version: number, endpoints: Awaited<ReturnType<typeof targetsFor>>, actor: Actor, session?: ClientSession) {
    let queued = 0;
    for (const e of endpoints) {
        const older = await Delivery.find({ report: report._id, endpoint: e._id, status: { $in: OPEN }, version: { $lte: version } }, { message: 1 }, { session }).lean();
        if (older.length) {
            await Delivery.updateMany({ _id: { $in: older.map((d) => d._id) } }, { $set: { status: 'superseded' }, $unset: { leaseUntil: 1, notBefore: 1 } }, { session });
            await Message.updateMany({ _id: { $in: older.map((d) => d.message).filter(Boolean) }, status: { $in: ['queued', 'failed', 'rejected'] } }, { $set: { status: 'superseded' } }, { session });
        }
        await Delivery.create(
            [{ endpoint: e._id, bridge: e.bridge, order: order._id, report: report._id, accession: order.accession, panel: report.panel?.code ?? '', version, createdBy: actor }],
            { session },
        );
        queued += 1;
    }
    return queued;
}

let collectionsReady: Promise<unknown> | undefined;
export const ensureDeliveryCollections = () => (collectionsReady ??= Promise.all([Delivery.init(), Message.init(), Report.init()]));

// On release (verify): called inside the release's transaction.
export async function queueReleased(order: OrderLike, report: { _id: Types.ObjectId; panel?: { code?: string | null } | null }, version: number, actor: Actor, session: ClientSession) {
    return queue(order, report, version, await targetsFor(order, session), actor, session);
}

// An admin sends an order's released results again, to every interface
// they go to: the latest released version of each test.
export async function sendOrderResults(accession: string, actor: Actor) {
    const order = await Order.findOne({ accession }).lean();
    if (!order) throw new Problem(404, 'not_found', 'Not found');
    if (order.source === 'historical' && !(await getSettings()).exportHistorical) {
        throw new Problem(409, 'historical', 'Historical records are sent only when exporting them is turned on in lab settings');
    }
    const endpoints = await targetsFor(order);
    if (!endpoints.length) throw new Problem(409, 'no_interface', 'No EMR interface takes results for this order');
    const reports = await Report.find({ order: order._id, releasedAt: { $exists: true } }).lean();
    let queued = 0;
    for (const r of reports) {
        const v = releasedVersion(r);
        if (v) queued += await queue(order, r, v.n, endpoints, actor);
    }
    if (!queued) throw new Problem(409, 'nothing_released', 'No results on this order were released');
    return queued;
}

async function fail(d: { _id: Types.ObjectId; message?: Types.ObjectId | null }, reason: Reason, status: 'failed' | 'rejected', actor: Actor, extra: Record<string, unknown> = {}) {
    const done = await Delivery.updateOne(
        { _id: d._id, status: { $in: ['pending', 'leased'] } },
        { $set: { status, reason, lastError: REASONS[reason], failedAt: new Date(), ...extra }, $unset: { leaseUntil: 1, notBefore: 1 } },
    );
    if (!done.modifiedCount) return;
    if (d.message) await Message.updateOne({ _id: d.message }, { $set: { status, reason: REASONS[reason] } });
    await audit({ actor, ip: undefined, action: `delivery.${status}`, entity: 'delivery', entityId: d._id, details: { reason, ...(extra.ackCode ? { ackCode: extra.ackCode } : {}) } });
}

const ts = (d: unknown) => (d ? new Date(d as string) : null);

// The ORU for a delivery, built once and kept as an outgoing message.
async function build(d: NonNullable<Awaited<ReturnType<typeof loadDelivery>>>, endpoint: NonNullable<Awaited<ReturnType<typeof loadEndpoint>>>) {
    const [order, report, settings] = await Promise.all([Order.findById(d.order).lean(), Report.findById(d.report).lean(), getSettings()]);
    const version = report?.versions.find((v) => v.n === d.version && v.verifiedAt);
    if (!order || !report || !version) return null;
    const [patient, specimen, panel] = await Promise.all([
        Patient.findById(order.patient).lean(),
        Specimen.findOne({ order: order._id, panelCodes: d.panel }).lean(),
        Panel.findOne({ code: d.panel }, { name: 1, analytes: 1 }).lean(),
    ]);
    if (!patient) return null;
    const placed = order.placerTests?.find((t) => t.panel === d.panel);
    const mapped = (endpoint.codeMap ?? []).find((m) => m.panel === d.panel);
    const loinc = new Map((panel?.analytes ?? []).map((a) => [a.key, a.loinc]));
    const emrCode = placed?.code || mapped?.code;
    const controlId = newControlId();
    const raw = buildOru({
        controlId,
        sender: { app: 'SCOPEX', facility: settings.labName ?? '' },
        receiver: { app: endpoint.senderApp ?? '', facility: endpoint.senderFacility ?? '' },
        patient: { mrn: patient.mrn, familyName: patient.familyName, givenName: patient.givenName, dob: patient.dob, sex: patient.sex },
        placer: placed?.placer ?? '',
        accession: order.accession,
        clinician: order.clinician,
        test: emrCode ? { code: emrCode, name: report.panel?.name ?? d.panel ?? '', system: 'L' } : { code: d.panel ?? '', name: report.panel?.name ?? '', system: 'L' },
        collectedAt: ts(specimen?.collectedAt),
        verifiedAt: new Date(version.verifiedAt as Date),
        correction: (version.n ?? 1) > 1,
        comment: version.comment,
        values: version.values.map((v) => ({ ...v, loinc: loinc.get(v.key) })),
    });
    const message = await Message.create({
        direction: 'out',
        channel: endpoint.resultsOut?.kind ?? 'mllp',
        protocol: 'hl7',
        endpoint: endpoint._id,
        bridge: d.bridge,
        sender: `SCOPEX|${settings.labName ?? ''}`,
        controlId,
        type: 'ORU^R01',
        sha256: createHash('sha256').update(raw, 'utf8').digest('hex'),
        raw,
        status: 'queued',
        accessions: [order.accession],
        specimenIds: placed?.placer ? [placed.placer] : [],
    });
    // Two polls at once may both build one: the first to record it wins.
    const kept = await Delivery.updateOne({ _id: d._id, message: { $exists: false } }, { $set: { message: message._id, controlId } });
    if (!kept.modifiedCount) {
        await Message.deleteOne({ _id: message._id });
        return null;
    }
    return { controlId, raw };
}

const loadDelivery = (id: unknown) => Delivery.findById(id).lean();
const loadEndpoint = (id: unknown) => Endpoint.findById(id).lean();

async function payload(d: NonNullable<Awaited<ReturnType<typeof loadDelivery>>>, bridge: Bridge): Promise<DeliveryPayload | null> {
    const endpoint = await loadEndpoint(d.endpoint);
    const out = endpoint?.resultsOut;
    if (!endpoint || !endpoint.active || !out?.enabled || String(endpoint.bridge) !== String(bridge._id)) {
        await fail(d, 'turned_off', 'failed', bridgeActor(bridge));
        return null;
    }
    if (await historicalBlocked(d.order)) {
        await fail(d, 'historical', 'failed', bridgeActor(bridge));
        return null;
    }
    const stored = async (messageId: unknown) => {
        const m = messageId ? await Message.findById(messageId, { raw: 1, controlId: 1 }).lean() : null;
        return m ? { controlId: String(m.controlId), raw: String(m.raw) } : null;
    };
    let built = (await stored(d.message)) ?? (await build(d, endpoint));
    // Built by another poll meanwhile.
    built ??= await stored((await Delivery.findById(d._id, { message: 1 }).lean())?.message);
    if (!built) {
        await fail(d, 'not_released', 'failed', bridgeActor(bridge));
        return null;
    }
    const target =
        out.kind === 'file'
            ? { kind: 'file' as const, folder: out.folder ?? '' }
            : out.kind === 'sftp'
              ? { kind: 'sftp' as const, host: out.host ?? '', port: Number(out.port ?? 22), username: out.username ?? '', folder: out.folder ?? '', hostKey: out.hostKey ?? '' }
              : { kind: 'mllp' as const, host: out.host ?? '', port: Number(out.port) };
    return { id: String(d._id), kind: 'send_hl7', target, controlId: built.controlId, hl7: built.raw };
}

// At each poll of a bridge that sends results: expired leases go back to
// pending, then new ones are leased, oldest first. Those still leased are
// sent again, as with print jobs; the bridge recognises ones it already
// sent. Attempts are counted from the bridge's answers, not from leases: a
// bridge working through a backlog for a slow EMR uses up nothing. A
// bridge too old for SFTP gets none for SFTP servers: they wait for it to
// be updated (the interfaces page says so).
export async function leaseDeliveries(bridge: Bridge, features: string[] = ['emr-sftp'], now = new Date()): Promise<DeliveryPayload[]> {
    const sftp = features.includes('emr-sftp') ? [] : await Endpoint.distinct('_id', { 'resultsOut.kind': 'sftp' });
    const mine = { bridge: bridge._id, endpoint: { $nin: sftp as Types.ObjectId[] } };
    await Delivery.updateMany({ bridge: bridge._id, status: 'leased', leaseUntil: { $lt: now } }, { $set: { status: 'pending' }, $unset: { leaseUntil: 1 } });
    const held = await Delivery.countDocuments({ ...mine, status: 'leased' });
    for (let i = held; i < deliveryTimings.perPoll; i++) {
        const claimed = await Delivery.findOneAndUpdate(
            { ...mine, status: 'pending', $or: [{ notBefore: { $exists: false } }, { notBefore: { $lte: now } }] },
            { $set: { status: 'leased', leaseUntil: new Date(now.getTime() + deliveryTimings.leaseMs) } },
            { sort: { queuedAt: 1 }, returnDocument: 'after' },
        ).lean();
        if (!claimed) break;
    }
    const leased = await Delivery.find({ ...mine, status: 'leased' }).sort({ queuedAt: 1 }).lean();
    const out: DeliveryPayload[] = [];
    for (const d of leased) {
        const p = await payload(d, bridge);
        if (p) out.push(p);
    }
    return out;
}

// The bridge's answer. A repeated answer changes nothing; so does one about
// an earlier message (before it was sent again). An answer for a delivery
// superseded meanwhile is recorded on its message only.
export async function ackDelivery(bridge: Bridge, id: string, ack: Required<DeliveryAck>, now = new Date()): Promise<string | null> {
    const d = await Delivery.findOne({ _id: id, bridge: bridge._id }).lean();
    if (!d) return null;
    if (d.controlId !== ack.controlId) return d.status ?? null;
    const actor = bridgeActor(bridge);
    if (ack.outcome === 'accepted') {
        const before = await Delivery.findOneAndUpdate(
            { _id: d._id, status: { $in: ['leased', 'pending', 'failed', 'superseded'] } },
            { $set: { status: d.status === 'superseded' ? 'superseded' : 'done', doneAt: now, ackCode: ack.ackCode }, $unset: { leaseUntil: 1, notBefore: 1, lastError: 1, reason: 1, emrText: 1 } },
        ).lean();
        if (!before) return d.status ?? null;
        if (d.message) await Message.updateOne({ _id: d.message }, { $set: { status: 'acknowledged' }, $unset: { reason: 1 } });
        if (before.status === 'superseded') return 'superseded';
        await audit({ actor, ip: undefined, action: 'delivery.done', entity: 'delivery', entityId: d._id, details: { panel: d.panel, version: d.version, ackCode: ack.ackCode } });
        return 'done';
    }
    // Only while it's leased: an answer repeated (its reply was lost) or
    // late (the lease ran out) doesn't count twice.
    if (d.status !== 'leased') return d.status ?? null;
    if (ack.outcome === 'rejected') {
        // The EMR's own words are kept for admins only.
        await fail(d, 'refused', 'rejected', actor, { ackCode: ack.ackCode, emrText: ack.text });
        return 'rejected';
    }
    const attempts = (d.attempts ?? 0) + (ack.unreachable ? 0 : 1);
    const failures = (d.failures ?? 0) + 1;
    const tooOld = now.getTime() - new Date(d.queuedAt ?? now).getTime() > deliveryTimings.maxAgeMs;
    if (attempts >= deliveryTimings.maxAttempts || (ack.unreachable && tooOld)) {
        await Delivery.updateOne({ _id: d._id }, { $set: { attempts, failures } });
        await fail(d, ack.unreachable ? 'unreachable' : 'no_answer', 'failed', actor);
        return 'failed';
    }
    const wait = Math.min(deliveryTimings.retryMs * 2 ** (failures - 1), deliveryTimings.maxRetryMs);
    const again = await Delivery.updateOne(
        { _id: d._id, status: 'leased' },
        { $set: { status: 'pending', attempts, failures, reason: ack.unreachable ? 'unreachable' : 'no_answer', lastError: ack.text || REASONS.unreachable, notBefore: new Date(now.getTime() + wait) }, $unset: { leaseUntil: 1 } },
    );
    return again.modifiedCount ? 'pending' : (d.status ?? null);
}

// Sends a failed or rejected delivery again: rebuilt, with a new control ID
// (the EMR may have refused the first for something since fixed). Only the
// latest version of the results: an older one would overtake its correction.
export async function resendDelivery(id: string, actor: Actor) {
    const d = mongoose.isValidObjectId(id) ? await loadDelivery(id) : null;
    if (!d) throw new Problem(404, 'not_found', 'Not found');
    if (d.status !== 'failed' && d.status !== 'rejected') throw new Problem(409, d.status ?? 'not_open', 'Only results that failed or were refused can be sent again');
    const newer = await Delivery.exists({ report: d.report, endpoint: d.endpoint, version: { $gt: d.version ?? 0 } });
    if (newer) throw new Problem(409, 'newer_version', 'A newer version of these results was queued; send that one');
    if (await historicalBlocked(d.order)) throw new Problem(409, 'historical', REASONS.historical);
    await Delivery.updateOne(
        { _id: d._id, status: { $in: ['failed', 'rejected'] } },
        { $set: { status: 'pending', attempts: 0, failures: 0, queuedAt: new Date() }, $unset: { message: 1, controlId: 1, notBefore: 1, failedAt: 1, ackCode: 1, reason: 1, lastError: 1, emrText: 1 } },
    );
    await audit({ actor, ip: undefined, action: 'delivery.resent', entity: 'delivery', entityId: d._id, details: { panel: d.panel, version: d.version } });
    return Delivery.findById(d._id).lean();
}

// Sends everything that failed or was refused for one interface again
// (after the EMR is back, or a cause was fixed). Ones with a newer version
// queued are left: that version is what the EMR should have.
export async function resendEndpoint(endpointId: string, actor: Actor) {
    const open = await Delivery.find({ endpoint: endpointId, status: { $in: ['failed', 'rejected'] } }, { _id: 1, report: 1, version: 1, order: 1 }).lean();
    let sent = 0;
    for (const d of open) {
        if (await Delivery.exists({ report: d.report, endpoint: endpointId, version: { $gt: d.version ?? 0 } })) continue;
        if (await historicalBlocked(d.order)) continue;
        const res = await Delivery.updateOne(
            { _id: d._id, status: { $in: ['failed', 'rejected'] } },
            { $set: { status: 'pending', attempts: 0, failures: 0, queuedAt: new Date() }, $unset: { message: 1, controlId: 1, notBefore: 1, failedAt: 1, ackCode: 1, reason: 1, lastError: 1, emrText: 1 } },
        );
        sent += res.modifiedCount;
    }
    await audit({ actor, ip: undefined, action: 'delivery.resent', entity: 'endpoint', entityId: endpointId, details: { deliveries: sent } });
    return sent;
}

// An interface was saved: what waits for it follows it to another bridge,
// and fails (to be sent again later) when results out is turned off. Done
// now, not at the old bridge's next poll, which may never come.
export async function endpointChanged(endpoint: { _id: Types.ObjectId; bridge: Types.ObjectId; active?: boolean | null; resultsOut?: { enabled?: boolean | null } | null }, actor: Actor) {
    const waiting = { endpoint: endpoint._id, status: { $in: ['pending', 'leased'] as ('pending' | 'leased')[] } };
    if (!endpoint.active || !endpoint.resultsOut?.enabled) {
        const stopped = await Delivery.find(waiting, { message: 1 }).lean();
        if (!stopped.length) return;
        await Delivery.updateMany({ _id: { $in: stopped.map((d) => d._id) } }, { $set: { status: 'failed', reason: 'turned_off', lastError: REASONS.turned_off, failedAt: new Date() }, $unset: { leaseUntil: 1, notBefore: 1 } });
        await Message.updateMany({ _id: { $in: stopped.map((d) => d.message).filter(Boolean) }, status: 'queued' }, { $set: { status: 'failed', reason: REASONS.turned_off } });
        await audit({ actor, ip: undefined, action: 'delivery.failed', entity: 'endpoint', entityId: endpoint._id, details: { reason: 'turned_off', deliveries: stopped.length } });
        return;
    }
    await Delivery.updateMany({ ...waiting, bridge: { $ne: endpoint.bridge } }, { $set: { bridge: endpoint.bridge, status: 'pending' }, $unset: { leaseUntil: 1 } });
}

// Stops one that failed or was refused (the results reached the EMR another way).
export async function cancelDelivery(id: string, actor: Actor) {
    const d = mongoose.isValidObjectId(id) ? await loadDelivery(id) : null;
    if (!d) throw new Problem(404, 'not_found', 'Not found');
    const res = await Delivery.updateOne({ _id: d._id, status: { $in: ['failed', 'rejected', 'pending'] } }, { $set: { status: 'cancelled' }, $unset: { notBefore: 1 } });
    if (!res.modifiedCount) throw new Problem(409, d.status ?? 'not_open', 'These results can’t be stopped now');
    await audit({ actor, ip: undefined, action: 'delivery.cancelled', entity: 'delivery', entityId: d._id, details: { panel: d.panel, version: d.version } });
}
