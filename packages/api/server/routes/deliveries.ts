import { Router } from 'express';
import { z } from 'zod';
import Delivery from '../models/Delivery.ts';
import Endpoint from '../models/Endpoint.ts';
import { actorOf, requireAuth, requireRole } from '../middleware/session.js';
import { validate } from '../middleware/errors.js';
import { handle } from '../problem.ts';
import { cancelDelivery, resendDelivery } from '../emr/deliveries.ts';

// Results for EMR interfaces. Anyone signed in sees which didn't arrive
// (no patient details here: accession, test and reason); admins send them
// again or stop them.

const listQuery = z.object({
    status: z.enum(['undelivered', 'pending', 'done', 'all']).default('undelivered'),
    accession: z.string().trim().max(40).optional(),
});

const STATUS: Record<string, string[] | undefined> = { undelivered: ['failed', 'rejected'], pending: ['pending', 'leased'], done: ['done'], all: undefined };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function deliveryViews(list: Record<string, any>[], { admin = false } = {}) {
    const names = new Map((await Endpoint.find({ _id: { $in: [...new Set(list.map((d) => String(d.endpoint)))] } }, { name: 1 }).lean()).map((e) => [String(e._id), e.name]));
    return list.map((d) => ({
        _id: d._id,
        endpoint: d.endpoint,
        endpointName: names.get(String(d.endpoint)) ?? '',
        accession: d.accession,
        panel: d.panel,
        version: d.version,
        status: d.status,
        attempts: d.attempts,
        ackCode: d.ackCode,
        reason: d.reason,
        lastError: d.lastError,
        // The EMR's own words when it refused them: may name the patient.
        ...(admin && d.emrText ? { emrText: d.emrText } : {}),
        controlId: d.controlId,
        message: d.message,
        queuedAt: d.queuedAt,
        doneAt: d.doneAt,
        failedAt: d.failedAt,
    }));
}

export function deliveriesRouter() {
    const router = Router();

    router.get(
        '/',
        requireAuth,
        validate(listQuery, 'query'),
        handle(async (req, res) => {
            const q = req.valid!.query as z.infer<typeof listQuery>;
            const statuses = STATUS[q.status];
            const filter: Record<string, unknown> = { ...(statuses ? { status: { $in: statuses } } : {}), ...(q.accession ? { accession: q.accession } : {}) };
            res.json(await deliveryViews(await Delivery.find(filter).sort({ queuedAt: -1 }).limit(200).lean(), { admin: req.user?.role === 'admin' }));
        }),
    );

    router.post(
        '/:id/resend',
        requireRole('admin'),
        handle(async (req, res) => {
            const d = await resendDelivery(String(req.params.id), actorOf(req));
            const [view] = await deliveryViews([d!], { admin: true });
            res.json(view);
        }),
    );

    router.post(
        '/:id/cancel',
        requireRole('admin'),
        handle(async (req, res) => {
            await cancelDelivery(String(req.params.id), actorOf(req));
            res.json({ status: 'cancelled' });
        }),
    );

    return router;
}
