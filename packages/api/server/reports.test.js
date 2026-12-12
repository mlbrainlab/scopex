// @vitest-environment node
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { enrolTwoFactor, signIn, startTestApp, PASSWORD } from './test-helpers.js';

// Results, review, release and corrections. All data is synthetic.
let ctx, agents, AuditLog, Order, Report;

beforeAll(async () => {
    ctx = await startTestApp();
    agents = ctx.agents;
    ({ default: AuditLog } = await import('./models/AuditLog.js'));
    ({ default: Order } = await import('./models/Order.js'));
    ({ default: Report } = await import('./models/Report.js'));
    expect((await agents.admin.post('/api/v1/panels/examples')).status).toBe(200);
}, 120_000);

afterAll(async () => {
    await ctx?.stop();
});

let seq = 0;
const adultWoman = () => ({ familyName: 'Resultperson', givenName: 'Sam', dob: '1980-04-02', sex: 'F', mrn: `R-${++seq}` });

// An order whose specimens are all received (unless told otherwise).
async function receivedOrder({ panels = ['CBC'], patientId, receive = true } = {}) {
    const body = patientId ? { patientId, panels } : { patient: adultWoman(), panels };
    const res = await agents.technician.post('/api/v1/orders').send(body);
    expect(res.status).toBe(201);
    if (receive) {
        for (const s of res.body.specimens) expect((await agents.technician.post(`/api/v1/specimens/${s._id}/receive`)).status).toBe(200);
    }
    return res.body;
}

const CBC_OK = { Hemoglobin: '13.1', 'Red blood cells': '4.5', Hematocrit: '40', MCV: '90', MCH: '30', MCHC: '34' };
const url = (order, code = 'CBC', action = '') => `/api/v1/reports/${order.order.accession}/${code}${action ? `/${action}` : ''}`;
const save = (agent, order, values, extra = {}) => agent.put(url(order)).send({ values, ...extra });
const submit = (agent, order, values, extra = {}) => agent.post(url(order, 'CBC', 'submit')).send({ values, ...extra });
const orderStatus = async (order) => (await Order.findById(order.order._id).lean()).status;

