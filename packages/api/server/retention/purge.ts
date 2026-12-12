import mongoose, { type Types } from 'mongoose';
import Attachment from '../models/Attachment.js';
import Delivery from '../models/Delivery.ts';
import FormSubmission from '../models/FormSubmission.js';
import { ImportBatch, ImportRow } from '../models/Import.ts';
import Message from '../models/Message.ts';
import Order from '../models/Order.js';
import OutboxJob from '../models/OutboxJob.ts';
import Patient from '../models/Patient.js';
import Report from '../models/Report.js';
import Specimen from '../models/Specimen.js';
import UnmatchedResult from '../models/UnmatchedResult.ts';

// Deleting records past the lab's retention period. Nothing here runs on its
// own: an admin starts it (routes/retention.ts) or runs npm run purge.
//
// Work goes in steps of at most BATCH items so a step fits in one request
// (Vercel functions stop at 300 s) and can be repeated: within an order,
// what hangs off it goes first and the order last, so a step cut short
// leaves the order to be found again. Audit rows are never deleted.

export const MIN_YEARS = 2;
export const MAX_YEARS = 100;
const BATCH = 200;

export const PHASES = ['orders', 'messages', 'unmatched', 'imports', 'jobs', 'attachments', 'legacy', 'patients'] as const;
export type Phase = (typeof PHASES)[number];
export interface Cursor {
    phase: Phase;
    after?: string;
}
export const COUNT_KEYS = [
    'orders',
    'reports',
    'specimens',
    'attachments',
    'deliveries',
    'messages',
    'unmatched',
    'importRows',
    'importBatches',
    'printJobs',
    'legacyReports',
    'patients',
] as const;
export type Counts = Record<(typeof COUNT_KEYS)[number], number>;
export const emptyCounts = (): Counts => Object.fromEntries(COUNT_KEYS.map((k) => [k, 0])) as Counts;
// Kept although old: orders still in progress, with results waiting or being sent.
export interface Kept {
    openOrders: number;
    unfinishedResults: number;
    sending: number;
}
export const emptyKept = (): Kept => ({
    openOrders: 0,
    unfinishedResults: 0,
    sending: 0,
});

export interface Storage {
    delete(key: string): Promise<void>;
}

// The day before which records may go: whole years back from now.
export function cutoffFor(years: number, now = new Date()): Date {
    const d = new Date(now);
    d.setUTCFullYear(d.getUTCFullYear() - years);
    return d;
}

export function validYears(years: unknown): years is number {
    return Number.isInteger(years) && (years as number) >= MIN_YEARS && (years as number) <= MAX_YEARS;
}

const id = (v: unknown) => new mongoose.Types.ObjectId(String(v));
const afterId = (c: Cursor) => (c.after && mongoose.isValidObjectId(c.after) ? { _id: { $gt: id(c.after) } } : {});
const latest = (dates: (Date | null | undefined)[]) => dates.reduce<Date | null>((a, d) => (d && (!a || d > a) ? d : a), null);

type OrderLean = {
    _id: Types.ObjectId;
    accession: string;
    status: string;
    patient: Types.ObjectId;
    cancelledAt?: Date;
    createdAt?: Date;
    updatedAt?: Date;
};
const ORDER_FIELDS = {
    accession: 1,
    status: 1,
    patient: 1,
    cancelledAt: 1,
    createdAt: 1,
    updatedAt: 1,
};

// Results waiting for review, or a correction under way. A draft never
// released doesn't count: its specimen was rejected.
const unfinished = (r: { status?: string | null; versions?: { verifiedAt?: unknown }[] | null }) =>
    r.status === 'awaiting_review' || (r.status === 'draft' && (r.versions ?? []).some((v) => v.verifiedAt));

