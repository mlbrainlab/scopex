import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import Order, { ORDER_STATUSES } from '../models/Order.js';
import Patient from '../models/Patient.js';
import Panel from '../models/Panel.js';
import Specimen from '../models/Specimen.js';
import { getSettings } from '../models/Settings.js';
import { actorOf, requireAuth, requireRole } from '../middleware/session.js';
import { validate } from '../middleware/errors.js';
import { auditReq } from '../audit.js';
import { ROLES } from '../roles.js';
import { barcodeFor, nextAccession } from '../orders/numbers.js';
import { buildPatient, patientSchema, publicPatient } from './patients.js';

const objectId = z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid id');

const createSchema = z
    .object({
        patientId: objectId.optional(),
        patient: patientSchema.optional(),
        panels: z.array(z.string().trim().toUpperCase().min(1).max(20)).min(1).max(30),
        clinician: z.string().trim().max(120).default(''),
        priority: z.enum(['routine', 'urgent']).default('routine'),
        notes: z.string().trim().max(2000).default(''),
    })
    .refine((b) => Boolean(b.patientId) !== Boolean(b.patient), 'Give either an existing patient or a new one');

const listQuery = z.object({
    status: z
        .string()
        .optional()
        .transform((s) => (s ? s.split(',') : []))
        .pipe(z.array(z.enum(ORDER_STATUSES))),
    q: z.string().trim().max(100).optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
});

const cancelSchema = z.object({ reason: z.string().trim().min(1).max(300) });

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const patientSummary = { mrn: 1, familyName: 1, givenName: 1, dob: 1, sex: 1 };

// Collections must exist before they're written inside a transaction.
let collectionsReady;
const ensureCollections = () => (collectionsReady ??= Promise.all([Patient.init(), Order.init(), Specimen.init()]));

// Ordered → in progress once any specimen has arrived. (Completion comes with results.)
export async function refreshOrderStatus(orderId) {
    const order = await Order.findById(orderId);
    if (!order || order.status === 'cancelled' || order.status === 'completed') return order;
    const received = await Specimen.exists({ order: orderId, status: 'received' });
    const status = received ? 'in_progress' : 'ordered';
    if (order.status !== status) {
        order.status = status;
        await order.save();
    }
    return order;
}

export async function orderDetail(accession) {
    const order = await Order.findOne({ accession }).lean();
    if (!order) return null;
    const [patient, specimens] = await Promise.all([
        Patient.findById(order.patient).lean(),
        Specimen.find({ order: order._id }).sort({ index: 1 }).lean(),
    ]);
    return { order, patient: publicPatient(patient), specimens };
}