describe('electronic signature', () => {
    async function waiting() {
        const order = await receivedOrder();
        expect((await submit(agents.technician, order, CBC_OK)).status).toBe(200);
        return order;
    }

    test('releasing needs the verifier’s password; the signature is recorded, the password never', async () => {
        const order = await waiting();
        const unsigned = await agents.verifier.post(url(order, 'CBC', 'verify')).send({});
        expect(unsigned.status).toBe(400);
        expect(unsigned.body.code).toBe('signature_required');
        const wrong = await agents.verifier.post(url(order, 'CBC', 'verify')).send({ password: 'not-the-password' });
        expect(wrong.status).toBe(403);
        expect(wrong.body).toMatchObject({ code: 'wrong_password', attemptsLeft: 4 });
        expect((await Report.findOne({ order: order.order._id }).lean()).status).toBe('awaiting_review');

        const review = await agents.verifier.get(url(order));
        expect(review.body.signAtVerification).toBe(true);
        const signed = await agents.verifier.post(url(order, 'CBC', 'verify')).send({ password: PASSWORD });
        expect(signed.status).toBe(200);
        const version = signed.body.report.versions[0];
        expect(version.signature).toMatchObject({ method: 'password', meaning: 'reviewed_and_approved_for_release' });
        expect(new Date(version.signature.at).getTime()).toBe(new Date(version.verifiedAt).getTime());
        const printed = await agents.technician.get(`/api/v1/orders/${order.order.accession}/report`);
        expect(printed.body.tests[0].version.signature).toMatchObject({ method: 'password' });

        const rows = await AuditLog.find({ entityId: `${order.order.accession}/CBC`, action: { $in: ['report.verify', 'signature.failed'] } }).lean();
        expect(rows.find((r) => r.action === 'report.verify').details.signed).toBe(true);
        expect(rows.find((r) => r.action === 'signature.failed').details).toEqual({ attemptsLeft: 4 });
        const said = JSON.stringify(rows.map((r) => [r.details, r.actor]));
        expect(said).not.toContain(PASSWORD);
        expect(said).not.toContain('not-the-password');
        // A right password clears the count.
        const again = await waiting();
        expect((await agents.verifier.post(url(again, 'CBC', 'verify')).send({ password: 'wrong-again' })).body.attemptsLeft).toBe(4);
    });

    test('checks that refuse anyway come before the password, so they cost no attempt', async () => {
        const order = await waiting();
        expect((await agents.technician.post(url(order, 'CBC', 'verify')).send({ password: 'x' })).status).toBe(403);
        expect((await agents.verifier.post(url(order, 'CBC', 'verify')).send({ rev: 999, password: 'x' })).status).toBe(409);
        expect(await AuditLog.countDocuments({ action: 'signature.failed', entityId: `${order.order.accession}/CBC` })).toBe(0);
    });

    test('too many wrong passwords end the person’s sessions', async () => {
        await ctx.auth.api.createUser({ body: { email: 'signer@lab.test', name: 'Test signer', password: PASSWORD, role: 'verifier' } });
        const signer = await signIn(ctx.app, 'signer@lab.test');
        const { secret } = await enrolTwoFactor(signer);
        const order = await waiting();
        for (let left = 4; left >= 1; left--) {
            const res = await signer.post(url(order, 'CBC', 'verify')).send({ password: `guess-${left}` });
            expect(res.body).toMatchObject({ code: 'wrong_password', attemptsLeft: left });
        }
        const last = await signer.post(url(order, 'CBC', 'verify')).send({ password: 'guess-0' });
        expect(last.status).toBe(401);
        expect(last.body.code).toBe('signed_out');
        expect((await signer.get('/api/v1/reports')).status).toBe(401);
        expect(await AuditLog.countDocuments({ action: 'auth.signed_out_after_failed_signatures' })).toBe(1);

        // Signed in again, still locked until the window passes: even the right password is refused.
        const back = await signIn(ctx.app, 'signer@lab.test', { secret });
        expect((await back.post(url(order, 'CBC', 'verify')).send({ password: PASSWORD })).body.code).toBe('signed_out');
        const SignatureAttempt = (await import('./models/SignatureAttempt.ts')).default;
        await SignatureAttempt.updateMany({}, { $set: { at: new Date(Date.now() - 16 * 60 * 1000) } });
        const fresh = await signIn(ctx.app, 'signer@lab.test', { secret });
        expect((await fresh.post(url(order, 'CBC', 'verify')).send({ password: PASSWORD })).status).toBe(200);
    });

    test('guesses sent at once are counted too: no more than five reach the password check', async () => {
        await ctx.auth.api.createUser({ body: { email: 'racer@lab.test', name: 'Test racer', password: PASSWORD, role: 'verifier' } });
        const racer = await signIn(ctx.app, 'racer@lab.test');
        await enrolTwoFactor(racer);
        const order = await waiting();
        const before = await AuditLog.countDocuments({ action: 'signature.failed' });
        const answers = await Promise.all(Array.from({ length: 20 }, (_, n) => racer.post(url(order, 'CBC', 'verify')).send({ password: `parallel-${n}` })));
        // Wrong, or signed out (by the limit, or because the sessions already ended).
        expect(answers.every((a) => a.body.code === 'wrong_password' || a.status === 401)).toBe(true);
        expect(answers.filter((a) => a.body.code === 'wrong_password').length).toBeLessThanOrEqual(4);
        expect((await racer.get('/api/v1/reports')).status).toBe(401);
        // Each password actually checked leaves one audit row: at most five.
        expect((await AuditLog.countDocuments({ action: 'signature.failed' })) - before).toBeLessThanOrEqual(5);
        expect((await Report.findOne({ order: order.order._id }).lean()).status).toBe('awaiting_review');
    });

    test('a lab can turn signing off; the change is audited and releases say they were not signed', async () => {
        const settings = await agents.admin.get('/api/v1/settings');
        expect(settings.body.signAtVerification).toBe(true);
        expect((await agents.admin.put('/api/v1/settings').send({ signAtVerification: false })).status).toBe(200);
        try {
            const order = await waiting();
            expect((await agents.verifier.get(url(order))).body.signAtVerification).toBe(false);
            const res = await agents.verifier.post(url(order, 'CBC', 'verify')).send({});
            expect(res.status).toBe(200);
            expect(res.body.report.versions[0].signature).toBeUndefined();
            const row = await AuditLog.findOne({ action: 'report.verify', entityId: `${order.order.accession}/CBC` }).lean();
            expect(row.details.signed).toBe(false);
        } finally {
            await agents.admin.put('/api/v1/settings').send({ signAtVerification: true });
        }
        const changes = await AuditLog.find({ action: 'settings.update', 'details.signAtVerification': { $exists: true } }).sort({ seq: 1 }).lean();
        expect(changes.map((r) => r.details.signAtVerification)).toEqual([false, true]);
        expect((await agents.verifier.put('/api/v1/settings').send({ signAtVerification: false })).status).toBe(403);
    });

    test('settings saved before the switch existed count as signing on', async () => {
        const Settings = (await import('./models/Settings.js')).default;
        await Settings.updateOne({ _id: 'lab' }, { $unset: { signAtVerification: 1 } });
        expect((await agents.admin.get('/api/v1/settings')).body.signAtVerification).toBe(true);
        const order = await waiting();
        expect((await agents.verifier.post(url(order, 'CBC', 'verify')).send({})).body.code).toBe('signature_required');
    });
});

