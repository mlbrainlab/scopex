// @vitest-environment node
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { startTestApp, PASSWORD } from './test-helpers.js';

// Result and bulk order imports. All data is synthetic.
let ctx, agents, AuditLog, Order, Report, Patient;

const MICRO = 'µmol/L'; // U+00B5 MICRO SIGN
const GREEK_MU = 'μmol/L'; // U+03BC GREEK SMALL LETTER MU

beforeAll(async () => {
    ctx = await startTestApp();
    agents = ctx.agents;
    ({ default: AuditLog } = await import('./models/AuditLog.js'));
    ({ default: Order } = await import('./models/Order.js'));
    ({ default: Report } = await import('./models/Report.js'));
    ({ default: Patient } = await import('./models/Patient.js'));
    expect((await agents.admin.post('/api/v1/panels/examples')).status).toBe(200);

    // CBC: Hemoglobin is also "HGB".
    const cbc = (await agents.admin.get('/api/v1/panels')).body.find((p) => p.code === 'CBC');
    const { _id, code, createdAt, updatedAt, example, ...fields } = cbc;
    fields.analytes = fields.analytes.map(({ _id: _a, ...a }) => (a.key === 'Hemoglobin' ? { ...a, codes: ['HGB'] } : a));
    expect((await agents.admin.patch('/api/v1/panels/CBC').send(fields)).status).toBe(200);

    const numeric = (key, unit, extra) => ({ key, label: key, type: 'numeric', unit, refRanges: [{ sex: 'any', low: extra.low, high: extra.high }], codes: extra.codes ?? [], loinc: extra.loinc });
    const chem = {
        code: 'CHEM',
        name: 'Chemistry',
        containerType: 'Serum tube (gold)',
        codes: ['CHEMISTRY'],
        analytes: [numeric('Creatinine', MICRO, { low: 45, high: 90, codes: ['CREA', 'SHARED'] }), numeric('Glucose', 'mmol/L', { low: 3.9, high: 5.5, codes: ['GLU'], loinc: '2345-7' })],
    };
    const lipid = { code: 'LIPID', name: 'Lipids', containerType: 'Serum tube (gold)', analytes: [numeric('Triglycerides', 'mmol/L', { low: 0, high: 1.7, codes: ['TG', 'SHARED'] })] };
    for (const p of [chem, lipid]) expect((await agents.admin.post('/api/v1/panels').send(p)).status).toBe(201);
}, 120_000);

afterAll(async () => {
    await ctx?.stop();
});

let seq = 0;
const person = (extra = {}) => ({ familyName: 'Importperson', givenName: `Ana${++seq}`, dob: '1980-04-02', sex: 'F', mrn: `IMP-${seq}`, ...extra });

async function receivedOrder({ panels = ['CBC'], patient = person(), receive = true } = {}) {
    const res = await agents.technician.post('/api/v1/orders').send({ patient, panels });
    expect(res.status).toBe(201);
    if (receive) {
        for (const s of res.body.specimens) expect((await agents.technician.post(`/api/v1/specimens/${s._id}/receive`)).status).toBe(200);
    }
    return { ...res.body, patientFields: patient };
}

// Start, preview, import (sending back the previewed revisions) and finish.
async function runImport(agent, kind, items, { options = {}, commit = true, fileSha256 } = {}) {
    const start = await agent.post('/api/v1/imports').send({ kind, fileName: 'synthetic.csv', rowCount: items.length, options, ...(fileSha256 ? { fileSha256 } : {}) });
    expect(start.status).toBe(201);
    const id = start.body.batch._id;
    const preview = await agent.post(`/api/v1/imports/${id}/preview`).send({ items });
    expect(preview.status).toBe(200);
    if (!commit) return { id, start: start.body, preview: preview.body.items };
    const withRevs = items.map((item, i) => ({ ...item, ...(preview.body.items[i].revs ? { revs: preview.body.items[i].revs } : {}) }));
    const done = await agent.post(`/api/v1/imports/${id}/commit`).send({ items: withRevs });
    expect(done.status).toBe(200);
    const finish = await agent.post(`/api/v1/imports/${id}/finish`);
    expect(finish.status).toBe(200);
    return { id, start: start.body, preview: preview.body.items, items: done.body.items, batch: finish.body };
}

