// @vitest-environment node
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { startTestApp } from './test-helpers.js';

// HL7 v2 result files. All messages and people are synthetic.
let ctx, agents, AuditLog, Report, Message, ImportRow;

beforeAll(async () => {
    ctx = await startTestApp();
    agents = ctx.agents;
    ({ default: AuditLog } = await import('./models/AuditLog.js'));
    ({ default: Report } = await import('./models/Report.js'));
    ({ default: Message } = await import('./models/Message.ts'));
    ({ ImportRow } = await import('./models/Import.ts'));
    expect((await agents.admin.post('/api/v1/panels/examples')).status).toBe(200);
}, 120_000);

afterAll(async () => {
    await ctx?.stop();
});

let seq = 0;
const person = () => ({ familyName: 'Hlseven', givenName: `Ida${++seq}`, dob: '1984-02-29', sex: 'F', mrn: `HL-${seq}` });

async function receivedOrder({ panels = ['CBC'], patient = person(), receive = true, sameAs } = {}) {
    const body = sameAs ? { patientId: sameAs.patient._id, panels } : { patient, panels };
    if (sameAs) patient = sameAs.patientFields;
    const res = await agents.technician.post('/api/v1/orders').send(body);
    expect(res.status).toBe(201);
    if (receive) for (const s of res.body.specimens) expect((await agents.technician.post(`/api/v1/specimens/${s._id}/receive`)).status).toBe(200);
    return { ...res.body, patientFields: patient };
}

let control = 0;
// An ORU^R01 for one order. obx: [code, type, value, unit, status].
function oru(order, obx, { id = `MSG${++control}`, sent = '20261211093000', obr3 = order.order.accession, obr2 = '', spm = '', test = 'CBC', pid, type = 'ORU^R01^ORU_R01' } = {}) {
    const p = order.patientFields;
    const pidSegment = pid ?? `PID|1||${p.mrn}^^^HOSP^MR||${p.familyName}^${p.givenName}||${p.dob.replaceAll('-', '')}|F`;
    return [
        `MSH|^~\\&|ANALYZER|LAB|SCOPEX|LAB|${sent}||${type}|${id}|P|2.5.1`,
        pidSegment,
        `OBR|1|${obr2}|${obr3}|${test}^Test^L`,
        ...(spm ? [`SPM|1|${spm}`] : []),
        ...obx.map(([code, t, value, unit = '', status = 'F'], i) => `OBX|${i + 1}|${t}|${code}||${value}|${unit}|||||${status}`),
    ].join('\r');
}

async function runImport(agent, messages, { options = {}, commit = true } = {}) {
    const items = messages.map((message, i) => ({ rows: [i + 1], message }));
    const start = await agent.post('/api/v1/imports').send({ kind: 'hl7', fileName: 'synthetic.hl7', rowCount: items.length, options });
    expect(start.status).toBe(201);
    const id = start.body.batch._id;
    const preview = await agent.post(`/api/v1/imports/${id}/preview`).send({ items });
    expect(preview.status).toBe(200);
    if (!commit) return { id, preview: preview.body.items };
    const withRevs = items.map((item, i) => ({ ...item, ...(preview.body.items[i].revs ? { revs: preview.body.items[i].revs } : {}) }));
    const done = await agent.post(`/api/v1/imports/${id}/commit`).send({ items: withRevs });
    expect(done.status).toBe(200);
    expect((await agent.post(`/api/v1/imports/${id}/finish`)).status).toBe(200);
    return { id, preview: preview.body.items, items: done.body.items };
}

const current = async (order, code = 'CBC') => {
    const report = await Report.findOne({ order: order.order._id, 'panel.code': code }).lean();
    return report && { ...report, version: report.versions.at(-1), byKey: Object.fromEntries(report.versions.at(-1).values.map((v) => [v.key, v])) };
};

const CBC = [
    ['718-7^Hemoglobin^LN', 'NM', '13.4', 'g/dL'],
    ['789-8^Erythrocytes^LN', 'NM', '4.6', '×10¹²/L'],
];