// When an order's work ended: its last release, cancellation or rejection,
// or a document added or results sent again later. Not updatedAt: records
// imported from an earlier system were updated on the import day.
async function judge(orders: OrderLean[], cutoff: Date, kept: Kept) {
    const ids = orders.map((o) => o._id);
    const [reports, specimens, sending, files, sent] = await Promise.all([
        Report.find({ order: { $in: ids } }, { order: 1, status: 1, 'versions.verifiedAt': 1 }).lean(),
        Specimen.find({ order: { $in: ids } }, { order: 1, rejectedAt: 1 }).lean(),
        Delivery.distinct('order', { order: { $in: ids }, status: { $in: ['pending', 'leased'] } }),
        Attachment.find({ order: { $in: ids } }, { order: 1, uploadedAt: 1 }).lean(),
        Delivery.find({ order: { $in: ids } }, { order: 1, queuedAt: 1 }).lean(),
    ]);
    const busy = new Set(sending.map(String));
    const eligible: OrderLean[] = [];
    for (const o of orders) {
        if (o.status !== 'completed' && o.status !== 'cancelled') {
            if (o.createdAt && o.createdAt < cutoff) kept.openOrders++;
            continue;
        }
        const of = <T extends { order?: unknown }>(list: T[]) => list.filter((x) => String(x.order) === String(o._id));
        const mine = of(reports);
        const ended =
            latest([
                ...mine.flatMap((r) => (r.versions ?? []).map((v) => v.verifiedAt as Date | null | undefined)),
                o.cancelledAt,
                ...of(specimens).map((s) => s.rejectedAt),
                ...of(files).map((f) => f.uploadedAt),
                ...of(sent).map((d) => d.queuedAt),
            ]) ??
            o.updatedAt ??
            null;
        if (!ended || ended >= cutoff) continue;
        // Nothing more is released on a cancelled order.
        if (o.status !== 'cancelled' && mine.some(unfinished)) {
            kept.unfinishedResults++;
            continue;
        }
        if (busy.has(String(o._id))) {
            kept.sending++;
            continue;
        }
        eligible.push(o);
    }
    return eligible;
}

// The orders a query finds that stay. When only counting (dryRun) nothing
// was deleted, so orders the purge would delete count as gone already.
async function staying(query: Record<string, unknown>, cutoff: Date, dryRun: boolean): Promise<OrderLean[]> {
    const orders = (await Order.find(query, ORDER_FIELDS).lean()) as OrderLean[];
    if (!dryRun || !orders.length) return orders;
    const going = new Set((await judge(orders, cutoff, emptyKept())).map((o) => String(o._id)));
    return orders.filter((o) => !going.has(String(o._id)));
}

// Messages that may go with an order: every order they name is gone or going.
async function messagesFreeOf(query: Record<string, unknown>, going: Set<string>, cutoff: Date, dryRun: boolean) {
    const messages = await Message.find(query, { accessions: 1 }).lean();
    const named = [...new Set(messages.flatMap((m) => m.accessions ?? []))].filter((a) => !going.has(a));
    const remaining = new Set((await staying({ accession: { $in: named } }, cutoff, dryRun)).map((o) => o.accession));
    const open = new Set(
        (
            await UnmatchedResult.distinct('message', {
                message: { $in: messages.map((m) => m._id) },
                status: 'open',
            })
        ).map(String),
    );
    return messages.filter((m) => !(m.accessions ?? []).some((a: string) => remaining.has(a)) && !open.has(String(m._id))).map((m) => m._id);
}

async function deleteAttachments(query: Record<string, unknown>, storage: Storage, counts: Counts, dryRun: boolean) {
    const files = await Attachment.find(query, { key: 1 }).lean();
    counts.attachments += files.length;
    if (dryRun) return;
    for (const f of files) {
        await storage.delete(f.key);
        await Attachment.deleteOne({ _id: f._id });
    }
}

async function purgeOrder(o: OrderLean, going: Set<string>, cutoff: Date, storage: Storage, counts: Counts, dryRun: boolean) {
    const specimenIds = (await Specimen.find({ order: o._id }, { _id: 1 }).lean()).map((s) => s._id);
    await deleteAttachments({ order: o._id }, storage, counts, dryRun);

    const deliveries = await Delivery.find({ order: o._id }, { message: 1 }).lean();
    const sent = deliveries.map((d) => d.message).filter(Boolean);
    const received = await messagesFreeOf({ accessions: o.accession, _id: { $nin: sent } }, going, cutoff, dryRun);
    const messageIds = [...sent, ...received];
    counts.deliveries += deliveries.length;
    counts.messages += messageIds.length;
    const unmatchedQuery = {
        $or: [{ message: { $in: messageIds } }, { accession: o.accession }],
    };
    counts.unmatched += await UnmatchedResult.countDocuments(unmatchedQuery);
    const rowQuery = { accession: o.accession };
    counts.importRows += await ImportRow.countDocuments(rowQuery);
    counts.reports += await Report.countDocuments({ order: o._id });
    counts.specimens += specimenIds.length;
    const jobQuery = { specimens: { $in: specimenIds } };
    counts.printJobs += specimenIds.length ? await OutboxJob.countDocuments(jobQuery) : 0;
    counts.orders++;
    if (dryRun) return;

    await Delivery.deleteMany({ order: o._id });
    await UnmatchedResult.deleteMany(unmatchedQuery);
    await Message.deleteMany({ _id: { $in: messageIds } });
    await ImportRow.deleteMany(rowQuery);
    if (specimenIds.length) await OutboxJob.deleteMany(jobQuery);
    await Report.deleteMany({ order: o._id });
    await Specimen.deleteMany({ order: o._id });
    await Order.deleteOne({ _id: o._id });
}

