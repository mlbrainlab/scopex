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
import { importHistoricalItem, type HistoricalItem } from '../imports/historical.ts';
import { contentTypeFor, readSheets, streamToBuffer, EXCEL, TEXT } from '../imports/file.ts';
import { buildItems, columnNames, dataRows, mappingProblems, type Refusal } from '@scopex/shared/mapping';
import { DATE_FORMATS } from '@scopex/shared/cells';
import Attachment from '../models/Attachment.js';
import { config } from '../config.js';
import { createHash } from 'node:crypto';
import multer from 'multer';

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

// Historical records: how the browser mapped the file it sends.
const historicalMeta = z.object({
    columns: z.array(z.string().max(200)).min(1).max(400),
    mapping: z.array(z.string().max(80)).min(1).max(400),
    sheet: z.number().int().nonnegative().default(0),
    headerRow: z.number().int().min(1).max(1000).default(1),
    layout: z.enum(['wide', 'long']).default('long'),
    dateFormat: z.enum(DATE_FORMATS).default('YYYY-MM-DD'),
    panel: z.string().trim().max(40).default(''),
});
const rangeSchema = z.object({ start: z.number().int().nonnegative(), count: z.number().int().min(1).max(CHUNK) });

interface Storage {
    name: string;
    put(buffer: Buffer, options: { contentType: string }): Promise<string>;
    get(key: string): Promise<NodeJS.ReadableStream | null>;
}

type Source = { sheet: number; headerRow: number; layout: 'wide' | 'long'; mapping: string[]; panel: string };
// Items and refusals from a sheet, the way the browser builds them.
function historicalItemsFrom(sheets: Awaited<ReturnType<typeof readSheets>>, source: Source, dateFormat: (typeof DATE_FORMATS)[number]) {
    const rows = sheets[source.sheet]?.rows ?? [];
    const columns = columnNames(rows[source.headerRow - 1] ?? []);
    const data = dataRows(rows, source.headerRow);
    const built = buildItems({ kind: 'historical', layout: source.layout, columns, mapping: source.mapping, rows: data, dateFormat, panel: source.panel });
    return { columns, rowCount: data.length, items: built.items as HistoricalItem[], refused: built.refused };
}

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

