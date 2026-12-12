import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import Order, { ORDER_STATUSES } from '../models/Order.js';
import Endpoint from '../models/Endpoint.ts';
import Delivery from '../models/Delivery.ts';
import { deliveryViews } from './deliveries.ts';
import { sendOrderResults } from '../emr/deliveries.ts';
import Patient from '../models/Patient.js';
import Specimen from '../models/Specimen.js';
import Report, { releasedVersion } from '../models/Report.js';
import Attachment from '../models/Attachment.js';
import { getSettings } from '../models/Settings.js';
import { actorOf, requireAuth, requireRole } from '../middleware/session.js';
import { validate } from '../middleware/errors.js';
import { auditReq } from '../audit.js';
import { ROLES } from '../roles.js';
import { createOrder } from '../orders/create.ts';
import { Problem, handle } from '../problem.ts';
import { ImportBatch } from '../models/Import.ts';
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
    // Completed records imported from an earlier system are left out unless
    // asked for; asked for, they are listed whatever the status filter says.
    historical: z.enum(['0', '1']).default('0'),
});

const cancelSchema = z.object({ reason: z.string().trim().min(1).max(300) });

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const patientSummary = { mrn: 1, familyName: 1, givenName: 1, dob: 1, sex: 1 };

export async function orderDetail(accession) {
    const order = await Order.findOne({ accession }).lean();
    if (!order) return null;
    const [patient, specimens, reports] = await Promise.all([
        Patient.findById(order.patient).lean(),
        Specimen.find({ order: order._id }).sort({ index: 1 }).lean(),
        Report.find({ order: order._id }).lean(),
    ]);
    const detail = { order, patient: publicPatient(patient), specimens, reports };
    // A record from an earlier system says where it came from.
    if (order.source === 'historical') {
        const batch = order.importBatch ? await ImportBatch.findById(order.importBatch, { fileName: 1, createdAt: 1, createdBy: 1 }).lean() : null;
        detail.imported = { externalId: order.externalId, fileName: batch?.fileName, importedAt: batch?.createdAt, importedBy: batch?.createdBy?.name };
    }
    // An order from an EMR names the interface and the EMR's placer numbers.
    if (order.endpoint) {
        const endpoint = await Endpoint.findById(order.endpoint, { name: 1 }).lean();
        detail.emr = { name: endpoint?.name ?? '', placerTests: order.placerTests ?? [] };
    }
    // Results sent to EMR interfaces, newest first.
    detail.deliveries = await deliveryViews(await Delivery.find({ order: order._id }).sort({ queuedAt: -1 }).limit(100).lean());
    return detail;
}

// What the printed patient report shows: released versions only. While a
// correction is under way, the last released version is what prints.
function printableReport(detail, settings) {
    const { order, patient, specimens, reports } = detail;
    const tests = order.panels.map((panel) => {
        const report = reports.find((r) => r.panel.code === panel.code);
        const version = releasedVersion(report);
        const specimen = specimens.find((s) => s.panelCodes.includes(panel.code));
        const firstRelease = report?.versions.find((v) => v.verifiedAt);
        return {
            panel,
            specimen: specimen && { barcode: specimen.barcode, containerType: specimen.containerType, status: specimen.status, collectedAt: specimen.collectedAt, receivedAt: specimen.receivedAt, rejectReason: specimen.rejectReason },
            released: Boolean(version),
            version: version && {
                n: version.n,
                values: version.values,
                comment: version.comment,
                enteredBy: version.enteredBy,
                verifiedBy: version.verifiedBy,
                verifiedAt: version.verifiedAt,
                signature: version.signature,
                correctionReason: version.correctionReason,
                source: version.source?.kind,
            },
            corrected: Boolean(version && version.n > 1),
            originalReleasedAt: version && version.n > 1 ? firstRelease?.verifiedAt : undefined,
        };
    });
    const lab = { labName: settings.labName, address: settings.address, phone: settings.phone, reportFooter: settings.reportFooter };
    return { lab, order, patient, tests, ...(detail.imported ? { imported: detail.imported } : {}) };
}