describe('access control', () => {
    let order;
    beforeAll(async () => {
        order = await receivedOrder();
        expect((await submit(agents.technician, order, CBC_OK)).status).toBe(200);
    });

    test('everyone signed in can read results and the queue', async () => {
        for (const role of ['technician', 'verifier', 'admin']) {
            expect((await agents[role].get(url(order))).status).toBe(200);
            expect((await agents[role].get('/api/v1/reports')).status).toBe(200);
            expect((await agents[role].get('/api/v1/stats')).status).toBe(200);
        }
        for (const path of [url(order), '/api/v1/reports', '/api/v1/stats', `/api/v1/orders/${order.order.accession}/report`]) {
            expect((await agents.anonymous.get(path)).status).toBe(401);
        }
    });

    test('only verifiers and admins can verify or send back', async () => {
        expect((await agents.technician.post(url(order, 'CBC', 'verify')).send({ password: PASSWORD })).status).toBe(403);
        expect((await agents.technician.post(url(order, 'CBC', 'send-back')).send({ comment: 'x' })).status).toBe(403);
        expect((await agents.anonymous.put(url(order)).send({ values: {} })).status).toBe(401);
    });

    test('a test that is not on the order is not found', async () => {
        expect((await agents.technician.get(url(order, 'STOOL'))).status).toBe(404);
        expect((await agents.technician.get('/api/v1/reports/000000-0000/CBC')).status).toBe(404);
    });
});