describe('ORU^R01 result files', () => {
    test('results matched by LOINC are merged into the order’s draft', async () => {
        const order = await receivedOrder();
        const r = await runImport(agents.technician, [oru(order, [...CBC, ['777-3^Platelets^LN', 'SN', '<^20', '×10⁹/L']])]);
        expect(r.preview[0]).toMatchObject({ status: 'ready', accession: order.order.accession, panels: ['CBC'] });
        expect(r.items[0]).toMatchObject({ status: 'imported' });
        const report = await current(order);
        expect(report.status).toBe('draft');
        expect(report.version.source).toMatchObject({ kind: 'hl7', batch: r.id });
        expect(report.byKey.Hemoglobin).toMatchObject({ value: '13.4', flag: 'N' });
        expect(report.byKey.Platelets).toMatchObject({ value: '<20', comparator: '<', num: 20, flag: 'LL' });
        const stored = await Message.findOne({ controlId: `MSG${control}` }).lean();
        expect(stored).toMatchObject({ direction: 'in', channel: 'file', sender: 'ANALYZER|LAB', sentAt: '20261211093000', accessions: [order.order.accession] });
        expect(stored.raw).toMatch(/^MSH\|/);
    });

    test('the order is found by OBR-3, OBR-2 or the specimen barcode in SPM-2', async () => {
        const [a, b] = [await receivedOrder(), await receivedOrder()];
        const barcode = b.specimens[0].barcode;
        const r = await runImport(agents.technician, [oru(a, CBC, { obr3: 'UNKNOWN', obr2: a.order.accession }), oru(b, CBC, { obr3: '', spm: barcode })]);
        expect(r.items.map((o) => [o.status, o.accession])).toEqual([
            ['imported', a.order.accession],
            ['imported', b.order.accession],
        ]);
    });

    test('a replay is skipped; the same key with a different body is flagged', async () => {
        const order = await receivedOrder();
        const message = oru(order, CBC, { id: 'REPLAY-1' });
        expect((await runImport(agents.technician, [message])).items[0].status).toBe('imported');
        // The same message again, saved with other line endings.
        const again = await runImport(agents.technician, [`\x0b${message.replaceAll('\r', '\r\n')}\r\n\x1c\r`]);
        expect(again.preview[0]).toMatchObject({ status: 'skip', code: 'duplicate_message' });
        expect(again.items[0]).toMatchObject({ status: 'skipped', code: 'duplicate_message' });
        const changed = await runImport(agents.technician, [message.replace('13.4', '13.9')]);
        expect(changed.items[0]).toMatchObject({ status: 'failed', code: 'message_differs' });
        // Another send time is another message.
        const later = await runImport(agents.technician, [message.replace('13.4', '13.9').replace('20261211093000', '20261211100000')]);
        expect(later.items[0]).toMatchObject({ status: 'imported' });
        expect((await current(order)).byKey.Hemoglobin.value).toBe('13.9');
    });

    test('a failed message isn’t recorded, so it imports once the cause is fixed', async () => {
        const order = await receivedOrder({ receive: false });
        const message = oru(order, CBC, { id: 'RETRY-1' });
        const first = await runImport(agents.technician, [message]);
        expect(first.items[0]).toMatchObject({ status: 'skipped', code: 'specimen_not_received' });
        expect(await Message.exists({ controlId: 'RETRY-1' })).toBeNull();
        for (const s of order.specimens) expect((await agents.technician.post(`/api/v1/specimens/${s._id}/receive`)).status).toBe(200);
        expect((await runImport(agents.technician, [message])).items[0].status).toBe('imported');
    });

    test('OBX-11: preliminary stays a draft, no-result statuses are noted, corrections need a draft', async () => {
        const order = await receivedOrder();
        const required = [...CBC, ['4544-3^Hct^LN', 'NM', '41', '%'], ['787-2^MCV^LN', 'NM', '89', 'fL'], ['785-6^MCH^LN', 'NM', '29.5', 'pg'], ['786-4^MCHC^LN', 'NM', '33', 'g/dL']];
        const prelim = await runImport(agents.technician, [oru(order, [...required.map((o, i) => (i === 0 ? [...o, 'P'] : o)), ['6690-2^WBC^LN', 'NM', '', '', 'X']])], { options: { submit: true } });
        expect(prelim.preview[0].warnings.map((w) => w.code)).toEqual(expect.arrayContaining(['preliminary', 'no_result']));
        expect(prelim.items[0].status).toBe('imported');
        expect((await current(order)).status).toBe('draft');

        const final = await runImport(agents.technician, [oru(order, required.map((o) => (o[0].startsWith('718') ? [o[0], 'NM', '13.6', 'g/dL', 'C'] : o)))], { options: { submit: true } });
        expect(final.items[0].status).toBe('imported');
        const report = await current(order);
        expect(report.status).toBe('awaiting_review');
        expect(report.byKey.Hemoglobin.value).toBe('13.6');
        // Waiting for review: a correction can't come in this way.
        const late = await runImport(agents.technician, [oru(order, [['718-7^Hemoglobin^LN', 'NM', '13.8', 'g/dL', 'C']])]);
        expect(late.items[0]).toMatchObject({ status: 'skipped', code: 'awaiting_review' });
    });

    test('value types: coded results by their text; unsupported types refused', async () => {
        const order = await receivedOrder({ panels: ['CULT'] });
        const gram = await runImport(agents.technician, [oru(order, [['Gram Stain', 'CWE', 'GN^Gram negative^L']], { test: 'CULT' })]);
        expect(gram.items[0].status).toBe('imported');
        expect((await current(order, 'CULT')).byKey['Gram Stain'].value).toBe('Gram negative');

        const cbc = await receivedOrder();
        const bad = await runImport(agents.technician, [oru(cbc, [['718-7', 'ED', 'PDF^Base64^xyz']]), oru(cbc, [['777-3', 'SN', '^1^:^128']])]);
        expect(bad.items.map((o) => o.code)).toEqual(['unsupported_type', 'unsupported_value']);
    });

    test('wrong patient and wrong unit are refused', async () => {
        const order = await receivedOrder();
        const other = await runImport(agents.technician, [
            oru(order, CBC, { pid: 'PID|1||SOMEONE-ELSE^^^HOSP^MR||Other^Person||19700101|M' }),
            oru(order, [['718-7^Hemoglobin^LN', 'NM', '134', 'g/L']]),
            oru(order, CBC, { pid: `PID|1||${order.patientFields.mrn}^^^HOSP^MR||Hlseven^${order.patientFields.givenName}||19850229|F` }),
        ]);
        expect(other.items.map((o) => o.code)).toEqual(['wrong_patient', 'unit_mismatch', 'bad_date']);
        expect(await Report.exists({ order: order.order._id })).toBeNull();
    });

    test('what isn’t an ORU^R01 with a control ID is refused with a reason', async () => {
        const order = await receivedOrder();
        const r = await runImport(agents.technician, [
            oru(order, CBC, { type: 'ADT^A01' }),
            oru(order, CBC, { id: '' }),
            'PID|1||nothing',
            'MSH|^~\\&|A|B|C|D|20261211||ORU^R01|X1|P|2.5\rOBX|1|NM|718-7||13|g/dL|||||F',
        ]);
        expect(r.items.map((o) => o.code)).toEqual(['not_oru', 'no_control_id', 'not_hl7', 'bad_message']);
    });

    test('one message for two orders keeps each order’s preview revision apart', async () => {
        const a = await receivedOrder();
        const b = await receivedOrder({ sameAs: a });
        const message = [oru(a, CBC), `OBR|2||${b.order.accession}|CBC^Test^L`, 'OBX|1|NM|718-7^Hemoglobin^LN||9.9|g/dL|||||F'].join('\r');
        // b's draft exists before the preview.
        expect((await agents.technician.put(`/api/v1/reports/${b.order.accession}/CBC`).send({ values: { MCV: '90' } })).status).toBe(200);
        const r = await runImport(agents.technician, [message]);
        expect(r.preview[0].revs).toEqual({ '0:CBC': 0, '1:CBC': 1 });
        expect(r.items[0]).toMatchObject({ status: 'imported', accession: `${a.order.accession}, ${b.order.accession}` });
        expect((await current(b)).byKey).toMatchObject({ Hemoglobin: { value: '9.9' }, MCV: { value: '90' } });
    });

    test('raw messages never reach the audit log or the import rows; the chain holds', async () => {
        const order = await receivedOrder();
        await runImport(agents.technician, [oru(order, [['718-7^Hemoglobin^LN', 'NM', '12.25', 'g/dL']], { id: 'PRIVATE-1' })]);
        // Without times and hashes, which may contain any digits.
        const audit = JSON.stringify((await AuditLog.find({ entity: 'import' }).lean()).map(({ at, hash, prevHash, ...said }) => said));
        const rows = JSON.stringify((await ImportRow.find().lean()).map(({ createdAt, updatedAt, ...said }) => said));
        for (const text of [audit, rows]) {
            expect(text).not.toMatch(/12\.25|Hlseven|MSH\||PRIVATE-1/);
        }
        const { verifyAuditLog } = await import('./auditVerify.js');
        expect(await verifyAuditLog()).toMatchObject({ ok: true, problemCount: 0 });
    });
});

