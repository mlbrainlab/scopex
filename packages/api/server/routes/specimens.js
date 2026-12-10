import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import Specimen from '../models/Specimen.js';
import Order from '../models/Order.js';
import Patient from '../models/Patient.js';
import Report from '../models/Report.js';
import { actorOf, requireAuth, requireRole } from '../middleware/session.js';
import { validate } from '../middleware/errors.js';
import { auditReq } from '../audit.js';
import { ROLES } from '../roles.js';
import { normalizeBarcode } from '../orders/numbers.js';
import { refreshOrderStatus } from '../orders/status.ts';

const objectId = z.string().refine((v) => mongoose.isValidObjectId(v), 'Invalid id');
const collectSchema = z.object({ collectedAt: z.iso.datetime({ offset: true }).optional() });
const rejectSchema = z.object({ reason: z.string().trim().min(1).max(200) });
const printedSchema = z.object({ ids: z.array(objectId).min(1).max(50) });
const receiveSchema = z.object({ barcode: z.string().trim().min(1).max(40) });

class Conflict extends Error {
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}

async function loadForAction(id) {
    const specimen = mongoose.isValidObjectId(id) ? await Specimen.findById(id) : null;
    if (!specimen) return {};
    const order = await Order.findById(specimen.order, { status: 1, accession: 1, patient: 1, priority: 1 }).lean();
    if (order?.status === 'cancelled') throw new Conflict('cancelled', 'The order was cancelled');
    return { specimen, order };
}

function receive(specimen, req) {
    if (specimen.status === 'received') throw new Conflict('already_received', 'This specimen was already received');
    if (specimen.status === 'rejected') throw new Conflict('rejected', 'This specimen was rejected');
    const now = new Date();
    if (!specimen.collectedAt) specimen.set({ collectedAt: now, collectedBy: actorOf(req) });
    specimen.set({ status: 'received', receivedAt: now, receivedBy: actorOf(req) });
}

// Express 5 passes thrown errors on; turn our conflicts into 409s here.
const handle = (fn) => async (req, res, next) => {
    try {
        await fn(req, res);
    } catch (err) {
        if (err instanceof Conflict) return res.status(409).json({ error: err.message, code: err.code });
        next(err);
    }
};

export function specimensRouter() {
    const router = Router();

    router.get('/by-barcode/:code', requireAuth, async (req, res) => {
        const specimen = await Specimen.findOne({ barcode: normalizeBarcode(req.params.code) }).lean();
        if (!specimen) return res.status(404).json({ error: 'No specimen has this barcode' });
        await auditReq(req, { action: 'specimen.read', entity: 'specimen', entityId: specimen.barcode });
        res.json(specimen);
    });

    // Scan-to-receive: the barcode as a scanner or a person types it.
    router.post(
        '/receive',
        requireRole(...ROLES),
        validate(receiveSchema),
        handle(async (req, res) => {
            const found = await Specimen.findOne({ barcode: normalizeBarcode(req.valid.body.barcode) }, { _id: 1 }).lean();
            if (!found) return res.status(404).json({ error: 'No specimen has this barcode', code: 'unknown' });
            const { specimen, order } = await loadForAction(found._id);
            receive(specimen, req);
            await specimen.save();
            await refreshOrderStatus(specimen.order);
            const patient = await Patient.findById(order.patient, { familyName: 1, givenName: 1, mrn: 1 }).lean();
            await auditReq(req, { action: 'specimen.receive', entity: 'specimen', entityId: specimen.barcode });
            res.json({ specimen, order: { accession: order.accession, priority: order.priority }, patient });
        }),
    );

    router.post(
        '/labels-printed',
        requireRole(...ROLES),
        validate(printedSchema),
        handle(async (req, res) => {
            const result = await Specimen.updateMany(
                { _id: { $in: req.valid.body.ids } },
                { $inc: { labelsPrinted: 1 }, $set: { lastLabelPrintAt: new Date() } },
            );
            await auditReq(req, { action: 'specimen.labels_printed', entity: 'specimen', details: { count: result.modifiedCount } });
            res.json({ updated: result.modifiedCount });
        }),
    );

    router.post(
        '/:id/collect',
        requireRole(...ROLES),
        validate(collectSchema),
        handle(async (req, res) => {
            const { specimen } = await loadForAction(req.params.id);
            if (!specimen) return res.status(404).json({ error: 'Not found' });
            if (specimen.status !== 'awaiting_collection') throw new Conflict(specimen.status, 'This specimen is not awaiting collection');
            specimen.set({ status: 'collected', collectedAt: req.valid.body.collectedAt ?? new Date(), collectedBy: actorOf(req) });
            await specimen.save();
            await auditReq(req, { action: 'specimen.collect', entity: 'specimen', entityId: specimen.barcode });
            res.json(specimen);
        }),
    );

    router.post(
        '/:id/receive',
        requireRole(...ROLES),
        handle(async (req, res) => {
            const { specimen } = await loadForAction(req.params.id);
            if (!specimen) return res.status(404).json({ error: 'Not found' });
            receive(specimen, req);
            await specimen.save();
            await refreshOrderStatus(specimen.order);
            await auditReq(req, { action: 'specimen.receive', entity: 'specimen', entityId: specimen.barcode });
            res.json(specimen);
        }),
    );

    router.post(
        '/:id/reject',
        requireRole(...ROLES),
        validate(rejectSchema),
        handle(async (req, res) => {
            const { specimen } = await loadForAction(req.params.id);
            if (!specimen) return res.status(404).json({ error: 'Not found' });
            if (specimen.status === 'rejected') throw new Conflict('rejected', 'This specimen was already rejected');
            // Released results stay correctable, which needs their specimen.
            if (await Report.exists({ order: specimen.order, 'panel.code': { $in: specimen.panelCodes }, releasedAt: { $exists: true } })) {
                throw new Conflict('has_results', 'Results from this specimen were already released');
            }
            specimen.set({ status: 'rejected', rejectedAt: new Date(), rejectedBy: actorOf(req), rejectReason: req.valid.body.reason });
            await specimen.save();
            await refreshOrderStatus(specimen.order);
            await auditReq(req, { action: 'specimen.reject', entity: 'specimen', entityId: specimen.barcode });
            res.json(specimen);
        }),
    );

    return router;
}
