import { Router, type Request } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { ImportBatch, ImportMapping, ImportRow, IMPORT_KINDS } from '../models/Import.ts';
import { actorOf, requireAuth, requireRole } from '../middleware/session.js';
import { validate } from '../middleware/errors.js';
import { auditReq } from '../audit.js';
import { ROLES } from '../roles.js';
import { Problem, handle } from '../problem.ts';
import { CHUNK, MAX_ROWS, optionsSchema, type CommitStatus, type Context, type ItemOutcome } from '../imports/common.ts';
import { importResultItem, resultItem } from '../imports/results.ts';
import { importOrderItem, orderItem } from '../imports/orders.ts';
import { hl7Item, importHl7Item } from '../imports/hl7.ts';

// Imports: the browser reads the file and maps its columns, then sends the
// rows in chunks, first to preview (a dry run through the same checks) and
// then to import. Each item is imported on its own: one failing doesn't stop
// the rest. One audit row per chunk, never per item.

const columns = z.array(z.object({ column: z.string().max(200), field: z.string().max(80) })).max(400);
const startSchema = z.object({
    kind: z.enum(IMPORT_KINDS),
    fileName: z.string().trim().min(1).max(255),
    fileSha256: z.union([z.literal(''), z.string().regex(/^[0-9a-f]{64}$/)]).default(''),
    fileSize: z.number().int().nonnegative().optional(),
    rowCount: z.number().int().min(1).max(MAX_ROWS),
    columns: columns.default([]),
    options: optionsSchema.default(optionsSchema.parse({})),
});
// Each kind: what one chunk holds, and how one item is imported.
const KINDS = {
    results: { chunk: z.object({ items: z.array(resultItem).min(1).max(CHUNK) }), run: importResultItem },
    orders: { chunk: z.object({ items: z.array(orderItem).min(1).max(CHUNK) }), run: importOrderItem },
    hl7: { chunk: z.object({ items: z.array(hl7Item).min(1).max(CHUNK) }), run: importHl7Item },
} as const;
const mappingSchema = z.object({
    name: z.string().trim().min(1).max(100),
    kind: z.enum(IMPORT_KINDS),
    columns,
    options: optionsSchema.partial().default({}),
});
const listQuery = z.object({ kind: z.enum(IMPORT_KINDS).optional() });

const PATIENT_FIELDS = { patient: 0, patientKey: 0 };

async function loadBatch(req: Request) {
    const id = String(req.params.id);
    const batch = mongoose.isValidObjectId(id) ? await ImportBatch.findById(id).lean() : null;
    if (!batch) throw new Problem(404, 'not_found', 'Not found');
    return batch;
}

async function ownOpenBatch(req: Request) {
    const batch = await loadBatch(req);
    if (batch.createdBy?.id !== req.user!.id) throw new Problem(403, 'not_yours', 'Only the person who started this import can continue it');
    if (batch.status !== 'open') throw new Problem(409, 'finished', 'This import is finished. Start a new one.');
    return batch;
}

function tally(outcomes: ItemOutcome[]) {
    const counts: Record<string, number> = {};
    for (const o of outcomes) counts[o.status] = (counts[o.status] ?? 0) + 1;
    return counts;
}

// What the browser gets back: no patient ids or matching keys.
const forClient = ({ patientId: _id, patientKey: _key, ...rest }: ItemOutcome) => rest;

declare module 'express-serve-static-core' {
    interface Request {
        user?: { id: string; name?: string; email?: string; role?: string };
        valid?: Record<string, any>;
    }
}

