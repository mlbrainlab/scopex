// @vitest-environment node
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { startTestApp } from './test-helpers.js';

// Historical records from an earlier system. All data is synthetic.
let ctx, agents, AuditLog, Order, Report, Specimen, Patient, ImportRow;

const ZONE = 'America/New_York';

beforeAll(async () => {
    ctx = await startTestApp();
    agents = ctx.agents;
    ({ default: AuditLog } = await import('./models/AuditLog.js'));
    ({ default: Order } = await import('./models/Order.js'));
    ({ default: Report } = await import('./models/Report.js'));
    ({ default: Specimen } = await import('./models/Specimen.js'));
    ({ default: Patient } = await import('./models/Patient.js'));
    ({ ImportRow } = await import('./models/Import.ts'));
    expect((await agents.admin.post('/api/v1/panels/examples')).status).toBe(200);
    // West of UTC: a date-only value read as UTC midnight would land on the day before.
    expect((await agents.admin.put('/api/v1/settings').send({ timezone: ZONE })).status).toBe(200);
}, 120_000);

afterAll(async () => {
    await ctx?.stop();
});

const HEADER = ['Old order ID', 'MRN', 'Surname', 'First name', 'Date of birth', 'Sex', 'Collected', 'Released', 'Verified by', 'Test', 'Code', 'Result', 'Units', 'Reference range', 'Flag'];
const csv = (rows) => [HEADER, ...rows].map((r) => r.join(',')).join('\n') + '\n';
const MAPPING = ['externalId', 'mrn', 'familyName', 'givenName', 'dob', 'sex', 'collected', 'released', 'verifier', 'panel', 'code', 'value', 'unit', 'range', 'flag'];

function upload(agent, text, { name = 'records.csv', meta = {} } = {}) {
    return agent
        .post('/api/v1/imports/historical')
        .field('meta', JSON.stringify({ columns: HEADER, mapping: MAPPING, layout: 'long', dateFormat: 'YYYY-MM-DD', ...meta }))
        .attach('file', Buffer.from(text, 'utf8'), name);
}

// Upload, preview every item, import, finish.
async function runHistorical(text, opts) {
    const start = await upload(agents.admin, text, opts);
    expect(start.status).toBe(201);
    const id = start.body.batch._id;
    const range = { start: 0, count: Math.max(1, start.body.items) };
    const preview = await agents.admin.post(`/api/v1/imports/${id}/preview`).send(range);
    expect(preview.status).toBe(200);
    const done = await agents.admin.post(`/api/v1/imports/${id}/commit`).send(range);
    expect(done.status).toBe(200);
    const finish = await agents.admin.post(`/api/v1/imports/${id}/finish`);
    expect(finish.status).toBe(200);
    return { id, start: start.body, preview: preview.body.items, items: done.body.items, batch: finish.body };
}

const RECORDS = [
    ['OLD-1', '000301', 'Formerly', 'Ada', '1984-02-29', 'F', '2019-03-05', '2019-03-06', 'Dr Former', 'CBC', 'Hemoglobin', '11.2', 'g/dL', '12-15.5', 'L'],
    ['OLD-1', '000301', '', '', '', '', '', '', '', 'CBC', 'Platelets', '450', '×10⁹/L', '', ''],
    ['OLD-1', '000301', '', '', '', '', '', '', '', 'CULT', 'Gram Stain', 'Gram negative', '', '', ''],
    ['OLD-2', '000302', 'Formerly', 'Ben', '1990-11-05', 'M', '2019-03-05', '', '', 'CBC', 'Hemoglobin', '14.0', 'g/dL', '10-12', ''],
];