describe('result entry', () => {
    test('needs a received specimen', async () => {
        const order = await receivedOrder({ receive: false });
        const res = await save(agents.technician, order, CBC_OK);
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('specimen_not_received');
    });

    test('a draft keeps gaps; a submission needs every required result as a valid value', async () => {
        const order = await receivedOrder();
        const draft = await save(agents.technician, order, { Hemoglobin: '11,2', MCV: 'clotted' });
        expect(draft.status).toBe(200);
        expect(draft.body.missing).toContain('Hematocrit');
        expect(draft.body.invalid).toEqual(['MCV']);
        const hb = draft.body.report.versions[0].values.find((v) => v.key === 'Hemoglobin');
        expect(hb).toMatchObject({ value: '11,2', num: 11.2, unit: 'g/dL', flag: 'L', refRange: { low: 12, high: 15.5 } });

        const missing = await submit(agents.technician, order, { Hemoglobin: '11.2' });
        expect(missing.status).toBe(400);
        expect(missing.body.code).toBe('missing');
        expect(missing.body.fields).toContain('MCHC');

        const invalid = await submit(agents.technician, order, { ...CBC_OK, MCV: 'clotted' });
        expect(invalid.status).toBe(400);
        expect(invalid.body.code).toBe('invalid');

        const unknown = await save(agents.technician, order, { Glucose: '5' });
        expect(unknown.status).toBe(400);
        expect(unknown.body.fields).toEqual(['Glucose']);
    });

    test('flags use the patient’s sex and age and the critical limits', async () => {
        const order = await receivedOrder();
        const res = await save(agents.technician, order, { Hemoglobin: '6.5', Hematocrit: '46', Platelets: '1200', MCV: '90' });
        const flags = Object.fromEntries(res.body.report.versions[0].values.map((v) => [v.key, v.flag]));
        expect(flags).toMatchObject({ Hemoglobin: 'LL', Hematocrit: 'H', Platelets: 'HH', MCV: 'N' });
    });

    test('choices outside the normal ones are flagged abnormal', async () => {
        const order = await receivedOrder({ panels: ['STOOL'] });
        const values = { Color: 'Brown', Consistency: 'Watery', Blood: 'Absent', Mucus: 'Absent', PH: '7' };
        const res = await agents.technician.post(url(order, 'STOOL', 'submit')).send({ values });
        expect(res.status).toBe(200);
        const flags = Object.fromEntries(res.body.report.versions[0].values.map((v) => [v.key, v.flag]));
        expect(flags.Consistency).toBe('A');
        expect(flags.Blood).toBe('N');
        expect(flags.Color).toBeUndefined();
    });

    test('a stale revision is refused, so two people can’t overwrite each other', async () => {
        const order = await receivedOrder();
        const first = await save(agents.technician, order, { Hemoglobin: '13' });
        const rev = first.body.report.rev;
        expect((await save(agents.verifier, order, { Hemoglobin: '14' }, { rev })).status).toBe(200);
        const stale = await save(agents.technician, order, { Hemoglobin: '15' }, { rev });
        expect(stale.status).toBe(409);
        expect(stale.body.code).toBe('changed');
    });
});

