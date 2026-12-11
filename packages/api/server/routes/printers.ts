import { Router } from 'express';
import mongoose, { Types } from 'mongoose';
import { z } from 'zod';
import { port } from '@scopex/shared/bridge/contract';
import { DPI, type Dpi } from '@scopex/shared/zpl';
import Printer from '../models/Printer.ts';
import Bridge from '../models/Bridge.ts';
import OutboxJob from '../models/OutboxJob.ts';
import Specimen from '../models/Specimen.js';
import { actorOf, requireAuth, requireRole } from '../middleware/session.js';
import { validate } from '../middleware/errors.js';
import { auditReq } from '../audit.js';
import { ROLES } from '../roles.js';
import { handle, Problem } from '../problem.ts';
import { expireStale, labelsFit } from '../bridge/jobs.ts';

// Label printers on the lab network, reached through a lab bridge. Admins set
// them up; anyone who prints labels can send labels to one. A print job waits
// in the outbox until the bridge picks it up; labels count as printed only
// once the bridge says they were sent to the printer.

const objectId = z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid id');
const printerSchema = z.object({
    name: z.string().trim().min(1).max(80),
    bridge: objectId,
    // A host name or IP address, nothing else.
    host: z
        .string()
        .trim()
        .min(1)
        .max(255)
        .regex(/^[A-Za-z0-9.:-]+$/, 'A host name or IP address'),
    port: port.default(9100),
    dpi: z.union(DPI.map((d) => z.literal(d))).default(203),
    isDefault: z.boolean().default(false),
    active: z.boolean().default(true),
});
type PrinterInput = z.infer<typeof printerSchema>;
const printSchema = z.object({ specimens: z.array(objectId).min(1).max(500) });

const MAX_OPEN_JOBS = 200;

async function loadPrinter(id: string) {
    const printer = mongoose.isValidObjectId(id) ? await Printer.findById(id).lean() : null;
    if (!printer) throw new Problem(404, 'not_found', 'Not found');
    return printer;
}

async function checkBridge(id: string) {
    const bridge = await Bridge.findById(id).lean();
    if (!bridge || bridge.revokedAt) throw new Problem(400, 'bad_bridge', 'Choose a bridge that is set up');
}

// One default printer at most.
async function onlyDefault(id: Types.ObjectId, body: PrinterInput) {
    if (body.isDefault) await Printer.updateMany({ _id: { $ne: id }, isDefault: true }, { $set: { isDefault: false } });
}

// A printer with its bridge's name, and whether that bridge can print yet.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function withBridge(printers: Record<string, any>[]) {
    const bridges = new Map((await Bridge.find({ _id: { $in: printers.map((p) => p.bridge) } }).lean()).map((b) => [String(b._id), b]));
    return printers.map((p) => {
        const b = bridges.get(String(p.bridge));
        return {
            ...p,
            bridgeName: b?.name ?? '',
            bridgeRevoked: Boolean(b?.revokedAt),
            bridgeLastSeenAt: b?.lastSeenAt,
            // A bridge that has checked in without saying it can print needs updating.
            bridgeCanPrint: Boolean(b?.status?.features?.includes('print')),
            bridgeSeen: Boolean(b?.lastSeenAt),
        };
    });
}

// A job as people see it: never label content (it isn't stored anyway).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function jobView(j: Record<string, any>, printerName = '') {
    return {
        _id: j._id,
        kind: j.kind,
        status: j.status,
        labels: j.labels,
        printed: j.printed?.length ?? 0,
        attempts: j.attempts,
        lastError: j.lastError,
        queuedAt: j.queuedAt,
        doneAt: j.doneAt,
        failedAt: j.failedAt,
        printer: j.printer,
        printerName,
        createdBy: j.createdBy,
    };
}

