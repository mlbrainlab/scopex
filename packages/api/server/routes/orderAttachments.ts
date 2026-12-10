import { Router, type NextFunction, type Request, type Response } from 'express';
import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import multer from 'multer';
import { z } from 'zod';
import Attachment from '../models/Attachment.js';
import Order from '../models/Order.js';
import { actorOf, requireAuth, requireRole } from '../middleware/session.js';
import { validate } from '../middleware/errors.js';
import { auditReq } from '../audit.js';
import { ROLES } from '../roles.js';
import { config } from '../config.js';
import { Problem, handle } from '../problem.ts';

// PDF documents attached to an order: a referral, an outside lab's report.
// Mounted at /api/v1/orders/:accession/attachments. Downloads go through
// /api/v1/attachments/:id like every other file.

interface Storage {
    name: string;
    put(buffer: Buffer, options: { contentType: string }): Promise<string>;
}

const removeSchema = z.object({ reason: z.string().trim().min(1).max(300) });
const uploadFields = z.object({ panelCode: z.string().trim().toUpperCase().max(20).optional() });

const isPdf = (buffer: Buffer) => buffer.subarray(0, 5).toString('latin1') === '%PDF-';

type OrderDoc = NonNullable<Awaited<ReturnType<typeof findOrder>>>;
const findOrder = (accession: string) => Order.findOne({ accession }, { accession: 1, panels: 1 }).lean();
const orderOf = (res: Response) => res.locals.order as OrderDoc;

// Who may see what about a document.
const publicAttachment = (a: Record<string, any>) => ({
    _id: a._id,
    filename: a.filename,
    size: a.size,
    panelCode: a.panelCode,
    uploadedAt: a.uploadedAt,
    uploadedBy: a.uploader ?? null,
    removed: a.removed ?? null,
});

export function orderAttachmentsRouter({ storage }: { storage: Storage }) {
    const router = Router({ mergeParams: true });
    const upload = multer({
        storage: multer.memoryStorage(),
        defParamCharset: 'utf8',
        limits: { fileSize: config.storage.maxUploadMb * 1024 * 1024, files: 1, fields: 5 },
    });

    // The order must exist before the upload is read.
    const loadOrder = async (req: Request, res: Response, next: NextFunction) => {
        try {
            const order = await findOrder(String(req.params.accession));
            if (!order) return res.status(404).json({ error: 'Not found' });
            res.locals.order = order;
            next();
        } catch (err) {
            next(err);
        }
    };

    router.get(
        '/',
        requireAuth,
        loadOrder,
        handle(async (req, res) => {
            const order = orderOf(res);
            const list = await Attachment.find({ order: order._id }).sort({ uploadedAt: 1 }).lean();
            await auditReq(req, { action: 'attachment.list', entity: 'order', entityId: order.accession, details: { count: list.length } });
            res.json(list.map(publicAttachment));
        }),
    );

    router.post(
        '/',
        requireRole(...ROLES),
        loadOrder,
        upload.single('file'),
        handle(async (req, res) => {
            const order = orderOf(res);
            if (!req.file) throw new Problem(400, 'no_file', 'No file in the "file" field');
            const { buffer, originalname, size } = req.file;
            if (!isPdf(buffer)) throw new Problem(415, 'not_pdf', 'Only PDF files can be attached');
            const fields = uploadFields.safeParse(req.body ?? {});
            if (!fields.success) throw fields.error;
            const panelCode = fields.data.panelCode || undefined;
            if (panelCode && !order.panels.some((p) => p.code === panelCode)) throw new Problem(400, 'panel_not_on_order', 'That test isn’t on this order');

            const key = await storage.put(buffer, { contentType: 'application/pdf' });
            const me = actorOf(req);
            const attachment = await Attachment.create({
                driver: storage.name,
                key,
                filename: originalname.slice(0, 255) || 'document.pdf',
                contentType: 'application/pdf',
                size,
                sha256: createHash('sha256').update(buffer).digest('hex'),
                uploadedBy: me.id,
                uploader: me,
                order: order._id,
                panelCode,
            });
            await auditReq(req, {
                action: 'attachment.upload',
                entity: 'attachment',
                entityId: attachment._id,
                details: { accession: order.accession, panel: panelCode, size, sha256: attachment.sha256 },
            });
            res.status(201).json(publicAttachment(attachment.toObject()));
        }),
    );

    // Hides a document attached by mistake. The file stays in storage.
    router.post(
        '/:id/remove',
        requireRole('admin'),
        loadOrder,
        validate(removeSchema),
        handle(async (req, res) => {
            const order = orderOf(res);
            const id = String(req.params.id);
            const attachment = mongoose.isValidObjectId(id) ? await Attachment.findOne({ _id: id, order: order._id }) : null;
            if (!attachment) throw new Problem(404, 'not_found', 'Not found');
            if (attachment.removed?.at) throw new Problem(409, 'removed', 'This document was already removed');
            attachment.set({ removed: { at: new Date(), by: actorOf(req), reason: req.valid!.body.reason } });
            await attachment.save();
            await auditReq(req, { action: 'attachment.remove', entity: 'attachment', entityId: attachment._id, details: { accession: order.accession } });
            res.json(publicAttachment(attachment.toObject()));
        }),
    );

    return router;
}
