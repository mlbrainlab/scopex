import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import Report, { REPORT_STATUSES, currentVersion, releasedVersion } from '../models/Report.js';
import Order from '../models/Order.js';
import Patient from '../models/Patient.js';
import Panel from '../models/Panel.js';
import { getSettings } from '../models/Settings.js';
import { actorOf, requireAuth, requireRole } from '../middleware/session.js';
import { validate } from '../middleware/errors.js';
import { auditReq } from '../audit.js';
import { ROLES } from '../roles.js';
import { refreshOrderStatus } from '../orders/status.ts';
import { Problem, changed, handle } from '../problem.ts';
import { loadContext as load, patientContext, requireWorkable, saveResults, writeReport as write } from '../results/save.ts';
import { publicPatient } from './patients.js';
import { ensureDeliveryCollections, queueReleased } from '../emr/deliveries.ts';
import { SIGNATURE_MEANING, checkSignature, signingRequired } from '../results/signature.ts';

const rev = z.number().int().nonnegative().optional();
const entrySchema = z.object({
    values: z
        .record(z.string().min(1).max(200), z.union([z.string().max(5000), z.number(), z.null()]))
        .refine((o) => Object.keys(o).length <= 300, 'Too many results'),
    comment: z.string().trim().max(5000).default(''),
    rev,
});
const revSchema = z.object({ rev });
// The password is checked and dropped: never stored, logged or audited.
const verifySchema = z.object({ rev, password: z.string().min(1).max(1000).optional() });
const sendBackSchema = z.object({ comment: z.string().trim().min(1).max(1000), rev });
const correctSchema = z.object({ reason: z.string().trim().min(1).max(300), rev });
const listQuery = z.object({ status: z.enum(REPORT_STATUSES).default('awaiting_review') });

const VERIFIERS = ['verifier', 'admin'];
const patientSummary = { mrn: 1, familyName: 1, givenName: 1, dob: 1, sex: 1 };

function requireStatus(report, status) {
    if (report?.status !== status) {
        throw new Problem(409, report ? report.status : 'not_started', 'These results are not in a state that allows this');
    }
}

const loadContext = (req) => load(req.params.accession, req.params.code);
const entityId = (ctx) => `${ctx.order.accession}/${ctx.code}`;

// The patient's latest released result for the same test on an earlier order.
async function previousResult(ctx) {
    const candidates = await Report.find({
        patient: ctx.order.patient,
        'panel.code': ctx.code,
        order: { $ne: ctx.order._id },
        releasedAt: { $exists: true },
    })
        .sort({ releasedAt: -1 })
        .limit(20)
        .lean();
    if (!candidates.length) return null;
    const orders = await Order.find({ _id: { $in: candidates.map((r) => r.order) } }, { createdAt: 1, status: 1 }).lean();
    const earlier = new Map(orders.filter((o) => o.createdAt < ctx.order.createdAt && o.status !== 'cancelled').map((o) => [String(o._id), o]));
    const report = candidates.find((r) => earlier.has(String(r.order)));
    const version = releasedVersion(report);
    return version ? { accession: report.accession, releasedAt: version.verifiedAt, values: version.values } : null;
}

