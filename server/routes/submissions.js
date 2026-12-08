import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import FormSubmission from '../models/FormSubmission.js';
import Attachment from '../models/Attachment.js';
import { requireAuth, requireRole } from '../middleware/session.js';
import { validate } from '../middleware/errors.js';
import { auditReq } from '../audit.js';
import { ROLES } from '../roles.js';

const value = z.union([z.string().max(5000), z.number(), z.null()]);

const createSchema = z.object({
    templateName: z.string().trim().min(1).max(100),
    formData: z
        .record(z.string().min(1).max(200), value)
        .refine((o) => Object.keys(o).length <= 200, 'Too many fields'),
});

const listQuery = z.object({
    templateName: z.string().max(100).optional(),
    dateFrom: z.iso.date().optional(),
    dateTo: z.iso.date().optional(),
});

export function submissionsRouter() {
    const router = Router();

    router.get('/', requireAuth, validate(listQuery, 'query'), async (req, res) => {
        const { templateName, dateFrom, dateTo } = req.valid.query;
        const query = {};
        if (templateName) query.templateName = templateName;
        if (dateFrom || dateTo) {
            query['formData.Date'] = {};
            if (dateFrom) query['formData.Date'].$gte = dateFrom;
            if (dateTo) query['formData.Date'].$lte = dateTo;
        }
        const submissions = await FormSubmission.find(query).sort({ date: -1 }).limit(5000).lean();
        await auditReq(req, { action: 'submission.list', entity: 'submission', details: { count: submissions.length, templateName } });
        res.json(submissions);
    });

    router.post('/', requireRole(...ROLES), validate(createSchema), async (req, res) => {
        const { templateName, formData } = req.valid.body;
        const { attachmentId } = formData;
        if (attachmentId != null) {
            const ok = mongoose.isValidObjectId(attachmentId) && (await Attachment.exists({ _id: attachmentId }));
            if (!ok) return res.status(400).json({ error: 'Unknown attachment' });
        }
        // Legacy field: paths into old, lost storage are never accepted from clients.
        delete formData.filePath;

        const submission = await FormSubmission.create({ templateName, formData, createdBy: req.user.id });
        await auditReq(req, { action: 'submission.create', entity: 'submission', entityId: submission._id, details: { templateName } });
        res.status(201).json({ id: submission._id });
    });

    return router;
}