describe('historical records', () => {
    let first;

    test('an admin imports released records dated on the collection day', async () => {
        const text = csv(RECORDS);
        first = await runHistorical(text);
        expect(first.start).toMatchObject({ items: 2, refused: [] });
        expect(first.preview.map((o) => o.status)).toEqual(['ready', 'ready']);
        expect(first.items.map((o) => [o.status, o.rows])).toEqual([
            ['imported', [2, 3, 4]],
            ['imported', [5]],
        ]);
        // The server hashed the file it kept.
        expect(first.batch).toMatchObject({ fileSha256: createHash('sha256').update(text).digest('hex'), hashFrom: 'server', counts: { imported: 2, skipped: 0, failed: 0 } });

        const order = await Order.findOne({ source: 'historical', externalId: 'OLD-1' }).lean();
        expect(order).toMatchObject({ status: 'completed', importBatch: expect.anything() });
        expect(order.accession).toMatch(/^190305-\d{4}$/);
        // Noon in New York on 5 March 2019.
        expect(order.createdAt.toISOString()).toBe('2019-03-05T17:00:00.000Z');
        expect(order.panels.map((p) => p.code)).toEqual(['CBC', 'CULT']);
        const specimens = await Specimen.find({ order: order._id }).lean();
        expect(specimens.every((s) => s.status === 'received' && s.receivedAt.toISOString() === '2019-03-05T17:00:00.000Z' && s.collectedAt.toISOString() === '2019-03-05T17:00:00.000Z')).toBe(true);

        const cbc = await Report.findOne({ order: order._id, 'panel.code': 'CBC' }).lean();
        expect(cbc).toMatchObject({ status: 'released' });
        expect(cbc.releasedAt.toISOString()).toBe('2019-03-06T17:00:00.000Z');
        const v = cbc.versions[0];
        expect(v).toMatchObject({ verifiedBy: { name: 'Dr Former (imported)' }, source: { kind: 'historical', batch: first.id } });
        const byKey = Object.fromEntries(v.values.map((x) => [x.key, x]));
        // From the file: range and flag.
        expect(byKey.Hemoglobin).toMatchObject({ value: '11.2', refRange: { low: 12, high: 15.5 }, flag: 'L' });
        expect(byKey.Hemoglobin.flagComputed).toBeUndefined();
        // Not in the file: from the catalogue, marked.
        expect(byKey.Platelets).toMatchObject({ flag: 'H', flagComputed: true, refRange: { low: 150, high: 400 } });

        // A range in the file and no flag: the flag comes from that range.
        const other = await Order.findOne({ externalId: 'OLD-2' }).lean();
        const ben = await Report.findOne({ order: other._id }).lean();
        expect(ben.versions[0].values[0]).toMatchObject({ value: '14.0', flag: 'H', flagComputed: true, refRange: { low: 10, high: 12 } });
        expect(ben.versions[0].verifiedBy.name).toBe('Not recorded (imported)');
        expect(ben.releasedAt.toISOString()).toBe('2019-03-05T17:00:00.000Z');
    });

    test('the source file is kept for admins only', async () => {
        const { body } = await agents.admin.get(`/api/v1/imports/${first.id}`);
        const fileId = body.batch.attachment;
        expect((await agents.technician.get(`/api/v1/attachments/${fileId}`)).status).toBe(404);
        expect((await agents.verifier.get(`/api/v1/attachments/${fileId}`)).status).toBe(404);
        const download = await agents.admin.get(`/api/v1/attachments/${fileId}`).buffer(true).parse((res, cb) => {
            const parts = [];
            res.on('data', (c) => parts.push(c));
            res.on('end', () => cb(null, Buffer.concat(parts)));
        });
        expect(download.status).toBe(200);
        expect(download.headers['content-type']).toMatch(/^text\/csv/);
        expect(download.body.toString('utf8')).toBe(csv(RECORDS));
    });

    test('importing the same file again adds nothing', async () => {
        const again = await runHistorical(csv(RECORDS));
        expect(again.start.previous).toMatchObject({ fileName: 'records.csv' });
        expect(again.items.map((o) => o.code)).toEqual(['duplicate_external_id', 'duplicate_external_id']);
        expect(await Order.countDocuments({ source: 'historical' })).toBe(2);
    });

    test('rows are refused with a reason; refusals in reading are kept in the history', async () => {
        const r = await runHistorical(
            csv([
                ['OLD-10', '000310', 'Later', 'Cy', '1970-01-01', 'M', '2999-01-01', '', '', 'CBC', 'Hemoglobin', '14', 'g/dL', '', ''],
                ['OLD-11', '000311', 'Later', 'Di', '1970-01-01', 'F', '2019-03-05', '2019-03-04', '', 'CBC', 'Hemoglobin', '14', 'g/dL', '', ''],
                ['OLD-12', '000301', 'Someone', 'Else', '1970-01-01', 'F', '2019-03-05', '', '', 'CBC', 'Hemoglobin', '14', 'g/dL', '', ''],
                ['OLD-13', '000313', 'Later', 'Ed', '1970-01-01', 'M', '2019-03-05', '', '', 'NOPE', 'Hemoglobin', '14', 'g/dL', '', ''],
                ['OLD-14', '000314', 'Later', 'Fa', '1970-01-01', 'F', '2019-03-05', '', '', 'CBC', 'Hemoglobin', '14', 'g/dL', '', 'VERY'],
                ['OLD-15', '000315', 'Later', 'Gi', '1970-01-01', 'F', '2019-03-05', '', '', 'CBC', 'Hemoglobin', '14', 'g/dL', '', ''],
                ['OLD-15', '000999', 'Later', 'Gi', '1970-01-01', 'F', '2019-03-05', '', '', 'CBC', 'MCV', '88', 'fL', '', ''],
                ['', '000316', 'Later', 'Ho', '1970-01-01', 'F', '2019-03-05', '', '', 'CBC', 'Hemoglobin', '14', 'g/dL', '', ''],
                ['OLD-17', '', 'Later', 'Io', '1970-01-01', 'F', '2019-03-05', '', '', 'CBC', 'Hemoglobin', '14', 'g/dL', '', ''],
            ]),
        );
        expect(r.start.refused).toEqual([{ rows: [7, 8], status: 'error', code: 'group_differs' }]);
        expect(r.items.map((o) => o.code)).toEqual(['future_date', 'released_before_collected', 'patient_mismatch', 'unknown_panel', 'bad_flag', 'missing_external_id', 'missing_mrn']);
        const rows = await ImportRow.find({ batch: r.id }).lean();
        expect(rows.find((x) => x.code === 'group_differs')).toMatchObject({ rows: [7, 8], status: 'failed' });
        expect(r.batch.counts).toEqual({ imported: 0, skipped: 0, failed: 8 });
        expect(await Order.countDocuments({ source: 'historical' })).toBe(2);
        expect(await Patient.countDocuments({ mrn: '000310' })).toBe(0);
    });

    test('only admins import historical records', async () => {
        expect((await upload(agents.technician, csv(RECORDS))).status).toBe(403);
        expect((await upload(agents.verifier, csv(RECORDS))).status).toBe(403);
        const start = await agents.technician.post('/api/v1/imports').send({ kind: 'historical', fileName: 'x.csv', rowCount: 1 });
        expect(start.status).toBe(403);
        const asAdmin = await agents.admin.post('/api/v1/imports').send({ kind: 'historical', fileName: 'x.csv', rowCount: 1 });
        expect(asAdmin.body.code).toBe('upload_needed');
    });

    test('the server refuses a file it reads differently from the browser', async () => {
        const res = await upload(agents.admin, csv(RECORDS), { meta: { columns: HEADER.map((h, i) => (i === 0 ? 'Order' : h)) } });
        expect(res.status).toBe(422);
        expect(res.body.code).toBe('columns_differ');
        const notMapped = await upload(agents.admin, csv(RECORDS), { meta: { mapping: MAPPING.map((m) => (m === 'collected' ? 'ignore' : m)) } });
        expect(notMapped.body).toMatchObject({ code: 'mapping_incomplete', missing: ['collected'] });
        expect((await upload(agents.admin, 'not a spreadsheet', { name: 'records.pdf' })).status).toBe(415);
    });

    test('the export setting is off by default and audited when changed', async () => {
        expect((await agents.admin.get('/api/v1/settings')).body.exportHistorical).toBe(false);
        expect((await agents.verifier.put('/api/v1/settings').send({ exportHistorical: true })).status).toBe(403);
        expect((await agents.admin.put('/api/v1/settings').send({ exportHistorical: true })).body.exportHistorical).toBe(true);
        const row = await AuditLog.findOne({ action: 'settings.update', 'details.exportHistorical': true }).lean();
        expect(row).toBeTruthy();
        expect((await agents.admin.put('/api/v1/settings').send({ exportHistorical: false })).status).toBe(200);
    });

    test('values never reach the audit log; the chain holds', async () => {
        // What the rows say, without times and hashes (which may contain any digits).
        const audit = JSON.stringify((await AuditLog.find({ entity: 'import' }).lean()).map(({ at, hash, prevHash, ...said }) => said));
        expect(audit).not.toMatch(/Formerly|11\.2|Dr Former/);
        const { verifyAuditLog } = await import('./auditVerify.js');
        expect(await verifyAuditLog()).toMatchObject({ ok: true, problemCount: 0 });
    });
});

