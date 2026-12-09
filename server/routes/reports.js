import { Router } from 'express';
import { z } from 'zod';
import Report, { REPORT_STATUSES, currentVersion, releasedVersion } from '../models/Report.js';
import Order from '../models/Order.js';
import Patient from '../models/Patient.js';
import Panel from '../models/Panel.js';
import Specimen from '../models/Specimen.js';
import { getSettings } from '../models/Settings.js';
import { actorOf, requireAuth, requireRole } from '../middleware/session.js';
import { validate } from '../middleware/errors.js';
import { auditReq } from '../audit.js';
import { ROLES } from '../roles.js';
import { ageInDays } from '../../shared/flags.js';
import { buildValues } from '../results/entry.js';
import { refreshOrderStatus } from './orders.js';
import { publicPatient } from './patients.js';

const rev = z.number().int().nonnegative().optional();
const entrySchema = z.object({
    values: z
        .record(z.string().min(1).max(200), z.union([z.string().max(5000), z.number(), z.null()]))
        .refine((o) => Object.keys(o).length <= 300, 'Too many results'),
    comment: z.string().trim().max(5000).default(''),
    rev,
});
const revSchema = z.object({ rev });
const sendBackSchema = z.object({ comment: z.string().trim().min(1).max(1000), rev });
const correctSchema = z.object({ reason: z.string().trim().min(1).max(300), rev });
const listQuery = z.object({ status: z.enum(REPORT_STATUSES).default('awaiting_review') });

const VERIFIERS = ['verifier', 'admin'];
const patientSummary = { mrn: 1, familyName: 1, givenName: 1, dob: 1, sex: 1 };

class Problem extends Error {
    constructor(status, code, message, extra) {
        super(message);
        Object.assign(this, { status, code, extra });
    }
}
const changed = () => new Problem(409, 'changed', 'Someone else changed these results. Reload to see the latest version.');

// Express 5 passes thrown errors on; answer our own problems here.
const handle = (fn) => async (req, res, next) => {
    try {
        await fn(req, res);
    } catch (err) {
        if (err instanceof Problem) return res.status(err.status).json({ error: err.message, code: err.code, ...err.extra });
        next(err);
    }
};

async function loadContext(req) {
    const accession = req.params.accession;
    const code = req.params.code.toUpperCase();
    const order = await Order.findOne({ accession }).lean();
    const ordered = order?.panels.find((p) => p.code === code);
    if (!ordered) throw new Problem(404, 'not_found', 'Not found');
    const [report, specimen, patient] = await Promise.all([
        Report.findOne({ order: order._id, 'panel.code': code }).lean(),
        Specimen.findOne({ order: order._id, panelCodes: code }).lean(),
        Patient.findById(order.patient).lean(),
    ]);
    return { order, ordered, code, report, specimen, patient };
}

// Results need a live order and a received specimen, checked on every write.
function requireWorkable({ order, specimen }) {
    if (order.status === 'cancelled') throw new Problem(409, 'cancelled', 'The order was cancelled');
    if (!specimen || specimen.status === 'rejected') throw new Problem(409, 'specimen_rejected', 'The specimen for this test was rejected');
    if (specimen.status !== 'received') throw new Problem(409, 'specimen_not_received', 'The specimen for this test has not been received yet');
}

function requireStatus(report, status) {
    if (report?.status !== status) {
        throw new Problem(409, report ? report.status : 'not_started', 'These results are not in a state that allows this');
    }
}

// Applies an update only to the revision that was read, so two people can't
// overwrite each other, and a version can't change while it is being verified.
async function write(report, clientRev, update) {
    if (clientRev != null && clientRev !== report.rev) throw changed();
    const res = await Report.updateOne({ _id: report._id, rev: report.rev }, { ...update, $inc: { rev: 1 } });
    if (res.matchedCount === 0) throw changed();
}

