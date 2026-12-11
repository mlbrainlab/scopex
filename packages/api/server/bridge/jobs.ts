import type { Types } from 'mongoose';
import type { PrintJob } from '@scopex/shared/bridge/contract';
import { labelZpl, moduleWidth, type Dpi, type LabelData, type LabelLayout } from '@scopex/shared/zpl';
import OutboxJob from '../models/OutboxJob.ts';
import Printer from '../models/Printer.ts';
import Specimen from '../models/Specimen.js';
import Order from '../models/Order.js';
import Patient from '../models/Patient.js';
import { getSettings } from '../models/Settings.js';
import { audit } from '../audit.js';
import { bridgeActor } from './auth.ts';

// The outbox: jobs for lab bridges, leased when a bridge polls. No timers
// run on the server (it may be a serverless function): expired leases and
// stale jobs are dealt with when a bridge polls or someone reads a job.

// Changeable for tests.
export const jobTimings = {
    // How long a bridge has to answer for a job it was given.
    leaseMs: 2 * 60_000,
    // A label not printed within this time is failed, not printed late onto
    // a bench where nobody expects it.
    staleMs: 15 * 60_000,
    // After a failed attempt, wait this long times the attempts so far.
    retryMs: 30_000,
    maxAttempts: 5,
    // Jobs handed out per poll.
    perPoll: 10,
};

type Bridge = { _id: Types.ObjectId; name: string };
type JobDoc = NonNullable<Awaited<ReturnType<typeof loadJob>>>;
const loadJob = (id: unknown) => OutboxJob.findById(id).lean();

async function failed(job: { _id: Types.ObjectId; bridge: Types.ObjectId; labels?: number | null; attempts?: number | null }, reason: string, actor: { id: string; name: string; role?: string }) {
    const done = await OutboxJob.updateOne(
        { _id: job._id, status: { $in: ['pending', 'leased'] } },
        { $set: { status: 'failed', lastError: reason, failedAt: new Date() }, $unset: { leaseUntil: 1, notBefore: 1 } },
    );
    if (done.modifiedCount) {
        await audit({ actor, ip: undefined, action: 'print_job.failed', entity: 'print_job', entityId: job._id, details: { labels: job.labels ?? 0, attempts: job.attempts ?? 0, reason } });
    }
}

const system = { id: 'system', name: 'Scopex' };
export const STALE_REASON = 'Not printed in time: the bridge may be offline or need updating.';

// Jobs queued too long ago fail: pending ones, and leased ones whose lease
// ran out (the bridge went offline holding them). For one bridge, or for given jobs.
export async function expireStale(filter: { bridge?: Types.ObjectId; _id?: Types.ObjectId | { $in: Types.ObjectId[] } }, now = new Date()) {
    const stale = await OutboxJob.find(
        {
            ...filter,
            queuedAt: { $lt: new Date(now.getTime() - jobTimings.staleMs) },
            $or: [{ status: 'pending' }, { status: 'leased', leaseUntil: { $lt: now } }],
        },
        { bridge: 1, labels: 1, attempts: 1 },
    ).lean();
    for (const job of stale) await failed(job, STALE_REASON, system);
}

// A day as printed on labels: 03 Mar 1975.
function day(ymd: string | undefined | null) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd ?? '');
    if (!m) return '';
    return new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!)));
}

// The labels for a job, built now from the current records. Specimens
// rejected or orders cancelled since it was queued are left out.
async function render(specimenIds: Types.ObjectId[], dpi: Dpi) {
    const settings = await getSettings();
    const layout = settings.label as LabelLayout;
    const when = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: settings.timezone });
    const specimens = await Specimen.find({ _id: { $in: specimenIds }, status: { $ne: 'rejected' } }).lean();
    const orders = new Map((await Order.find({ _id: { $in: specimens.map((s) => s.order) }, status: { $ne: 'cancelled' } }, { patient: 1, priority: 1 }).lean()).map((o) => [String(o._id), o]));
    const patients = new Map((await Patient.find({ _id: { $in: [...orders.values()].map((o) => o.patient) } }, { mrn: 1, familyName: 1, givenName: 1, dob: 1, sex: 1 }).lean()).map((p) => [String(p._id), p]));
    // In the order asked for.
    const order = new Map(specimenIds.map((id, i) => [String(id), i]));
    const labels: (LabelData & { id: Types.ObjectId })[] = [];
    for (const s of specimens.sort((a, b) => (order.get(String(a._id)) ?? 0) - (order.get(String(b._id)) ?? 0))) {
        const o = orders.get(String(s.order));
        const p = o && patients.get(String(o.patient));
        if (!o || !p) continue;
        labels.push({
            id: s._id,
            barcode: s.barcode,
            name: [p.familyName?.toUpperCase(), p.givenName].filter(Boolean).join(', '),
            mrn: p.mrn,
            dob: day(p.dob),
            sex: p.sex || 'U',
            urgent: o.priority === 'urgent',
            panels: s.panelCodes ?? [],
            container: s.containerType,
            collected: s.collectedAt ? when.format(s.collectedAt) : '',
        });
    }
    return { zpl: labels.length ? labelZpl(layout, dpi, labels) : '', printed: labels.map((l) => l.id) };
}

