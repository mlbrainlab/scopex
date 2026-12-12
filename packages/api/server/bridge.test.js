// @vitest-environment node
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import request from 'supertest';
import { HEADERS, signRequest } from '@scopex/shared/bridge/sign';
import { startTestApp, PASSWORD } from './test-helpers.js';

// The lab bridge's side of the API: pairing, signed requests, analyzer
// messages, unmatched results and the message log. All data is synthetic.
let ctx, app, agents, AuditLog, Report, Message, UnmatchedResult, Bridge, verifyAuditLog;

beforeAll(async () => {
    ctx = await startTestApp();
    ({ app, agents } = ctx);
    ({ default: AuditLog } = await import('./models/AuditLog.js'));
    ({ default: Report } = await import('./models/Report.js'));
    ({ default: Message } = await import('./models/Message.ts'));
    ({ default: UnmatchedResult } = await import('./models/UnmatchedResult.ts'));
    ({ default: Bridge } = await import('./models/Bridge.ts'));
    ({ verifyAuditLog } = await import('./auditVerify.js'));
    expect((await agents.admin.post('/api/v1/panels/examples')).status).toBe(200);
}, 120_000);

afterAll(async () => {
    await ctx?.stop();
});

// ---------- Helpers ----------

const newKey = () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    return { privateKey, publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64') };
};

async function pairBridge(name = 'Lab PC') {
    const created = await agents.admin.post('/api/v1/bridges').send({ name });
    expect(created.status).toBe(201);
    const { privateKey, publicKey } = newKey();
    const res = await request(app).post('/api/v1/bridge/pair').send({ code: created.body.code, publicKey, version: 'test' });
    expect(res.status).toBe(200);
    return { id: res.body.bridgeId, key: privateKey, code: created.body.code };
}

// A request signed as the bridge would sign it.
function signed(bridge, method, path, body, { headers = {}, now } = {}) {
    const text = body === undefined ? '' : JSON.stringify(body);
    const h = { ...signRequest(bridge.key, bridge.id, method, path, text, now), ...headers };
    let r = request(app)[method.toLowerCase()](path).set(h);
    if (text) r = r.set('Content-Type', 'application/json').send(text);
    return r;
}

async function addInstrument(bridge, extra = {}) {
    const res = await agents.admin.post('/api/v1/instruments').send({
        name: `Analyzer ${randomUUID().slice(0, 6)}`,
        bridge: bridge.id,
        driver: 'hl7',
        transport: { kind: 'tcp-server', port: 5100 + Math.floor(Math.random() * 800) },
        ...extra,
    });
    expect(res.status).toBe(201);
    return res.body;
}

let seq = 0;
const person = () => ({ familyName: 'Bridgeman', givenName: `Ana${++seq}`, dob: '1980-05-17', sex: 'F', mrn: `BR-${seq}` });

async function receivedOrder({ panels = ['CBC'], receive = true } = {}) {
    const patient = person();
    const res = await agents.technician.post('/api/v1/orders').send({ patient, panels });
    expect(res.status).toBe(201);
    if (receive) for (const s of res.body.specimens) expect((await agents.technician.post(`/api/v1/specimens/${s._id}/receive`)).status).toBe(200);
    return { ...res.body, patientFields: patient };
}

let control = 0;
const CBC_FULL = [
    ['718-7^Hemoglobin^LN', 'NM', '13.4', 'g/dL'],
    ['789-8^Erythrocytes^LN', 'NM', '4.6', '×10¹²/L'],
    ['4544-3^Hematocrit^LN', 'NM', '41', '%'],
    ['787-2^MCV^LN', 'NM', '89', 'fL'],
    ['785-6^MCH^LN', 'NM', '29', 'pg'],
    ['786-4^MCHC^LN', 'NM', '33', 'g/dL'],
];
// An ORU^R01 as an analyzer sends it. obx: [code, type, value, unit, status].
function oru(sampleId, obx, { id = `C${++control}`, sent = '20261211093000', test = 'CBC', pid = '' } = {}) {
    return [
        `MSH|^~\\&|HEMA|LAB|SCOPEX|LAB|${sent}||ORU^R01^ORU_R01|${id}|P|2.5.1`,
        ...(pid ? [pid] : []),
        `OBR|1||${sampleId}|${test}^Blood count^L`,
        ...obx.map(([code, t, value, unit = '', status = 'F'], i) => `OBX|${i + 1}|${t}|${code}||${value}|${unit}|||||${status}`),
    ].join('\r');
}

const push = (bridge, instrument, raw, queueId = randomUUID()) =>
    signed(bridge, 'POST', '/api/v1/bridge/messages', { messages: [{ queueId, instrument: instrument._id, protocol: 'hl7', receivedAt: new Date().toISOString(), raw }] });

const report = async (order, code = 'CBC') => Report.findOne({ order: order.order._id, 'panel.code': code }).lean();
const barcodeOf = (order) => order.specimens[0].barcode;

// ---------- Upgrading from 3c ----------

describe('messages stored before Phase 4', () => {
    test('the old unique index goes, and old messages get their content key', async () => {
        const { migrateMessages } = await import('./models/Message.ts');
        await Message.collection.createIndex({ direction: 1, sender: 1, controlId: 1, sentAt: 1 }, { unique: true });
        await Message.collection.insertOne({ direction: 'in', channel: 'file', sender: 'OLD|LAB', controlId: 'M1', sentAt: '2026', sha256: 'x', raw: 'MSH', status: 'imported' });
        await migrateMessages();
        const names = (await Message.collection.indexes()).map((i) => i.name);
        expect(names).not.toContain('direction_1_sender_1_controlId_1_sentAt_1');
        const old = await Message.findOne({ controlId: 'M1' }).lean();
        expect(old.contentKey).toBe(['in', 'OLD|LAB', 'M1', '2026'].join('\u001f'));
        await migrateMessages();
    });
});

// ---------- Pairing and signatures ----------