describe('review and release', () => {
    test('submit → verify by someone else → released, and the order completes', async () => {
        const order = await receivedOrder();
        const submitted = await submit(agents.technician, order, CBC_OK);
        expect(submitted.body.report.status).toBe('awaiting_review');
        expect(submitted.body.report.versions[0].enteredBy.name).toBe('Test technician');

        // Submitted results can't be changed until they are sent back.
        expect((await save(agents.technician, order, CBC_OK)).body.code).toBe('awaiting_review');

        const queue = await agents.verifier.get('/api/v1/reports');
        const row = queue.body.find((r) => r.accession === order.order.accession);
        expect(row).toMatchObject({ status: 'awaiting_review', enteredByMe: false, version: 1 });
        expect(row.patient.familyName).toBe('Resultperson');

        const verified = await agents.verifier.post(url(order, 'CBC', 'verify')).send({ rev: submitted.body.report.rev, password: PASSWORD });
        expect(verified.status).toBe(200);
        expect(verified.body.report.status).toBe('released');
        expect(verified.body.report.versions[0].verifiedBy.name).toBe('Test verifier');
        expect(verified.body.report.releasedAt).toBeTruthy();
        expect(await orderStatus(order)).toBe('completed');

        // Nothing more can be done to it but a correction.
        expect((await save(agents.technician, order, CBC_OK)).body.code).toBe('released');
        expect((await agents.verifier.post(url(order, 'CBC', 'verify')).send({ password: PASSWORD })).status).toBe(409);
        const cancel = await agents.technician.post(`/api/v1/orders/${order.order.accession}/cancel`).send({ reason: 'test' });
        expect(cancel.status).toBe(409);
    });

    test('whoever entered the results can’t verify them, unless the lab turned two-person verification off', async () => {
        const order = await receivedOrder();
        await save(agents.verifier, order, { Hemoglobin: '13' });
        await submit(agents.technician, order, CBC_OK);

        // The verifier saved the draft, so they count as an editor too.
        const own = await agents.verifier.post(url(order, 'CBC', 'verify')).send({ password: PASSWORD });
        expect(own.status).toBe(403);
        expect(own.body.code).toBe('same_person');
        const queue = await agents.verifier.get('/api/v1/reports');
        expect(queue.body.find((r) => r.accession === order.order.accession).enteredByMe).toBe(true);

        expect((await agents.admin.put('/api/v1/settings').send({ twoPersonVerification: false })).status).toBe(200);
        try {
            expect((await agents.verifier.post(url(order, 'CBC', 'verify')).send({ password: PASSWORD })).status).toBe(200);
        } finally {
            await agents.admin.put('/api/v1/settings').send({ twoPersonVerification: true });
        }
        const row = await AuditLog.findOne({ action: 'report.verify', entityId: `${order.order.accession}/CBC` }).lean();
        expect(row.details.twoPersonVerification).toBe(false);
    });

    test('send back returns the results to draft with the reviewer’s note', async () => {
        const order = await receivedOrder();
        await submit(agents.technician, order, CBC_OK);
        expect((await agents.verifier.post(url(order, 'CBC', 'send-back')).send({})).status).toBe(400);
        const back = await agents.verifier.post(url(order, 'CBC', 'send-back')).send({ comment: 'Check the MCV' });
        expect(back.status).toBe(200);
        expect(back.body.report.status).toBe('draft');
        expect(back.body.report.versions[0].reviewNotes[0]).toMatchObject({ comment: 'Check the MCV', by: { name: 'Test verifier' } });
        expect((await submit(agents.technician, order, { ...CBC_OK, MCV: '91' })).status).toBe(200);
        // Sending back doesn't make the reviewer an editor.
        expect((await agents.verifier.post(url(order, 'CBC', 'verify')).send({ password: PASSWORD })).status).toBe(200);
    });

    test('verify re-checks the order and specimen', async () => {
        const order = await receivedOrder();
        await submit(agents.technician, order, CBC_OK);
        await agents.technician.post(`/api/v1/specimens/${order.specimens[0]._id}/reject`).send({ reason: 'Clotted' });
        const res = await agents.verifier.post(url(order, 'CBC', 'verify')).send({ password: PASSWORD });
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('specimen_rejected');
    });

    test('an order completes when every test is released or its specimen rejected', async () => {
        const order = await receivedOrder({ panels: ['CBC', 'STOOL'] });
        const stool = order.specimens.find((s) => s.panelCodes.includes('STOOL'));
        await agents.technician.post(`/api/v1/specimens/${stool._id}/reject`).send({ reason: 'Leaking container' });
        await submit(agents.technician, order, CBC_OK);
        expect(await orderStatus(order)).toBe('in_progress');
        await agents.verifier.post(url(order, 'CBC', 'verify')).send({ password: PASSWORD });
        expect(await orderStatus(order)).toBe('completed');
    });
});

