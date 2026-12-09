import { Router } from 'express';
import { z } from 'zod';
import FormSubmission from '../models/FormSubmission.js';
import { requireAuth } from '../middleware/session.js';
import { validate } from '../middleware/errors.js';
import { auditReq } from '../audit.js';

const listQuery = z.object({
    templateName: z.string().max(100).optional(),
    dateFrom: z.iso.date().optional(),
    dateTo: z.iso.date().optional(),
});

// Reports from before Phase 2, read-only. New results are reports (reports.js).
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

    return router;
}