const resultRow = (order, results, extra = {}) => ({ rows: [2], accession: order.order.accession, results: results.map(([code, value, unit = ''], i) => ({ row: 2 + i, code, value, unit })), ...extra });
const current = async (order, code = 'CBC') => {
    const report = await Report.findOne({ order: order.order._id, 'panel.code': code }).lean();
    return report && { ...report, version: report.versions.at(-1), byKey: Object.fromEntries(report.versions.at(-1).values.map((v) => [v.key, v])) };
};

describe('results import', () => {
    test('merges into a hand-entered draft without touching the other values', async () => {
        const order = await receivedOrder();
        const url = `/api/v1/reports/${order.order.accession}/CBC`;
        expect((await agents.technician.put(url).send({ values: { Hemoglobin: '13.1', MCV: '90' }, comment: 'typed' })).status).toBe(200);

        const { items, preview } = await runImport(agents.technician, 'results', [resultRow(order, [['MCH', '30'], ['MCHC', '34']])]);
        expect(preview[0].status).toBe('ready');
        expect(items[0]).toMatchObject({ status: 'imported', accession: order.order.accession, panels: ['CBC'] });
        const r = await current(order);
        expect(r.byKey).toMatchObject({ Hemoglobin: { value: '13.1' }, MCV: { value: '90' }, MCH: { value: '30' }, MCHC: { value: '34' } });
        expect(r.version.comment).toBe('typed');
        expect(r.version.source.kind).toBe('import');
        expect(r.status).toBe('draft');
    });

    test('finds the order by barcode and analytes by key, alias or LOINC', async () => {
        const order = await receivedOrder();
        const barcode = order.specimens[0].barcode;
        const row = { ...resultRow(order, [['HGB', '12.5'], ['789-8', '4.4'], ['Hematocrit', '41']]), accession: `${barcode.slice(0, 6)}-${barcode.slice(6, 10)} · ${barcode.slice(10)}` };
        const { items } = await runImport(agents.technician, 'results', [row]);
        expect(items[0].status).toBe('imported');
        expect((await current(order)).byKey).toMatchObject({ Hemoglobin: { value: '12.5' }, 'Red blood cells': { value: '4.4' }, Hematocrit: { value: '41' } });
    });

    test('long layout: several rows for one order, with a test column', async () => {
        const order = await receivedOrder({ panels: ['CBC', 'CHEM'] });
        const item = { rows: [2, 3, 4], accession: order.order.accession, panel: 'chemistry', results: [{ row: 2, code: 'CREA', value: '70' }, { row: 3, code: 'GLU', value: '5.0' }] };
        const { items } = await runImport(agents.technician, 'results', [item]);
        expect(items[0]).toMatchObject({ status: 'imported', panels: ['CHEM'] });
        expect((await current(order, 'CHEM')).byKey).toMatchObject({ Creatinine: { value: '70', flag: 'N' }, Glucose: { value: '5.0' } });
    });

    test('a code in two of the order’s tests is refused, never guessed', async () => {
        const order = await receivedOrder({ panels: ['CHEM', 'LIPID'] });
        const { preview } = await runImport(agents.technician, 'results', [resultRow(order, [['SHARED', '1']])], { commit: false });
        expect(preview[0]).toMatchObject({ status: 'error', code: 'ambiguous_analyte' });
        const panelled = await runImport(agents.technician, 'results', [{ ...resultRow(order, [['SHARED', '1.2']]), panel: 'LIPID' }]);
        expect(panelled.items[0].status).toBe('imported');
        const other = await runImport(agents.technician, 'results', [{ ...resultRow(order, [['TG', '1']]), panel: 'CBC' }], { commit: false });
        expect(other.preview[0].code).toBe('panel_not_on_order');
    });

    test('refuses the wrong patient', async () => {
        const order = await receivedOrder();
        const p = order.patientFields;
        const right = { mrn: p.mrn, familyName: 'IMPORTPERSON', givenName: p.givenName, dob: '02/04/1980' };
        const ok = await runImport(agents.technician, 'results', [resultRow(order, [['MCV', '88']], { patient: right })], { options: { dateFormat: 'DD/MM/YYYY' }, commit: false });
        expect(ok.preview[0].status).toBe('ready');
        for (const patient of [{ ...right, dob: '04/02/1980' }, { ...right, mrn: 'IMP-other' }, { ...right, familyName: 'Someoneelse' }]) {
            const { preview } = await runImport(agents.technician, 'results', [resultRow(order, [['MCV', '88']], { patient })], { options: { dateFormat: 'DD/MM/YYYY' }, commit: false });
            expect(preview[0]).toMatchObject({ status: 'error', code: 'wrong_patient' });
        }
        const bad = await runImport(agents.technician, 'results', [resultRow(order, [['MCV', '88']], { patient: { dob: '31/02/1980' } })], { options: { dateFormat: 'DD/MM/YYYY' }, commit: false });
        expect(bad.preview[0].code).toBe('bad_date');
    });

    test('refuses a unit that isn’t the catalogue’s, treating µ and μ as the same', async () => {
        const order = await receivedOrder({ panels: ['CHEM'] });
        const wrong = await runImport(agents.technician, 'results', [resultRow(order, [['CREA', '0.8', 'mg/dL']])], { commit: false });
        expect(wrong.preview[0].code).toBe('unit_mismatch');
        const { items } = await runImport(agents.technician, 'results', [resultRow(order, [['CREA', '80', GREEK_MU], ['GLU', '5', ' MMOL/l ']])]);
        expect(items[0].status).toBe('imported');
    });

    test('stores <5 and >1000 as bounds, flagging only when the bound settles it', async () => {
        const order = await receivedOrder({ panels: ['CHEM'] });
        const { items, preview } = await runImport(agents.technician, 'results', [resultRow(order, [['CREA', '<30'], ['GLU', '>4']])]);
        expect(preview[0].status).toBe('warning');
        expect(preview[0].warnings.map((w) => w.code)).toContain('bound_no_flag');
        expect(items[0].status).toBe('imported');
        const r = await current(order, 'CHEM');
        expect(r.byKey.Creatinine).toMatchObject({ value: '<30', comparator: '<', num: 30, flag: 'L' });
        expect(r.byKey.Glucose).toMatchObject({ value: '>4', comparator: '>', num: 4 });
        expect(r.byKey.Glucose.flag).toBeUndefined();
    });

    test('refuses values that aren’t numbers, and IDs a spreadsheet turned into numbers', async () => {
        const order = await receivedOrder();
        const notNumber = await runImport(agents.technician, 'results', [resultRow(order, [['MCV', 'high']])], { commit: false });
        expect(notNumber.preview[0].code).toBe('invalid');
        const exponent = await runImport(agents.technician, 'results', [{ ...resultRow(order, [['MCV', '90']]), accession: '2.61208E+11' }], { commit: false });
        expect(exponent.preview[0].code).toBe('number_format');
        const unknown = await runImport(agents.technician, 'results', [{ ...resultRow(order, [['MCV', '90']]), accession: '000000-0000' }], { commit: false });
        expect(unknown.preview[0].code).toBe('order_not_found');
    });

    test('skips tests not received yet, waiting for review or released', async () => {
        const waiting = await receivedOrder({ receive: false });
        expect((await runImport(agents.technician, 'results', [resultRow(waiting, [['MCV', '90']])], { commit: false })).preview[0]).toMatchObject({
            status: 'skip',
            code: 'specimen_not_received',
        });
        const submitted = await receivedOrder();
        const all = { Hemoglobin: '13', 'Red blood cells': '4.5', Hematocrit: '40', MCV: '90', MCH: '30', MCHC: '34' };
        expect((await agents.technician.post(`/api/v1/reports/${submitted.order.accession}/CBC/submit`).send({ values: all })).status).toBe(200);
        const { items } = await runImport(agents.technician, 'results', [resultRow(submitted, [['MCV', '91']])]);
        expect(items[0]).toMatchObject({ status: 'skipped', code: 'awaiting_review' });
        expect((await current(submitted)).byKey.MCV.value).toBe('90');
    });

    test('submitting for review: complete tests are submitted, the importer can’t verify them', async () => {
        const order = await receivedOrder();
        const values = [['HGB', '13'], ['Red blood cells', '4.5'], ['Hematocrit', '40'], ['MCV', '90'], ['MCH', '30'], ['MCHC', '34']];
        const { items } = await runImport(agents.verifier, 'results', [resultRow(order, values)], { options: { submit: true } });
        expect(items[0].status).toBe('imported');
        expect((await current(order)).status).toBe('awaiting_review');
        const verify = await agents.verifier.post(`/api/v1/reports/${order.order.accession}/CBC/verify`).send({ password: PASSWORD });
        expect(verify.body.code).toBe('same_person');
        expect((await agents.admin.post(`/api/v1/reports/${order.order.accession}/CBC/verify`).send({ password: PASSWORD })).status).toBe(200);

        const partial = await receivedOrder();
        const half = await runImport(agents.technician, 'results', [resultRow(partial, [['MCV', '90']])], { options: { submit: true } });
        expect(half.preview[0].warnings.map((w) => w.code)).toContain('not_submitted');
        expect((await current(partial)).status).toBe('draft');
    });

    test('the preview lists values it would replace; a change after the preview skips the row', async () => {
        const order = await receivedOrder();
        const url = `/api/v1/reports/${order.order.accession}/CBC`;
        expect((await agents.technician.put(url).send({ values: { MCV: '90' } })).status).toBe(200);
        const { id, preview } = await runImport(agents.technician, 'results', [resultRow(order, [['MCV', '95']])], { commit: false });
        expect(preview[0].changes).toEqual([{ panel: 'CBC', key: 'MCV', label: 'MCV', from: '90', to: '95' }]);
        expect(preview[0].warnings[0].code).toBe('overwrites');

        const latest = await agents.technician.get(url);
        expect((await agents.technician.put(url).send({ values: { MCV: '92' }, rev: latest.body.report.rev })).status).toBe(200);
        const done = await agents.technician.post(`/api/v1/imports/${id}/commit`).send({ items: [{ ...resultRow(order, [['MCV', '95']]), revs: preview[0].revs }] });
        expect(done.body.items[0]).toMatchObject({ status: 'skipped', code: 'changed' });
        expect((await current(order)).byKey.MCV.value).toBe('92');
    });

    test('importing the same file again changes nothing', async () => {
        const order = await receivedOrder();
        const row = resultRow(order, [['MCV', '90'], ['MCH', '30']]);
        await runImport(agents.technician, 'results', [row], { fileSha256: 'a'.repeat(64) });
        const before = await current(order);
        const again = await runImport(agents.technician, 'results', [row], { fileSha256: 'a'.repeat(64) });
        expect(again.start.previous).toMatchObject({ fileName: 'synthetic.csv' });
        expect(again.items[0]).toMatchObject({ status: 'skipped', code: 'unchanged' });
        expect((await current(order)).rev).toBe(before.rev);
    });

    test('a row is imported once per batch, and the batch keeps no values or patient details', async () => {
        const order = await receivedOrder();
        const row = resultRow(order, [['MCV', '86.75']], { patient: { familyName: 'Importperson' } });
        const { id, preview } = await runImport(agents.technician, 'results', [row], { commit: false });
        const commit = (body) => agents.technician.post(`/api/v1/imports/${id}/commit`).send(body);
        expect((await commit({ items: [{ ...row, revs: preview[0].revs }] })).body.items[0].status).toBe('imported');
        expect((await commit({ items: [{ ...row, revs: preview[0].revs }] })).body.items[0]).toMatchObject({ status: 'skipped', code: 'already_done' });
        expect((await agents.verifier.post(`/api/v1/imports/${id}/commit`).send({ items: [row] })).status).toBe(403);
        expect((await agents.technician.post(`/api/v1/imports/${id}/finish`)).body.counts).toEqual({ imported: 1, skipped: 0, failed: 0 });
        expect((await commit({ items: [row] })).status).toBe(409);

        const detail = await agents.verifier.get(`/api/v1/imports/${id}`);
        expect(detail.status).toBe(200);
        const stored = JSON.stringify([detail.body, await AuditLog.find({ entity: 'import', entityId: id }).lean()]);
        expect(stored).not.toMatch(/86\.75|Importperson|IMP-/);
        const audit = await AuditLog.find({ entity: 'import', entityId: id }).lean();
        expect(audit.map((a) => a.action).sort()).toEqual(['import.commit', 'import.commit', 'import.finish', 'import.preview', 'import.read', 'import.start']);
    });
});