export function reportsRouter() {
    const router = Router();

    // The review queue (or any other status): urgent first, then oldest first.
    router.get('/', requireAuth, validate(listQuery, 'query'), async (req, res) => {
        const reports = await Report.find({ status: req.valid.query.status }).limit(500).lean();
        const [orders, patients] = await Promise.all([
            Order.find({ _id: { $in: reports.map((r) => r.order) } }, { accession: 1, priority: 1, status: 1 }).lean(),
            Patient.find({ _id: { $in: [...new Set(reports.map((r) => String(r.patient)))] } }, patientSummary).lean(),
        ]);
        const orderById = new Map(orders.map((o) => [String(o._id), o]));
        const patientById = new Map(patients.map((p) => [String(p._id), p]));
        const rows = reports
            .filter((r) => orderById.get(String(r.order))?.status !== 'cancelled')
            .map((r) => {
                const v = currentVersion(r);
                const order = orderById.get(String(r.order));
                return {
                    _id: r._id,
                    accession: r.accession,
                    panel: r.panel,
                    status: r.status,
                    priority: order?.priority ?? 'routine',
                    patient: patientById.get(String(r.patient)) ?? null,
                    version: v?.n ?? 1,
                    enteredBy: v?.enteredBy ?? null,
                    submittedAt: v?.submittedAt ?? null,
                    enteredByMe: Boolean(v?.editors?.some((e) => e.id === req.user.id)),
                };
            })
            .sort((a, b) => (a.priority === b.priority ? new Date(a.submittedAt ?? 0) - new Date(b.submittedAt ?? 0) : a.priority === 'urgent' ? -1 : 1));
        await auditReq(req, { action: 'report.list', entity: 'report', details: { status: req.valid.query.status, count: rows.length } });
        res.json(rows);
    });

    // Everything a result-entry or review screen needs for one test.
    router.get(
        '/:accession/:code',
        requireAuth,
        handle(async (req, res) => {
            const ctx = await loadContext(req);
            const [panel, settings, previous] = await Promise.all([Panel.findOne({ code: ctx.code }).lean(), getSettings(), previousResult(ctx)]);
            const v = currentVersion(ctx.report);
            const twoPerson = settings.twoPersonVerification;
            await auditReq(req, { action: 'report.read', entity: 'report', entityId: entityId(ctx), details: { code: ctx.code, version: v?.n } });
            res.json({
                report: ctx.report,
                order: { _id: ctx.order._id, accession: ctx.order.accession, priority: ctx.order.priority, status: ctx.order.status, panels: ctx.order.panels, createdAt: ctx.order.createdAt },
                patient: publicPatient(ctx.patient),
                specimen: ctx.specimen,
                panel,
                patientContext: patientContext(ctx.patient, ctx.specimen),
                previous,
                twoPersonVerification: twoPerson,
                signAtVerification: signingRequired(settings),
                enteredByMe: Boolean(v?.editors?.some((e) => e.id === req.user.id)),
            });
        }),
    );

    // Save a draft (PUT) or save and submit for review (POST .../submit).
    const saveEntry = (submit) =>
        handle(async (req, res) => {
            const body = req.valid.body;
            const saved = await saveResults({
                accession: req.params.accession,
                code: req.params.code,
                values: body.values,
                comment: body.comment,
                mode: 'replace',
                rev: body.rev,
                submit,
                actor: actorOf(req),
            });
            const code = req.params.code.toUpperCase();
            await auditReq(req, {
                action: submit ? 'report.submit' : 'report.save',
                entity: 'report',
                entityId: `${req.params.accession}/${code}`,
                details: { code, version: saved.version },
            });
            res.json({ report: saved.report, missing: saved.missing, invalid: saved.invalid });
        });
    router.put('/:accession/:code', requireRole(...ROLES), validate(entrySchema), saveEntry(false));
    router.post('/:accession/:code/submit', requireRole(...ROLES), validate(entrySchema), saveEntry(true));

    router.post(
        '/:accession/:code/verify',
        requireRole(...VERIFIERS),
        validate(verifySchema),
        handle(async (req, res) => {
            const ctx = await loadContext(req);
            requireWorkable(ctx);
            requireStatus(ctx.report, 'awaiting_review');
            const settings = await getSettings();
            const i = ctx.report.versions.length - 1;
            const version = ctx.report.versions[i];
            if (settings.twoPersonVerification && version.editors.some((e) => e.id === req.user.id)) {
                throw new Problem(403, 'same_person', 'You entered these results, so someone else has to verify them.');
            }
            // Stale or refused before the password is checked, so it isn't counted.
            if (req.valid.body.rev != null && req.valid.body.rev !== ctx.report.rev) throw changed();
            const signed = signingRequired(settings);
            if (signed) await checkSignature(req, req.valid.body.password, { entity: 'report', entityId: entityId(ctx) });
            const now = new Date();
            // The release and the results for EMR interfaces are written
            // together: a release is never left unsent.
            await ensureDeliveryCollections();
            const session = await mongoose.startSession();
            try {
                await session.withTransaction(async () => {
                    await write(
                        ctx.report,
                        req.valid.body.rev,
                        {
                            $set: {
                                [`versions.${i}.verifiedBy`]: actorOf(req),
                                [`versions.${i}.verifiedAt`]: now,
                                ...(signed ? { [`versions.${i}.signature`]: { method: 'password', meaning: SIGNATURE_MEANING, at: now } } : {}),
                                status: 'released',
                                ...(ctx.report.releasedAt ? {} : { releasedAt: now }),
                            },
                        },
                        session,
                    );
                    await queueReleased(ctx.order, ctx.report, version.n, actorOf(req), session);
                });
            } finally {
                await session.endSession();
            }
            await refreshOrderStatus(ctx.order._id);
            await auditReq(req, {
                action: 'report.verify',
                entity: 'report',
                entityId: entityId(ctx),
                details: { code: ctx.code, version: version.n, twoPersonVerification: settings.twoPersonVerification, signed },
            });
            res.json({ report: await Report.findById(ctx.report._id).lean() });
        }),
    );

    router.post(
        '/:accession/:code/send-back',
        requireRole(...VERIFIERS),
        validate(sendBackSchema),
        handle(async (req, res) => {
            const ctx = await loadContext(req);
            requireStatus(ctx.report, 'awaiting_review');
            const i = ctx.report.versions.length - 1;
            await write(ctx.report, req.valid.body.rev, {
                $set: { status: 'draft' },
                $push: { [`versions.${i}.reviewNotes`]: { by: actorOf(req), at: new Date(), comment: req.valid.body.comment } },
            });
            await auditReq(req, { action: 'report.send_back', entity: 'report', entityId: entityId(ctx), details: { code: ctx.code, version: ctx.report.versions[i].n } });
            res.json({ report: await Report.findById(ctx.report._id).lean() });
        }),
    );

    // A released version stays as it is; the correction is a new version
    // that starts from its values and goes through review again.
    router.post(
        '/:accession/:code/correct',
        requireRole(...ROLES),
        validate(correctSchema),
        handle(async (req, res) => {
            const ctx = await loadContext(req);
            requireWorkable(ctx);
            requireStatus(ctx.report, 'released');
            const released = releasedVersion(ctx.report);
            const n = currentVersion(ctx.report).n + 1;
            await write(ctx.report, req.valid.body.rev, {
                $set: { status: 'draft' },
                $push: { versions: { n, values: released.values, comment: released.comment, editors: [], correctionReason: req.valid.body.reason, createdAt: new Date() } },
            });
            await refreshOrderStatus(ctx.order._id);
            await auditReq(req, { action: 'report.correct', entity: 'report', entityId: entityId(ctx), details: { code: ctx.code, version: n } });
            res.json({ report: await Report.findById(ctx.report._id).lean() });
        }),
    );

    return router;
}