describe('corrections', () => {
    test('a correction is a new version; the released one never changes and stays on the report until the correction is released', async () => {
        const order = await receivedOrder();
        await submit(agents.technician, order, CBC_OK);
        await agents.verifier.post(url(order, 'CBC', 'verify')).send({ password: PASSWORD });
        const before = await Report.findOne({ accession: order.order.accession }).lean();

        expect((await agents.technician.post(url(order, 'CBC', 'correct')).send({})).status).toBe(400);
        const corr = await agents.technician.post(url(order, 'CBC', 'correct')).send({ reason: 'Wrong sample loaded' });
        expect(corr.status).toBe(200);
        expect(corr.body.report.status).toBe('draft');
        expect(corr.body.report.versions).toHaveLength(2);
        expect(corr.body.report.versions[1]).toMatchObject({ n: 2, correctionReason: 'Wrong sample loaded' });
        expect(corr.body.report.versions[1].values).toEqual(before.versions[0].values);
        expect(await orderStatus(order)).toBe('in_progress');

        await submit(agents.technician, order, { ...CBC_OK, Hemoglobin: '9.8' });
        const after = await Report.findOne({ accession: order.order.accession }).lean();
        expect(after.versions[0]).toEqual(before.versions[0]);

        // While the correction is under review, the report shows version 1.
        let printed = await agents.verifier.get(`/api/v1/orders/${order.order.accession}/report`);
        expect(printed.body.tests[0]).toMatchObject({ released: true, corrected: false, version: { n: 1 } });

        await agents.verifier.post(url(order, 'CBC', 'verify')).send({ password: PASSWORD });
        printed = await agents.verifier.get(`/api/v1/orders/${order.order.accession}/report`);
        const test = printed.body.tests[0];
        expect(test).toMatchObject({ released: true, corrected: true, version: { n: 2, correctionReason: 'Wrong sample loaded' } });
        expect(new Date(test.originalReleasedAt).getTime()).toBe(new Date(before.versions[0].verifiedAt).getTime());
        expect(test.version.values.find((v) => v.key === 'Hemoglobin')).toMatchObject({ value: '9.8', flag: 'L' });
        expect(await orderStatus(order)).toBe('completed');
        // The first release time stays the turnaround reference.
        expect((await Report.findById(after._id).lean()).releasedAt).toEqual(before.releasedAt);
    });

    test('a result the catalogue switched off since doesn’t block a correction', async () => {
        const order = await receivedOrder({ panels: ['BIOCHEM'] });
        const values = { 'Alpha Glucosidase': '25', Fructose: '13', Zinc: '80' };
        expect((await agents.technician.post(url(order, 'BIOCHEM', 'submit')).send({ values })).status).toBe(200);
        expect((await agents.verifier.post(url(order, 'BIOCHEM', 'verify')).send({ password: PASSWORD })).status).toBe(200);

        const panel = (await agents.admin.get('/api/v1/panels')).body.find((p) => p.code === 'BIOCHEM');
        const analytes = panel.analytes.map((a) => (a.key === 'Zinc' ? { ...a, active: false } : a));
        const off = await agents.admin.patch('/api/v1/panels/BIOCHEM').send({ name: panel.name, color: panel.color, containerType: panel.containerType, active: true, analytes });
        expect(off.status).toBe(200);
        try {
            expect((await agents.technician.post(url(order, 'BIOCHEM', 'correct')).send({ reason: 'Recalculated' })).status).toBe(200);
            // An older client may still send the switched-off result: it is left out, not refused.
            const res = await agents.technician.post(url(order, 'BIOCHEM', 'submit')).send({ values: { ...values, Fructose: '14' } });
            expect(res.status).toBe(200);
            expect(res.body.report.versions[1].values.map((v) => v.key)).toEqual(['Alpha Glucosidase', 'Fructose']);
            expect(res.body.report.versions[0].values.map((v) => v.key)).toContain('Zinc');
            // A key that was never in the catalogue is still refused.
            await agents.verifier.post(url(order, 'BIOCHEM', 'send-back')).send({ comment: 'x' });
            expect((await agents.technician.put(url(order, 'BIOCHEM')).send({ values: { Copper: '1' } })).status).toBe(400);
        } finally {
            await agents.admin.patch('/api/v1/panels/BIOCHEM').send({ name: panel.name, color: panel.color, containerType: panel.containerType, active: true, analytes: panel.analytes });
        }
    });

    test('a specimen whose results were released can’t be rejected any more', async () => {
        const order = await receivedOrder();
        await submit(agents.technician, order, CBC_OK);
        await agents.verifier.post(url(order, 'CBC', 'verify')).send({ password: PASSWORD });
        const res = await agents.technician.post(`/api/v1/specimens/${order.specimens[0]._id}/reject`).send({ reason: 'Late' });
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('has_results');
    });

    test('only released results can be corrected', async () => {
        const order = await receivedOrder();
        await save(agents.technician, order, CBC_OK);
        const res = await agents.technician.post(url(order, 'CBC', 'correct')).send({ reason: 'x' });
        expect(res.status).toBe(409);
    });
});

