// @vitest-environment node
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import request from 'supertest';
import { signRequest } from '@scopex/shared/bridge/sign';
import { startTestApp } from './test-helpers.js';

// EMR interfaces: orders in (ORM^O01, OML^O21) through the lab bridge. All
// data is synthetic.
let ctx, app, agents, AuditLog, Message, Order, Patient, verifyAuditLog;
let bridge, emr;

beforeAll(async () => {
    ctx = await startTestApp();
    ({ app, agents } = ctx);
    ({ default: AuditLog } = await import('./models/AuditLog.js'));
    ({ default: Message } = await import('./models/Message.ts'));
    ({ default: Order } = await import('./models/Order.js'));
    ({ default: Patient } = await import('./models/Patient.js'));
    ({ verifyAuditLog } = await import('./auditVerify.js'));
    expect((await agents.admin.post('/api/v1/panels/examples')).status).toBe(200);
    bridge = await pairBridge('Ward PC');
}, 120_000);

afterAll(async () => {
    await ctx?.stop();
});

async function pairBridge(name) {
    const created = await agents.admin.post('/api/v1/bridges').send({ name });
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const res = await request(app)
        .post('/api/v1/bridge/pair')
        .send({ code: created.body.code, publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), version: 'test' });
    expect(res.status).toBe(200);
    return { id: res.body.bridgeId, key: privateKey };
}

function signed(b, method, path, body) {
    const text = body === undefined ? '' : JSON.stringify(body);
    let r = request(app)[method.toLowerCase()](path).set(signRequest(b.key, b.id, method, path, text));
    if (text) r = r.set('Content-Type', 'application/json').send(text);
    return r;
}

const push = (raw, { endpoint = emr, queueId = randomUUID(), b = bridge } = {}) =>
    signed(b, 'POST', '/api/v1/bridge/messages', { messages: [{ queueId, channel: 'emr', instrument: endpoint._id, protocol: 'hl7', receivedAt: new Date().toISOString(), raw }] });

let control = 0;
let seq = 0;
const person = () => {
    seq += 1;
    return { mrn: `EMR-${seq}`, family: 'Wardley', given: `Noor${seq}`, dob: '19750302', sex: 'F' };
};
const pid = (p) => `PID|1||${p.mrn}^^^HOSP^MR~99${seq}^^^NAT^NI||${p.family}^${p.given}||${p.dob}|${p.sex}`;

// An order message as an EMR sends it. tests: [control, placer, code, priority].
function orm(p, tests, { id = `O${++control}`, type = 'ORM^O01', sender = 'HIS|GENERAL' } = {}) {
    const [app_, facility] = sender.split('|');
    const lines = [`MSH|^~\\&|${app_}|${facility}|SCOPEX|LAB|20261211101500||${type}|${id}|P|2.5.1`, pid(p), 'PV1|1|O|WARD3'];
    for (const [ctl, placer, code, prio = 'R'] of tests) {
        lines.push(`ORC|${ctl}|${placer}|||||^^^^^${prio}||20261211101500|||1234^Hale^Rosa`);
        lines.push(`OBR|1|${placer}||${code}^Test^L|||20261211100000`);
    }
    return lines.join('\r');
}

const orderOf = (accession) => agents.technician.get(`/api/v1/orders/${accession}`);

