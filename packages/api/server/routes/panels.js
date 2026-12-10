import { Router } from 'express';
import { z } from 'zod';
import Panel, { ANALYTE_TYPES } from '../models/Panel.js';
import { requireAuth, requireRole } from '../middleware/session.js';
import { validate } from '../middleware/errors.js';
import { auditReq } from '../audit.js';
import { EXAMPLE_PANELS } from '../catalogue/examples.js';
import { norm } from '../catalogue/match.ts';

// A panel code or alias must name one panel.
async function codeClash(code, aliases) {
    const mine = [code, ...aliases].map(norm);
    const others = await Panel.find({ code: { $ne: code } }, { code: 1, codes: 1 }).lean();
    return others.find((p) => [p.code, ...(p.codes ?? [])].some((c) => mine.includes(norm(c))))?.code ?? null;
}

const optionalNumber = z.number().finite().optional();
const codes = z
    .array(z.string().trim().min(1).max(40))
    .max(20)
    .default([])
    .transform((list) => [...new Map(list.map((c) => [norm(c), c])).values()]);

const refRange = z
    .object({
        sex: z.enum(['any', 'F', 'M']).default('any'),
        ageFromDays: z.number().int().min(0).optional(),
        ageToDays: z.number().int().min(0).optional(),
        low: optionalNumber,
        high: optionalNumber,
        text: z.string().trim().max(100).optional(),
    })
    .refine((r) => r.low == null || r.high == null || r.low <= r.high, 'Low must not be above high')
    .refine((r) => r.ageFromDays == null || r.ageToDays == null || r.ageFromDays <= r.ageToDays, 'Age range is reversed');

const analyte = z
    .object({
        key: z.string().trim().min(1).max(80).regex(/^[^$]/, 'Must not start with $'),
        label: z.string().trim().min(1).max(120),
        type: z.enum(ANALYTE_TYPES).default('text'),
        unit: z.string().trim().max(30).optional(),
        decimals: z.number().int().min(0).max(6).optional(),
        choices: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
        normalChoices: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
        codes,
        loinc: z.union([z.literal(''), z.string().trim().regex(/^\d{1,7}-\d$/, 'LOINC codes look like 718-7')]).optional(),
        required: z.boolean().default(false),
        refRanges: z.array(refRange).max(20).default([]),
        criticalLow: optionalNumber,
        criticalHigh: optionalNumber,
        active: z.boolean().default(true),
    })
    .refine((a) => a.type !== 'choice' || (a.choices?.length ?? 0) > 0, 'A choice analyte needs choices')
    .refine((a) => (a.normalChoices ?? []).every((c) => (a.choices ?? []).includes(c)), 'Normal choices must be among the choices');

const panelFields = {
    name: z.string().trim().min(1).max(100),
    color: z.number().int().min(1).max(6).default(1),
    containerType: z.string().trim().min(1).max(60),
    codes,
    active: z.boolean().default(true),
    analytes: z
        .array(analyte)
        .min(1)
        .max(200)
        .refine((list) => new Set(list.map((a) => a.key)).size === list.length, 'Analyte keys must be unique within a panel')
        .refine((list) => {
            // A code must point at one analyte: no alias may repeat another
            // analyte's key or alias.
            const owners = new Map();
            for (const [i, a] of list.entries()) {
                for (const c of [a.key, ...a.codes]) {
                    const k = norm(c);
                    if (owners.has(k) && owners.get(k) !== i) return false;
                    owners.set(k, i);
                }
            }
            return true;
        }, 'Another analyte in this panel already uses one of these codes'),
};

const createSchema = z.object({
    code: z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^[A-Z0-9_-]{1,20}$/, 'Use 1–20 letters, digits, - or _'),
    ...panelFields,
});
const updateSchema = z.object(panelFields);

export function panelsRouter() {
    const router = Router();

    router.get('/', requireAuth, async (_req, res) => {
        res.json(await Panel.find().sort({ name: 1 }).lean());
    });

    router.post('/', requireRole('admin'), validate(createSchema), async (req, res) => {
        const clash = await codeClash(req.valid.body.code, req.valid.body.codes);
        if (clash) return res.status(409).json({ error: `Test ${clash} already uses one of these codes`, code: 'code_in_use' });
        const panel = await Panel.create(req.valid.body);
        await auditReq(req, { action: 'panel.create', entity: 'panel', entityId: panel.code });
        res.status(201).json(panel);
    });

    // Loads the example catalogue, skipping panels whose code already exists.
    router.post('/examples', requireRole('admin'), async (req, res) => {
        const added = await loadExamplePanels();
        await auditReq(req, { action: 'panel.load-examples', entity: 'panel', details: { added } });
        res.json({ added });
    });

    router.patch('/:code', requireRole('admin'), validate(updateSchema), async (req, res) => {
        const panel = await Panel.findOne({ code: req.params.code.toUpperCase() });
        if (!panel) return res.status(404).json({ error: 'Not found' });
        const keys = new Set(req.valid.body.analytes.map((a) => a.key));
        const removed = panel.analytes.map((a) => a.key).filter((k) => !keys.has(k));
        if (removed.length) {
            return res.status(400).json({ error: 'Analytes can’t be removed or renamed once created. Mark them inactive instead.', removed });
        }
        const clash = await codeClash(panel.code, req.valid.body.codes);
        if (clash) return res.status(409).json({ error: `Test ${clash} already uses one of these codes`, code: 'code_in_use' });
        panel.set(req.valid.body);
        await panel.save();
        await auditReq(req, { action: 'panel.update', entity: 'panel', entityId: panel.code });
        res.json(panel);
    });

    return router;
}

export async function loadExamplePanels() {
    const existing = new Set((await Panel.find({}, { code: 1 }).lean()).map((p) => p.code));
    const missing = EXAMPLE_PANELS.filter((p) => !existing.has(p.code));
    if (missing.length) await Panel.insertMany(missing, { ordered: false }).catch((err) => {
        if (err.code !== 11000) throw err;
    });
    return missing.map((p) => p.code);
}