describe('bulk orders', () => {
    const orderRow = (extra = {}) => ({ rows: [2], familyName: 'Bulkperson', givenName: `Bo${++seq}`, dob: '1975-01-31', sex: 'male', panels: 'CBC; chemistry', priority: '', ...extra });

    test('creates patients and orders, with an MRN kept as text', async () => {
        const row = orderRow({ mrn: '000123', externalId: 'OLD-1', clinician: 'Dr Synthetic', priority: 'STAT', dob: '31/01/1975' });
        const { items, preview } = await runImport(agents.technician, 'orders', [row], { options: { dateFormat: 'DD/MM/YYYY' } });
        expect(preview[0]).toMatchObject({ status: 'ready', patient: 'new', panels: ['CBC', 'CHEM'] });
        expect(items[0]).toMatchObject({ status: 'imported', patient: 'new' });
        expect(items[0].patientId).toBeUndefined();
        const order = await Order.findOne({ accession: items[0].accession }).lean();
        expect(order).toMatchObject({ source: 'bulk', externalId: 'OLD-1', priority: 'urgent', clinician: 'Dr Synthetic' });
        expect(await Patient.findById(order.patient).lean()).toMatchObject({ mrn: '000123', dob: '1975-01-31', sex: 'M' });

        const again = await runImport(agents.technician, 'orders', [row], { options: { dateFormat: 'DD/MM/YYYY' } });
        expect(again.items[0]).toMatchObject({ status: 'skipped', code: 'duplicate_external_id' });
        expect(await Order.countDocuments({ externalId: 'OLD-1' })).toBe(1);
    });

    test('an existing MRN reuses the patient only if the name and date of birth agree', async () => {
        const { items } = await runImport(agents.technician, 'orders', [orderRow({ mrn: 'BULK-7', givenName: 'Cy' })]);
        const first = await Order.findOne({ accession: items[0].accession }).lean();
        const same = await runImport(agents.technician, 'orders', [orderRow({ mrn: 'BULK-7', givenName: 'cy ' })]);
        expect(same.items[0].patient).toBe('existing');
        expect(String((await Order.findOne({ accession: same.items[0].accession }).lean()).patient)).toBe(String(first.patient));
        const other = await runImport(agents.technician, 'orders', [orderRow({ mrn: 'BULK-7', givenName: 'Dee' })]);
        expect(other.items[0]).toMatchObject({ status: 'failed', code: 'patient_mismatch' });
    });

    test('without an MRN, a patient already on file is a possible duplicate unless chosen otherwise', async () => {
        const base = orderRow({ givenName: 'Eve' });
        expect((await runImport(agents.technician, 'orders', [base])).items[0].status).toBe('imported');
        const dup = await runImport(agents.technician, 'orders', [base]);
        expect(dup.items[0]).toMatchObject({ status: 'skipped', code: 'possible_duplicate' });
        const forced = await runImport(agents.technician, 'orders', [base], { options: { createDuplicates: true } });
        expect(forced.items[0]).toMatchObject({ status: 'imported', patient: 'new' });
        expect(await Patient.countDocuments({ givenName: 'Eve', familyName: 'Bulkperson' })).toBe(2);
    });

    test('two rows for the same new patient in one file make one patient', async () => {
        const rows = [orderRow({ givenName: 'Flo', rows: [2] }), orderRow({ givenName: 'Flo', rows: [3], panels: 'LIPID' })];
        const { items } = await runImport(agents.technician, 'orders', rows);
        expect(items.map((i) => i.status)).toEqual(['imported', 'imported']);
        expect(items[1].patient).toBe('existing');
        expect(await Patient.countDocuments({ givenName: 'Flo' })).toBe(1);
    });

    test('a refused row leaves nothing behind and can be imported once fixed', async () => {
        const patients = await Patient.countDocuments();
        const orders = await Order.countDocuments();
        const bad = [
            orderRow({ givenName: 'Gil', panels: 'CBC; NOPE' }),
            orderRow({ givenName: 'Gil', dob: '1975-02-30' }),
            orderRow({ givenName: 'Gil', sex: 'x' }),
            orderRow({ givenName: 'Gil', mrn: '1.2E+5' }),
            orderRow({ givenName: 'Gil', familyName: '' }),
            orderRow({ givenName: 'Gil', panels: '' }),
        ].map((r, i) => ({ ...r, rows: [i + 2] }));
        const { items } = await runImport(agents.technician, 'orders', bad);
        expect(items.map((i) => i.code)).toEqual(['unknown_panel', 'bad_date', 'bad_sex', 'number_format', 'invalid_patient', 'no_tests']);
        expect(items.every((i) => i.status === 'failed')).toBe(true);
        expect(await Patient.countDocuments()).toBe(patients);
        expect(await Order.countDocuments()).toBe(orders);
        const fixed = await runImport(agents.technician, 'orders', [orderRow({ givenName: 'Gil' })]);
        expect(fixed.items[0].status).toBe('imported');
    });
});

