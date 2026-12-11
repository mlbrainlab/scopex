import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import Message, { MESSAGE_STATUSES } from '../models/Message.ts';
import Instrument from '../models/Instrument.ts';
import UnmatchedResult from '../models/UnmatchedResult.ts';
import { requireAuth, requireRole } from '../middleware/session.js';
import { validate } from '../middleware/errors.js';
import { auditReq } from '../audit.js';
import { handle, Problem } from '../problem.ts';
import { summarize } from '../bridge/summary.ts';
import { getSettings } from '../models/Settings.js';
import { addDays, dayStart } from './stats.js';

// The message log: every message from an analyzer, and HL7 result files.
// Anyone signed in sees what each message held and what happened to it;
// only admins can open the raw text, and each time is audited.

const PAGE = 50;
const listQuery = z.object({
    instrument: z.string().refine((id) => mongoose.isValidObjectId(id)).optional(),
    status: z.enum(MESSAGE_STATUSES).optional(),
    channel: z.enum(['file', 'instrument']).optional(),
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    q: z.string().trim().max(60).optional(),
    before: z.string().refine((id) => mongoose.isValidObjectId(id)).optional(),
});

const LIST_FIELDS = { raw: 0, sha256: 0, contentKey: 0, recordsHash: 0 } as const;

async function withNames<T extends { instrument?: unknown }>(messages: T[]) {
    const ids = [...new Set(messages.map((m) => m.instrument).filter(Boolean).map(String))];
    const names = new Map((await Instrument.find({ _id: { $in: ids } }, { name: 1 }).lean()).map((i) => [String(i._id), i.name]));
    return messages.map((m) => ({ ...m, instrumentName: m.instrument ? (names.get(String(m.instrument)) ?? '') : '' }));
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
            const filter: Record<string, unknown> = { direction: 'in' };
            if (q.instrument) filter.instrument = q.instrument;
            if (q.status) filter.status = q.status;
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
            res.json({ message: named, summary: summarize(raw, message.protocol ?? 'hl7'), unmatched });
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

    return router;
}
