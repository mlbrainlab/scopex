import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import Patient from '../models/Patient.js';
import Order from '../models/Order.js';
import { SEXES } from '../models/Panel.js';
import { actorOf, requireAuth, requireRole } from '../middleware/session.js';
import { validate } from '../middleware/errors.js';
import { auditReq } from '../audit.js';
import { ROLES } from '../roles.js';
import { nextMrn } from '../orders/numbers.js';

const pastDate = z.iso.date().refine((d) => d <= new Date().toISOString().slice(0, 10), 'Date of birth is in the future');

export const patientFields = {
    mrn: z.union([z.literal(''), z.string().trim().max(40).regex(/^[A-Za-z0-9._/-]+$/, 'Use letters, digits and . _ / -')]).optional(),
    familyName: z.string().trim().min(1).max(100),
    givenName: z.string().trim().max(100).default(''),
    dob: z.union([z.literal(''), pastDate]).optional(),
    sex: z.enum(SEXES).default('U'),
    phone: z.string().trim().max(40).default(''),
};
export const patientSchema = z.object(patientFields);
const updateSchema = z.object(patientFields).partial().strict();
const listQuery = z.object({ q: z.string().trim().max(100).optional() });

// What the API returns for a patient (no internal search field).
export function publicPatient(p) {
    if (!p) return null;
    const { search, createdBy, ...rest } = p.toObject ? p.toObject() : p;
    return rest;
}

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Builds a new Patient document (not yet saved), numbering it if no MRN was given.
export async function buildPatient(fields, actor) {
    const mrn = fields.mrn || (await nextMrn());
    return new Patient({ ...fields, mrn, dob: fields.dob || undefined, createdBy: actor });
}

export function patientsRouter() {
    const router = Router();

    router.get('/', requireAuth, validate(listQuery, 'query'), async (req, res) => {
        const { q } = req.valid.query;
        const filter = q ? { $or: [{ mrn: q }, { search: { $regex: escapeRegex(q.toLowerCase()) } }] } : {};
        const patients = await Patient.find(filter).sort({ familyName: 1, givenName: 1 }).limit(50).lean();
        await auditReq(req, { action: 'patient.list', entity: 'patient', details: { count: patients.length, searched: Boolean(q) } });
        res.json(patients.map(publicPatient));
    });

    router.post('/', requireRole(...ROLES), validate(patientSchema), async (req, res) => {
        const patient = await buildPatient(req.valid.body, actorOf(req));
        await patient.save();
        await auditReq(req, { action: 'patient.create', entity: 'patient', entityId: patient._id });
        res.status(201).json(publicPatient(patient));
    });

    router.get('/:id', requireAuth, async (req, res) => {
        if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Not found' });
        const patient = await Patient.findById(req.params.id).lean();
        if (!patient) return res.status(404).json({ error: 'Not found' });
        const orders = await Order.find({ patient: patient._id }, { accession: 1, panels: 1, status: 1, priority: 1, createdAt: 1 })
            .sort({ createdAt: -1 })
            .limit(200)
            .lean();
        await auditReq(req, { action: 'patient.read', entity: 'patient', entityId: patient._id });
        res.json({ patient: publicPatient(patient), orders });
    });

    router.patch('/:id', requireRole(...ROLES), validate(updateSchema), async (req, res) => {
        if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Not found' });
        const patient = await Patient.findById(req.params.id);
        if (!patient) return res.status(404).json({ error: 'Not found' });
        const changes = { ...req.valid.body };
        if (changes.mrn === '') delete changes.mrn;
        if (changes.dob === '') changes.dob = undefined;
        patient.set(changes);
        await patient.save();
        await auditReq(req, { action: 'patient.update', entity: 'patient', entityId: patient._id, details: { fields: Object.keys(changes) } });
        res.json(publicPatient(patient));
    });

    return router;
}