describe('access', () => {
    test('signed-in people import; only admins keep saved mappings', async () => {
        expect((await agents.anonymous.post('/api/v1/imports').send({ kind: 'results', fileName: 'x.csv', rowCount: 1 })).status).toBe(401);
        expect((await agents.anonymous.get('/api/v1/imports')).status).toBe(401);
        const mapping = { name: 'Analyzer export', kind: 'results', columns: [{ column: 'Sample.ID', field: 'accession' }, { column: '$HGB', field: 'result' }], options: { layout: 'wide' } };
        expect((await agents.technician.post('/api/v1/imports/mappings').send(mapping)).status).toBe(403);
        const saved = await agents.admin.post('/api/v1/imports/mappings').send(mapping);
        expect(saved.status).toBe(200);
        const list = await agents.technician.get('/api/v1/imports/mappings?kind=results');
        expect(list.body.map((m) => m.name)).toContain('Analyzer export');
        expect(list.body.find((m) => m.name === 'Analyzer export').columns[0]).toEqual({ column: 'Sample.ID', field: 'accession' });
        expect((await agents.technician.delete(`/api/v1/imports/mappings/${saved.body._id}`)).status).toBe(403);
        expect((await agents.admin.delete(`/api/v1/imports/mappings/${saved.body._id}`)).status).toBe(204);
        expect((await agents.technician.get('/api/v1/imports')).status).toBe(200);
    });

    test('a file may have at most 10,000 rows and a chunk at most 200 items', async () => {
        expect((await agents.technician.post('/api/v1/imports').send({ kind: 'orders', fileName: 'x.csv', rowCount: 10_001 })).status).toBe(400);
        const start = await agents.technician.post('/api/v1/imports').send({ kind: 'orders', fileName: 'x.csv', rowCount: 300 });
        const items = Array.from({ length: 201 }, (_, i) => ({ rows: [i + 2], familyName: 'X', panels: 'CBC' }));
        expect((await agents.technician.post(`/api/v1/imports/${start.body.batch._id}/preview`).send({ items })).status).toBe(400);
    });

    test('catalogue codes must point at one analyte and one test', async () => {
        const chem = (await agents.admin.get('/api/v1/panels')).body.find((p) => p.code === 'CHEM');
        const { _id, code, createdAt, updatedAt, example, ...fields } = chem;
        const strip = fields.analytes.map(({ _id: _a, ...a }) => a);
        const clash = { ...fields, analytes: strip.map((a) => (a.key === 'Glucose' ? { ...a, codes: ['crea'] } : a)) };
        expect((await agents.admin.patch('/api/v1/panels/CHEM').send(clash)).status).toBe(400);
        const panelClash = await agents.admin.patch('/api/v1/panels/CHEM').send({ ...fields, analytes: strip, codes: ['lipid'] });
        expect(panelClash.status).toBe(409);
    });
});