describe('where historical records show', () => {
    test('left out of the dashboard; hidden from the worklist unless asked for; marked on the order and report', async () => {
        const stats = await agents.admin.get('/api/v1/stats?from=2019-03-01&to=2019-03-31');
        expect(stats.body).toMatchObject({ orders: 0, released: 0, ordersByDay: [] });
        const order = await Order.findOne({ externalId: 'OLD-1' }).lean();
        const list = await agents.technician.get('/api/v1/orders');
        expect(list.body.some((o) => o.accession === order.accession)).toBe(false);
        const all = await agents.technician.get('/api/v1/orders?historical=1&q=190305');
        expect(all.body.map((o) => o.accession)).toContain(order.accession);
        // Asked for, they show whatever the status filter.
        const open = await agents.technician.get('/api/v1/orders?historical=1&status=ordered,in_progress');
        expect(open.body.map((o) => o.accession)).toContain(order.accession);
        expect(open.body.every((o) => o.source === 'historical' || ['ordered', 'in_progress'].includes(o.status))).toBe(true);

        const detail = await agents.technician.get(`/api/v1/orders/${order.accession}`);
        expect(detail.body.imported).toMatchObject({ externalId: 'OLD-1', fileName: 'records.csv', importedBy: 'Test admin' });
        const report = await agents.technician.get(`/api/v1/orders/${order.accession}/report`);
        expect(report.body.imported).toMatchObject({ externalId: 'OLD-1' });
        expect(report.body.tests.find((t) => t.panel.code === 'CBC').version.verifiedBy.name).toBe('Dr Former (imported)');
    });

    test('an imported record can be corrected the normal way', async () => {
        const order = await Order.findOne({ externalId: 'OLD-2' }).lean();
        const url = `/api/v1/reports/${order.accession}/CBC`;
        const start = await agents.technician.post(`${url}/correct`).send({ reason: 'Transcription error in the old system' });
        expect(start.status).toBe(200);
        const report = await Report.findOne({ order: order._id }).lean();
        expect(report.status).toBe('draft');
        expect(report.versions).toHaveLength(2);
        // Open again, so it is on the worklist.
        const list = await agents.technician.get('/api/v1/orders');
        expect(list.body.map((o) => o.accession)).toContain(order.accession);
    });
});