describe('patient report and history', () => {
    test('the report holds released results only, with the lab header', async () => {
        await agents.admin.put('/api/v1/settings').send({ labName: 'Example Test Lab', reportFooter: 'Synthetic footer' });
        const order = await receivedOrder({ panels: ['CBC', 'STOOL'] });
        await submit(agents.technician, order, CBC_OK);
        const res = await agents.verifier.get(`/api/v1/orders/${order.order.accession}/report`);
        expect(res.status).toBe(200);
        expect(res.body.lab).toMatchObject({ labName: 'Example Test Lab', reportFooter: 'Synthetic footer' });
        expect(res.body.tests.map((t) => [t.panel.code, t.released])).toEqual([
            ['CBC', false],
            ['STOOL', false],
        ]);
        expect(res.body.tests[0].version).toBeFalsy();
        expect((await agents.verifier.post(`/api/v1/orders/${order.order.accession}/report/printed`)).status).toBe(204);
        const actions = (await AuditLog.find({ entityId: order.order.accession }).lean()).map((r) => r.action);
        expect(actions).toEqual(expect.arrayContaining(['report.open', 'report.print']));
    });

    test('the review screen shows the patient’s previous result for the same test', async () => {
        const first = await receivedOrder();
        await submit(agents.technician, first, { ...CBC_OK, Hemoglobin: '12.4' });
        await agents.verifier.post(url(first, 'CBC', 'verify')).send({ password: PASSWORD });

        const second = await receivedOrder({ patientId: first.patient._id });
        await submit(agents.technician, second, CBC_OK);
        const detail = await agents.verifier.get(url(second));
        expect(detail.body.previous.accession).toBe(first.order.accession);
        expect(detail.body.previous.values.find((v) => v.key === 'Hemoglobin').value).toBe('12.4');
        expect(detail.body.patientContext).toMatchObject({ sex: 'F' });
        expect(detail.body.panel.code).toBe('CBC');

        // ...and not the other way round.
        expect((await agents.verifier.get(url(first))).body.previous).toBeNull();
    });
});

describe('dashboard numbers', () => {
    test('count orders by lab day and test, results awaiting review and turnaround', async () => {
        const res = await agents.technician.get('/api/v1/stats');
        expect(res.status).toBe(200);
        expect(res.body.orders).toBeGreaterThan(5);
        expect(res.body.awaitingReview).toBe(await Report.countDocuments({ status: 'awaiting_review' }));
        expect(res.body.released).toBeGreaterThan(0);
        expect(res.body.turnaround.count).toBeGreaterThan(0);
        expect(res.body.turnaround.medianMinutes).toBeGreaterThanOrEqual(0);
        const cbc = res.body.ordersByDay.filter((g) => g.code === 'CBC');
        expect(cbc.reduce((n, g) => n + g.count, 0)).toBeGreaterThan(5);
        expect(cbc[0].day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect((await agents.technician.get('/api/v1/stats?from=2001-01-01&to=2001-01-31')).body.orders).toBe(0);
    });
});

test('audit rows name the test and version, never the values, comments or reasons', async () => {
    const rows = await AuditLog.find({ action: /^report\./ }).lean();
    const actions = new Set(rows.map((r) => r.action));
    for (const a of ['report.save', 'report.submit', 'report.verify', 'report.send_back', 'report.correct', 'report.read', 'report.list']) {
        expect(actions.has(a), a).toBe(true);
    }
    // Only what the rows say, not their timestamps (which can contain "13.1").
    const text = JSON.stringify(rows.map(({ action, entity, entityId, details, actor }) => ({ action, entity, entityId, details, actor })));
    for (const secret of ['13.1', '9.8', 'Check the MCV', 'Wrong sample loaded', 'Resultperson', 'Watery']) {
        expect(text).not.toContain(secret);
    }
});