describe('pairing', () => {
    test('only admins add bridges; the code works once', async () => {
        expect((await agents.technician.post('/api/v1/bridges').send({ name: 'X' })).status).toBe(403);
        expect((await agents.verifier.get('/api/v1/bridges')).status).toBe(403);
        const bridge = await pairBridge();
        const again = await request(app).post('/api/v1/bridge/pair').send({ code: bridge.code, publicKey: newKey().publicKey });
        expect(again.status).toBe(400);
        expect(again.body.code).toBe('bad_code');
        const list = await agents.admin.get('/api/v1/bridges');
        const row = list.body.find((b) => b._id === bridge.id);
        expect(row).toMatchObject({ paired: true, version: 'test' });
        expect(row.publicKey).toBeUndefined();
        expect(JSON.stringify(list.body)).not.toContain('codeHash');
        expect(await AuditLog.exists({ action: 'bridge.paired', entityId: bridge.id })).toBeTruthy();
    });

    test('an expired code is refused; a key that isn’t Ed25519 is refused', async () => {
        const created = await agents.admin.post('/api/v1/bridges').send({ name: 'Late' });
        await Bridge.updateOne({ _id: created.body.bridge._id }, { $set: { 'pairing.expiresAt': new Date(Date.now() - 1000) } });
        expect((await request(app).post('/api/v1/bridge/pair').send({ code: created.body.code, publicKey: newKey().publicKey })).body.code).toBe('bad_code');

        const fresh = await agents.admin.post(`/api/v1/bridges/${created.body.bridge._id}/pairing`);
        expect(fresh.status).toBe(200);
        const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
        const ec = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
        expect((await request(app).post('/api/v1/bridge/pair').send({ code: fresh.body.code, publicKey: ec })).body.code).toBe('bad_key');
    });
});

describe('signed requests', () => {
    let bridge;
    beforeAll(async () => {
        bridge = await pairBridge('Signer');
    });

    test('a correctly signed poll is accepted and records the heartbeat', async () => {
        const res = await signed(bridge, 'POST', '/api/v1/bridge/poll', { version: '0.1.0', queue: { pending: 3, oldestPendingAt: null }, instruments: [] });
        expect(res.status).toBe(200);
        expect(res.body.configVersion).toMatch(/^[0-9a-f]{16}$/);
        const stored = await Bridge.findById(bridge.id).lean();
        expect(stored.status.pending).toBe(3);
        expect(stored.lastSeenAt).toBeTruthy();
    });

    test('unsigned, tampered, late, replayed and unknown-key requests are refused', async () => {
        expect((await request(app).get('/api/v1/bridge/config')).body.code).toBe('unsigned');

        const body = { version: '1', queue: { pending: 0, oldestPendingAt: null }, instruments: [] };
        const headers = signRequest(bridge.key, bridge.id, 'POST', '/api/v1/bridge/poll', JSON.stringify(body));
        const tampered = await request(app)
            .post('/api/v1/bridge/poll')
            .set(headers)
            .set('Content-Type', 'application/json')
            .send(JSON.stringify({ ...body, queue: { pending: 99, oldestPendingAt: null } }));
        expect(tampered.body.code).toBe('bad_signature');

        const late = await signed(bridge, 'POST', '/api/v1/bridge/poll', body, { now: Date.now() - 10 * 60_000 });
        expect(late.body.code).toBe('clock_skew');

        const first = await request(app).post('/api/v1/bridge/poll').set(headers).set('Content-Type', 'application/json').send(JSON.stringify(body));
        expect(first.status).toBe(200);
        const replay = await request(app).post('/api/v1/bridge/poll').set(headers).set('Content-Type', 'application/json').send(JSON.stringify(body));
        expect(replay.body.code).toBe('replay');

        const other = { id: bridge.id, key: newKey().privateKey };
        expect((await signed(other, 'GET', '/api/v1/bridge/config')).body.code).toBe('bad_signature');

        // Signed for one path, sent to another.
        const wrongPath = signRequest(bridge.key, bridge.id, 'GET', '/api/v1/bridge/poll', '');
        expect((await request(app).get('/api/v1/bridge/config').set(wrongPath)).body.code).toBe('bad_signature');
    });

    test('a removed bridge is refused at once', async () => {
        const doomed = await pairBridge('Doomed');
        expect((await signed(doomed, 'GET', '/api/v1/bridge/config')).status).toBe(200);
        expect((await agents.admin.post(`/api/v1/bridges/${doomed.id}/revoke`)).status).toBe(200);
        const res = await signed(doomed, 'GET', '/api/v1/bridge/config');
        expect(res.status).toBe(401);
        expect(res.body.code).toBe('revoked');
        expect((await agents.admin.post(`/api/v1/bridges/${doomed.id}/pairing`)).status).toBe(409);
    });

    test('the config lists this bridge’s instruments, and its version follows changes', async () => {
        const one = await pairBridge('Configured');
        const before = (await signed(one, 'GET', '/api/v1/bridge/config')).body;
        expect(before.instruments).toEqual([]);
        const instrument = await addInstrument(one, { transport: { kind: 'tcp-client', host: '10.0.0.5', port: 6000 } });
        const after = (await signed(one, 'GET', '/api/v1/bridge/config')).body;
        expect(after.version).not.toBe(before.version);
        expect(after.instruments).toEqual([{ id: instrument._id, name: instrument.name, driver: 'hl7', transport: { kind: 'tcp-client', host: '10.0.0.5', port: 6000 }, active: true }]);
        // Another bridge's instruments aren't listed.
        expect((await signed(bridge, 'GET', '/api/v1/bridge/config')).body.instruments.map((i) => i.id)).not.toContain(instrument._id);
    });
});

// ---------- Instruments ----------

describe('instruments', () => {
    let bridge;
    beforeAll(async () => {
        bridge = await pairBridge('Instruments');
    });

    test('admins set them up; everyone can see them', async () => {
        const body = { name: 'Hema 1', bridge: bridge.id, driver: 'hl7', transport: { kind: 'tcp-server', port: 5001 } };
        expect((await agents.technician.post('/api/v1/instruments').send(body)).status).toBe(403);
        expect((await agents.verifier.post('/api/v1/instruments').send(body)).status).toBe(403);
        const created = await agents.admin.post('/api/v1/instruments').send(body);
        expect(created.status).toBe(201);
        expect(created.body).toMatchObject({ resultMode: 'draft', bridgeName: 'Instruments', connection: null });
        for (const role of ['technician', 'verifier']) expect((await agents[role].get('/api/v1/instruments')).status).toBe(200);
        expect((await agents.anonymous.get('/api/v1/instruments')).status).toBe(401);

        const clash = await agents.admin.post('/api/v1/instruments').send({ ...body, name: 'Hema 2' });
        expect(clash.status).toBe(409);
        expect(clash.body.code).toBe('port_in_use');
        expect(await AuditLog.exists({ action: 'instrument.created', entityId: created.body._id })).toBeTruthy();
    });

    test('code maps must name real tests and results', async () => {
        const base = { name: 'Mapped', bridge: bridge.id, driver: 'hl7', transport: { kind: 'tcp-server', port: 5002 } };
        const bad = await agents.admin.post('/api/v1/instruments').send({ ...base, codeMap: [{ code: 'HGB', panel: 'CBC', analyte: 'Nope' }] });
        expect(bad.body.code).toBe('unknown_analyte');
        const twice = await agents.admin.post('/api/v1/instruments').send({ ...base, codeMap: [{ code: 'HGB', panel: 'CBC', analyte: 'Hemoglobin' }, { code: 'hgb', panel: 'CBC', analyte: 'Hemoglobin' }] });
        expect(twice.body.code).toBe('duplicate_code');
        const ok = await agents.admin.post('/api/v1/instruments').send({ ...base, codeMap: [{ code: 'HGB', panel: 'cbc', analyte: 'Hemoglobin' }] });
        expect(ok.status).toBe(201);
        const updated = await agents.admin.put(`/api/v1/instruments/${ok.body._id}`).send({ ...base, resultMode: 'review', codeMap: [] });
        expect(updated.body).toMatchObject({ resultMode: 'review', codeMap: [] });
        const row = await AuditLog.findOne({ action: 'instrument.updated', entityId: ok.body._id }).lean();
        expect(row.details.fields.sort()).toEqual(['codeMap', 'resultMode']);
    });

    test('heartbeat states show on the instrument', async () => {
        const instrument = await addInstrument(bridge);
        const since = new Date().toISOString();
        await signed(bridge, 'POST', '/api/v1/bridge/poll', { version: '1', queue: { pending: 0, oldestPendingAt: null }, instruments: [{ id: instrument._id, state: 'connected', detail: '', since }] });
        const res = await agents.technician.get(`/api/v1/instruments/${instrument._id}`);
        expect(res.body.connection).toMatchObject({ state: 'connected' });
    });
});