export function importsRouter() {
    const router = Router();

    router.get('/', requireAuth, async (req, res) => {
        const batches = await ImportBatch.find().sort({ createdAt: -1 }).limit(100).lean();
        await auditReq(req, { action: 'import.list', entity: 'import', details: { count: batches.length } });
        res.json(batches);
    });

    router.post(
        '/',
        requireRole(...ROLES),
        validate(startSchema),
        handle(async (req, res) => {
            const body = req.valid!.body as z.infer<typeof startSchema>;
            if (body.kind === 'historical' && req.user!.role !== 'admin') throw new Problem(403, 'forbidden', 'Only admins import historical records');
            const previous = body.fileSha256
                ? await ImportBatch.findOne({ fileSha256: body.fileSha256, kind: body.kind, status: 'done' }, { createdAt: 1, fileName: 1, createdBy: 1 }).sort({ createdAt: -1 }).lean()
                : null;
            const batch = await ImportBatch.create({ ...body, createdBy: actorOf(req) });
            await auditReq(req, {
                action: 'import.start',
                entity: 'import',
                entityId: batch._id,
                details: { kind: body.kind, rows: body.rowCount, fileSha256: body.fileSha256 || undefined },
            });
            res.status(201).json({ batch, previous });
        }),
    );

    // Saved column mappings: anyone may use them, admins keep them.
    router.get('/mappings', requireAuth, validate(listQuery, 'query'), async (req, res) => {
        const kind = req.valid!.query.kind;
        res.json(await ImportMapping.find(kind ? { kind } : {}).sort({ name: 1 }).lean());
    });
    router.post(
        '/mappings',
        requireRole('admin'),
        validate(mappingSchema),
        handle(async (req, res) => {
            const body = req.valid!.body as z.infer<typeof mappingSchema>;
            const mapping = await ImportMapping.findOneAndUpdate(
                { kind: body.kind, name: body.name },
                { $set: { ...body, updatedBy: actorOf(req) } },
                { upsert: true, returnDocument: 'after' },
            ).lean();
            await auditReq(req, { action: 'import.mapping.save', entity: 'import-mapping', entityId: mapping?._id, details: { kind: body.kind } });
            res.json(mapping);
        }),
    );
    router.delete(
        '/mappings/:id',
        requireRole('admin'),
        handle(async (req, res) => {
            const id = String(req.params.id);
            const gone = mongoose.isValidObjectId(id) ? await ImportMapping.findByIdAndDelete(id).lean() : null;
            if (!gone) throw new Problem(404, 'not_found', 'Not found');
            await auditReq(req, { action: 'import.mapping.delete', entity: 'import-mapping', entityId: id });
            res.status(204).end();
        }),
    );

    router.get(
        '/:id',
        requireAuth,
        handle(async (req, res) => {
            const batch = await loadBatch(req);
            const rows = await ImportRow.find({ batch: batch._id }, PATIENT_FIELDS).sort({ rows: 1 }).limit(MAX_ROWS).lean();
            await auditReq(req, { action: 'import.read', entity: 'import', entityId: batch._id });
            res.json({ batch, rows });
        }),
    );

    const runChunk = (dryRun: boolean) =>
        handle(async (req, res) => {
            const batch = await ownOpenBatch(req);
            const handler = KINDS[batch.kind as keyof typeof KINDS];
            if (!handler) throw new Problem(400, 'wrong_kind', 'This import takes its rows another way');
            const kind = batch.kind;
            const parsed = handler.chunk.safeParse(req.body);
            if (!parsed.success) throw parsed.error;
            const ctx: Context = {
                batch: String(batch._id),
                actor: actorOf(req),
                options: optionsSchema.parse(batch.options ?? {}),
                dryRun,
            };
            if (!dryRun) {
                const done = await ImportRow.countDocuments({ batch: batch._id });
                if (done + parsed.data.items.length > MAX_ROWS) throw new Problem(400, 'too_many_rows', `An import can have at most ${MAX_ROWS} rows`);
            }
            const outcomes: ItemOutcome[] = [];
            // In order: a later row may use a patient an earlier one created.
            for (const item of parsed.data.items) {
                if (!dryRun && (await ImportRow.exists({ batch: batch._id, rows: { $in: item.rows } }))) {
                    outcomes.push({ rows: item.rows, status: 'skipped', code: 'already_done', message: 'This row was already imported in this batch' });
                    continue;
                }
                const outcome = await handler.run(item as never, ctx);
                if (!dryRun) {
                    await ImportRow.create({
                        batch: batch._id,
                        rows: outcome.rows,
                        status: outcome.status as CommitStatus,
                        code: outcome.code,
                        reason: outcome.message,
                        accession: outcome.accession,
                        panels: outcome.panels,
                        patient: outcome.patientId,
                        patientKey: outcome.patientKey,
                    });
                }
                outcomes.push(outcome);
            }
            const counts = tally(outcomes);
            await auditReq(req, {
                action: dryRun ? 'import.preview' : 'import.commit',
                entity: 'import',
                entityId: batch._id,
                details: {
                    kind,
                    items: outcomes.length,
                    ...counts,
                    accessions: dryRun ? undefined : [...new Set(outcomes.filter((o) => o.status === 'imported').map((o) => o.accession))],
                },
            });
            res.json({ items: outcomes.map(forClient), counts });
        });
    router.post('/:id/preview', requireRole(...ROLES), runChunk(true));
    router.post('/:id/commit', requireRole(...ROLES), runChunk(false));

    router.post(
        '/:id/finish',
        requireRole(...ROLES),
        handle(async (req, res) => {
            const batch = await ownOpenBatch(req);
            const grouped = await ImportRow.aggregate<{ _id: string; n: number }>([{ $match: { batch: batch._id } }, { $group: { _id: '$status', n: { $sum: 1 } } }]);
            const counts = { imported: 0, skipped: 0, failed: 0, ...Object.fromEntries(grouped.map((g) => [g._id, g.n])) };
            const finished = await ImportBatch.findByIdAndUpdate(batch._id, { $set: { status: 'done', counts, finishedAt: new Date() } }, { returnDocument: 'after' }).lean();
            await auditReq(req, { action: 'import.finish', entity: 'import', entityId: batch._id, details: { kind: batch.kind, ...counts } });
            res.json(finished);
        }),
    );

    return router;
}
