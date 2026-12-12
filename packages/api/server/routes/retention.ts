import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { actorOf, requireRole } from '../middleware/session.js';
import { validate } from '../middleware/errors.js';
import { auditReq } from '../audit.js';
import PurgeRun from '../models/PurgeRun.ts';
import { handle, Problem } from '../problem.ts';
import { checkSignature } from '../results/signature.ts';
import { cutoffFor, type Storage } from '../retention/purge.ts';
import { previewStep, retentionYears, startRun, stepRun } from '../retention/runs.ts';

// Deleting records past the lab's retention period, by admins only. The
// cutoff always comes from the saved setting, never from the request. A
// preview counts what would go; a run needs the admin's password and then
// goes step by step (the page calls step until done).

const previewBody = z.object({ cursor: z.unknown().optional() }).strict();
const startBody = z.object({ password: z.string().min(1).max(1000).optional() }).strict();

export function retentionRouter({ storage }: { storage: Storage }) {
    const router = Router();
    router.use(requireRole('admin'));

    router.get(
        '/',
        handle(async (_req, res) => {
            const years = await retentionYears();
            const runs = await PurgeRun.find({}, { busyUntil: 0, cursor: 0 }).sort({ startedAt: -1 }).limit(10).lean();
            res.json({ years, cutoff: years ? cutoffFor(years) : null, runs });
        }),
    );

    router.post(
        '/preview',
        validate(previewBody),
        handle(async (req, res) => {
            const cursor = req.valid!.body.cursor;
            const result = await previewStep(cursor, storage);
            if (cursor === undefined)
                await auditReq(req, {
                    action: 'retention.preview',
                    entity: 'retention',
                    details: { years: result.years },
                });
            res.json(result);
        }),
    );

    router.post(
        '/runs',
        validate(startBody),
        handle(async (req, res) => {
            if (!(await retentionYears())) throw new Problem(409, 'no_retention', 'Set a retention period in Lab settings first.');
            await checkSignature(req, req.valid!.body.password, {
                entity: 'retention',
                entityId: 'lab',
            });
            const run = await startRun({ ...req.user!, ...actorOf(req) }, req.ip);
            res.status(201).json({ run: String(run._id), cutoff: run.cutoff });
        }),
    );

    router.post(
        '/runs/:id/step',
        handle(async (req, res) => {
            const id = String(req.params.id);
            if (!mongoose.isValidObjectId(id)) throw new Problem(404, 'not_found', 'No such purge run.');
            res.json(await stepRun(id, { ...req.user!, ...actorOf(req) }, storage, req.ip));
        }),
    );

    return router;
}