test('the sample historical file imports, and again adds nothing', async () => {
    const { readFile } = await import('node:fs/promises');
    const text = await readFile(new URL('../../../docs/samples/historical-records.csv', import.meta.url), 'utf8');
    const meta = {
        columns: ['Old order ID', 'MRN', 'Surname', 'First name', 'Date of birth', 'Sex', 'Collected', 'Released', 'Verified by', 'Test', 'LOINC', 'Result', 'Units', 'Reference range', 'Flag'],
    };
    const first = await runHistorical(text, { name: 'historical-records.csv', meta });
    expect(first.items.map((o) => o.status ?? o.code)).toEqual(['imported', 'imported', 'failed']);
    expect(first.items[2].code).toBe('future_date');
    const fay = await Order.findOne({ externalId: 'OLD-2019-0001' }).lean();
    const values = (await Report.findOne({ order: fay._id }).lean()).versions[0].values;
    expect(Object.fromEntries(values.map((v) => [v.key, [v.flag, Boolean(v.flagComputed)]]))).toEqual({
        Hemoglobin: ['L', false],
        Hematocrit: ['N', true],
        Platelets: ['H', true],
    });
    const again = await runHistorical(text, { name: 'historical-records.csv', meta });
    expect(again.items.map((o) => o.code)).toEqual(['duplicate_external_id', 'duplicate_external_id', 'future_date']);
});

// On Vercel, the preview and import often reach an instance that never saw
// the upload: the items are read again from the kept file.
test('items are read again from the kept file when not in memory', async () => {
    const rows = [['OLD-40', '000340', 'Coldstart', 'Jo', '1970-01-01', 'F', '2019-05-01', '', '', 'CBC', 'Hemoglobin', '13', 'g/dL', '', '']];
    const start = await upload(agents.admin, csv(rows), { name: 'cold.csv' });
    expect(start.status).toBe(201);
    for (let i = 0; i < 3; i++) expect((await upload(agents.admin, csv(rows), { name: `push-${i}.csv` })).status).toBe(201);
    const id = start.body.batch._id;
    const preview = await agents.admin.post(`/api/v1/imports/${id}/preview`).send({ start: 0, count: 1 });
    expect(preview.body.items).toMatchObject([{ status: 'ready', rows: [2] }]);
    const done = await agents.admin.post(`/api/v1/imports/${id}/commit`).send({ start: 0, count: 1 });
    expect(done.body.items).toMatchObject([{ status: 'imported' }]);
    expect(await Order.countDocuments({ externalId: 'OLD-40' })).toBe(1);
});
