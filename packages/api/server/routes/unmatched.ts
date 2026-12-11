import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import Message from '../models/Message.ts';
import Delivery from '../models/Delivery.ts';
import { OPEN_PROBLEMS } from './endpoints.ts';
import UnmatchedResult from '../models/UnmatchedResult.ts';
import Instrument from '../models/Instrument.ts';
import { actorOf, requireAuth } from '../middleware/session.js';
import { validate } from '../middleware/errors.js';
import { auditReq } from '../audit.js';
import { handle, Problem } from '../problem.ts';
import { loadPanels, matchPart, settleMessage } from '../bridge/ingest.ts';
import type { ResultTarget } from '../imports/results.ts';

// Analyzer results that couldn't go to an order. Anyone in the lab can deal
// with them, and each action is audited:
//   reprocess: try again as sent, once the cause is fixed (the specimen
//     received, a code mapped, a correction started);
//   assign: send them to an order chosen by hand. Whoever assigns counts as
//     having entered them, so they can't verify them; a patient named in the
//     message must still be the order's patient;
//   discard: with a reason.

const listQuery = z.object({ status: z.enum(['open', 'resolved', 'discarded', 'all']).default('open') });
const assignSchema = z.object({ accession: z.string().trim().regex(/^\d{6}-\d{4}$/, 'Enter an accession number like 261211-0001') });
const discardSchema = z.object({ reason: z.string().trim().min(3).max(300) });

type Unmatched = NonNullable<Awaited<ReturnType<typeof loadOpen>>>;
async function loadOpen(id: string) {
    const u = mongoose.isValidObjectId(id) ? await UnmatchedResult.findById(id).lean() : null;
    if (!u) throw new Problem(404, 'not_found', 'Not found');
    if (u.status !== 'open') throw new Problem(409, 'not_open', 'These results were already dealt with');
    return u;
}

async function withNames<T extends { instrument?: unknown }>(items: T[]) {
    const ids = [...new Set(items.map((i) => String(i.instrument)))];
    const names = new Map((await Instrument.find({ _id: { $in: ids } }, { name: 1 }).lean()).map((i) => [String(i._id), i.name]));
    return items.map((i) => ({ ...i, instrumentName: names.get(String(i.instrument)) ?? '' }));
}

// Tries the results again; on success they are resolved, else the reason is
// updated and they stay open.
async function retry(u: Unmatched, orderIds: string[], actor?: { id: string; name: string }) {
    const instrument = await Instrument.findById(u.instrument).lean();
    if (!instrument) throw new Problem(409, 'no_instrument', 'The instrument these came from no longer exists');
    const target: ResultTarget = {
        rows: [1],
        orderIds,
        panel: u.panel ?? '',
        results: (u.results ?? []).map((r) => ({ row: r.row ?? 1, code: r.code ?? '', value: r.value ?? '', unit: r.unit ?? '', panel: r.panel ?? '', alt: r.alt ?? [], preliminary: Boolean(r.preliminary) })),
        ...(u.patient && Object.values(u.patient).some(Boolean) ? { patient: u.patient as ResultTarget['patient'] } : {}),
    };
    const { matched, outcome } = await matchPart(target, instrument, await loadPanels(), { messageId: String(u.message), ...(actor ? { actor } : {}) });
    return { matched, outcome };
}

export function unmatchedRouter() {
    const router = Router();
    router.use(requireAuth);

    router.get(
        '/',
        validate(listQuery, 'query'),
        handle(async (req, res) => {
            const { status } = req.valid!.query as z.infer<typeof listQuery>;
            const filter = status === 'all' ? {} : { status };
            const items = await UnmatchedResult.find(filter, { patient: 0 }).sort({ createdAt: status === 'open' ? 1 : -1 }).limit(200).lean();
            await auditReq(req, { action: 'unmatched.list', entity: 'unmatchedResult', details: { count: items.length } });
            res.json(await withNames(items));
        }),
    );

    router.get(
        '/count',
        handle(async (_req, res) => {
            // With the orders from EMRs that couldn't be used, and results
            // an EMR never got: each means something waits on someone.
            const [open, emrOrders, undelivered] = await Promise.all([
                UnmatchedResult.countDocuments({ status: 'open' }),
                Message.countDocuments(OPEN_PROBLEMS),
                Delivery.countDocuments({ status: { $in: ['failed', 'rejected'] } }),
            ]);
            res.json({ open, emrOrders, undelivered });
        }),
    );

    const resolve = async (u: Unmatched, accession: string | undefined, by: { id: string; name: string }) => {
        await UnmatchedResult.updateOne({ _id: u._id, status: 'open' }, { $set: { status: 'resolved', accession, resolvedBy: by, resolvedAt: new Date() } });
        await settleMessage(u.message);
    };

    router.post(
        '/:id/reprocess',
        handle(async (req, res) => {
            const u = await loadOpen(String(req.params.id));
            const { matched, outcome } = await retry(u, u.orderIds ?? []);
            if (matched) await resolve(u, outcome.accession, actorOf(req));
            else await UnmatchedResult.updateOne({ _id: u._id }, { $set: { code: outcome.code ?? 'not_matched', reason: outcome.message ?? '' } });
            await auditReq(req, {
                action: 'unmatched.reprocessed',
                entity: 'unmatchedResult',
                entityId: u._id,
                details: { matched, accession: outcome.accession, code: matched ? undefined : outcome.code },
            });
            res.json({ matched, accession: outcome.accession, code: outcome.code, message: outcome.message });
        }),
    );

    router.post(
        '/:id/assign',
        validate(assignSchema),
        handle(async (req, res) => {
            const u = await loadOpen(String(req.params.id));
            const { accession } = req.valid!.body as z.infer<typeof assignSchema>;
            const { matched, outcome } = await retry(u, [accession], actorOf(req));
            if (matched) await resolve(u, outcome.accession, actorOf(req));
            await auditReq(req, {
                action: 'unmatched.assigned',
                entity: 'unmatchedResult',
                entityId: u._id,
                details: { matched, accession, code: matched ? undefined : outcome.code },
            });
            if (!matched) throw new Problem(409, outcome.code ?? 'not_matched', outcome.message ?? 'The results couldn’t go to this order');
            res.json({ matched, accession: outcome.accession });
        }),
    );

    router.post(
        '/:id/discard',
        validate(discardSchema),
        handle(async (req, res) => {
            const u = await loadOpen(String(req.params.id));
            await UnmatchedResult.updateOne(
                { _id: u._id, status: 'open' },
                { $set: { status: 'discarded', note: (req.valid!.body as z.infer<typeof discardSchema>).reason, resolvedBy: actorOf(req), resolvedAt: new Date() } },
            );
            await settleMessage(u.message);
            await auditReq(req, { action: 'unmatched.discarded', entity: 'unmatchedResult', entityId: u._id });
            res.json({ ok: true });
        }),
    );

    return router;
}