// docs/samples/results.hl7, split as the browser splits it.
test('the sample HL7 file imports, and again adds nothing', async () => {
    const { readFile } = await import('node:fs/promises');
    const { splitMessages } = await import('@scopex/shared/hl7/file');
    const text = await readFile(new URL('../../../docs/samples/results.hl7', import.meta.url), 'utf8');
    const ada = await receivedOrder({ patient: { familyName: 'Sampleton', givenName: 'Ada', dob: '1984-02-29', sex: 'F', mrn: '000101' } });
    const ben = await receivedOrder({ patient: { familyName: 'Testwell', givenName: 'Ben', dob: '1990-11-05', sex: 'M', mrn: '000102' } });
    const split = splitMessages(text.replace('ACCESSION-1', ada.order.accession).replace('ACCESSION-2', ben.order.accession));
    expect(split).toMatchObject({ declaredCount: 2 });
    const first = await runImport(agents.technician, split.messages, { options: { submit: true } });
    expect(first.items.map((o) => o.status)).toEqual(['imported', 'imported']);
    expect((await current(ada)).status).toBe('awaiting_review');
    const b = await current(ben);
    // A preliminary result keeps the report a draft.
    expect(b.status).toBe('draft');
    expect(b.byKey.Platelets).toMatchObject({ value: '<20', flag: 'LL' });
    const again = await runImport(agents.technician, split.messages);
    expect(again.items.map((o) => o.code)).toEqual(['duplicate_message', 'duplicate_message']);
});