// ---------- Messages from analyzers ----------

describe('analyzer results', () => {
    let bridge, draft, review;
    beforeAll(async () => {
        bridge = await pairBridge('Results');
        draft = await addInstrument(bridge, { qcPrefixes: ['QC'] });
        review = await addInstrument(bridge, { resultMode: 'review' });
    });

    test('results land as a draft, entered by the analyzer, matched by barcode', async () => {
        const order = await receivedOrder();
        const res = await push(bridge, draft, oru(barcodeOf(order), CBC_FULL));
        expect(res.status).toBe(200);
        expect(res.body.outcomes[0]).toMatchObject({ status: 'matched' });
        const r = await report(order);
        expect(r.status).toBe('draft');
        const version = r.versions.at(-1);
        expect(version.editors).toEqual([{ id: `instrument:${draft._id}`, name: `${draft.name} (analyzer)` }]);
        expect(version.source).toMatchObject({ kind: 'instrument', instrument: draft.name });
        const message = await Message.findOne({ queueId: res.body.outcomes[0].queueId }).lean();
        expect(message).toMatchObject({ status: 'matched', channel: 'instrument', accessions: [order.order.accession], counts: { results: 6, matched: 6, unmatched: 0, qc: 0 } });
        expect(version.source.batch).toBe(String(message._id));

        // One audit row for the request, with counts and no values.
        const row = await AuditLog.findOne({ action: 'instrument.results_received', entityId: bridge.id }).sort({ seq: -1 }).lean();
        expect(row.details).toMatchObject({ messages: 1, matched: 6, results: 6 });
        // Without the time and hashes, which may contain any digits.
        const { at, hash, prevHash, ...said } = row;
        expect(JSON.stringify(said)).not.toContain('13.4');
    });

    test('“straight to review”: complete, final results go to the verifiers, who can verify them', async () => {
        const order = await receivedOrder();
        expect((await push(bridge, review, oru(barcodeOf(order), CBC_FULL))).body.outcomes[0].status).toBe('matched');
        const r = await report(order);
        expect(r.status).toBe('awaiting_review');
        expect(r.versions.at(-1).enteredBy).toEqual({ id: `instrument:${review._id}`, name: `${review.name} (analyzer)` });
        expect((await agents.verifier.post(`/api/v1/reports/${order.order.accession}/CBC/verify`).send({ password: PASSWORD })).status).toBe(200);
    });

    test('a verifier who changed an analyzer’s results can’t verify them; another person can', async () => {
        const order = await receivedOrder();
        await push(bridge, draft, oru(barcodeOf(order), CBC_FULL));
        const values = Object.fromEntries((await report(order)).versions.at(-1).values.map((v) => [v.key, v.value]));
        const hb = Object.keys(values).find((k) => values[k] === '13.4');
        const submitted = await agents.verifier.post(`/api/v1/reports/${order.order.accession}/CBC/submit`).send({ values: { ...values, [hb]: '13.5' } });
        expect(submitted.status).toBe(200);
        const r = await report(order);
        expect(r.versions.at(-1).editors.map((e) => e.name)).toEqual([`${draft.name} (analyzer)`, 'Test verifier']);
        const own = await agents.verifier.post(`/api/v1/reports/${order.order.accession}/CBC/verify`).send({ password: PASSWORD });
        expect(own.status).toBe(403);
        expect(own.body.code).toBe('same_person');
        expect((await agents.admin.post(`/api/v1/reports/${order.order.accession}/CBC/verify`).send({ password: PASSWORD })).status).toBe(200);
    });

    test('incomplete or preliminary results stay drafts even on a review instrument', async () => {
        const partial = await receivedOrder();
        await push(bridge, review, oru(barcodeOf(partial), CBC_FULL.slice(0, 2)));
        expect((await report(partial)).status).toBe('draft');

        const prelim = await receivedOrder();
        await push(bridge, review, oru(barcodeOf(prelim), CBC_FULL.map((r, i) => (i === 2 ? [...r, 'P'] : r))));
        expect((await report(prelim)).status).toBe('draft');
    });

    test('a re-sent delivery returns the same outcome; an analyzer’s repeat is a duplicate', async () => {
        const order = await receivedOrder();
        const raw = oru(barcodeOf(order), CBC_FULL.slice(0, 1));
        const queueId = randomUUID();
        const first = await push(bridge, draft, raw, queueId);
        const again = await push(bridge, draft, raw, queueId);
        expect(again.body.outcomes).toEqual(first.body.outcomes);
        expect(await Message.countDocuments({ queueId })).toBe(1);

        const repeat = await push(bridge, draft, raw);
        expect(repeat.body.outcomes[0].status).toBe('duplicate');
        const stored = await Message.findOne({ queueId: repeat.body.outcomes[0].queueId }).lean();
        expect(stored.contentKey).toBeUndefined();
        expect(stored.duplicateOf).toBeTruthy();
        expect(stored.specimenIds).toEqual([barcodeOf(order)]);
    });

    test('a different message under the same control ID and time is kept as an error to look at', async () => {
        const order = await receivedOrder();
        await push(bridge, draft, oru(barcodeOf(order), CBC_FULL.slice(0, 1), { id: 'SAME', sent: '20261211100000' }));
        const other = await push(bridge, draft, oru(barcodeOf(order), [['718-7^Hemoglobin^LN', 'NM', '9.9', 'g/dL']], { id: 'SAME', sent: '20261211100000' }));
        expect(other.body.outcomes[0]).toMatchObject({ status: 'error', code: 'message_differs' });
        expect((await report(order)).versions.at(-1).values.find((v) => v.key === 'Hemoglobin').value).toBe('13.4');
    });

    test('an analyzer’s own codes are mapped first; QC samples are kept but never matched', async () => {
        const mapped = await addInstrument(bridge, { codeMap: [{ code: 'HGB', panel: 'CBC', analyte: 'Hemoglobin' }, { code: 'HEMA', panel: 'CBC' }] });
        const order = await receivedOrder();
        const res = await push(bridge, mapped, oru(barcodeOf(order), [['HGB', 'NM', '12.1', 'g/dL']], { test: 'HEMA' }));
        expect(res.body.outcomes[0].status).toBe('matched');
        expect((await report(order)).versions.at(-1).values.find((v) => v.key === 'Hemoglobin').value).toBe('12.1');

        const qc = await push(bridge, draft, oru('QC-LOW-1', CBC_FULL));
        expect(qc.body.outcomes[0].status).toBe('qc');
        expect(await UnmatchedResult.countDocuments({ specimenId: 'QC-LOW-1' })).toBe(0);
    });

    test('unreadable messages, other message types and unknown instruments are recorded as errors', async () => {
        expect((await push(bridge, draft, 'not hl7 at all')).body.outcomes[0]).toMatchObject({ status: 'error', code: 'not_hl7' });
        const adt = `MSH|^~\\&|HEMA|LAB|SCOPEX|LAB|20261211||ADT^A01|X1|P|2.5.1\rPID|1||1`;
        expect((await push(bridge, draft, adt)).body.outcomes[0]).toMatchObject({ status: 'error', code: 'not_oru' });
        const elsewhere = await addInstrument(await pairBridge('Elsewhere'));
        expect((await push(bridge, elsewhere, oru('1', CBC_FULL))).body.outcomes[0]).toMatchObject({ status: 'error', code: 'unknown_instrument' });
    });

    test('a unit that isn’t the catalogue’s is unmatched, not converted', async () => {
        const order = await receivedOrder();
        const res = await push(bridge, draft, oru(barcodeOf(order), [['718-7^Hemoglobin^LN', 'NM', '134', 'g/L']]));
        expect(res.body.outcomes[0]).toMatchObject({ status: 'unmatched', code: 'unit_mismatch' });
        expect(await report(order)).toBeNull();
    });
});

