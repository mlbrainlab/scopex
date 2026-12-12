// @vitest-environment node
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startTestApp, PASSWORD } from './test-helpers.js';

// Deleting records past the retention period. All data is synthetic.
let ctx, agents, dir, M;
const YEAR = 365.25 * 24 * 3600 * 1000;
const yearsAgo = (n) => new Date(Date.now() - n * YEAR);

beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'scopex-retention-'));
    const { createLocalStorage } = await import('./storage/local.js');
    ctx = await startTestApp({ storage: createLocalStorage({ dir }) });
    agents = ctx.agents;
    M = {
        AuditLog: (await import('./models/AuditLog.js')).default,
        Attachment: (await import('./models/Attachment.js')).default,
        Delivery: (await import('./models/Delivery.ts')).default,
        FormSubmission: (await import('./models/FormSubmission.js')).default,
        Message: (await import('./models/Message.ts')).default,
        Order: (await import('./models/Order.js')).default,
        Patient: (await import('./models/Patient.js')).default,
        Report: (await import('./models/Report.js')).default,
        Specimen: (await import('./models/Specimen.js')).default,
        Unmatched: (await import('./models/UnmatchedResult.ts')).default,
        ...(await import('./models/Import.ts')),
    };
    expect((await agents.admin.post('/api/v1/panels/examples')).status).toBe(200);
}, 120_000);

afterAll(async () => {
    await ctx?.stop();
    await rm(dir, { recursive: true, force: true });
});

let seq = 0;
const CBC = {
    Hemoglobin: '13.1',
    'Red blood cells': '4.5',
    Hematocrit: '40',
    MCV: '90',
    MCH: '30',
    MCHC: '34',
};
const rurl = (acc, action) => `/api/v1/reports/${acc}/CBC/${action}`;

// An order whose results were released, then moved back in time.
async function releasedOrder(ago) {
    const made = await agents.technician.post('/api/v1/orders').send({
        patient: {
            familyName: 'Keepperson',
            givenName: `R${++seq}`,
            dob: '1970-01-01',
            sex: 'F',
        },
        panels: ['CBC'],
    });
    expect(made.status).toBe(201);
    const { order, specimens } = made.body;
    for (const s of specimens) expect((await agents.technician.post(`/api/v1/specimens/${s._id}/receive`)).status).toBe(200);
    expect((await agents.technician.post(rurl(order.accession, 'submit')).send({ values: CBC })).status).toBe(200);
    expect((await agents.verifier.post(rurl(order.accession, 'verify')).send({ password: PASSWORD })).status).toBe(200);
    if (ago) await age(order, ago);
    return order;
}

// Sets every date of an order, its results and its patient back.
async function age(order, ago) {
    const when = yearsAgo(ago);
    await M.Order.collection.updateOne({ _id: new M.Order.base.Types.ObjectId(order._id) }, { $set: { createdAt: when, updatedAt: when } });
    const report = await M.Report.findOne({ order: order._id }).lean();
    if (report) {
        const set = { updatedAt: when };
        report.versions.forEach((v, i) => {
            if (v.verifiedAt) set[`versions.${i}.verifiedAt`] = when;
        });
        await M.Report.collection.updateOne({ _id: report._id }, { $set: set });
    }
    const o = await M.Order.findById(order._id).lean();
    await M.Patient.collection.updateOne({ _id: o.patient }, { $set: { createdAt: when, updatedAt: when } });
}

const PDF = Buffer.from('%PDF-1.4\n%synthetic\n%%EOF\n');
async function attach(order) {
    const up = await agents.technician.post(`/api/v1/orders/${order.accession}/attachments`).attach('file', PDF, {
        filename: 'referral.pdf',
        contentType: 'application/pdf',
    });
    expect(up.status).toBe(201);
    return M.Attachment.findOne({ order: order._id }).lean();
}

const exists = (key) =>
    access(path.join(dir, key)).then(
        () => true,
        () => false,
    );