describe('EMR interfaces', () => {
    test('admins set them up; everyone sees them; ports don’t clash', async () => {
        const body = { name: 'General Hospital EMR', bridge: bridge.id, senderApp: 'HIS', ordersIn: { enabled: true, port: 6661, allowFrom: ['10.1.2.3'] }, codeMap: [{ code: 'FBC', panel: 'cbc' }] };
        expect((await agents.technician.post('/api/v1/endpoints').send(body)).status).toBe(403);
        expect((await agents.admin.post('/api/v1/endpoints').send({ ...body, codeMap: [{ code: 'X', panel: 'NOPE' }] })).body.code).toBe('unknown_panel');
        expect((await agents.admin.post('/api/v1/endpoints').send({ ...body, ordersIn: { enabled: true, port: 6661, allowFrom: ['not an ip'] } })).status).toBe(400);
        expect((await agents.admin.post('/api/v1/endpoints').send({ ...body, ordersIn: { enabled: true } })).status).toBe(400);
        const res = await agents.admin.post('/api/v1/endpoints').send(body);
        expect(res.status).toBe(201);
        expect(res.body).toMatchObject({ bridgeName: 'Ward PC', codeMap: [{ code: 'FBC', panel: 'CBC' }], problems: 0 });
        emr = res.body;
        expect((await agents.admin.post('/api/v1/endpoints').send({ ...body, name: 'Other' })).body.code).toBe('port_in_use');
        const inst = await agents.admin.post('/api/v1/instruments').send({ name: 'Clash', bridge: bridge.id, driver: 'hl7', transport: { kind: 'tcp-server', port: 6661 } });
        expect(inst.body.code).toBe('port_in_use');
        expect((await agents.verifier.get('/api/v1/endpoints')).body.map((e) => e.name)).toContain('General Hospital EMR');
        expect(await AuditLog.exists({ action: 'endpoint.created', entityId: emr._id })).toBeTruthy();
    });

    test('the bridge is told to listen, with the allowed addresses', async () => {
        const config = (await signed(bridge, 'GET', '/api/v1/bridge/config')).body;
        expect(config.endpoints).toEqual([{ id: emr._id, name: 'General Hospital EMR', active: true, ordersIn: { host: '', port: 6661, allowFrom: ['10.1.2.3'] } }]);
        // An older bridge isn't told of EMR orders it can't take.
        await signed(bridge, 'POST', '/api/v1/bridge/poll', { version: 'old', queue: { pending: 0, oldestPendingAt: null }, instruments: [] });
        expect((await agents.admin.get(`/api/v1/endpoints/${emr._id}`)).body.bridgeOutdated).toBe(true);
        await signed(bridge, 'POST', '/api/v1/bridge/poll', {
            version: 'test',
            features: ['print', 'emr-orders'],
            queue: { pending: 0, oldestPendingAt: null },
            instruments: [{ id: emr._id, state: 'listening', detail: '', since: new Date().toISOString() }],
        });
        expect((await agents.admin.get(`/api/v1/endpoints/${emr._id}`)).body).toMatchObject({ bridgeOutdated: false, connection: { state: 'listening' } });
    });
});