// ---------- Unmatched results ----------

describe('unmatched results', () => {
    let bridge, instrument;
    beforeAll(async () => {
        bridge = await pairBridge('Unmatched');
        instrument = await addInstrument(bridge);
    });

    test('a specimen not yet received waits; reprocessing after receipt matches it', async () => {
        const order = await receivedOrder({ receive: false });
        const res = await push(bridge, instrument, oru(barcodeOf(order), CBC_FULL));
        expect(res.body.outcomes[0]).toMatchObject({ status: 'unmatched', code: 'specimen_not_received' });
        const list = await agents.technician.get('/api/v1/unmatched');
        const item = list.body.find((u) => u.specimenId === barcodeOf(order));
        expect(item).toMatchObject({ status: 'open', instrumentName: instrument.name, code: 'specimen_not_received' });
        expect(item.patient).toBeUndefined();
        expect((await agents.technician.get('/api/v1/unmatched/count')).body.open).toBeGreaterThan(0);

        const early = await agents.technician.post(`/api/v1/unmatched/${item._id}/reprocess`);
        expect(early.body).toMatchObject({ matched: false, code: 'specimen_not_received' });

        for (const s of order.specimens) await agents.technician.post(`/api/v1/specimens/${s._id}/receive`);
        const later = await agents.technician.post(`/api/v1/unmatched/${item._id}/reprocess`);
        expect(later.body).toMatchObject({ matched: true, accession: order.order.accession });
        expect((await report(order)).versions.at(-1).editors[0].id).toBe(`instrument:${instrument._id}`);
        expect(await UnmatchedResult.findById(item._id).lean()).toMatchObject({ status: 'resolved', accession: order.order.accession });
        expect((await Message.findOne({ queueId: res.body.outcomes[0].queueId }).lean()).status).toBe('resolved');
        expect((await agents.technician.post(`/api/v1/unmatched/${item._id}/reprocess`)).status).toBe(409);
    });

    test('assigning by hand: the patient check still applies, and whoever assigns counts as entering', async () => {
        const order = await receivedOrder();
        const stranger = `PID|1||NOPE-1^^^HOSP^MR||Other^Person||19700101|M`;
        const res = await push(bridge, instrument, oru('LOST-TUBE-1', CBC_FULL, { pid: stranger }));
        expect(res.body.outcomes[0]).toMatchObject({ status: 'unmatched', code: 'order_not_found' });
        const item = await UnmatchedResult.findOne({ specimenId: 'LOST-TUBE-1' }).lean();
        const wrong = await agents.admin.post(`/api/v1/unmatched/${item._id}/assign`).send({ accession: order.order.accession });
        expect(wrong.status).toBe(409);
        expect(wrong.body.code).toBe('wrong_patient');

        const p = order.patientFields;
        const right = `PID|1||${p.mrn}^^^HOSP^MR||${p.familyName}^${p.givenName}||${p.dob.replaceAll('-', '')}|F`;
        const res2 = await push(bridge, instrument, oru('LOST-TUBE-2', CBC_FULL, { pid: right }));
        const item2 = await UnmatchedResult.findOne({ specimenId: 'LOST-TUBE-2' }).lean();
        expect(res2.body.outcomes[0].status).toBe('unmatched');
        const ok = await agents.admin.post(`/api/v1/unmatched/${item2._id}/assign`).send({ accession: order.order.accession });
        expect(ok.status).toBe(200);
        const r = await report(order);
        expect(r.versions.at(-1).editors.map((e) => e.name)).toEqual(['Test admin']);
        expect(await AuditLog.exists({ action: 'unmatched.assigned', entityId: String(item2._id) })).toBeTruthy();
    });

    test('discarding needs a reason and is audited', async () => {
        await push(bridge, instrument, oru('LOST-TUBE-3', CBC_FULL));
        const item = await UnmatchedResult.findOne({ specimenId: 'LOST-TUBE-3' }).lean();
        expect((await agents.technician.post(`/api/v1/unmatched/${item._id}/discard`).send({ reason: '' })).status).toBe(400);
        expect((await agents.technician.post(`/api/v1/unmatched/${item._id}/discard`).send({ reason: 'Tube broke, rerun' })).status).toBe(200);
        expect((await UnmatchedResult.findById(item._id).lean()).status).toBe('discarded');
        const row = await AuditLog.findOne({ action: 'unmatched.discarded', entityId: String(item._id) }).lean();
        expect(JSON.stringify(row)).not.toContain('Tube broke');
    });

    test('results after submission wait until a correction is started', async () => {
        const order = await receivedOrder();
        const review = await addInstrument(bridge, { resultMode: 'review' });
        await push(bridge, review, oru(barcodeOf(order), CBC_FULL));
        const rerun = await push(bridge, review, oru(barcodeOf(order), CBC_FULL.slice(0, 1).map(([c, t, , u]) => [c, t, '13.9', u])));
        expect(rerun.body.outcomes[0]).toMatchObject({ status: 'unmatched', code: 'awaiting_review' });
    });
});