describe('PDF attachments on orders', () => {
    const PDF = Buffer.from('%PDF-1.4\n% synthetic test document\n%%EOF\n');

    test('anyone signed in attaches a PDF; nothing else is accepted', async () => {
        const order = await receivedOrder();
        const base = `/api/v1/orders/${order.order.accession}/attachments`;
        const up = await agents.technician.post(base).field('panelCode', 'cbc').attach('file', PDF, { filename: 'referral ü.pdf', contentType: 'application/pdf' });
        expect(up.status).toBe(201);
        expect(up.body).toMatchObject({ filename: 'referral ü.pdf', panelCode: 'CBC', uploadedBy: { name: 'Test technician' } });

        const html = await agents.technician.post(base).attach('file', Buffer.from('<script>alert(1)</script>'), { filename: 'x.pdf', contentType: 'application/pdf' });
        expect(html.status).toBe(415);
        expect((await agents.technician.post(base).field('panelCode', 'LIPID').attach('file', PDF, 'x.pdf')).body.code).toBe('panel_not_on_order');
        expect((await agents.anonymous.post(base).attach('file', PDF, 'x.pdf')).status).toBe(401);
        expect((await agents.technician.post('/api/v1/orders/000000-0000/attachments').attach('file', PDF, 'x.pdf')).status).toBe(404);

        const download = await agents.verifier.get(`/api/v1/attachments/${up.body._id}`);
        expect(download.status).toBe(200);
        expect(download.headers['content-type']).toBe('application/pdf');
        expect(download.headers['content-disposition']).toMatch(/^attachment;/);

        const list = await agents.verifier.get(base);
        expect(list.body.map((a) => a.filename)).toEqual(['referral ü.pdf']);
        const report = await agents.verifier.get(`/api/v1/orders/${order.order.accession}/report`);
        expect(report.body.attachments).toEqual([expect.objectContaining({ filename: 'referral ü.pdf', panelCode: 'CBC' })]);
    });

    test('only admins remove a document, with a reason; then only admins can open it', async () => {
        const order = await receivedOrder();
        const base = `/api/v1/orders/${order.order.accession}/attachments`;
        const { body: doc } = await agents.technician.post(base).attach('file', PDF, 'wrong-patient.pdf');
        expect((await agents.verifier.post(`${base}/${doc._id}/remove`).send({ reason: 'Wrong order' })).status).toBe(403);
        expect((await agents.admin.post(`${base}/${doc._id}/remove`).send({})).status).toBe(400);
        const removed = await agents.admin.post(`${base}/${doc._id}/remove`).send({ reason: 'Wrong order' });
        expect(removed.status).toBe(200);
        expect(removed.body.removed).toMatchObject({ reason: 'Wrong order', by: { name: 'Test admin' } });
        expect((await agents.admin.post(`${base}/${doc._id}/remove`).send({ reason: 'again' })).status).toBe(409);

        expect((await agents.technician.get(`/api/v1/attachments/${doc._id}`)).status).toBe(404);
        expect((await agents.admin.get(`/api/v1/attachments/${doc._id}`)).status).toBe(200);
        expect((await agents.verifier.get(`/api/v1/orders/${order.order.accession}/report`)).body.attachments).toEqual([]);
        const audit = await AuditLog.find({ entity: 'attachment', entityId: doc._id }).lean();
        expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['attachment.upload', 'attachment.remove']));
        expect(JSON.stringify(audit)).not.toMatch(/Wrong order/);
    });
});

