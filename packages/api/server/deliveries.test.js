// @vitest-environment node
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import request from 'supertest';
import { signRequest } from '@scopex/shared/bridge/sign';
import { parseMessage, value } from '@scopex/shared/hl7/message';
import { startTestApp, PASSWORD } from './test-helpers.js';

// Results out: released results sent to EMR interfaces through the lab
// bridge, with retries, refusals and resending. All data is synthetic.
let ctx, app, agents, AuditLog, Delivery, Message, Order, verifyAuditLog;
let bridge, other, emr;

beforeAll(async () => {
    ctx = await startTestApp();
    ({ app, agents } = ctx);
    ({ default: AuditLog } = await import('./models/AuditLog.js'));
    ({ default: Delivery } = await import('./models/Delivery.ts'));
    ({ default: Message } = await import('./models/Message.ts'));
    ({ default: Order } = await import('./models/Order.js'));
    ({ verifyAuditLog } = await import('./auditVerify.js'));
    expect((await agents.admin.post('/api/v1/panels/examples')).status).toBe(200);
    bridge = await pairBridge('Ward PC');
    other = await pairBridge('Other PC');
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

const poll = (b = bridge, features = ['print', 'emr-orders', 'emr-results']) => signed(b, 'POST', '/api/v1/bridge/poll', { version: 'test', features, queue: { pending: 0, oldestPendingAt: null }, instruments: [] });
// The bridge's answer about one message it was given.
const ack = (d, body, b = bridge) => signed(b, 'POST', `/api/v1/bridge/deliveries/${d.id}/ack`, { controlId: d.controlId, ...body });

let control = 0;
let seq = 0;
function orm(placer, code = 'FBC') {
    seq += 1;
    return [
        `MSH|^~\\&|HIS|GENERAL|SCOPEX|LAB|20261211101500||ORM^O01|D${++control}|P|2.5.1`,
        `PID|1||OUT-${seq}^^^HOSP^MR||Wardley^Noor${seq}||19750302|F`,
        `ORC|NW|${placer}|||||^^^^^R||20261211101500|||1234^Hale^Rosa`,
        `OBR|1|${placer}||${code}^Blood count^L`,
    ].join('\r');
}

const CBC_OK = { Hemoglobin: '13.1', 'Red blood cells': '4.5', Hematocrit: '40', MCV: '90', MCH: '30', MCHC: '34' };
const rurl = (accession, action = '') => `/api/v1/reports/${accession}/CBC${action ? `/${action}` : ''}`;

// An order from the EMR, received, its results released.
async function releasedEmrOrder(placer) {
    const res = await signed(bridge, 'POST', '/api/v1/bridge/messages', {
        messages: [{ queueId: randomUUID(), channel: 'emr', instrument: emr._id, protocol: 'hl7', receivedAt: new Date().toISOString(), raw: orm(placer) }],
    });
    expect(res.body.outcomes[0].status).toBe('matched');
    const order = await Order.findOne({ placerKeys: `${emr._id}:${placer}` }).lean();
    return release(order.accession);
}

async function release(accession) {
    const detail = await agents.technician.get(`/api/v1/orders/${accession}`);
    for (const s of detail.body.specimens) if (s.status !== 'received') expect((await agents.technician.post(`/api/v1/specimens/${s._id}/receive`)).status).toBe(200);
    const sub = await agents.technician.post(rurl(accession, 'submit')).send({ values: CBC_OK });
    expect(sub.status, JSON.stringify(sub.body)).toBe(200);
    expect((await agents.verifier.post(rurl(accession, 'verify')).send({ password: PASSWORD })).status).toBe(200);
    return accession;
}

const leased = async (b = bridge) => {
    const res = await poll(b);
    expect(res.status).toBe(200);
    return res.body.deliveries;
};

describe('results out', () => {
    test('admins set where results go; the address or folder is checked', async () => {
        const base = { name: 'General Hospital EMR', bridge: bridge.id, senderApp: 'HIS', senderFacility: 'GENERAL', ordersIn: { enabled: true, port: 6671 }, codeMap: [{ code: 'FBC', panel: 'CBC' }] };
        expect((await agents.admin.post('/api/v1/endpoints').send({ ...base, resultsOut: { enabled: true, kind: 'mllp' } })).status).toBe(400);
        expect((await agents.admin.post('/api/v1/endpoints').send({ ...base, resultsOut: { enabled: true, kind: 'file', folder: '../etc' } })).status).toBe(400);
        expect((await agents.admin.post('/api/v1/endpoints').send({ ...base, resultsOut: { enabled: true, kind: 'mllp', host: 'his.example; rm', port: 6672 } })).status).toBe(400);
        const res = await agents.admin.post('/api/v1/endpoints').send({ ...base, resultsOut: { enabled: true, kind: 'mllp', host: '10.1.2.3', port: 6672 } });
        expect(res.status).toBe(201);
        expect(res.body.resultsOut).toMatchObject({ enabled: true, kind: 'mllp', host: '10.1.2.3', port: 6672, scope: 'ordered' });
        expect(res.body.undelivered).toBe(0);
        emr = res.body;
    });

    test('releasing results queues them with the release; the bridge gets an ORU^R01 naming the placer number', async () => {
        const accession = await releasedEmrOrder('PL-100');
        const queued = await Delivery.find({ accession }).lean();
        expect(queued).toHaveLength(1);
        expect(queued[0]).toMatchObject({ status: 'pending', panel: 'CBC', version: 1 });

        // A bridge that doesn't send results gets none.
        const plain = await poll(bridge, ['print', 'emr-orders']);
        expect(plain.body, JSON.stringify(plain.body)).toMatchObject({ deliveries: [] });
        expect(await leased(other)).toEqual([]);

        const [d] = await leased();
        expect(d).toMatchObject({ kind: 'send_hl7', target: { kind: 'mllp', host: '10.1.2.3', port: 6672 } });
        const msg = parseMessage(d.hl7);
        const seg = (n) => msg.segments.find((s) => s.name === n);
        expect(value(seg('MSH'), 9, msg.encoding, { component: 2 })).toBe('R01');
        expect(value(seg('MSH'), 10, msg.encoding)).toBe(d.controlId);
        expect(value(seg('MSH'), 5, msg.encoding)).toBe('HIS');
        expect(value(seg('OBR'), 2, msg.encoding)).toBe('PL-100');
        expect(value(seg('OBR'), 3, msg.encoding)).toBe(accession);
        expect(value(seg('OBR'), 4, msg.encoding)).toBe('FBC');
        expect(value(seg('OBR'), 25, msg.encoding)).toBe('F');
        expect(msg.segments.filter((s) => s.name === 'OBX').length).toBeGreaterThanOrEqual(6);

        // Handed out again while it's leased: the same message, the same control ID.
        const [again] = await leased();
        expect(again.controlId).toBe(d.controlId);
        expect(await Message.countDocuments({ direction: 'out', controlId: d.controlId })).toBe(1);

        const res = await ack(d, { outcome: 'accepted', ackCode: 'AA' });
        expect(res.body.status).toBe('done');
        expect((await ack(d, { outcome: 'accepted', ackCode: 'AA' })).body.status).toBe('done');
        expect(await Delivery.findById(d.id).lean()).toMatchObject({ status: 'done', ackCode: 'AA' });
        expect(await Message.findOne({ controlId: d.controlId }).lean()).toMatchObject({ status: 'acknowledged', direction: 'out', type: 'ORU^R01' });
        expect(await leased()).toEqual([]);

        const order = await agents.technician.get(`/api/v1/orders/${accession}`);
        expect(order.body.deliveries).toEqual([expect.objectContaining({ endpointName: 'General Hospital EMR', status: 'done', panel: 'CBC' })]);
        const audited = await AuditLog.find({ action: 'delivery.done', entityId: String(d.id) }).lean();
        expect(audited).toHaveLength(1);
        expect(JSON.stringify(audited[0].details)).not.toMatch(/Wardley|13\.1/);

        // The message log lists what went out, apart from what came in.
        const out = await agents.technician.get('/api/v1/messages?direction=out');
        expect(out.body.messages.map((m) => m.controlId)).toContain(d.controlId);
        expect((await agents.technician.get('/api/v1/messages')).body.messages.map((m) => m.controlId)).not.toContain(d.controlId);
    });

    test('a release whose results can’t be queued isn’t released', async () => {
        const res = await signed(bridge, 'POST', '/api/v1/bridge/messages', {
            messages: [{ queueId: randomUUID(), channel: 'emr', instrument: emr._id, protocol: 'hl7', receivedAt: new Date().toISOString(), raw: orm('PL-150') }],
        });
        expect(res.body.outcomes[0].status).toBe('matched');
        const { accession } = await Order.findOne({ placerKeys: `${emr._id}:PL-150` }).lean();
        const detail = await agents.technician.get(`/api/v1/orders/${accession}`);
        for (const sp of detail.body.specimens) await agents.technician.post(`/api/v1/specimens/${sp._id}/receive`);
        expect((await agents.technician.post(rurl(accession, 'submit')).send({ values: CBC_OK })).status).toBe(200);
        const spy = vi.spyOn(Delivery, 'create').mockRejectedValueOnce(new Error('queue down'));
        try {
            expect((await agents.verifier.post(rurl(accession, 'verify')).send({ password: PASSWORD })).status).toBe(500);
        } finally {
            spy.mockRestore();
        }
        expect((await agents.technician.get(rurl(accession))).body.report.status).toBe('awaiting_review');
        expect(await Delivery.countDocuments({ accession })).toBe(0);
        // Verified again, it goes through.
        expect((await agents.verifier.post(rurl(accession, 'verify')).send({ password: PASSWORD })).status).toBe(200);
        expect(await Delivery.countDocuments({ accession })).toBe(1);
        const [d] = await leased();
        await ack(d, { outcome: 'accepted', ackCode: 'AA' });
    });

    test('no proper answer: tried again later, waiting longer each time, then failed', async () => {
        const { deliveryTimings } = await import('./emr/deliveries.ts');
        const before = deliveryTimings.maxAttempts;
        deliveryTimings.maxAttempts = 2;
        try {
            const accession = await releasedEmrOrder('PL-200');
            const [d] = await leased();
            expect((await ack(d, { outcome: 'failed', text: 'no answer from the EMR in time' })).body.status).toBe('pending');
            // The same answer again (its reply was lost) counts once.
            expect((await ack(d, { outcome: 'failed', text: 'no answer from the EMR in time' })).body.status).toBe('pending');
            const waiting = await Delivery.findById(d.id).lean();
            expect(waiting).toMatchObject({ attempts: 1, reason: 'no_answer' });
            expect(waiting.notBefore.getTime()).toBeGreaterThan(Date.now() + 20_000);
            // Not before its time.
            expect(await leased()).toEqual([]);
            await Delivery.updateOne({ _id: d.id }, { $set: { notBefore: new Date(Date.now() - 1000) } });
            const [second] = await leased();
            expect(second.controlId).toBe(d.controlId);
            expect((await ack(d, { outcome: 'failed', text: 'The EMR answered about another message' })).body.status).toBe('failed');
            expect(await Message.findOne({ controlId: d.controlId }).lean()).toMatchObject({ status: 'failed' });

            // Everyone sees what didn't arrive; only admins send it again.
            const list = await agents.technician.get('/api/v1/deliveries');
            expect(list.body.map((x) => x.accession)).toContain(accession);
            expect((await agents.technician.post(`/api/v1/deliveries/${d.id}/resend`)).status).toBe(403);
            expect((await agents.admin.get('/api/v1/endpoints')).body.find((e) => e._id === emr._id).undelivered).toBe(1);
            expect((await agents.technician.get('/api/v1/unmatched/count')).body.undelivered).toBe(1);
            const resent = await agents.admin.post(`/api/v1/deliveries/${d.id}/resend`);
            expect(resent.body.status).toBe('pending');
            const [third] = await leased();
            // Sent again as a new message; an answer about the first changes nothing.
            expect(third.controlId).not.toBe(d.controlId);
            expect((await ack(d, { outcome: 'accepted', ackCode: 'AA' })).body.status).toBe('leased');
            expect((await ack(third, { outcome: 'accepted', ackCode: 'CA' })).body.status).toBe('done');
        } finally {
            deliveryTimings.maxAttempts = before;
        }
    });

    test('an EMR that can’t be reached is tried for days, not a number of times', async () => {
        const { deliveryTimings } = await import('./emr/deliveries.ts');
        const before = deliveryTimings.maxAttempts;
        deliveryTimings.maxAttempts = 1;
        try {
            await releasedEmrOrder('PL-250');
            const [d] = await leased();
            for (let i = 0; i < 3; i++) {
                expect((await ack(d, { outcome: 'failed', text: 'ECONNREFUSED', unreachable: true })).body.status).toBe('pending');
                await Delivery.updateOne({ _id: d.id }, { $set: { notBefore: new Date(Date.now() - 1000) } });
                await leased();
            }
            const waiting = await Delivery.findById(d.id).lean();
            expect(waiting).toMatchObject({ attempts: 0, failures: 3, reason: 'unreachable' });
            // Waiting results show on the interface.
            const view = (await agents.admin.get('/api/v1/endpoints')).body.find((e) => e._id === emr._id);
            expect(view.waiting).toBeGreaterThanOrEqual(1);
            expect(view.oldestWaitingAt).toBeTruthy();
            // Days later, it fails.
            await Delivery.updateOne({ _id: d.id }, { $set: { queuedAt: new Date(Date.now() - deliveryTimings.maxAgeMs - 60_000) } });
            expect((await ack(d, { outcome: 'failed', text: 'ECONNREFUSED', unreachable: true })).body.status).toBe('failed');
            expect(await Delivery.findById(d.id).lean()).toMatchObject({ status: 'failed', reason: 'unreachable' });
            // The interface's failures go again in one step.
            expect((await agents.technician.post(`/api/v1/endpoints/${emr._id}/resend`)).status).toBe(403);
            expect((await agents.admin.post(`/api/v1/endpoints/${emr._id}/resend`)).body.queued).toBeGreaterThanOrEqual(1);
            const [again] = (await leased()).filter((x) => x.id === d.id);
            expect(again.controlId).not.toBe(d.controlId);
            await ack(again, { outcome: 'accepted', ackCode: 'AA' });
        } finally {
            deliveryTimings.maxAttempts = before;
        }
    });

    test('the EMR refusing them (AE, AR) fails at once; its words are for admins only', async () => {
        await releasedEmrOrder('PL-300');
        const [d] = await leased();
        expect((await ack(d, { outcome: 'rejected', ackCode: 'AE', text: 'Unknown patient Wardley' })).body.status).toBe('rejected');
        expect(await Delivery.findById(d.id).lean()).toMatchObject({ status: 'rejected', ackCode: 'AE', reason: 'refused', emrText: 'Unknown patient Wardley' });
        expect(await Message.findOne({ controlId: d.controlId }).lean()).toMatchObject({ status: 'rejected' });
        const forTech = (await agents.technician.get('/api/v1/deliveries')).body.find((x) => x._id === d.id);
        expect(forTech.lastError).toBe('The EMR refused them');
        expect(forTech.emrText).toBeUndefined();
        expect((await agents.admin.get('/api/v1/deliveries')).body.find((x) => x._id === d.id).emrText).toBe('Unknown patient Wardley');
        const audited = await AuditLog.find({ action: 'delivery.rejected', entityId: String(d.id) }).lean();
        expect(JSON.stringify(audited)).not.toMatch(/Wardley/);
        // Another bridge can't answer for it.
        expect((await ack(d, { outcome: 'accepted', ackCode: 'AA' }, other)).status).toBe(404);
        expect((await agents.admin.post(`/api/v1/deliveries/${d.id}/cancel`)).status).toBe(200);
        expect((await agents.admin.post(`/api/v1/deliveries/${d.id}/resend`)).status).toBe(409);
    });

    test('a correction goes as C and supersedes what wasn’t sent yet', async () => {
        const accession = await releasedEmrOrder('PL-400');
        const corr = await agents.technician.post(rurl(accession, 'correct')).send({ reason: 'Wrong sample loaded' });
        expect(corr.status).toBe(200);
        expect((await agents.technician.post(rurl(accession, 'submit')).send({ values: { ...CBC_OK, Hemoglobin: '12.9' } })).status).toBe(200);
        expect((await agents.verifier.post(rurl(accession, 'verify')).send({ password: PASSWORD })).status).toBe(200);
        const all = await Delivery.find({ accession }).sort({ version: 1 }).lean();
        expect(all.map((d) => [d.version, d.status])).toEqual([
            [1, 'superseded'],
            [2, 'pending'],
        ]);
        const [d] = await leased();
        const msg = parseMessage(d.hl7);
        expect(value(msg.segments.find((s) => s.name === 'OBR'), 25, msg.encoding)).toBe('C');
        expect(msg.segments.filter((s) => s.name === 'OBX').every((s) => value(s, 11, msg.encoding) === 'C')).toBe(true);
        await ack(d, { outcome: 'accepted', ackCode: 'AA' });
    });

    test('orders made in the lab go only to interfaces that take every order’s results', async () => {
        const made = await agents.technician.post('/api/v1/orders').send({ patient: { familyName: 'Labmade', givenName: 'Ari', dob: '1980-01-01', sex: 'M', mrn: 'LAB-1' }, panels: ['CBC'] });
        expect(made.status, JSON.stringify(made.body)).toBe(201);
        await release(made.body.order.accession);
        expect(await Delivery.countDocuments({ accession: made.body.order.accession })).toBe(0);
        expect((await agents.admin.post(`/api/v1/orders/${made.body.order.accession}/send-results`)).body.code).toBe('no_interface');

        const folder = await agents.admin.post('/api/v1/endpoints').send({ name: 'Records export', bridge: bridge.id, resultsOut: { enabled: true, kind: 'file', folder: 'records/out', scope: 'all' } });
        expect(folder.status, JSON.stringify(folder.body)).toBe(201);
        expect((await agents.technician.post(`/api/v1/orders/${made.body.order.accession}/send-results`)).status).toBe(403);
        const sent = await agents.admin.post(`/api/v1/orders/${made.body.order.accession}/send-results`);
        expect(sent.body.queued).toBe(1);
        const [d] = await leased();
        expect(d.target).toEqual({ kind: 'file', folder: 'records/out' });
        const msg = parseMessage(d.hl7);
        expect(value(msg.segments.find((s) => s.name === 'OBR'), 2, msg.encoding)).toBe('');
        await ack(d, { outcome: 'accepted' });

        // Historical records only when the lab exports them: also when
        // already queued, and when sent again.
        await Order.updateOne({ accession: made.body.order.accession }, { $set: { source: 'historical' } });
        expect((await agents.admin.post(`/api/v1/orders/${made.body.order.accession}/send-results`)).body.code).toBe('historical');
        await Delivery.create({ endpoint: folder.body._id, bridge: bridge.id, order: made.body.order._id, report: (await Delivery.findById(d.id).lean()).report, accession: made.body.order.accession, panel: 'CBC', version: 1 });
        expect(await leased()).toEqual([]);
        const blocked = await Delivery.findOne({ accession: made.body.order.accession, status: 'failed' }).lean();
        expect(blocked.reason).toBe('historical');
        expect((await agents.admin.post(`/api/v1/deliveries/${blocked._id}/resend`)).body.code).toBe('historical');
        await agents.admin.put(`/api/v1/endpoints/${folder.body._id}`).send({ name: 'Records export', bridge: bridge.id, active: false, resultsOut: { enabled: true, kind: 'file', folder: 'records/out', scope: 'all' } });
    });

    test('moving an interface to another bridge moves what waits; turning results out off stops it', async () => {
        const accession = await releasedEmrOrder('PL-500');
        const fields = { name: emr.name, bridge: other.id, senderApp: 'HIS', senderFacility: 'GENERAL', ordersIn: { enabled: false }, resultsOut: emr.resultsOut, codeMap: emr.codeMap };
        expect((await agents.admin.put(`/api/v1/endpoints/${emr._id}`).send(fields)).status).toBe(200);
        expect(await leased()).toEqual([]);
        const [moved] = await leased(other);
        expect(moved).toBeTruthy();
        expect((await Delivery.findById(moved.id).lean()).accession).toBe(accession);

        const off = await agents.admin.put(`/api/v1/endpoints/${emr._id}`).send({ ...fields, resultsOut: { ...emr.resultsOut, enabled: false } });
        expect(off.status).toBe(200);
        expect(await leased(other)).toEqual([]);
        expect(await Delivery.findById(moved.id).lean()).toMatchObject({ status: 'failed', reason: 'turned_off' });
        expect(await verifyAuditLog()).toMatchObject({ ok: true });
    });

    test('SFTP: checked when saved; the bridge’s key is shown; an older bridge gets none but still gets the rest', async () => {
        const sftpBridge = await pairBridge('SFTP PC');
        const sshKey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDcmgyPV4ppwudLqjfo+6fLO+RTva+Dwsx62NxgS9mPX scopex-bridge';
        const hostKey = 'SHA256:' + 'A'.repeat(43);
        const sftp = { enabled: true, kind: 'sftp', host: 'files.example.org', username: 'lab', folder: '/inbox/lab', hostKey, scope: 'all' };
        const make = (resultsOut, name = 'Records SFTP') => agents.admin.post('/api/v1/endpoints').send({ name, bridge: sftpBridge.id, resultsOut });
        for (const bad of [{ hostKey: '' }, { hostKey: 'ab:cd' }, { folder: '/inbox/../etc' }, { username: 'lab; rm' }, { host: '' }]) {
            expect((await make({ ...sftp, ...bad })).status, JSON.stringify(bad)).toBe(400);
        }
        const created = await make(sftp);
        expect(created.status, JSON.stringify(created.body)).toBe(201);
        expect(created.body.resultsOut).toMatchObject({ kind: 'sftp', port: 22, username: 'lab', folder: '/inbox/lab', hostKey });
        const mllp = await make({ enabled: true, kind: 'mllp', host: '10.9.9.9', port: 6690, scope: 'all' }, 'Records MLLP');
        expect(mllp.status).toBe(201);

        // A bridge from before SFTP: it reports no key and no emr-sftp.
        const oldPoll = await poll(sftpBridge);
        expect(oldPoll.status).toBe(200);
        const list = (await agents.admin.get('/api/v1/endpoints')).body;
        expect(list.find((e) => e._id === created.body._id).bridgeOutdated).toBe(true);
        expect(list.find((e) => e._id === mllp.body._id).bridgeOutdated).toBe(false);

        const made = await agents.technician.post('/api/v1/orders').send({ patient: { familyName: 'Filed', givenName: 'Sam', dob: '1981-02-02', sex: 'F', mrn: 'SFTP-1' }, panels: ['CBC'] });
        await release(made.body.order.accession);
        expect(await Delivery.countDocuments({ accession: made.body.order.accession })).toBe(2);
        const oldGot = (await poll(sftpBridge)).body.deliveries;
        expect(oldGot.map((d) => d.target.kind)).toEqual(['mllp']);
        await ack(oldGot[0], { outcome: 'accepted', ackCode: 'AA' }, sftpBridge);
        // The SFTP one waits, not leased.
        expect(await Delivery.findOne({ endpoint: created.body._id }).lean()).toMatchObject({ status: 'pending' });

        const newPoll = await signed(sftpBridge, 'POST', '/api/v1/bridge/poll', { version: 'test', features: ['print', 'emr-orders', 'emr-results', 'emr-sftp'], sshKey, queue: { pending: 0, oldestPendingAt: null }, instruments: [] });
        expect(newPoll.status).toBe(200);
        expect(newPoll.body.deliveries.map((d) => d.target)).toEqual([{ kind: 'sftp', host: 'files.example.org', port: 22, username: 'lab', folder: '/inbox/lab', hostKey }]);
        expect(await Message.findOne({ controlId: newPoll.body.deliveries[0].controlId }).lean()).toMatchObject({ channel: 'sftp', direction: 'out' });
        const bridges = (await agents.admin.get('/api/v1/bridges')).body;
        expect(bridges.find((b) => b._id === sftpBridge.id).sshKey).toBe(sshKey);
        // A key that isn't one is refused.
        expect((await signed(sftpBridge, 'POST', '/api/v1/bridge/poll', { version: 'test', features: [], sshKey: 'ssh-rsa nope', queue: { pending: 0, oldestPendingAt: null }, instruments: [] })).status).toBe(400);
        expect((await agents.admin.get('/api/v1/endpoints')).body.find((e) => e._id === created.body._id).bridgeOutdated).toBe(false);
    });
});
