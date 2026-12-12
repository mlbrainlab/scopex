import { Router } from 'express';
import { z } from 'zod';
import Settings, { getSettings } from '../models/Settings.js';
import { requireAuth, requireRole } from '../middleware/session.js';
import { validate } from '../middleware/errors.js';
import { auditReq } from '../audit.js';
import { isValidTimeZone } from '../orders/numbers.js';
import { signingRequired } from '../results/signature.ts';
import { MAX_YEARS, MIN_YEARS } from '../retention/purge.ts';

// Switches added after a lab saved its settings read as their default.
const withDefaults = (s) => ({ ...s, signAtVerification: signingRequired(s), retentionYears: s.retentionYears ?? null });

const updateSchema = z
    .object({
        labName: z.string().trim().min(1).max(120),
        address: z.string().trim().max(300),
        phone: z.string().trim().max(40),
        reportFooter: z.string().trim().max(500),
        timezone: z.string().refine(isValidTimeZone, 'Unknown timezone'),
        twoPersonVerification: z.boolean(),
        signAtVerification: z.boolean(),
        exportHistorical: z.boolean(),
        retentionYears: z.number().int().min(MIN_YEARS).max(MAX_YEARS).nullable(),
        containerTypes: z
            .array(z.string().trim().min(1).max(60))
            .min(1)
            .max(50)
            .refine((a) => new Set(a).size === a.length, 'Container types must be unique'),
        label: z.object({
            widthMm: z.number().min(20).max(120),
            heightMm: z.number().min(10).max(100),
            showDob: z.boolean(),
            showPanels: z.boolean(),
            showCollected: z.boolean(),
        })
            .partial()
            .strict(),
    })
    .partial()
    .strict();

export function settingsRouter() {
    const router = Router();

    router.get('/', requireAuth, async (_req, res) => {
        res.json(withDefaults(await getSettings()));
    });

    router.put('/', requireRole('admin'), validate(updateSchema), async (req, res) => {
        const before = await getSettings();
        const changes = req.valid.body;
        const set = { ...changes };
        if (changes.label) {
            delete set.label;
            for (const [k, v] of Object.entries(changes.label)) set[`label.${k}`] = v;
        }
        const after = await Settings.findOneAndUpdate({ _id: 'lab' }, { $set: set }, { returnDocument: 'after' }).lean();
        const details = { fields: Object.keys(changes) };
        if ('twoPersonVerification' in changes && changes.twoPersonVerification !== before.twoPersonVerification) {
            details.twoPersonVerification = changes.twoPersonVerification;
        }
        if ('signAtVerification' in changes && changes.signAtVerification !== signingRequired(before)) {
            details.signAtVerification = changes.signAtVerification;
        }
        if ('retentionYears' in changes && changes.retentionYears !== (before.retentionYears ?? null)) {
            details.retentionYears = { from: before.retentionYears ?? null, to: changes.retentionYears };
        }
        if ('exportHistorical' in changes && changes.exportHistorical !== before.exportHistorical) {
            details.exportHistorical = changes.exportHistorical;
        }
        await auditReq(req, { action: 'settings.update', entity: 'settings', entityId: 'lab', details });
        res.json(withDefaults(after));
    });

    return router;
}