export function ordersRouter() {
    const router = Router();

    router.get('/', requireAuth, validate(listQuery, 'query'), async (req, res) => {
        const { status, q, from, to } = req.valid.query;
        const filter = {};
        if (status.length) filter.status = { $in: status };
        if (from || to) {
            filter.createdAt = {};
            if (from) filter.createdAt.$gte = new Date(`${from}T00:00:00`);
            if (to) filter.createdAt.$lte = new Date(`${to}T23:59:59.999`);
        }
        if (q) {
            const ids = await Patient.find({ $or: [{ mrn: q }, { search: { $regex: escapeRegex(q.toLowerCase()) } }] }, { _id: 1 })
                .limit(500)
                .lean();
            filter.$or = [{ accession: { $regex: escapeRegex(q) } }, { patient: { $in: ids.map((p) => p._id) } }];
        }
        const orders = await Order.find(filter).sort({ createdAt: -1 }).limit(500).lean();
        const orderIds = orders.map((o) => o._id);
        const [patients, specimens] = await Promise.all([
            Patient.find({ _id: { $in: [...new Set(orders.map((o) => String(o.patient)))] } }, patientSummary).lean(),
            Specimen.find({ order: { $in: orderIds } }, { order: 1, status: 1 }).lean(),
        ]);
        const patientById = new Map(patients.map((p) => [String(p._id), p]));
        const counts = new Map();
        for (const s of specimens) {
            const c = counts.get(String(s.order)) ?? { total: 0, received: 0, rejected: 0 };
            c.total += 1;
            if (s.status === 'received') c.received += 1;
            if (s.status === 'rejected') c.rejected += 1;
            counts.set(String(s.order), c);
        }
        await auditReq(req, { action: 'order.list', entity: 'order', details: { count: orders.length } });
        res.json(
            orders.map((o) => ({
                ...o,
                patient: patientById.get(String(o.patient)) ?? null,
                specimens: counts.get(String(o._id)) ?? { total: 0, received: 0, rejected: 0 },
            })),
        );
    });

    router.post('/', requireRole(...ROLES), validate(createSchema), async (req, res) => {
        const body = req.valid.body;
        const codes = [...new Set(body.panels)];
        const panels = await Panel.find({ code: { $in: codes }, active: true }).lean();
        if (panels.length !== codes.length) {
            const found = new Set(panels.map((p) => p.code));
            return res.status(400).json({ error: 'Unknown or inactive panel', panels: codes.filter((c) => !found.has(c)) });
        }
        panels.sort((a, b) => codes.indexOf(a.code) - codes.indexOf(b.code));

        let patient;
        if (body.patientId) {
            patient = await Patient.findById(body.patientId);
            if (!patient) return res.status(400).json({ error: 'Unknown patient' });
        } else {
            patient = await buildPatient(body.patient, req);
        }

        const settings = await getSettings();
        // Numbers are taken outside the transaction (see Counter.js); a failure leaves a gap.
        const accession = await nextAccession(settings.timezone);

        // One specimen per container type, in the order the panels were picked.
        const containers = new Map();
        for (const p of panels) {
            if (!containers.has(p.containerType)) containers.set(p.containerType, []);
            containers.get(p.containerType).push(p.code);
        }

        await ensureCollections();
        const session = await mongoose.startSession();
        let order;
        try {
            await session.withTransaction(async () => {
                if (patient.isNew) await patient.save({ session });
                [order] = await Order.create(
                    [
                        {
                            accession,
                            patient: patient._id,
                            panels: panels.map((p) => ({ code: p.code, name: p.name, color: p.color })),
                            clinician: body.clinician,
                            priority: body.priority,
                            notes: body.notes,
                            createdBy: actorOf(req),
                        },
                    ],
                    { session },
                );
                let index = 0;
                await Specimen.create(
                    [...containers].map(([containerType, panelCodes]) => {
                        index += 1;
                        return { barcode: barcodeFor(accession, index), order: order._id, accession, index, containerType, panelCodes };
                    }),
                    { session, ordered: true },
                );
            });
        } finally {
            await session.endSession();
        }

        await auditReq(req, {
            action: 'order.create',
            entity: 'order',
            entityId: accession,
            details: { panels: codes, priority: body.priority, newPatient: !body.patientId },
        });
        res.status(201).json(await orderDetail(accession));
    });

    router.get('/:accession', requireAuth, async (req, res) => {
        const detail = await orderDetail(req.params.accession);
        if (!detail) return res.status(404).json({ error: 'Not found' });
        await auditReq(req, { action: 'order.read', entity: 'order', entityId: detail.order.accession });
        res.json(detail);
    });

    router.post('/:accession/cancel', requireRole(...ROLES), validate(cancelSchema), async (req, res) => {
        const order = await Order.findOne({ accession: req.params.accession });
        if (!order) return res.status(404).json({ error: 'Not found' });
        if (order.status === 'cancelled' || order.status === 'completed') {
            return res.status(409).json({ error: `The order is already ${order.status}`, code: order.status });
        }
        order.set({ status: 'cancelled', cancelReason: req.valid.body.reason, cancelledAt: new Date(), cancelledBy: actorOf(req) });
        await order.save();
        await auditReq(req, { action: 'order.cancel', entity: 'order', entityId: order.accession });
        res.json(await orderDetail(order.accession));
    });

    return router;
}