// ---------- The message log ----------

describe('message log', () => {
    let bridge, instrument, queueId;
    beforeAll(async () => {
        bridge = await pairBridge('Log');
        instrument = await addInstrument(bridge);
        const order = await receivedOrder();
        queueId = (await push(bridge, instrument, oru(barcodeOf(order), CBC_FULL, { pid: 'PID|1||SECRET-MRN^^^H^MR||Hidden^Name||19800517|F' }))).body.outcomes[0].queueId;
    });

    test('everyone sees what a message held, without patient identity; only admins open the raw text', async () => {
        const list = await agents.technician.get('/api/v1/messages').query({ instrument: instrument._id });
        expect(list.status).toBe(200);
        const row = list.body.messages[0];
        expect(row).toMatchObject({ instrumentName: instrument.name, status: 'unmatched' });
        expect(row.raw).toBeUndefined();

        const detail = await agents.technician.get(`/api/v1/messages/${row._id}`);
        expect(detail.body.summary.parts[0].results[0]).toMatchObject({ code: '718-7', value: '13.4', unit: 'g/dL', status: 'F' });
        expect(JSON.stringify(detail.body)).not.toContain('SECRET-MRN');
        expect(detail.body.unmatched).toHaveLength(1);

        expect((await agents.technician.get(`/api/v1/messages/${row._id}/raw`)).status).toBe(403);
        expect((await agents.verifier.get(`/api/v1/messages/${row._id}/raw`)).status).toBe(403);
        const raw = await agents.admin.get(`/api/v1/messages/${row._id}/raw`);
        expect(raw.body.raw).toContain('SECRET-MRN');
        expect(await AuditLog.exists({ action: 'message.raw_viewed', entityId: String(row._id) })).toBeTruthy();
        expect((await Message.findOne({ queueId }).lean()).status).toBe('unmatched');
    });

    test('the audit chain is intact after all of this', async () => {
        const r = await verifyAuditLog();
        expect(r).toMatchObject({ ok: true, problemCount: 0 });
    });
});

// ---------- ASTM analyzers ----------

// An ASTM E1394 result message. results: [code, value, unit, status].
function astm(sampleId, results, { sent = '20261211093000', patient = 'P|1', action = 'N', test = 'CBC' } = {}) {
    return [
        `H|\\^&|||HEMA-ASTM^1.0|||||||P|LIS2-A2|${sent}`,
        patient,
        `O|1|${sampleId}||^^^${test}|R||||||${action}`,
        ...results.map(([code, value, unit, status = 'F'], i) => `R|${i + 1}|^^^${code}|${value}|${unit}||||${status}`),
        'L|1|N',
    ].join('\r');
}
const CBC_ASTM = [
    ['718-7', '13.4', 'g/dL'],
    ['789-8', '4.6', '10*12/L'],
    ['4544-3', '41', '%'],
    ['787-2', '89', 'fL'],
    ['785-6', '29', 'pg'],
    ['786-4', '33', 'g/dL'],
];
const pushAstm = (bridge, instrument, raw, { queueId = randomUUID(), at = new Date() } = {}) =>
    signed(bridge, 'POST', '/api/v1/bridge/messages', { messages: [{ queueId, instrument: instrument._id, protocol: 'astm', receivedAt: at.toISOString(), raw }] });