// Whether every label fits: the barcode's bars must be at least two dots.
export async function labelsFit(barcodes: string[], dpi: Dpi) {
    const { label } = await getSettings();
    return barcodes.every((b) => /^\d+$/.test(b) && moduleWidth(label as LabelLayout, dpi, b) > 0);
}

// The job as the bridge gets it, or null when it can't be printed (and then it is failed).
async function payload(job: JobDoc, bridge: Bridge): Promise<PrintJob | null> {
    const printer = job.printer ? await Printer.findById(job.printer).lean() : null;
    if (!printer || !printer.active || String(printer.bridge) !== String(bridge._id)) {
        await failed(job, 'The printer was removed or moved to another bridge.', bridgeActor(bridge));
        return null;
    }
    // A job handed out before keeps its labels, so the count matches what printed.
    const ids = job.printed?.length ? job.printed : job.specimens;
    let built: Awaited<ReturnType<typeof render>>;
    try {
        built = await render(ids, printer.dpi as Dpi);
    } catch {
        await failed(job, 'The barcode doesn’t fit on this label size.', bridgeActor(bridge));
        return null;
    }
    if (!built.printed.length) {
        await failed(job, 'Nothing left to print: the specimens were rejected or their orders cancelled.', bridgeActor(bridge));
        return null;
    }
    if (!job.printed?.length || job.printed.length !== built.printed.length) {
        await OutboxJob.updateOne({ _id: job._id }, { $set: { printed: built.printed } });
    }
    return { id: String(job._id), kind: 'print_labels', printer: { host: printer.host, port: printer.port ?? 9100 }, zpl: built.zpl, labels: built.printed.length };
}

// At each poll of a bridge that can print: stale jobs fail, expired leases
// go back to pending (or fail after the last attempt), then new jobs are
// leased. Jobs still leased are sent again too, in case the bridge never got
// the last poll's answer; the bridge recognises ones it already printed.
export async function leaseJobs(bridge: Bridge, now = new Date()): Promise<PrintJob[]> {
    await expireStale({ bridge: bridge._id }, now);
    const expired = await OutboxJob.find({ bridge: bridge._id, status: 'leased', leaseUntil: { $lt: now } }).lean();
    for (const job of expired) {
        if ((job.attempts ?? 0) >= jobTimings.maxAttempts) await failed(job, 'The bridge didn’t say whether it printed.', bridgeActor(bridge));
        else await OutboxJob.updateOne({ _id: job._id, status: 'leased' }, { $set: { status: 'pending', lastError: 'The bridge didn’t answer in time.' }, $unset: { leaseUntil: 1 } });
    }
    const held = await OutboxJob.countDocuments({ bridge: bridge._id, status: 'leased' });
    for (let i = held; i < jobTimings.perPoll; i++) {
        const claimed = await OutboxJob.findOneAndUpdate(
            { bridge: bridge._id, status: 'pending', $or: [{ notBefore: { $exists: false } }, { notBefore: { $lte: now } }] },
            { $set: { status: 'leased', leaseUntil: new Date(now.getTime() + jobTimings.leaseMs) }, $inc: { attempts: 1 } },
            { sort: { queuedAt: 1 }, returnDocument: 'after' },
        ).lean();
        if (!claimed) break;
    }
    const leased = await OutboxJob.find({ bridge: bridge._id, status: 'leased' }).sort({ queuedAt: 1 }).lean();
    const out: PrintJob[] = [];
    for (const job of leased) {
        const p = await payload(job, bridge);
        if (p) out.push(p);
    }
    return out;
}

// The bridge's answer for a job. A repeated answer changes nothing; labels
// are counted once, for the labels the bridge was given.
export async function ackJob(bridge: Bridge, id: string, ack: { ok: boolean; error: string }, now = new Date()): Promise<string | null> {
    const job = await OutboxJob.findOne({ _id: id, bridge: bridge._id }).lean();
    if (!job) return null;
    if (ack.ok) {
        const before = await OutboxJob.findOneAndUpdate(
            { _id: job._id, status: { $in: ['leased', 'pending', 'failed'] } },
            { $set: { status: 'done', doneAt: now }, $unset: { leaseUntil: 1, notBefore: 1, lastError: 1 } },
        ).lean();
        if (!before) return job.status;
        const printed = before.printed?.length ? before.printed : [];
        if (printed.length) await Specimen.updateMany({ _id: { $in: printed } }, { $inc: { labelsPrinted: 1 }, $set: { lastLabelPrintAt: now } });
        await audit({ actor: bridgeActor(bridge), ip: undefined, action: 'print_job.done', entity: 'print_job', entityId: job._id, details: { labels: printed.length } });
        return 'done';
    }
    if (job.status !== 'leased') return job.status;
    const reason = ack.error || 'The printer couldn’t be reached.';
    if ((job.attempts ?? 0) >= jobTimings.maxAttempts) {
        await failed(job, reason, bridgeActor(bridge));
        return 'failed';
    }
    const again = await OutboxJob.updateOne(
        { _id: job._id, status: 'leased' },
        { $set: { status: 'pending', lastError: reason, notBefore: new Date(now.getTime() + jobTimings.retryMs * (job.attempts ?? 1)) }, $unset: { leaseUntil: 1 } },
    );
    return again.modifiedCount ? 'pending' : job.status;
}