const patientContext = (patient, specimen) => ({
    sex: patient?.sex,
    ageDays: ageInDays(patient?.dob, specimen?.collectedAt ?? specimen?.receivedAt ?? new Date()),
});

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
                enteredByMe: Boolean(v?.editors?.some((e) => e.id === req.user.id)),
            });
        }),
    );

    // Save a draft (PUT) or save and submit for review (POST .../submit).
    const saveEntry = (submit) =>
        handle(async (req, res) => {
            const ctx = await loadContext(req);
            requireWorkable(ctx);
            const body = req.valid.body;
            if (ctx.report && ctx.report.status !== 'draft') {
                throw new Problem(
                    409,
                    ctx.report.status,
                    ctx.report.status === 'released'
                        ? 'These results were released. Start a correction to change them.'
                        : 'These results are waiting for review. They can be changed once they are sent back.',
                );
            }
            const panel = await Panel.findOne({ code: ctx.code }).lean();
            if (!panel) throw new Problem(409, 'unknown_panel', 'This test is no longer in the catalogue');

            const built = buildValues(panel, body.values, patientContext(ctx.patient, ctx.specimen));
            if (built.unknown.length) throw new Problem(400, 'unknown', 'Some results are not part of this test', { fields: built.unknown });
            if (submit && built.missing.length) throw new Problem(400, 'missing', 'Some required results are missing', { fields: built.missing });
            if (submit && built.invalid.length) throw new Problem(400, 'invalid', 'Some results are not valid', { fields: built.invalid });

            const me = actorOf(req);
            const status = submit ? 'awaiting_review' : 'draft';
            const submitted = submit ? { enteredBy: me, submittedAt: new Date() } : {};
            let n = 1;
            if (!ctx.report) {
                if (body.rev != null && body.rev !== 0) throw changed();
                try {
                    await Report.create({
                        order: ctx.order._id,
                        accession: ctx.order.accession,
                        patient: ctx.order.patient,
                        panel: ctx.ordered,
                        status,
                        versions: [{ n, values: built.values, comment: body.comment, editors: [me], ...submitted }],
                        rev: 1,
                    });
                } catch (err) {
                    if (err.code === 11000) throw changed();
                    throw err;
                }
            } else {
                const i = ctx.report.versions.length - 1;
                const version = ctx.report.versions[i];
                n = version.n;
                const editors = version.editors.some((e) => e.id === me.id) ? version.editors : [...version.editors, me];
                await write(ctx.report, body.rev, {
                    $set: { [`versions.${i}`]: { ...version, values: built.values, comment: body.comment, editors, ...submitted }, status },
                });
            }
            await refreshOrderStatus(ctx.order._id);
            await auditReq(req, { action: submit ? 'report.submit' : 'report.save', entity: 'report', entityId: entityId(ctx), details: { code: ctx.code, version: n } });
            res.json({
                report: await Report.findOne({ order: ctx.order._id, 'panel.code': ctx.code }).lean(),
                // Problems a draft may keep but a submission may not.
                missing: built.missing,
                invalid: built.invalid,
            });
        });
    router.put('/:accession/:code', requireRole(...ROLES), validate(entrySchema), saveEntry(false));
    router.post('/:accession/:code/submit', requireRole(...ROLES), validate(entrySchema), saveEntry(true));

    router.post(
        '/:accession/:code/verify',
        requireRole(...VERIFIERS),
        validate(revSchema),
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
            const now = new Date();
            await write(ctx.report, req.valid.body.rev, {
                $set: {
                    [`versions.${i}.verifiedBy`]: actorOf(req),
                    [`versions.${i}.verifiedAt`]: now,
                    status: 'released',
                    ...(ctx.report.releasedAt ? {} : { releasedAt: now }),
                },
            });
            await refreshOrderStatus(ctx.order._id);
            await auditReq(req, {
                action: 'report.verify',
                entity: 'report',
                entityId: entityId(ctx),
                details: { code: ctx.code, version: version.n, twoPersonVerification: settings.twoPersonVerification },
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