describe('audit log', () => {
    test('imports and attachments keep the audit chain intact', async () => {
        const { verifyAuditLog } = await import('./auditVerify.js');
        const actions = await AuditLog.distinct('action');
        expect(actions).toEqual(expect.arrayContaining(['import.start', 'import.preview', 'import.commit', 'import.finish', 'attachment.upload', 'attachment.remove']));
        const r = await verifyAuditLog();
        expect(r.problems ?? []).toEqual([]);
        expect(r).toMatchObject({ ok: true, problemCount: 0 });
        expect(r.rows).toBeGreaterThan(50);
    });
});

// The files in docs/samples, read and mapped by the wizard's own code.
describe('sample files', () => {
    const samples = new URL('../../../docs/samples/', import.meta.url);
    const read = async (name) => {
        const { readFile } = await import('node:fs/promises');
        const { readImportFile } = await import('../../web/src/lib/importFile.js');
        const file = new File([await readFile(new URL(name, samples))], name, { type: 'text/csv' });
        return (await readImportFile(file)).sheets[0].rows;
    };
    const itemsFor = async (name, kind, layout, { panel = '', accessions = [] } = {}) => {
        const { columnNames, guessMapping, dataRows, buildItems } = await import('../../web/src/lib/importMapping.js');
        const rows = (await read(name)).map((r) => r.map((c) => accessions.reduce((text, a, i) => text.replaceAll(`ACCESSION-${i + 1}`, a), c)));
        const columns = columnNames(rows[0]);
        const panels = (await agents.admin.get('/api/v1/panels')).body;
        const mapping = guessMapping(columns, kind, layout, panels);
        return { mapping, ...buildItems({ kind, layout, columns, mapping, rows: dataRows(rows, 1), dateFormat: 'YYYY-MM-DD', panel }) };
    };

    test('bulk-orders.csv: four orders, two refused rows, nothing new the second time', async () => {
        const { items, refused } = await itemsFor('bulk-orders.csv', 'orders');
        expect(refused).toEqual([]);
        const first = await runImport(agents.technician, 'orders', items);
        expect(first.items.map((o) => o.status)).toEqual(['imported', 'imported', 'imported', 'imported', 'failed', 'failed']);
        expect(await Patient.countDocuments({ familyName: 'Demoson' })).toBe(1);
        expect((await Patient.findOne({ familyName: 'Sampleton' }).lean()).mrn).toBe('000101');
        const again = await runImport(agents.technician, 'orders', items);
        expect(again.items.map((o) => o.status)).toEqual(['skipped', 'skipped', 'skipped', 'skipped', 'failed', 'failed']);
    });

    test('results-wide.csv and results-long.csv import into blood test orders', async () => {
        const [a, b] = [await receivedOrder(), await receivedOrder({ panels: ['CBC', 'STOOL'] })];
        const accessions = [a.order.accession, b.order.accession];

        const wide = await itemsFor('results-wide.csv', 'results', 'wide', { panel: 'CBC', accessions });
        expect(wide.refused).toEqual([]);
        const w = await runImport(agents.technician, 'results', wide.items);
        expect(w.items.map((o) => o.status)).toEqual(['imported', 'imported']);
        expect((await current(b)).byKey.Platelets).toMatchObject({ value: '<20', comparator: '<', num: 20, flag: 'LL' });

        const long = await itemsFor('results-long.csv', 'results', 'long', { accessions });
        expect(long.mapping).toEqual(['accession', 'panel', 'code', 'value', 'unit']);
        expect(long.refused).toEqual([]);
        const l = await runImport(agents.technician, 'results', long.items, { commit: false });
        // The same values as the wide file, matched by LOINC with their units checked.
        expect(l.preview.map((o) => [o.status, o.code])).toEqual([
            ['skip', 'unchanged'],
            ['skip', 'unchanged'],
        ]);
    });
});