describe('ASTM analyzers', () => {
    let bridge, chem;
    beforeAll(async () => {
        bridge = await pairBridge('ASTM');
        chem = await addInstrument(bridge, { driver: 'astm' });
    });

    test('results land as a draft; ASCII powers of ten match the catalogue’s unit', async () => {
        const order = await receivedOrder();
        const res = await pushAstm(bridge, chem, astm(barcodeOf(order), CBC_ASTM));
        expect(res.body.outcomes[0]).toMatchObject({ status: 'matched' });
        const r = await report(order);
        expect(r.status).toBe('draft');
        expect(r.versions.at(-1).values.find((v) => v.key === 'Red blood cells').value).toBe('4.6');
        const message = await Message.findOne({ queueId: res.body.outcomes[0].queueId }).lean();
        expect(message).toMatchObject({ protocol: 'astm', type: 'ASTM', sender: 'HEMA-ASTM', specimenIds: [barcodeOf(order)], counts: { results: 6, matched: 6 } });

        const detail = await agents.technician.get(`/api/v1/messages/${message._id}`);
        expect(detail.body.summary.parts[0]).toMatchObject({ specimenIds: [barcodeOf(order)], test: 'CBC' });
        expect(detail.body.summary.parts[0].results[1]).toMatchObject({ code: '789-8', value: '4.6', unit: '10*12/L', status: 'F' });
    });

    test('the same records again within minutes, with a new header time, are a repeat', async () => {
        const order = await receivedOrder();
        const first = await pushAstm(bridge, chem, astm(barcodeOf(order), CBC_ASTM, { sent: '20261211100000' }));
        expect(first.body.outcomes[0].status).toBe('matched');
        const again = await pushAstm(bridge, chem, astm(barcodeOf(order), CBC_ASTM, { sent: '20261211100105' }), { at: new Date(Date.now() + 65_000) });
        expect(again.body.outcomes[0].status).toBe('duplicate');
    });

    test('the same records sent on purpose later (after the specimen is received) are processed', async () => {
        const order = await receivedOrder({ receive: false });
        const first = await pushAstm(bridge, chem, astm(barcodeOf(order), CBC_ASTM));
        expect(first.body.outcomes[0].status).toBe('unmatched');
        for (const s of order.specimens) expect((await agents.technician.post(`/api/v1/specimens/${s._id}/receive`)).status).toBe(200);
        const later = await pushAstm(bridge, chem, astm(barcodeOf(order), CBC_ASTM), { at: new Date(Date.now() + 15 * 60_000) });
        expect(later.body.outcomes[0].status).toBe('matched');
        expect((await report(order)).status).toBe('draft');
    });

    test('QC by action code Q is never matched; preliminary results stay drafts; X is no result', async () => {
        const qc = await pushAstm(bridge, chem, astm('LOW-CONTROL-7', CBC_ASTM, { action: 'Q' }));
        expect(qc.body.outcomes[0].status).toBe('qc');
        expect(await UnmatchedResult.countDocuments({ specimenId: 'LOW-CONTROL-7' })).toBe(0);

        const review = await addInstrument(bridge, { driver: 'astm', resultMode: 'review' });
        const order = await receivedOrder();
        const rows = CBC_ASTM.map(([c, v, u], i) => [c, v, u, i === 0 ? 'P' : 'F']);
        expect((await pushAstm(bridge, review, astm(barcodeOf(order), [...rows, ['777-3', '', '10*9/L', 'X']]))).body.outcomes[0].status).toBe('matched');
        expect((await report(order)).status).toBe('draft');
    });

    test('a patient record that names someone else sends the results to unmatched', async () => {
        const order = await receivedOrder();
        const res = await pushAstm(bridge, chem, astm(barcodeOf(order), CBC_ASTM, { patient: 'P|1|OTHER-MRN|||Someone^Else||19700101|M' }));
        expect(res.body.outcomes[0].status).toBe('unmatched');
        expect((await report(order))?.versions?.length ?? 0).toBe(0);
    });

    test('an unreadable ASTM message is recorded as an error', async () => {
        const res = await pushAstm(bridge, chem, 'not astm at all');
        expect(res.body.outcomes[0]).toMatchObject({ status: 'error', code: 'no_header' });
    });

    test('serial ports: set up per bridge, one instrument per port', async () => {
        const serial = { kind: 'serial', path: '/dev/ttyUSB7', baudRate: 9600, dataBits: 7, parity: 'even', stopBits: 1 };
        const one = await addInstrument(bridge, { driver: 'astm', transport: serial });
        expect(one.transport).toMatchObject(serial);
        const clash = await agents.admin.post('/api/v1/instruments').send({ name: 'Second', bridge: bridge.id, driver: 'astm', transport: serial });
        expect(clash.status).toBe(409);
        const config = await signed(bridge, 'GET', '/api/v1/bridge/config');
        expect(config.body.instruments.find((i) => i.id === one._id).transport).toEqual(serial);
    });
});

describe('host query', () => {
    let bridge, other, analyzer;
    beforeAll(async () => {
        bridge = await pairBridge('Host query');
        other = await pairBridge('Another lab');
        await addInstrument(other, { driver: 'astm' });
        analyzer = await addInstrument(bridge, {
            driver: 'astm',
            hostQuery: true,
            codeMap: [
                { code: 'HGB', panel: 'CBC', analyte: 'Hemoglobin' },
                { code: 'WBC', panel: 'CBC', analyte: 'White blood cells' },
                { code: 'FULLCBC', panel: 'CBC' },
            ],
        });
    });

    test('ASTM and HL7 analyzers ask; the config carries the analyzer’s codes', async () => {
        const hl7 = await agents.admin.post('/api/v1/instruments').send({ name: 'HL7 asks', bridge: bridge.id, driver: 'hl7', hostQuery: true, transport: { kind: 'tcp-server', port: 5999 } });
        expect(hl7.status).toBe(201);
        const config = await signed(bridge, 'GET', '/api/v1/bridge/config');
        expect(config.body.instruments.find((i) => i.id === analyzer._id)).toMatchObject({ hostQuery: true, orderCodes: { CBC: ['FULLCBC'] } });
        expect(config.body.instruments.find((i) => i.id === hl7.body._id)).toMatchObject({ driver: 'hl7', hostQuery: true });
        // Not left running: later tests count this bridge's instruments.
        expect((await agents.admin.put(`/api/v1/instruments/${hl7.body._id}`).send({ name: 'HL7 asks', bridge: bridge.id, driver: 'hl7', hostQuery: true, active: false, transport: { kind: 'tcp-server', port: 5999 } })).status).toBe(200);
    });

    test('the bridge’s order cache: open orders for its analyzers’ tests, only the fields needed', async () => {
        const poll = (b) => signed(b, 'POST', '/api/v1/bridge/poll', { version: 'test', queue: { pending: 0, oldestPendingAt: null }, instruments: [] });
        expect((await poll(other)).body.ordersStamp).toBeUndefined();
        const before = (await poll(bridge)).body.ordersStamp;
        expect(before).toMatch(/^[0-9a-f]{16}$/);

        const cbc = await receivedOrder();
        const notReceived = await receivedOrder({ receive: false });
        const otherTest = await receivedOrder({ panels: ['BIOCHEM'] });
        expect((await poll(bridge)).body.ordersStamp).not.toBe(before);

        const res = await signed(bridge, 'GET', '/api/v1/bridge/orders');
        expect(res.status).toBe(200);
        const mine = res.body.orders.find((o) => o.accession === cbc.order.accession);
        expect(mine).toEqual({
            ids: [barcodeOf(cbc), cbc.order.accession],
            accession: cbc.order.accession,
            panels: ['CBC'],
            priority: 'routine',
            patient: { mrn: cbc.patientFields.mrn, familyName: 'Bridgeman', givenName: cbc.patientFields.givenName, dob: '1980-05-17', sex: 'F' },
        });
        const accessions = res.body.orders.map((o) => o.accession);
        expect(accessions).not.toContain(notReceived.order.accession);
        expect(accessions).not.toContain(otherTest.order.accession);
        const row = await AuditLog.findOne({ action: 'bridge.orders_fetched', entityId: bridge.id }).sort({ seq: -1 }).lean();
        expect(Object.keys(row.details)).toEqual(['orders']);
        expect(JSON.stringify(row)).not.toContain('Bridgeman');

        expect((await signed(other, 'GET', '/api/v1/bridge/orders')).body.orders).toEqual([]);
    });

    test('a live query by barcode or accession; another bridge can’t ask for this analyzer', async () => {
        const order = await receivedOrder();
        const ask = (b, ids) => signed(b, 'POST', '/api/v1/bridge/query', { instrument: analyzer._id, ids });
        const res = await ask(bridge, [barcodeOf(order), 'NOT-A-TUBE']);
        expect(res.status).toBe(200);
        expect(res.body.orders).toHaveLength(1);
        expect(res.body.orders[0]).toMatchObject({ accession: order.order.accession, panels: ['CBC'] });
        expect((await ask(bridge, [order.order.accession])).body.orders[0].ids).toContain(barcodeOf(order));
        expect((await ask(other, [barcodeOf(order)])).status).toBe(404);
        const row = await AuditLog.findOne({ action: 'instrument.host_query', entityId: analyzer._id }).sort({ seq: -1 }).lean();
        expect(row.details).toEqual({ asked: 1, found: 1 });

        // A cancelled order isn't run.
        expect((await agents.technician.post(`/api/v1/orders/${order.order.accession}/cancel`).send({ reason: 'Duplicate order' })).status).toBe(200);
        expect((await ask(bridge, [barcodeOf(order)])).body.orders).toEqual([]);
    });

    test('the audit chain is intact', async () => {
        expect(await verifyAuditLog()).toMatchObject({ ok: true, problemCount: 0 });
    });
});