describe('orders in', () => {
    test('one order per message, its tests by code map or catalogue; urgent; the clinician', async () => {
        const p = person();
        const res = await push(orm(p, [['NW', 'PL-1', 'FBC', 'S'], ['NW', 'PL-2', 'BIOCHEM']]));
        expect(res.status).toBe(200);
        expect(res.body.outcomes[0]).toMatchObject({ status: 'matched' });
        const message = await Message.findOne({ endpoint: emr._id, controlId: `O${control}` }).lean();
        expect(message).toMatchObject({ channel: 'mllp', direction: 'in', type: 'ORM^O01', status: 'matched', counts: { results: 2, matched: 2, unmatched: 0 } });
        expect(message.accessions).toHaveLength(1);
        const order = (await orderOf(message.accessions[0])).body;
        expect(order.order).toMatchObject({ source: 'hl7', priority: 'urgent', clinician: 'Rosa Hale' });
        expect(order.order.panels.map((x) => x.code)).toEqual(['CBC', 'BIOCHEM']);
        expect(order.order.placerTests).toEqual([
            { panel: 'CBC', placer: 'PL-1', code: 'FBC' },
            { panel: 'BIOCHEM', placer: 'PL-2', code: 'BIOCHEM' },
        ]);
        expect(order.patient).toMatchObject({ mrn: p.mrn, familyName: 'Wardley', givenName: p.given, dob: '1975-03-02', sex: 'F' });
        const audit = await AuditLog.findOne({ action: 'emr.orders_received' }).sort({ _id: -1 }).lean();
        expect(audit.details).toEqual({ messages: 1, created: 1, cancelled: 0, problems: 0 });
        expect(JSON.stringify(audit)).not.toContain(p.given);
        expect(await AuditLog.exists({ action: 'order.create', entityId: message.accessions[0], 'actor.id': `endpoint:${emr._id}` })).toBeTruthy();
    });

    test('the same message again is a duplicate; a re-sent delivery returns its outcome', async () => {
        const p = person();
        const raw = orm(p, [['NW', 'PL-10', 'CBC']]);
        const queueId = randomUUID();
        expect((await push(raw, { queueId })).body.outcomes[0].status).toBe('matched');
        expect((await push(raw, { queueId })).body.outcomes[0].status).toBe('matched');
        expect((await push(raw)).body.outcomes[0].status).toBe('duplicate');
        expect(await Order.countDocuments({ placerKeys: `${emr._id}:PL-10` })).toBe(1);
    });

    test('a later message with a new test is a new order; a test sent again isn’t ordered twice', async () => {
        const p = person();
        await push(orm(p, [['NW', 'PL-20', 'CBC']]));
        const res = await push(orm(p, [['NW', 'PL-20', 'CBC'], ['NW', 'PL-21', 'BIOCHEM']]));
        expect(res.body.outcomes[0].status).toBe('matched');
        const orders = await Order.find({ placerKeys: { $in: [`${emr._id}:PL-20`, `${emr._id}:PL-21`] } }).lean();
        expect(orders.map((o) => o.panels.map((x) => x.code))).toEqual([['CBC'], ['BIOCHEM']]);
        expect(String(orders[0].patient)).toBe(String(orders[1].patient));
        expect(await Patient.countDocuments({ mrn: p.mrn })).toBe(1);
    });

    test('an unknown test: the others are ordered, the message waits for someone', async () => {
        const p = person();
        const res = await push(orm(p, [['NW', 'PL-30', 'CBC'], ['NW', 'PL-31', 'XYZ']]));
        expect(res.body.outcomes[0]).toMatchObject({ status: 'partial', code: 'unknown_test' });
        const count = (await agents.technician.get('/api/v1/unmatched/count')).body;
        expect(count.emrOrders).toBeGreaterThanOrEqual(1);
        const open = (await agents.technician.get(`/api/v1/messages?open=true&endpoint=${emr._id}`)).body.messages;
        const msg = open.find((m) => m.specimenIds.includes('PL-31'));
        expect(msg).toMatchObject({ status: 'partial', endpointName: 'General Hospital EMR', reason: expect.stringContaining('XYZ') });
        expect((await agents.technician.get(`/api/v1/endpoints/${emr._id}`)).body.problems).toBeGreaterThanOrEqual(1);

        // Fixed in the code map, then processed again: only the missing test.
        expect((await agents.technician.post(`/api/v1/messages/${msg._id}/reprocess`)).status).toBe(403);
        const put = await agents.admin.put(`/api/v1/endpoints/${emr._id}`).send({
            name: emr.name,
            bridge: bridge.id,
            senderApp: 'HIS',
            ordersIn: { enabled: true, port: 6661, allowFrom: ['10.1.2.3'] },
            codeMap: [
                { code: 'FBC', panel: 'CBC' },
                { code: 'XYZ', panel: 'BIOCHEM' },
            ],
        });
        expect(put.status).toBe(200);
        const again = await agents.admin.post(`/api/v1/messages/${msg._id}/reprocess`);
        expect(again.body).toMatchObject({ status: 'matched', problem: null });
        expect(await Order.countDocuments({ placerKeys: { $in: [`${emr._id}:PL-30`, `${emr._id}:PL-31`] } })).toBe(2);
        const stored = await Message.findById(msg._id).lean();
        expect(stored).toMatchObject({ status: 'matched', counts: { matched: 2, unmatched: 0 } });
        expect(stored.code).toBeUndefined();
        expect(stored.accessions).toHaveLength(2);
        expect(await AuditLog.exists({ action: 'message.reprocessed', entityId: msg._id })).toBeTruthy();
    });

    test('a patient on file with another name: nothing is ordered; an admin can set it aside', async () => {
        const p = person();
        await push(orm(p, [['NW', 'PL-40', 'CBC']]));
        const res = await push(orm({ ...p, family: 'Someoneelse' }, [['NW', 'PL-41', 'CBC']]));
        expect(res.body.outcomes[0]).toMatchObject({ status: 'error', code: 'patient_mismatch' });
        expect(await Order.exists({ placerKeys: `${emr._id}:PL-41` })).toBeNull();
        const msg = await Message.findOne({ specimenIds: 'PL-41' }).lean();
        expect((await agents.admin.post(`/api/v1/messages/${msg._id}/resolve`).send({ note: '' })).status).toBe(400);
        expect((await agents.admin.post(`/api/v1/messages/${msg._id}/resolve`).send({ note: 'Ordered by hand' })).body.status).toBe('resolved');
        expect((await agents.admin.post(`/api/v1/messages/${msg._id}/resolve`).send({ note: 'Again' })).status).toBe(409);
    });

    test('the EMR sending again a message that couldn’t be used processes the first copy', async () => {
        const p = person();
        const raw = orm(p, [['NW', 'PL-50', 'NEWTEST']]);
        expect((await push(raw)).body.outcomes[0]).toMatchObject({ status: 'error', code: 'unknown_test' });
        await agents.admin.post('/api/v1/panels').send({ code: 'NEWTEST', name: 'New test', containerType: 'EDTA', analytes: [{ key: 'v', label: 'Value', type: 'text' }] });
        const panel = (await agents.admin.get('/api/v1/panels')).body.find((x) => x.code === 'NEWTEST');
        expect(panel).toBeTruthy();
        expect((await push(raw)).body.outcomes[0].status).toBe('duplicate');
        const first = await Message.findOne({ specimenIds: 'PL-50', duplicateOf: { $exists: false } }).lean();
        expect(first.status).toBe('matched');
        expect(await Order.exists({ placerKeys: `${emr._id}:PL-50` })).toBeTruthy();
    });

    test('cancels: a whole order is cancelled; part of one waits for someone', async () => {
        const p = person();
        await push(orm(p, [['NW', 'PL-60', 'CBC'], ['NW', 'PL-61', 'BIOCHEM']]));
        const partial = await push(orm(p, [['CA', 'PL-60', 'CBC']]));
        expect(partial.body.outcomes[0]).toMatchObject({ status: 'error', code: 'partial_cancel' });
        const res = await push(orm(p, [['CA', 'PL-60', 'CBC'], ['CA', 'PL-61', 'BIOCHEM']]));
        expect(res.body.outcomes[0].status).toBe('matched');
        const order = await Order.findOne({ placerKeys: `${emr._id}:PL-60` }).lean();
        expect(order).toMatchObject({ status: 'cancelled', cancelReason: 'Cancelled by General Hospital EMR' });
        expect((await push(orm(p, [['CA', 'PL-99', 'CBC']]))).body.outcomes[0].code).toBe('unknown_order');
    });

    test('OML^O21 is read too; other messages and other senders are recorded as errors', async () => {
        const p = person();
        expect((await push(orm(p, [['NW', 'PL-70', 'CBC']], { type: 'OML^O21^OML_O21' }))).body.outcomes[0].status).toBe('matched');
        const oru = `MSH|^~\\&|HIS|GENERAL|SCOPEX|LAB|20261211101500||ORU^R01|R${++control}|P|2.5.1\rPID|1||X1`;
        expect((await push(oru)).body.outcomes[0]).toMatchObject({ status: 'error', code: 'not_order' });
        expect((await push(orm(p, [['NW', 'PL-71', 'CBC']], { sender: 'OTHER|PLACE' }))).body.outcomes[0]).toMatchObject({ status: 'error', code: 'wrong_sender' });
        expect(await Order.exists({ placerKeys: `${emr._id}:PL-71` })).toBeNull();
        expect((await push('not hl7')).body.outcomes[0].status).toBe('error');
        // An endpoint of another bridge isn't this bridge's.
        const other = await pairBridge('Other PC');
        expect((await push(orm(p, [['NW', 'PL-72', 'CBC']]), { b: other })).body.outcomes[0]).toMatchObject({ status: 'error', code: 'unknown_endpoint' });
    });

    test('a placer number reused for another test or patient is never trusted', async () => {
        const p = person();
        await push(orm(p, [['NW', 'PL-80', 'CBC']]));
        // The same number for another test.
        expect((await push(orm(p, [['NW', 'PL-80', 'BIOCHEM']]))).body.outcomes[0]).toMatchObject({ status: 'error', code: 'placer_reused' });
        // The same number for another patient.
        const q = person();
        expect((await push(orm(q, [['NW', 'PL-80', 'CBC']]))).body.outcomes[0]).toMatchObject({ status: 'error', code: 'placer_reused' });
        // A cancel naming another patient cancels nothing.
        expect((await push(orm(q, [['CA', 'PL-80', 'CBC']]))).body.outcomes[0]).toMatchObject({ status: 'error', code: 'patient_mismatch' });
        expect((await Order.findOne({ placerKeys: `${emr._id}:PL-80` }).lean()).status).not.toBe('cancelled');
        expect(await Order.countDocuments({ placerKeys: `${emr._id}:PL-80` })).toBe(1);
    });

    test('only messages that still wait can be processed again; a wrong sender stays refused', async () => {
        const p = person();
        await push(orm(p, [['NW', 'PL-90', 'NOTATEST']]));
        const msg = await Message.findOne({ specimenIds: 'PL-90' }).lean();
        await agents.admin.post(`/api/v1/messages/${msg._id}/resolve`).send({ note: 'Ordered by hand' });
        expect((await agents.admin.post(`/api/v1/messages/${msg._id}/reprocess`)).body.code).toBe('not_open');
        const done = await Message.findOne({ status: 'matched', endpoint: emr._id }).lean();
        expect((await agents.admin.post(`/api/v1/messages/${done._id}/reprocess`)).body.code).toBe('not_open');

        await push(orm(p, [['NW', 'PL-91', 'CBC']], { sender: 'OTHER|PLACE' }));
        const wrong = await Message.findOne({ specimenIds: 'PL-91' }).lean();
        expect(wrong.code).toBe('wrong_sender');
        expect((await agents.admin.post(`/api/v1/messages/${wrong._id}/reprocess`)).body).toMatchObject({ status: 'error', problem: { code: 'wrong_sender' } });
        expect(await Order.exists({ placerKeys: `${emr._id}:PL-91` })).toBeNull();
    });

    test('messages that aren’t orders are recorded, but wait for nobody', async () => {
        const before = (await agents.technician.get('/api/v1/unmatched/count')).body.emrOrders;
        const adt = `MSH|^~\\&|HIS|GENERAL|SCOPEX|LAB|20261211101500||ADT^A01|A${++control}|P|2.5.1\rPID|1||X9`;
        expect((await push(adt)).body.outcomes[0]).toMatchObject({ status: 'error', code: 'not_order' });
        expect((await agents.technician.get('/api/v1/unmatched/count')).body.emrOrders).toBe(before);
        const open = (await agents.technician.get('/api/v1/messages?open=true')).body.messages;
        expect(open.some((m) => m.code === 'not_order')).toBe(false);
    });

    test('the message log filters EMR messages; raw text stays admin only', async () => {
        const list = (await agents.technician.get('/api/v1/messages?channel=mllp')).body.messages;
        expect(list.length).toBeGreaterThan(5);
        expect(list.every((m) => m.channel === 'mllp' && m.raw === undefined)).toBe(true);
        expect((await agents.technician.get(`/api/v1/messages/${list[0]._id}/raw`)).status).toBe(403);
    });

    test('the audit chain is intact', async () => {
        expect(await verifyAuditLog()).toMatchObject({ ok: true, problemCount: 0 });
    });
});