export function ordersRouter() {
    const router = Router();

    router.get('/', requireAuth, validate(listQuery, 'query'), async (req, res) => {
        const { status, q, from, to, historical } = req.valid.query;
        const filter = {};
        const all = [];
        if (status.length) all.push(historical === '1' ? { $or: [{ status: { $in: status } }, { source: 'historical' }] } : { status: { $in: status } });
        if (historical !== '1') all.push({ $nor: [{ source: 'historical', status: 'completed' }] });
        if (from || to) {
            filter.createdAt = {};
            if (from) filter.createdAt.$gte = new Date(`${from}T00:00:00`);
            if (to) filter.createdAt.$lte = new Date(`${to}T23:59:59.999`);
        }
        if (q) {
            const ids = await Patient.find({ $or: [{ mrn: q }, { search: { $regex: escapeRegex(q.toLowerCase()) } }] }, { _id: 1 })
                .limit(500)
                .lean();
            all.push({ $or: [{ accession: { $regex: escapeRegex(q) } }, { patient: { $in: ids.map((p) => p._id) } }] });
        }
        if (all.length) filter.$and = all;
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

    router.post(
        '/',
        requireRole(...ROLES),
        validate(createSchema),
        handle(async (req, res) => {
            const body = req.valid.body;
            const codes = [...new Set(body.panels)];
            let patient;
            if (body.patientId) {
                patient = await Patient.findById(body.patientId);
                if (!patient) throw new Problem(400, 'unknown_patient', 'Unknown patient');
            } else {
                patient = await buildPatient(body.patient, actorOf(req));
            }
            const accession = await createOrder({
                patient,
                panels: codes,
                clinician: body.clinician,
                priority: body.priority,
                notes: body.notes,
                actor: actorOf(req),
            });
            await auditReq(req, {
                action: 'order.create',
                entity: 'order',
                entityId: accession,
                details: { panels: codes, priority: body.priority, newPatient: !body.patientId },
            });
            res.status(201).json(await orderDetail(accession));
        }),
    );

    router.get('/:accession', requireAuth, async (req, res) => {
        const detail = await orderDetail(req.params.accession);
        if (!detail) return res.status(404).json({ error: 'Not found' });
        await auditReq(req, { action: 'order.read', entity: 'order', entityId: detail.order.accession });
        res.json(detail);
    });

    // The printable patient report. Opening it is a read of patient results,
    // and printing it is recorded separately.
    router.get('/:accession/report', requireAuth, async (req, res) => {
        const detail = await orderDetail(req.params.accession);
        if (!detail) return res.status(404).json({ error: 'Not found' });
        const report = printableReport(detail, await getSettings());
        // Documents attached to the order, listed (not reproduced) on the report.
        report.attachments = (await Attachment.find({ order: detail.order._id, 'removed.at': { $exists: false } }, { filename: 1, panelCode: 1, uploadedAt: 1 }).sort({ uploadedAt: 1 }).lean()).map(
            (a) => ({ filename: a.filename, panelCode: a.panelCode, uploadedAt: a.uploadedAt }),
        );
        await auditReq(req, {
            action: 'report.open',
            entity: 'order',
            entityId: detail.order.accession,
            details: { released: report.tests.filter((t) => t.released).map((t) => t.panel.code) },
        });
        res.json(report);
    });

    router.post('/:accession/report/printed', requireAuth, async (req, res) => {
        const order = await Order.findOne({ accession: req.params.accession }, { accession: 1 }).lean();
        if (!order) return res.status(404).json({ error: 'Not found' });
        await auditReq(req, { action: 'report.print', entity: 'order', entityId: order.accession });
        res.status(204).end();
    });

    // Sends the order's released results to the EMR interfaces they go to
    // (again): the latest released version of each test.
    router.post(
        '/:accession/send-results',
        requireRole('admin'),
        handle(async (req, res) => {
            const queued = await sendOrderResults(req.params.accession, actorOf(req));
            await auditReq(req, { action: 'order.results_sent', entity: 'order', entityId: req.params.accession, details: { queued } });
            res.json({ queued });
        }),
    );

    router.post('/:accession/cancel', requireRole(...ROLES), validate(cancelSchema), async (req, res) => {
        const order = await Order.findOne({ accession: req.params.accession });
        if (!order) return res.status(404).json({ error: 'Not found' });
        if (order.status === 'cancelled' || order.status === 'completed') {
            return res.status(409).json({ error: `The order is already ${order.status}`, code: order.status });
        }
        if (await Report.exists({ order: order._id, releasedAt: { $exists: true } })) {
            return res.status(409).json({ error: 'Results on this order were already released', code: 'has_results' });
        }
        order.set({ status: 'cancelled', cancelReason: req.valid.body.reason, cancelledAt: new Date(), cancelledBy: actorOf(req) });
        await order.save();
        await auditReq(req, { action: 'order.cancel', entity: 'order', entityId: order.accession });
        res.json(await orderDetail(order.accession));
    });

    return router;
}