async function preview() {
    const total = {};
    const kept = {};
    let cursor;
    do {
        const res = await agents.admin.post('/api/v1/retention/preview').send(cursor ? { cursor } : {});
        expect(res.status).toBe(200);
        for (const [k, n] of Object.entries(res.body.counts)) total[k] = (total[k] ?? 0) + n;
        for (const [k, n] of Object.entries(res.body.kept)) kept[k] = (kept[k] ?? 0) + n;
        cursor = res.body.next;
    } while (cursor);
    return { counts: total, kept };
}

async function purge(agent = agents.admin) {
    const start = await agent.post('/api/v1/retention/runs').send({ password: PASSWORD });
    expect(start.status).toBe(201);
    let step;
    do {
        step = await agent.post(`/api/v1/retention/runs/${start.body.run}/step`);
        expect(step.status).toBe(200);
    } while (!step.body.done);
    return step.body;
}

describe('the retention setting', () => {
    test('is off by default; only admins set it, to 2 years or more, and every change is audited', async () => {
        expect((await agents.admin.get('/api/v1/settings')).body.retentionYears).toBeNull();
        expect((await agents.admin.post('/api/v1/retention/preview').send({})).body.code).toBe('no_retention');
        expect((await agents.admin.post('/api/v1/retention/runs').send({ password: PASSWORD })).body.code).toBe('no_retention');
        expect((await agents.admin.put('/api/v1/settings').send({ retentionYears: 1 })).status).toBe(400);
        expect((await agents.admin.put('/api/v1/settings').send({ retentionYears: 2.5 })).status).toBe(400);
        expect((await agents.verifier.put('/api/v1/settings').send({ retentionYears: 5 })).status).toBe(403);
        expect((await agents.admin.put('/api/v1/settings').send({ retentionYears: 3 })).status).toBe(200);
        const row = await M.AuditLog.findOne({
            action: 'settings.update',
            'details.retentionYears': { $exists: true },
        }).lean();
        expect(row.details.retentionYears).toEqual({ from: null, to: 3 });
    });

    test('the purge is for admins only, and a run needs the admin’s password', async () => {
        for (const role of ['technician', 'verifier']) {
            expect((await agents[role].get('/api/v1/retention')).status).toBe(403);
            expect((await agents[role].post('/api/v1/retention/preview').send({})).status).toBe(403);
            expect((await agents[role].post('/api/v1/retention/runs').send({ password: PASSWORD })).status).toBe(403);
        }
        expect((await agents.anonymous.post('/api/v1/retention/preview').send({})).status).toBe(401);
        expect((await agents.admin.post('/api/v1/retention/runs').send({})).body.code).toBe('signature_required');
        const wrong = await agents.admin.post('/api/v1/retention/runs').send({ password: 'not-it' });
        expect(wrong.body.code).toBe('wrong_password');
        expect(await M.AuditLog.countDocuments({ action: 'retention.purge_started' })).toBe(0);
        // A cursor sent by the page is checked, and the cutoff never comes from it.
        expect((await agents.admin.post('/api/v1/retention/preview').send({ cursor: { phase: 'nope' } })).status).toBe(400);
        expect((await agents.admin.post('/api/v1/retention/preview').send({ cursor: { phase: 'orders' }, cutoff: '2999-01-01' })).status).toBe(400);
    });
});