describe('label printers', () => {
    let bridge, oldBridge, printer, OutboxJob, Specimen, jobTimings;
    const poll = (b, features = ['print']) => signed(b, 'POST', '/api/v1/bridge/poll', { version: 'test', features, queue: { pending: 0, oldestPendingAt: null }, instruments: [] });
    const ack = (b, id, body) => signed(b, 'POST', `/api/v1/bridge/jobs/${id}/ack`, body);
    const print = (ids, p = printer) => agents.technician.post(`/api/v1/printers/${p._id}/print`).send({ specimens: ids });

    beforeAll(async () => {
        ({ default: OutboxJob } = await import('./models/OutboxJob.ts'));
        ({ default: Specimen } = await import('./models/Specimen.js'));
        ({ jobTimings } = await import('./bridge/jobs.ts'));
        bridge = await pairBridge('Print PC');
        oldBridge = await pairBridge('Old PC');
    });

    test('admins set printers up; everyone sees them; one default', async () => {
        const body = { name: 'Reception Zebra', bridge: bridge.id, host: '10.0.0.50', dpi: 203, isDefault: true };
        expect((await agents.technician.post('/api/v1/printers').send(body)).status).toBe(403);
        expect((await agents.admin.post('/api/v1/printers').send({ ...body, host: 'x; rm -rf /' })).status).toBe(400);
        const res = await agents.admin.post('/api/v1/printers').send(body);
        expect(res.status).toBe(201);
        expect(res.body).toMatchObject({ port: 9100, isDefault: true, bridgeName: 'Print PC', bridgeCanPrint: false });
        printer = res.body;
        const second = await agents.admin.post('/api/v1/printers').send({ ...body, name: 'Lab Zebra', dpi: 300 });
        const list = (await agents.technician.get('/api/v1/printers')).body;
        expect(list.filter((p) => p.isDefault).map((p) => p.name)).toEqual(['Lab Zebra']);
        expect((await agents.admin.put(`/api/v1/printers/${printer._id}`).send(body)).body.isDefault).toBe(true);
        expect((await agents.admin.get(`/api/v1/printers`)).body.find((p) => p._id === second.body._id).isDefault).toBe(false);
        expect(await AuditLog.exists({ action: 'printer.created' })).toBeTruthy();
    });

    test('labels are queued; the job holds no patient details', async () => {
        const order = await receivedOrder();
        const res = await print([order.specimens[0]._id]);
        expect(res.status).toBe(201);
        expect(res.body).toMatchObject({ status: 'pending', labels: 1, printerName: 'Reception Zebra' });
        const stored = await OutboxJob.findById(res.body._id).lean();
        expect(JSON.stringify(stored)).not.toContain(order.patientFields.givenName);
        expect(Object.keys(stored)).not.toContain('payload');
        const created = await AuditLog.findOne({ action: 'print_job.created', entityId: res.body._id }).lean();
        expect(created.details).toMatchObject({ labels: 1 });
        // A bridge too old to print is given nothing, and its heartbeat says so.
        await OutboxJob.updateOne({ _id: res.body._id }, { $set: { bridge: oldBridge.id } });
        expect((await poll(oldBridge, [])).body.jobs).toEqual([]);
        expect((await OutboxJob.findById(res.body._id).lean()).status).toBe('pending');
        await OutboxJob.deleteOne({ _id: res.body._id });
    });

    test('the bridge gets the labels as ZPL; printed counts once, on its answer', async () => {
        const order = await receivedOrder();
        const id = order.specimens[0]._id;
        const job = (await print([id])).body;
        expect((await Specimen.findById(id).lean()).labelsPrinted).toBe(0);

        const first = await poll(bridge);
        expect(first.status).toBe(200);
        expect(first.body.jobs).toHaveLength(1);
        const sent = first.body.jobs[0];
        expect(sent).toMatchObject({ id: job._id, kind: 'print_labels', printer: { host: '10.0.0.50', port: 9100 }, labels: 1 });
        expect(sent.zpl).toContain(order.patientFields.familyName.toUpperCase());
        expect(sent.zpl).toContain(`^FD>;${order.specimens[0].barcode}^FS`);
        expect(sent.zpl).toContain('^PW400');
        // Not answered yet: the next poll sends it again, without a new attempt.
        const again = await poll(bridge);
        expect(again.body.jobs.map((j) => j.id)).toEqual([job._id]);
        expect((await OutboxJob.findById(job._id).lean()).attempts).toBe(1);
        expect((await agents.technician.get('/api/v1/printers')).body.find((p) => p._id === printer._id).bridgeCanPrint).toBe(true);

        // Another bridge can't answer for it.
        expect((await ack(oldBridge, job._id, { ok: true })).status).toBe(404);
        expect((await ack(bridge, job._id, { ok: true })).body.status).toBe('done');
        expect((await ack(bridge, job._id, { ok: true })).body.status).toBe('done');
        expect((await Specimen.findById(id).lean()).labelsPrinted).toBe(1);
        expect((await agents.technician.get(`/api/v1/print-jobs/${job._id}`)).body).toMatchObject({ status: 'done', printed: 1 });
        const done = await AuditLog.find({ action: 'print_job.done', entityId: job._id }).lean();
        expect(done).toHaveLength(1);
        expect(done[0].details).toEqual({ labels: 1 });
        expect((await poll(bridge)).body.jobs).toEqual([]);
    });

    test('a specimen rejected after queueing isn’t printed or counted', async () => {
        const a = await receivedOrder();
        const b = await receivedOrder();
        const job = (await print([a.specimens[0]._id, b.specimens[0]._id])).body;
        expect(job.labels).toBe(2);
        expect((await agents.technician.post(`/api/v1/specimens/${b.specimens[0]._id}/reject`).send({ reason: 'Haemolysed' })).status).toBe(200);
        const sent = (await poll(bridge)).body.jobs[0];
        expect(sent.labels).toBe(1);
        expect(sent.zpl).not.toContain(b.specimens[0].barcode);
        await ack(bridge, job._id, { ok: true });
        expect((await Specimen.findById(a.specimens[0]._id).lean()).labelsPrinted).toBe(1);
        expect((await Specimen.findById(b.specimens[0]._id).lean()).labelsPrinted).toBe(0);
    });

    test('a printer that fails is tried again later, then the job fails until someone retries it', async () => {
        const order = await receivedOrder();
        const job = (await print([order.specimens[0]._id])).body;
        await poll(bridge);
        expect((await ack(bridge, job._id, { ok: false, error: 'ECONNREFUSED' })).body.status).toBe('pending');
        // Not straight away.
        expect((await poll(bridge)).body.jobs).toEqual([]);
        const saved = { ...jobTimings };
        jobTimings.retryMs = 0;
        try {
            for (let attempt = 2; attempt <= 5; attempt++) {
                await OutboxJob.updateOne({ _id: job._id }, { $unset: { notBefore: 1 } });
                expect((await poll(bridge)).body.jobs.map((j) => j.id)).toEqual([job._id]);
                await ack(bridge, job._id, { ok: false, error: 'ECONNREFUSED' });
            }
        } finally {
            Object.assign(jobTimings, saved);
        }
        const failed = (await agents.technician.get(`/api/v1/print-jobs/${job._id}`)).body;
        expect(failed).toMatchObject({ status: 'failed', attempts: 5, lastError: 'ECONNREFUSED' });
        expect(await AuditLog.exists({ action: 'print_job.failed', entityId: job._id })).toBeTruthy();
        expect((await agents.technician.get('/api/v1/print-jobs?status=failed')).status).toBe(403);
        expect((await agents.admin.get('/api/v1/print-jobs?status=failed')).body.map((j) => j._id)).toContain(job._id);

        const retried = await agents.technician.post(`/api/v1/print-jobs/${job._id}/retry`);
        expect(retried.body).toMatchObject({ status: 'pending', attempts: 0 });
        expect((await agents.technician.post(`/api/v1/print-jobs/${job._id}/retry`)).status).toBe(409);
        expect((await agents.technician.post(`/api/v1/print-jobs/${job._id}/cancel`)).body.status).toBe('cancelled');
        expect((await poll(bridge)).body.jobs).toEqual([]);
        expect((await Specimen.findById(order.specimens[0]._id).lean()).labelsPrinted).toBe(0);
    });

    test('a lease that runs out is handed out again; a job left too long fails instead of printing late', async () => {
        const order = await receivedOrder();
        const job = (await print([order.specimens[0]._id])).body;
        await poll(bridge);
        await OutboxJob.updateOne({ _id: job._id }, { $set: { leaseUntil: new Date(Date.now() - 1000) } });
        expect((await poll(bridge)).body.jobs.map((j) => j.id)).toEqual([job._id]);
        expect((await OutboxJob.findById(job._id).lean()).attempts).toBe(2);
        await ack(bridge, job._id, { ok: true });

        const late = (await print([order.specimens[0]._id])).body;
        await OutboxJob.updateOne({ _id: late._id }, { $set: { queuedAt: new Date(Date.now() - 20 * 60_000) } });
        const read = (await agents.technician.get(`/api/v1/print-jobs/${late._id}`)).body;
        expect(read.status).toBe('failed');
        expect(read.lastError).toMatch(/in time/);
        expect((await poll(bridge)).body.jobs).toEqual([]);

        // Held by a bridge that went offline: when it comes back, the job fails rather than printing late.
        const held = (await print([order.specimens[0]._id])).body;
        await poll(bridge);
        await OutboxJob.updateOne({ _id: held._id }, { $set: { leaseUntil: new Date(Date.now() - 1000), queuedAt: new Date(Date.now() - 20 * 60_000) } });
        expect((await agents.technician.get(`/api/v1/print-jobs/${held._id}`)).body.status).toBe('failed');
        expect((await poll(bridge)).body.jobs).toEqual([]);
        // A bridge that did print it after all still says so, and it counts.
        const before = (await Specimen.findById(order.specimens[0]._id).lean()).labelsPrinted;
        expect((await ack(bridge, held._id, { ok: true })).body.status).toBe('done');
        expect((await Specimen.findById(order.specimens[0]._id).lean()).labelsPrinted).toBe(before + 1);
    });

    test('a printer whose bridge hasn’t said it can print is refused', async () => {
        const res = await agents.admin.post('/api/v1/printers').send({ name: 'Old bench', bridge: oldBridge.id, host: '10.0.0.51' });
        await poll(oldBridge, []);
        const order = await receivedOrder();
        expect((await print([order.specimens[0]._id], res.body)).body.code).toBe('bridge_outdated');
        await agents.admin.put(`/api/v1/printers/${res.body._id}`).send({ name: 'Old bench', bridge: oldBridge.id, host: '10.0.0.51', active: false });
    });

    test('labels too narrow for the barcode are refused', async () => {
        const order = await receivedOrder();
        expect((await agents.admin.put('/api/v1/settings').send({ label: { widthMm: 25 } })).status).toBe(200);
        try {
            expect((await print([order.specimens[0]._id])).body.code).toBe('label_too_narrow');
        } finally {
            await agents.admin.put('/api/v1/settings').send({ label: { widthMm: 50 } });
        }
    });

    test('the audit log holds counts, never label content, and still verifies', async () => {
        const rows = await AuditLog.find({ action: /^print_job\./ }).lean();
        expect(rows.length).toBeGreaterThan(5);
        expect(JSON.stringify(rows)).not.toMatch(/Bridgeman|\^XA/);
        expect((await verifyAuditLog()).ok).toBe(true);
    });
});

describe('pairing attempts', () => {
    test('ten wrong codes in a minute stop further attempts for a while', async () => {
        const { publicKey } = newKey();
        // Earlier tests used up a few attempts already.
        const codes = [];
        for (let i = 0; i < 10; i++) codes.push((await request(app).post('/api/v1/bridge/pair').send({ code: 'AAAA-BBBB-CCCC', publicKey })).body.code);
        expect(codes[0]).toBe('bad_code');
        expect(codes.at(-1)).toBe('rate_limited');
        const blocked = await request(app).post('/api/v1/bridge/pair').send({ code: 'AAAA-BBBB-CCCC', publicKey });
        expect(blocked.status).toBe(429);
    });
});

describe('the signed routes don’t accept a session', () => {
    test('a signed-in person can’t call the bridge API', async () => {
        const res = await agents.admin.get('/api/v1/bridge/config');
        expect(res.status).toBe(401);
        expect(res.headers[HEADERS.bridge]).toBeUndefined();
    });
});