export function printersRouter() {
    const router = Router();

    router.get(
        '/',
        requireAuth,
        handle(async (_req, res) => {
            res.json(await withBridge(await Printer.find().sort({ active: -1, isDefault: -1, name: 1 }).lean()));
        }),
    );

    router.post(
        '/',
        requireRole('admin'),
        validate(printerSchema),
        handle(async (req, res) => {
            const body = req.valid!.body as PrinterInput;
            await checkBridge(body.bridge);
            const printer = await Printer.create({ ...body, createdBy: actorOf(req) });
            await onlyDefault(printer._id, body);
            await auditReq(req, { action: 'printer.created', entity: 'printer', entityId: printer._id, details: { name: body.name } });
            const [one] = await withBridge([printer.toObject()]);
            res.status(201).json(one);
        }),
    );

    router.put(
        '/:id',
        requireRole('admin'),
        validate(printerSchema),
        handle(async (req, res) => {
            const before = await loadPrinter(String(req.params.id));
            const body = req.valid!.body as PrinterInput;
            await checkBridge(body.bridge);
            const after = await Printer.findByIdAndUpdate(before._id, { $set: { ...body, updatedBy: actorOf(req) } }, { returnDocument: 'after' }).lean();
            await onlyDefault(before._id, body);
            const fields = (Object.keys(body) as (keyof PrinterInput)[]).filter((k) => String(body[k]) !== String(before[k]));
            await auditReq(req, { action: 'printer.updated', entity: 'printer', entityId: before._id, details: { fields } });
            const [one] = await withBridge([after!]);
            res.json(one);
        }),
    );

    // Labels for these specimens, on this printer. Rejected specimens are left out.
    router.post(
        '/:id/print',
        requireRole(...ROLES),
        validate(printSchema),
        handle(async (req, res) => {
            const printer = await loadPrinter(String(req.params.id));
            if (!printer.active) throw new Problem(409, 'inactive', 'This printer is switched off in Scopex');
            const bridge = await Bridge.findById(printer.bridge).lean();
            if (!bridge || bridge.revokedAt) throw new Problem(409, 'bad_bridge', 'This printer’s bridge was removed');
            if (bridge.lastSeenAt && !bridge.status?.features?.includes('print')) {
                throw new Problem(409, 'bridge_outdated', 'This printer’s lab bridge needs updating before it can print labels');
            }
            const ids = [...new Set(req.valid!.body.specimens as string[])];
            const specimens = await Specimen.find({ _id: { $in: ids }, status: { $ne: 'rejected' } }, { barcode: 1 }).lean();
            if (!specimens.length) throw new Problem(400, 'nothing_to_print', 'None of these specimens can be labelled');
            if (!(await labelsFit(specimens.map((s) => s.barcode), printer.dpi as Dpi))) {
                throw new Problem(400, 'label_too_narrow', 'The barcode doesn’t fit on labels this narrow at this printer’s resolution. Choose wider labels in Settings or a 300 dpi printer.');
            }
            if ((await OutboxJob.countDocuments({ bridge: bridge._id, status: { $in: ['pending', 'leased'] } })) >= MAX_OPEN_JOBS) {
                throw new Problem(409, 'queue_full', 'Too many print jobs are waiting for this bridge. Check that it is running.');
            }
            const order = new Map(ids.map((id, i) => [id, i]));
            const job = await OutboxJob.create({
                kind: 'print_labels',
                bridge: bridge._id,
                printer: printer._id,
                specimens: specimens.map((s) => s._id).sort((a, b) => (order.get(String(a)) ?? 0) - (order.get(String(b)) ?? 0)),
                labels: specimens.length,
                createdBy: actorOf(req),
            });
            await auditReq(req, { action: 'print_job.created', entity: 'print_job', entityId: job._id, details: { labels: specimens.length, printer: String(printer._id) } });
            res.status(201).json(jobView(job.toObject(), printer.name));
        }),
    );

    return router;
}

export function printJobsRouter() {
    const router = Router();

    async function loadJob(id: string) {
        if (!mongoose.isValidObjectId(id)) throw new Problem(404, 'not_found', 'Not found');
        await expireStale({ _id: new Types.ObjectId(id) });
        const job = await OutboxJob.findById(id).lean();
        if (!job) throw new Problem(404, 'not_found', 'Not found');
        return job;
    }
    const nameOf = async (id: unknown) => (id ? ((await Printer.findById(id, { name: 1 }).lean())?.name ?? '') : '');

    // Failed jobs (to retry), or the latest ones.
    router.get(
        '/',
        requireRole('admin'),
        handle(async (req, res) => {
            const open = await OutboxJob.find({ status: { $in: ['pending', 'leased'] } }, { _id: 1 }).lean();
            if (open.length) await expireStale({ _id: { $in: open.map((j) => j._id) } });
            const filter: Record<string, string> = req.query.status === 'failed' ? { status: 'failed' } : {};
            const jobs = await OutboxJob.find(filter).sort({ updatedAt: -1 }).limit(50).lean();
            const names = new Map((await Printer.find({ _id: { $in: jobs.map((j) => j.printer) } }, { name: 1 }).lean()).map((p) => [String(p._id), p.name]));
            res.json(jobs.map((j) => jobView(j, names.get(String(j.printer)) ?? '')));
        }),
    );

    router.get(
        '/:id',
        requireAuth,
        handle(async (req, res) => {
            const job = await loadJob(String(req.params.id));
            res.json(jobView(job, await nameOf(job.printer)));
        }),
    );

    // A failed job, queued again from the start.
    router.post(
        '/:id/retry',
        requireRole(...ROLES),
        handle(async (req, res) => {
            const job = await loadJob(String(req.params.id));
            const after = await OutboxJob.findOneAndUpdate(
                { _id: job._id, status: 'failed' },
                { $set: { status: 'pending', attempts: 0, queuedAt: new Date(), printed: [] }, $unset: { failedAt: 1, notBefore: 1, leaseUntil: 1, lastError: 1 } },
                { returnDocument: 'after' },
            ).lean();
            if (!after) throw new Problem(409, job.status, 'Only a failed job can be tried again');
            await auditReq(req, { action: 'print_job.retried', entity: 'print_job', entityId: job._id, details: { labels: job.labels } });
            res.json(jobView(after, await nameOf(after.printer)));
        }),
    );

    // A job not printed yet, or failed, taken off the list.
    router.post(
        '/:id/cancel',
        requireRole(...ROLES),
        handle(async (req, res) => {
            const job = await loadJob(String(req.params.id));
            const after = await OutboxJob.findOneAndUpdate({ _id: job._id, status: { $in: ['pending', 'failed'] } }, { $set: { status: 'cancelled' }, $unset: { notBefore: 1 } }, { returnDocument: 'after' }).lean();
            if (!after) throw new Problem(409, job.status, 'This job can’t be cancelled now');
            await auditReq(req, { action: 'print_job.cancelled', entity: 'print_job', entityId: job._id, details: { labels: job.labels } });
            res.json(jobView(after, await nameOf(after.printer)));
        }),
    );

    return router;
}