describe('a purge', () => {
    let old, recent, open, correcting, cancelled, cancelledWaiting, lateDoc, file, shared, oldBatch, oldBatchFile, legacyOld, legacyNew, previewed;
    beforeAll(async () => {
        await agents.admin.put('/api/v1/settings').send({ retentionYears: 3 });
        old = await releasedOrder(5);
        file = await attach(old);
        await M.Attachment.collection.updateOne({ _id: file._id }, { $set: { uploadedAt: yearsAgo(5) } });
        recent = await releasedOrder(1);

        // Old but not finished: specimens never received.
        const made = await agents.technician.post('/api/v1/orders').send({
            patient: { familyName: 'Openperson', dob: '1970-01-01', sex: 'M' },
            panels: ['CBC'],
        });
        open = made.body.order;
        await age(open, 6);

        // Old, but a correction was started and not released.
        correcting = await releasedOrder();
        expect((await agents.technician.post(rurl(correcting.accession, 'correct')).send({ reason: 'Recheck' })).status).toBe(200);
        await age(correcting, 6);
        // A correction reopens the order; marked completed anyway, its draft still keeps it.
        await M.Order.collection.updateOne({ _id: new M.Order.base.Types.ObjectId(correcting._id) }, { $set: { status: 'completed' } });

        // Cancelled long ago.
        const c = await agents.technician.post('/api/v1/orders').send({
            patient: { familyName: 'Cancelperson', dob: '1970-01-01', sex: 'F' },
            panels: ['CBC'],
        });
        cancelled = c.body.order;
        expect((await agents.technician.post(`/api/v1/orders/${cancelled.accession}/cancel`).send({ reason: 'Duplicate' })).status).toBe(200);
        await M.Order.collection.updateOne({ _id: new M.Order.base.Types.ObjectId(cancelled._id) }, { $set: { cancelledAt: yearsAgo(4), updatedAt: yearsAgo(4) } });
        await age(cancelled, 4);

        // Cancelled long ago with results still waiting for review: nothing more will be released.
        const w = await agents.technician.post('/api/v1/orders').send({ patient: { familyName: 'Waitperson', dob: '1970-01-01', sex: 'F' }, panels: ['CBC'] });
        cancelledWaiting = w.body.order;
        for (const sp of w.body.specimens) await agents.technician.post(`/api/v1/specimens/${sp._id}/receive`);
        expect((await agents.technician.post(rurl(cancelledWaiting.accession, 'submit')).send({ values: CBC })).status).toBe(200);
        expect((await agents.technician.post(`/api/v1/orders/${cancelledWaiting.accession}/cancel`).send({ reason: 'Duplicate' })).status).toBe(200);
        await age(cancelledWaiting, 4);
        await M.Order.collection.updateOne({ _id: new M.Order.base.Types.ObjectId(cancelledWaiting._id) }, { $set: { cancelledAt: yearsAgo(4) } });

        // Released long ago, but a document was added last month: kept.
        lateDoc = await releasedOrder(5);
        await attach(lateDoc);

        // Messages: one for the old order only, one shared with a recent order, one for no order (QC).
        const msg = (accessions, extra = {}) =>
            M.Message.create({
                direction: 'in',
                channel: 'instrument',
                sha256: `x${++seq}`,
                raw: 'MSH|synthetic',
                status: 'matched',
                accessions,
                ...extra,
            });
        const own = await msg([old.accession]);
        shared = await msg([old.accession, recent.accession]);
        const qc = await msg([], { status: 'qc' });
        const openQuery = await msg([]);
        await M.Unmatched.create({
            message: openQuery._id,
            instrument: new M.Order.base.Types.ObjectId(),
            code: 'no_order',
            reason: 'No order',
            status: 'open',
        });
        await M.Unmatched.create({
            message: own._id,
            instrument: new M.Order.base.Types.ObjectId(),
            code: 'no_order',
            reason: 'No order',
            status: 'resolved',
        });
        for (const m of [own, shared, qc, openQuery]) await M.Message.collection.updateOne({ _id: m._id }, { $set: { createdAt: yearsAgo(5) } });

        // An old import batch whose only order is the old one, with its kept file.
        const { createLocalStorage } = await import('./storage/local.js');
        const key = await createLocalStorage({ dir }).put(Buffer.from('synthetic source file'));
        oldBatchFile = await M.Attachment.create({
            driver: 'local',
            key,
            filename: 'old.csv',
        });
        oldBatch = await M.ImportBatch.create({
            kind: 'results',
            fileName: 'old.csv',
            attachment: oldBatchFile._id,
            status: 'done',
        });
        await M.Attachment.collection.updateOne({ _id: oldBatchFile._id }, { $set: { importBatch: oldBatch._id, uploadedAt: yearsAgo(5) } });
        await M.ImportRow.create({
            batch: oldBatch._id,
            rows: [1],
            status: 'imported',
            accession: old.accession,
            // As a bulk order import keeps it.
            patient: (await M.Order.findById(old._id).lean()).patient,
        });
        await M.ImportBatch.collection.updateOne({ _id: oldBatch._id }, { $set: { createdAt: yearsAgo(5) } });
        // A failed row naming an order that no longer exists.
        await M.ImportRow.create({ batch: oldBatch._id, rows: [2], status: 'failed', accession: '000000-9999' });

        // Legacy reports, each linking an uploaded file (both uploaded long ago).
        const store = createLocalStorage({ dir });
        legacyOld = await M.Attachment.create({ driver: 'local', key: await store.put(Buffer.from('old legacy file')), filename: 'a.pdf' });
        legacyNew = await M.Attachment.create({ driver: 'local', key: await store.put(Buffer.from('new legacy file')), filename: 'b.pdf' });
        await M.Attachment.collection.updateMany({ _id: { $in: [legacyOld._id, legacyNew._id] } }, { $set: { uploadedAt: yearsAgo(10) } });
        await M.FormSubmission.create({ templateName: 'Old form', formData: { note: 'synthetic', attachmentId: String(legacyOld._id) }, date: yearsAgo(10) });
        await M.FormSubmission.create({ templateName: 'New form', formData: { note: 'synthetic', attachmentId: String(legacyNew._id) }, date: yearsAgo(1) });
    });

    test('a preview counts what would go and what is kept, and deletes nothing', async () => {
        const before = await M.Order.countDocuments();
        const { counts, kept } = await preview();
        expect(counts).toMatchObject({ orders: 3, reports: 2, attachments: 3, importBatches: 1, importRows: 2, legacyReports: 1, patients: 3, messages: 2, unmatched: 1 });
        previewed = counts;
        expect(kept).toMatchObject({
            openOrders: 1,
            unfinishedResults: 1,
            sending: 0,
        });
        expect(await M.Order.countDocuments()).toBe(before);
        expect(await exists(file.key)).toBe(true);
    });

    test('deletes what ended before the cutoff, with its files, and nothing newer', async () => {
        const result = await purge();
        // Exactly what the preview said.
        expect(result.counts).toEqual(previewed);

        for (const o of [old, cancelled, cancelledWaiting]) expect(await M.Order.findById(o._id)).toBeNull();
        expect(await M.Report.countDocuments({ order: cancelledWaiting._id })).toBe(0);
        expect(await M.Report.countDocuments({ order: old._id })).toBe(0);
        expect(await M.Specimen.countDocuments({ order: old._id })).toBe(0);
        expect(await M.Attachment.findById(file._id)).toBeNull();
        expect(await exists(file.key)).toBe(false);
        expect(await exists(oldBatchFile.key)).toBe(false);
        expect(await M.ImportBatch.findById(oldBatch._id)).toBeNull();
        expect(await (await agents.technician.get(`/api/v1/orders/${old.accession}`)).status).toBe(404);

        // Kept: the recent order, the old open one, the one being corrected, and their patients.
        for (const o of [recent, open, correcting, lateDoc]) expect(await M.Order.findById(o._id)).not.toBeNull();
        expect(await M.Attachment.countDocuments({ order: lateDoc._id })).toBe(1);
        // A legacy report's file goes with it, and stays with a kept one.
        expect(await M.Attachment.findById(legacyOld._id)).toBeNull();
        expect(await exists(legacyOld.key)).toBe(false);
        expect(await exists(legacyNew.key)).toBe(true);
        // The import row no longer points at the deleted patient.
        expect(await M.ImportRow.countDocuments({ patient: { $exists: true } })).toBe(0);
        expect((await agents.technician.get(`/api/v1/orders/${recent.accession}/report`)).body.tests[0].released).toBe(true);
        // A message naming a kept order stays; so does one with an open unmatched result.
        expect(await M.Message.findById(shared._id)).not.toBeNull();
        expect(await M.Unmatched.countDocuments({ status: 'open' })).toBe(1);
        expect(await M.Message.countDocuments({ status: 'qc' })).toBe(0);
        expect(await M.FormSubmission.countDocuments({ templateName: 'New form' })).toBe(1);
        expect(await M.FormSubmission.countDocuments({ templateName: 'Old form' })).toBe(0);
    });

    test('audit rows stay, say only counts, and the chain still holds', async () => {
        const rows = await M.AuditLog.find({ action: /^retention\.purge/ })
            .sort({ seq: 1 })
            .lean();
        expect(rows.map((r) => r.action)).toEqual(expect.arrayContaining(['retention.purge_started', 'retention.purge_step', 'retention.purge_finished']));
        expect(rows[0].action).toBe('retention.purge_started');
        expect(rows[0].details.years).toBe(3);
        const said = JSON.stringify(rows.map((r) => r.details));
        expect(said).not.toMatch(/Keepperson|Cancelperson|referral|old\.csv/);
        expect(said).not.toContain(old.accession);
        // Rows about the deleted order are still there.
        expect(await M.AuditLog.countDocuments({ entityId: old.accession })).toBeGreaterThan(0);
        const { verifyAuditLog } = await import('./auditVerify.js');
        expect(await verifyAuditLog()).toMatchObject({ ok: true, problemCount: 0 });
    });

    test('running it again deletes nothing more, and a half-deleted order is finished', async () => {
        expect(Object.values((await purge()).counts).every((n) => n === 0)).toBe(true);
        // As if a run stopped after deleting the order's results but before the order.
        const half = await releasedOrder(5);
        await M.Report.deleteMany({ order: half._id });
        const result = await purge();
        expect(result.counts).toMatchObject({
            orders: 1,
            reports: 0,
            specimens: 1,
        });
        expect(await M.Order.findById(half._id)).toBeNull();
    });

    test('a run belongs to the admin who started it, one step at a time', async () => {
        await ctx.auth.api.createUser({
            body: {
                email: 'admin2@lab.test',
                name: 'Second admin',
                password: PASSWORD,
                role: 'admin',
            },
        });
        const start = await agents.admin.post('/api/v1/retention/runs').send({ password: PASSWORD });
        const PurgeRun = (await import('./models/PurgeRun.ts')).default;
        await PurgeRun.updateOne({ _id: start.body.run }, { $set: { busyUntil: new Date(Date.now() + 60_000) } });
        expect((await agents.admin.post(`/api/v1/retention/runs/${start.body.run}/step`)).body.code).toBe('busy');
        await PurgeRun.updateOne({ _id: start.body.run }, { $unset: { busyUntil: 1 } });
        const { signIn, enrolTwoFactor } = await import('./test-helpers.js');
        const other = await signIn(ctx.app, 'admin2@lab.test');
        await enrolTwoFactor(other);
        expect((await other.post(`/api/v1/retention/runs/${start.body.run}/step`)).status).toBe(404);
        let step;
        do step = await agents.admin.post(`/api/v1/retention/runs/${start.body.run}/step`);
        while (!step.body.done);
        expect((await agents.admin.post(`/api/v1/retention/runs/${start.body.run}/step`)).body.code).toBe('finished');
        const listed = await agents.admin.get('/api/v1/retention');
        expect(listed.body).toMatchObject({ years: 3 });
        expect(listed.body.runs[0].finishedAt).toBeTruthy();
    });
});