export function importsRouter({ storage }: { storage: Storage }) {
    const router = Router();
    const upload = multer({
        storage: multer.memoryStorage(),
        defParamCharset: 'utf8',
        limits: { fileSize: config.storage.maxUploadMb * 1024 * 1024, files: 1, fields: 2 },
    });

    // The stored file of a historical batch, read again: the items are
    // always the server's own reading of the file it kept. The last few are
    // kept in memory while their import runs.
    const cache = new Map<string, Promise<ReturnType<typeof historicalItemsFrom>>>();
    const historicalItems = (batch: Record<string, any>) => {
        const id = String(batch._id);
        let found = cache.get(id);
        if (!found) {
            found = (async () => {
                const attachment = await Attachment.findById(batch.attachment).lean();
                const stream = attachment ? await storage.get(attachment.key) : null;
                if (!attachment || !stream) throw new Problem(409, 'file_missing', 'The stored file of this import is missing');
                const sheets = await readSheets(await streamToBuffer(stream), batch.fileName);
                return historicalItemsFrom(sheets, batch.source as Source, batch.options.dateFormat);
            })();
            found.catch(() => cache.delete(id));
            cache.set(id, found);
            while (cache.size > 3) cache.delete(cache.keys().next().value!);
        }
        return found;
    };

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
            if (body.kind === 'historical') {
                if (req.user!.role !== 'admin') throw new Problem(403, 'forbidden', 'Only admins import historical records');
                throw new Problem(400, 'upload_needed', 'Historical records are started by uploading the file');
            }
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

    // Historical records start with the file itself: the server keeps it,
    // hashes it and reads it, and checks it reads the same columns the
    // browser mapped.
    router.post(
        '/historical',
        requireRole('admin'),
        upload.single('file'),
        handle(async (req, res) => {
            if (!req.file) throw new Problem(400, 'no_file', 'No file in the "file" field');
            const { buffer, size } = req.file;
            const fileName = req.file.originalname.slice(0, 255) || 'records.csv';
            if (!EXCEL.test(fileName) && !TEXT.test(fileName)) throw new Problem(415, 'unsupported', 'Only CSV and Excel (.xlsx) files can be imported');
            let raw: unknown;
            try {
                raw = JSON.parse(String(req.body?.meta ?? ''));
            } catch {
                throw new Problem(400, 'bad_meta', 'The column mapping didn’t come with the file');
            }
            const meta = historicalMeta.parse(raw);
            if (meta.mapping.length !== meta.columns.length) throw new Problem(400, 'bad_meta', 'The column mapping doesn’t fit the columns');
            const problems = mappingProblems('historical', meta.layout, meta.mapping);
            if (!problems.ok) throw new Problem(400, 'mapping_incomplete', 'Map the required columns first', { missing: problems.missing });

            let sheets;
            try {
                sheets = await readSheets(buffer, fileName);
            } catch (err) {
                if (err instanceof Problem) throw new Problem(422, err.code, err.message);
                throw err;
            }
            const source: Source = { sheet: meta.sheet, headerRow: meta.headerRow, layout: meta.layout, mapping: meta.mapping, panel: meta.panel };
            const read = historicalItemsFrom(sheets, source, meta.dateFormat);
            if (JSON.stringify(read.columns) !== JSON.stringify(meta.columns)) {
                throw new Problem(422, 'columns_differ', 'The server reads different column names in this file than your browser did. Save the file again as CSV and retry.');
            }
            if (!read.rowCount) throw new Problem(422, 'empty', 'The file has no rows below the column names');
            if (read.rowCount > MAX_ROWS) throw new Problem(400, 'too_many_rows', `An import can have at most ${MAX_ROWS} rows`);

            const sha256 = createHash('sha256').update(buffer).digest('hex');
            const previous = await ImportBatch.findOne({ fileSha256: sha256, kind: 'historical', status: 'done' }, { createdAt: 1, fileName: 1, createdBy: 1 }).sort({ createdAt: -1 }).lean();
            const me = actorOf(req);
            const batch = await ImportBatch.create({
                kind: 'historical',
                fileName,
                fileSha256: sha256,
                hashFrom: 'server',
                fileSize: size,
                rowCount: read.rowCount,
                itemCount: read.items.length,
                columns: meta.columns.map((column, i) => ({ column, field: meta.mapping[i] })),
                options: { layout: meta.layout, dateFormat: meta.dateFormat, submit: false, createDuplicates: false },
                source,
                createdBy: me,
            });
            const contentType = contentTypeFor(fileName);
            const key = await storage.put(buffer, { contentType });
            const attachment = await Attachment.create({ driver: storage.name, key, filename: fileName, contentType, size, sha256, uploadedBy: me.id, uploader: me, importBatch: batch._id });
            await ImportBatch.updateOne({ _id: batch._id }, { $set: { attachment: attachment._id } });
            await auditReq(req, {
                action: 'import.start',
                entity: 'import',
                entityId: batch._id,
                details: { kind: 'historical', rows: read.rowCount, items: read.items.length, fileSha256: sha256, hashFrom: 'server', attachment: String(attachment._id) },
            });
            res.status(201).json({ batch: { ...batch.toObject(), attachment: attachment._id }, previous, items: read.items.length, refused: read.refused });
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
            const kind = batch.kind;
            let items: unknown[];
            let run: (item: never, ctx: Context) => Promise<ItemOutcome>;
            if (kind === 'historical') {
                if (req.user!.role !== 'admin') throw new Problem(403, 'forbidden', 'Only admins import historical records');
                const range = rangeSchema.parse(req.body);
                items = (await historicalItems(batch)).items.slice(range.start, range.start + range.count);
                run = importHistoricalItem as never;
            } else {
                const handler = KINDS[kind as keyof typeof KINDS];
                if (!handler) throw new Problem(400, 'wrong_kind', 'This import takes its rows another way');
                const parsed = handler.chunk.safeParse(req.body);
                if (!parsed.success) throw parsed.error;
                items = parsed.data.items;
                run = handler.run as never;
            }
            const ctx: Context = {
                batch: String(batch._id),
                actor: actorOf(req),
                options: optionsSchema.parse(batch.options ?? {}),
                dryRun,
            };
            if (!dryRun) {
                const done = await ImportRow.countDocuments({ batch: batch._id });
                if (done + items.length > MAX_ROWS) throw new Problem(400, 'too_many_rows', `An import can have at most ${MAX_ROWS} rows`);
            }
            const outcomes: ItemOutcome[] = [];
            // In order: a later row may use a patient an earlier one created.
            for (const item of items as { rows: number[] }[]) {
                if (!dryRun && (await ImportRow.exists({ batch: batch._id, rows: { $in: item.rows } }))) {
                    outcomes.push({ rows: item.rows, status: 'skipped', code: 'already_done', message: 'This row was already imported in this batch' });
                    continue;
                }
                const outcome = await run(item as never, ctx);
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
            if (batch.kind === 'historical') {
                // Rows refused while reading the file are part of the history too.
                const { refused } = await historicalItems(batch);
                for (const r of refused as Refusal[]) {
                    if (await ImportRow.exists({ batch: batch._id, rows: { $in: r.rows } })) continue;
                    const reason = r.code === 'group_differs' ? 'Rows of this old order name different patients or dates' : r.code === 'too_long' ? `A cell (${r.field}) is too long` : 'Too many rows for one order';
                    await ImportRow.create({ batch: batch._id, rows: r.rows, status: 'failed', code: r.code, reason });
                }
                cache.delete(String(batch._id));
            }
            const grouped = await ImportRow.aggregate<{ _id: string; n: number }>([{ $match: { batch: batch._id } }, { $group: { _id: '$status', n: { $sum: 1 } } }]);
            const counts = { imported: 0, skipped: 0, failed: 0, ...Object.fromEntries(grouped.map((g) => [g._id, g.n])) };
            const finished = await ImportBatch.findByIdAndUpdate(batch._id, { $set: { status: 'done', counts, finishedAt: new Date() } }, { returnDocument: 'after' }).lean();
            await auditReq(req, { action: 'import.finish', entity: 'import', entityId: batch._id, details: { kind: batch.kind, ...counts } });
            res.json(finished);
        }),
    );

    return router;
}
