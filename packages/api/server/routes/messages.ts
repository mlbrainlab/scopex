import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import Message, { MESSAGE_STATUSES } from '../models/Message.ts';
import Instrument from '../models/Instrument.ts';
import Endpoint from '../models/Endpoint.ts';
import { readOrderMessage, reprocessOrders } from '../emr/ordersIn.ts';
import { OPEN_PROBLEMS } from './endpoints.ts';
import { parseMessage } from '@scopex/shared/hl7/message';
import { actorOf } from '../middleware/session.js';
import UnmatchedResult from '../models/UnmatchedResult.ts';
import { requireAuth, requireRole } from '../middleware/session.js';
import { validate } from '../middleware/errors.js';
import { auditReq } from '../audit.js';
import { handle, Problem } from '../problem.ts';
import { summarize } from '../bridge/summary.ts';
import { getSettings } from '../models/Settings.js';
import { addDays, dayStart } from './stats.js';

// The message log: every message from an analyzer, HL7 result files, and
// orders from EMR interfaces.
// Anyone signed in sees what each message held and what happened to it;
// only admins can open the raw text, and each time is audited.

const PAGE = 50;
const listQuery = z.object({
    instrument: z.string().refine((id) => mongoose.isValidObjectId(id)).optional(),
    endpoint: z.string().refine((id) => mongoose.isValidObjectId(id)).optional(),
    // in: what Scopex took in; out: results it sent EMRs.
    direction: z.enum(['in', 'out']).default('in'),
    // Messages that still wait for someone: EMR orders in error or partial.
    open: z.enum(['true']).optional(),
    status: z.enum(MESSAGE_STATUSES).optional(),
    channel: z.enum(['file', 'instrument', 'mllp', 'sftp']).optional(),
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    q: z.string().trim().max(60).optional(),
    before: z.string().refine((id) => mongoose.isValidObjectId(id)).optional(),
});

const LIST_FIELDS = { raw: 0, sha256: 0, contentKey: 0, recordsHash: 0 } as const;

async function withNames<T extends { instrument?: unknown; endpoint?: unknown }>(messages: T[]) {
    const ids = [...new Set(messages.map((m) => m.instrument).filter(Boolean).map(String))];
    const endpointIds = [...new Set(messages.map((m) => m.endpoint).filter(Boolean).map(String))];
    const [instruments, endpoints] = await Promise.all([Instrument.find({ _id: { $in: ids } }, { name: 1 }).lean(), Endpoint.find({ _id: { $in: endpointIds } }, { name: 1 }).lean()]);
    const names = new Map(instruments.map((i) => [String(i._id), i.name]));
    const endpointNames = new Map(endpoints.map((e) => [String(e._id), e.name]));
    return messages.map((m) => ({
        ...m,
        instrumentName: m.instrument ? (names.get(String(m.instrument)) ?? '') : '',
        endpointName: m.endpoint ? (endpointNames.get(String(m.endpoint)) ?? '') : '',
    }));
}

// The tests an EMR's order message asks for or cancels (no patient details).
function testsOf(raw: string) {
    try {
        return readOrderMessage(parseMessage(raw)).items.map(({ control, placer, code, urgent }) => ({ control, placer, code, urgent }));
    } catch {
        return [];
    }
}

async function load(id: string) {
    const message = mongoose.isValidObjectId(id) ? await Message.findById(id).lean() : null;
    if (!message) throw new Problem(404, 'not_found', 'Not found');
    return message;
}

export function messagesRouter() {
    const router = Router();
    router.use(requireAuth);

    router.get(
        '/',
        validate(listQuery, 'query'),
        handle(async (req, res) => {
            const q = req.valid!.query as z.infer<typeof listQuery>;
            const filter: Record<string, unknown> = { direction: q.direction };
            if (q.instrument) filter.instrument = q.instrument;
            if (q.endpoint) filter.endpoint = q.endpoint;
            if (q.open) Object.assign(filter, OPEN_PROBLEMS, q.endpoint ? { endpoint: q.endpoint } : {});
            if (q.status && !q.open) filter.status = q.status;
            if (q.channel) filter.channel = q.channel;
            if (q.day) {
                const { timezone } = await getSettings();
                filter.createdAt = { $gte: dayStart(q.day, timezone), $lt: dayStart(addDays(q.day, 1), timezone) };
            }
            if (q.q) filter.$or = [{ specimenIds: q.q }, { accessions: q.q }, { controlId: q.q }];
            if (q.before) filter._id = { $lt: new mongoose.Types.ObjectId(q.before) };
            const messages = await Message.find(filter, LIST_FIELDS).sort({ _id: -1 }).limit(PAGE + 1).lean();
            const page = messages.slice(0, PAGE);
            await auditReq(req, { action: 'message.list', entity: 'message', details: { count: page.length } });
            res.json({ messages: await withNames(page), more: messages.length > PAGE });
        }),
    );

    router.get(
        '/:id',
        handle(async (req, res) => {
            const message = await load(String(req.params.id));
            const unmatched = await UnmatchedResult.find({ message: message._id }, { results: 0, patient: 0 }).sort({ createdAt: 1 }).lean();
            const { raw, contentKey: _key, recordsHash: _hash, ...rest } = message;
            const [named] = await withNames([rest]);
            await auditReq(req, { action: 'message.read', entity: 'message', entityId: message._id });
            // Orders from an EMR list their tests; anything else (results in,
            // or results sent out) its results.
            const order = message.endpoint && message.direction === 'in';
            res.json({ message: named, ...(order ? { tests: testsOf(raw) } : { summary: summarize(raw, message.protocol ?? 'hl7') }), unmatched });
        }),
    );

    router.get(
        '/:id/raw',
        requireRole('admin'),
        handle(async (req, res) => {
            const message = await load(String(req.params.id));
            await auditReq(req, { action: 'message.raw_viewed', entity: 'message', entityId: message._id });
            res.json({ raw: message.raw });
        }),
    );

    // An EMR's order message, processed again once the cause was fixed (the
    // code map, a patient's record). Admins only: it creates orders.
    router.post(
        '/:id/reprocess',
        requireRole('admin'),
        handle(async (req, res) => {
            const message = await load(String(req.params.id));
            const result = await reprocessOrders(message._id);
            await auditReq(req, { action: 'message.reprocessed', entity: 'message', entityId: message._id, details: { status: result.status, created: result.created, cancelled: result.cancelled } });
            res.json({ status: result.status, accessions: result.accessions, problem: result.problem ?? null });
        }),
    );

    // An EMR's order message nobody needs to act on any more (the order was
    // placed by hand, the EMR sent it again correctly): set aside, with why.
    router.post(
        '/:id/resolve',
        requireRole('admin'),
        validate(z.object({ note: z.string().trim().min(1).max(300) })),
        handle(async (req, res) => {
            const message = await load(String(req.params.id));
            if (!message.endpoint || message.direction !== 'in' || !['error', 'partial'].includes(String(message.status))) throw new Problem(409, 'not_open', 'Only EMR orders that wait for someone can be set aside');
            await Message.updateOne({ _id: message._id }, { $set: { status: 'resolved', resolvedBy: actorOf(req), resolvedAt: new Date(), note: (req.valid!.body as { note: string }).note } });
            await auditReq(req, { action: 'message.resolved', entity: 'message', entityId: message._id });
            res.json({ status: 'resolved' });
        }),
    );

    return router;
}