// One step of the purge (or, with dryRun, of counting what it would delete).
// Returns what it did and where to go on, or next: null when finished.
export async function purgeStep(opts: { cutoff: Date; cursor: Cursor; storage: Storage; dryRun: boolean }): Promise<{ counts: Counts; kept: Kept; next: Cursor | null }> {
    const { cutoff, cursor, storage, dryRun } = opts;
    const counts = emptyCounts();
    const kept = emptyKept();
    const nextPhase = (): Cursor | null => {
        const i = PHASES.indexOf(cursor.phase);
        return i + 1 < PHASES.length ? { phase: PHASES[i + 1]! } : null;
    };
    // Continue the phase after the last item seen, or move to the next one.
    const step = (seen: { _id: Types.ObjectId }[]): Cursor | null => (seen.length === BATCH ? { phase: cursor.phase, after: String(seen[seen.length - 1]!._id) } : nextPhase());

    switch (cursor.phase) {
        case 'orders': {
            const orders = (await Order.find(afterId(cursor), ORDER_FIELDS).sort({ _id: 1 }).limit(BATCH).lean()) as OrderLean[];
            const eligible = await judge(orders, cutoff, kept);
            // When counting, orders that would go count as gone. When deleting,
            // only orders already deleted are gone: a message shared with a later
            // order goes with that one, or stays if it is skipped.
            const going = new Set(dryRun ? eligible.map((o) => o.accession) : []);
            for (const o of eligible) {
                // Judged again just before its deletes: work may have started
                // on it while earlier orders of this step were being deleted.
                if (!dryRun) {
                    const fresh = (await Order.find({ _id: o._id }, ORDER_FIELDS).lean()) as OrderLean[];
                    if (!(await judge(fresh, cutoff, emptyKept())).length) continue;
                }
                await purgeOrder(o, going, cutoff, storage, counts, dryRun);
            }
            return { counts, kept, next: step(orders) };
        }
        case 'messages': {
            // Messages for no order left (unmatched, QC, duplicates, refused).
            const seen = await Message.find({ ...afterId(cursor) }, { _id: 1 })
                .sort({ _id: 1 })
                .limit(BATCH)
                .lean();
            const ids = seen.map((m) => m._id);
            const linked = new Set((await Delivery.distinct('message', { message: { $in: ids } })).map(String));
            // Any order still in the database keeps its messages here: those of
            // orders the purge deletes went (or, counting, were counted) with them.
            const old = await messagesFreeOf({ _id: { $in: ids.filter((i) => !linked.has(String(i))) }, createdAt: { $lt: cutoff } }, new Set(), cutoff, false);
            counts.messages += old.length;
            const unmatched = { message: { $in: old } };
            counts.unmatched += await UnmatchedResult.countDocuments(unmatched);
            if (!dryRun) {
                await UnmatchedResult.deleteMany(unmatched);
                await Message.deleteMany({ _id: { $in: old } });
            }
            return { counts, kept, next: step(seen) };
        }
        case 'unmatched': {
            const seen = await UnmatchedResult.find({ ...afterId(cursor) }, { _id: 1, status: 1, updatedAt: 1 })
                .sort({ _id: 1 })
                .limit(BATCH)
                .lean();
            const old = seen.filter((u) => u.status !== 'open' && u.updatedAt && u.updatedAt < cutoff).map((u) => u._id);
            counts.unmatched += old.length;
            if (!dryRun) await UnmatchedResult.deleteMany({ _id: { $in: old } });
            return { counts, kept, next: step(seen) };
        }
        case 'imports': {
            // A batch, its rows and its kept file go once no order it made or filled is left.
            const seen = await ImportBatch.find({ ...afterId(cursor) }, { _id: 1, createdAt: 1, attachment: 1 })
                .sort({ _id: 1 })
                .limit(BATCH)
                .lean();
            for (const b of seen.filter((x) => x.createdAt && x.createdAt < cutoff)) {
                const accessions = (await ImportRow.distinct('accession', { batch: b._id })).filter(Boolean);
                if (
                    (
                        await staying(
                            {
                                $or: [{ importBatch: b._id }, { accession: { $in: accessions } }],
                            },
                            cutoff,
                            dryRun,
                        )
                    ).length
                )
                    continue;
                if (!dryRun && (await Message.exists({ batch: b._id }))) continue;
                counts.importBatches++;
                // Rows naming an order still in the database go (or were counted) with it; these are the rest.
                const existing = await Order.distinct('accession', { accession: { $in: accessions } });
                counts.importRows += await ImportRow.countDocuments({ batch: b._id, accession: { $nin: existing } });
                await deleteAttachments(
                    {
                        $or: [{ importBatch: b._id }, ...(b.attachment ? [{ _id: b.attachment }] : [])],
                    },
                    storage,
                    counts,
                    dryRun,
                );
                if (!dryRun) {
                    await ImportRow.deleteMany({ batch: b._id });
                    await ImportBatch.deleteOne({ _id: b._id });
                }
            }
            return { counts, kept, next: step(seen) };
        }
        case 'jobs': {
            const seen = await OutboxJob.find({ ...afterId(cursor) }, { _id: 1, status: 1, updatedAt: 1 })
                .sort({ _id: 1 })
                .limit(BATCH)
                .lean();
            const old = seen.filter((j) => ['done', 'failed', 'cancelled'].includes(j.status) && j.updatedAt && j.updatedAt < cutoff).map((j) => j._id);
            counts.printJobs += old.length;
            if (!dryRun) await OutboxJob.deleteMany({ _id: { $in: old } });
            return { counts, kept, next: step(seen) };
        }
        case 'attachments': {
            // Files linked to nothing: an upload that was never attached.
            const seen = await Attachment.find({ ...afterId(cursor) }, { _id: 1, order: 1, importBatch: 1, uploadedAt: 1 })
                .sort({ _id: 1 })
                .limit(BATCH)
                .lean();
            const loose = seen.filter((a) => !a.order && !a.importBatch && a.uploadedAt && a.uploadedAt < cutoff).map((a) => a._id);
            const batchFiles = new Set(
                (
                    await ImportBatch.distinct('attachment', {
                        attachment: { $in: loose },
                    })
                ).map(String),
            );
            // Legacy reports link their file by id: it goes with the report (legacy phase).
            const legacyFiles = new Set((await FormSubmission.distinct('formData.attachmentId', { 'formData.attachmentId': { $in: loose.map(String) } })).map(String));
            await deleteAttachments({ _id: { $in: loose.filter((x) => !batchFiles.has(String(x)) && !legacyFiles.has(String(x))) } }, storage, counts, dryRun);
            return { counts, kept, next: step(seen) };
        }
        case 'legacy': {
            const seen = await FormSubmission.find({ ...afterId(cursor) }, { _id: 1, date: 1, 'formData.attachmentId': 1 })
                .sort({ _id: 1 })
                .limit(BATCH)
                .lean();
            const oldReports = seen.filter((f) => f.date && f.date < cutoff);
            const old = oldReports.map((f) => f._id);
            const files = oldReports.map((f) => String((f.formData as { attachmentId?: unknown } | undefined)?.attachmentId ?? '')).filter((a) => mongoose.isValidObjectId(a));
            // Its file, unless an order or import holds it too.
            if (files.length) await deleteAttachments({ _id: { $in: files.map(id) }, order: { $exists: false }, importBatch: { $exists: false } }, storage, counts, dryRun);
            counts.legacyReports += old.length;
            if (!dryRun) await FormSubmission.deleteMany({ _id: { $in: old } });
            return { counts, kept, next: step(seen) };
        }
        case 'patients': {
            // A patient goes once no order is left and their record is itself old.
            const seen = await Patient.find({ ...afterId(cursor) }, { _id: 1, updatedAt: 1 })
                .sort({ _id: 1 })
                .limit(BATCH)
                .lean();
            const old = seen.filter((p) => p.updatedAt && p.updatedAt < cutoff).map((p) => p._id);
            const withOrders = new Set((await staying({ patient: { $in: old } }, cutoff, dryRun)).map((o) => String(o.patient)));
            const gone = old.filter((p) => !withOrders.has(String(p)));
            counts.patients += gone.length;
            if (!dryRun) {
                // Import rows kept the patient only to match later rows of the same import.
                await ImportRow.updateMany({ patient: { $in: gone } }, { $unset: { patient: 1 } });
                await Patient.deleteMany({ _id: { $in: gone } });
            }
            return { counts, kept, next: step(seen) };
        }
    }
}

export function addCounts<T extends Record<string, number>>(total: T, more: T): T {
    for (const k of Object.keys(more) as (keyof T)[]) (total[k] as number) += more[k] ?? 0;
    return total;
}

export function parseCursor(value: unknown): Cursor | null {
    if (!value || typeof value !== 'object') return null;
    const c = value as { phase?: unknown; after?: unknown };
    if (!PHASES.includes(c.phase as Phase)) return null;
    if (c.after !== undefined && !(typeof c.after === 'string' && mongoose.isValidObjectId(c.after))) return null;
    return {
        phase: c.phase as Phase,
        ...(c.after ? { after: c.after as string } : {}),
    };
}
