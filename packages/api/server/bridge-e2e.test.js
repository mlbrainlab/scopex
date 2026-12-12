// @vitest-environment node
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { ApiClient } from '@scopex/bridge/client';
import { saveIdentity, loadIdentity } from '@scopex/bridge/config';
import { createLog } from '@scopex/bridge/log';
import { BridgeService } from '@scopex/bridge/service';
import { astmOrdersIn, astmQuery, astmResults, astmTo, bloodCount, fakeEmr, fakePrinter, hl7Query, workOrderOf, labelCount, ormMessage, oruMessage, sendTo, sendWhenConnected } from '@scopex/bridge/simulator';
import { fakeSftp } from '@scopex/bridge/fakeSftp';
import { loadSshKey } from '@scopex/bridge/transports/sftp';
import { startTestApp, PASSWORD } from './test-helpers.js';

// The whole path over real sockets: a simulated analyzer → the lab bridge →
// the API over HTTP → the order's report. All data is synthetic.
let ctx, agents, Report, server, port, url, dir, service;

const freePort = () =>
    new Promise((resolve) => {
        const s = net.createServer().listen(0, '127.0.0.1', () => {
            const { port: p } = s.address();
            s.close(() => resolve(p));
        });
    });

async function until(check, { timeout = 20_000, every = 100 } = {}) {
    const end = Date.now() + timeout;
    for (;;) {
        const value = await check();
        if (value) return value;
        if (Date.now() > end) throw new Error('timed out waiting');
        await new Promise((r) => setTimeout(r, every));
    }
}

const listen = (p) =>
    new Promise((resolve) => {
        const s = ctx.app.listen(p, '127.0.0.1', () => resolve(s));
    });
const close = (s) =>
    new Promise((resolve) => {
        s.closeAllConnections();
        s.close(() => resolve());
    });

beforeAll(async () => {
    ctx = await startTestApp();
    agents = ctx.agents;
    ({ default: Report } = await import('./models/Report.js'));
    expect((await agents.admin.post('/api/v1/panels/examples')).status).toBe(200);
    port = await freePort();
    server = await listen(port);
    url = `http://127.0.0.1:${port}`;
    dir = mkdtempSync(path.join(tmpdir(), 'scopex-bridge-'));
}, 120_000);

afterAll(async () => {
    await service?.stop();
    if (server?.listening) await close(server);
    await ctx?.stop();
    if (dir) rmSync(dir, { recursive: true, force: true });
});

async function receivedOrder(n) {
    const res = await agents.technician.post('/api/v1/orders').send({ patient: { familyName: 'Wire', givenName: `Eve${n}`, dob: '1975-03-03', sex: 'F', mrn: `E2E-${n}` }, panels: ['CBC'] });
    expect(res.status).toBe(201);
    for (const s of res.body.specimens) await agents.technician.post(`/api/v1/specimens/${s._id}/receive`);
    return res.body;
}
const reportOf = (order) => Report.findOne({ order: order.order._id }).lean();

describe('analyzer → bridge → Scopex', () => {
    let analyzerPort;

    test('pairing stores the identity on the bridge, readable by its user only', async () => {
        const created = await agents.admin.post('/api/v1/bridges').send({ name: 'Bench PC' });
        const { privateKey, publicKey } = generateKeyPairSync('ed25519');
        const res = await ApiClient.pair(url, { code: created.body.code, publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), version: 'e2e' });
        saveIdentity(dir, { url, bridgeId: res.bridgeId, name: res.name, privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() });
        expect(loadIdentity(dir)).toMatchObject({ bridgeId: res.bridgeId, name: 'Bench PC' });
        if (process.platform !== 'win32') expect(statSync(path.join(dir, 'bridge.json')).mode & 0o077).toBe(0);

        analyzerPort = await freePort();
        const instrument = await agents.admin.post('/api/v1/instruments').send({ name: 'Hema sim', bridge: res.bridgeId, driver: 'hl7', transport: { kind: 'tcp-server', host: '127.0.0.1', port: analyzerPort } });
        expect(instrument.status).toBe(201);
    });

    test('the bridge picks up its instruments and listens', async () => {
        service = new BridgeService({ identity: loadIdentity(dir), dir, settings: { pollSeconds: 2, retentionDays: 7, exportDir: '' }, log: createLog('silent'), ordersEveryMs: 1000 });
        await service.start();
        await until(() => service.instruments.states().some((s) => s.state === 'listening'));
        // Its heartbeat reaches Scopex.
        await until(async () => (await agents.technician.get('/api/v1/instruments')).body[0]?.connection?.state === 'listening');
    });

    test('results go from the analyzer to the order’s draft', async () => {
        const order = await receivedOrder(1);
        const codes = await sendTo('127.0.0.1', analyzerPort, [oruMessage({ sampleId: order.specimens[0].barcode, results: bloodCount() })]);
        expect(codes).toEqual(['AA']);
        const report = await until(() => reportOf(order));
        expect(report.status).toBe('draft');
        expect(report.versions.at(-1).values.find((v) => v.key === 'Hemoglobin').value).toMatch(/^\d+\.\d$/);
        await until(() => service.queue.stats().pending === 0);
    });

    test('while Scopex is unreachable the analyzer is still answered, and the message is delivered later', async () => {
        await close(server);
        const order = await receivedOrder(2);
        const codes = await sendTo('127.0.0.1', analyzerPort, [oruMessage({ sampleId: order.specimens[0].barcode, results: bloodCount() })]);
        expect(codes).toEqual(['AA']);
        expect(service.queue.stats().pending).toBe(1);
        await new Promise((r) => setTimeout(r, 1500));
        expect(await reportOf(order)).toBeNull();

        server = await listen(port);
        await until(() => reportOf(order), { timeout: 30_000 });
        await until(() => service.queue.stats().pending === 0);
    }, 45_000);

    test('a new instrument where the bridge connects out (tcp-client) is picked up on the next poll', async () => {
        const simPort = await freePort();
        const bridgeId = loadIdentity(dir).bridgeId;
        expect((await agents.admin.post('/api/v1/instruments').send({ name: 'Chem sim', bridge: bridgeId, driver: 'hl7', transport: { kind: 'tcp-client', host: '127.0.0.1', port: simPort } })).status).toBe(201);
        const order = await receivedOrder(3);
        const codes = await sendWhenConnected(simPort, [oruMessage({ sampleId: order.specimens[0].barcode, results: bloodCount() })]);
        expect(codes).toEqual(['AA']);
        await until(() => reportOf(order));
    }, 30_000);
});

describe('ASTM analyzer → bridge → Scopex', () => {
    let astmPort;

    test('results over ASTM reach the order’s draft', async () => {
        astmPort = await freePort();
        const bridgeId = loadIdentity(dir).bridgeId;
        const res = await agents.admin.post('/api/v1/instruments').send({
            name: 'Chem ASTM',
            bridge: bridgeId,
            driver: 'astm',
            hostQuery: true,
            transport: { kind: 'tcp-server', host: '127.0.0.1', port: astmPort },
            codeMap: [{ code: 'BLOODCOUNT', panel: 'CBC' }],
        });
        expect(res.status).toBe(201);
        await until(() => service.instruments.states().some((s) => s.id === res.body._id && s.state === 'listening'));

        const order = await receivedOrder(4);
        const { delivered } = await astmTo('127.0.0.1', astmPort, [astmResults({ sampleId: order.specimens[0].barcode, results: bloodCount() })]);
        expect(delivered).toEqual([true]);
        const report = await until(() => reportOf(order));
        expect(report.versions.at(-1).values.find((v) => v.key === 'Red blood cells').value).toMatch(/^\d+\.\d+$/);
    }, 30_000);

    test('host query: answered live, and from the bridge’s cache while Scopex is unreachable', async () => {
        const order = await receivedOrder(5);
        const barcode = order.specimens[0].barcode;
        const ask = async () => astmOrdersIn((await astmTo('127.0.0.1', astmPort, [astmQuery([barcode, '999999999999'])], { answers: 1 })).received[0]);

        expect(await ask()).toEqual([
            { sampleId: barcode, tests: ['BLOODCOUNT'], reportType: 'O' },
            { sampleId: '999999999999', tests: [], reportType: 'Y' },
        ]);
        // Query messages aren't queued for Scopex.
        expect(service.queue.stats().pending).toBe(0);

        await until(() => service.queue.findOrder(barcode));
        await close(server);
        try {
            expect((await ask())[0]).toEqual({ sampleId: barcode, tests: ['BLOODCOUNT'], reportType: 'O' });
        } finally {
            server = await listen(port);
        }
    }, 45_000);
});

describe('HL7 analyzer host query (QBP^Q11)', () => {
    test('answered with RSP^K11 and the work as OML^O33; an unknown tube gets NF; nothing is queued', async () => {
        const hl7Port = await freePort();
        const res = await agents.admin.post('/api/v1/instruments').send({
            name: 'HL7 asks',
            bridge: loadIdentity(dir).bridgeId,
            driver: 'hl7',
            hostQuery: true,
            transport: { kind: 'tcp-server', host: '127.0.0.1', port: hl7Port },
            codeMap: [{ code: 'HEMA', panel: 'CBC' }],
        });
        expect(res.status).toBe(201);
        await until(() => service.instruments.states().some((st) => st.id === res.body._id && st.state === 'listening'), { timeout: 30_000 });
        const order = await receivedOrder(16);
        const barcode = order.specimens[0].barcode;
        const before = service.queue.stats().pending;

        const known = await hl7Query('127.0.0.1', hl7Port, barcode);
        expect(known.status).toBe('OK');
        expect(known.orders.map(workOrderOf)).toEqual([{ sampleId: barcode, tests: ['HEMA'], priority: 'R' }]);
        expect(await hl7Query('127.0.0.1', hl7Port, '999999999999')).toEqual({ status: 'NF', orders: [] });
        // Queries and the analyzer's ORL answers aren't messages for Scopex.
        expect(service.queue.stats().pending).toBe(before);
    }, 45_000);
});

describe('Scopex → bridge → label printer', () => {
    let printer, printerPort, fake, Specimen;
    const jobs = [];

    beforeAll(async () => {
        ({ default: Specimen } = await import('./models/Specimen.js'));
        printerPort = await freePort();
        fake = await fakePrinter(printerPort, (zpl) => jobs.push(zpl));
        const res = await agents.admin.post('/api/v1/printers').send({ name: 'Bench Zebra', bridge: loadIdentity(dir).bridgeId, host: '127.0.0.1', port: printerPort, dpi: 203, isDefault: true });
        expect(res.status, JSON.stringify(res.body)).toBe(201);
        printer = res.body;
    });
    afterAll(async () => {
        await new Promise((r) => fake?.close(r));
    });

    test('labels print on the printer, and count as printed once the bridge says so', async () => {
        const order = await receivedOrder(6);
        const job = (await agents.technician.post(`/api/v1/printers/${printer._id}/print`).send({ specimens: order.specimens.map((s) => s._id) })).body;
        expect(job.status).toBe('pending');
        const done = await until(async () => {
            const j = (await agents.technician.get(`/api/v1/print-jobs/${job._id}`)).body;
            return j.status === 'done' && j;
        });
        expect(done.printed).toBe(order.specimens.length);
        expect(jobs).toHaveLength(1);
        expect(labelCount(jobs[0])).toBe(order.specimens.length);
        expect(jobs[0]).toContain('WIRE, Eve6');
        expect(jobs[0]).toContain(`^FD>;${order.specimens[0].barcode}^FS`);
        expect((await Specimen.findById(order.specimens[0]._id).lean()).labelsPrinted).toBe(1);
        // The bridge keeps the outcome only, not the labels.
        expect(service.queue.jobResult(job._id)).toMatchObject({ ok: true, acked: true });

        // Scopex never heard (its answer was lost): the job comes back, and
        // the bridge answers again without printing twice.
        const OutboxJob = (await import('./models/OutboxJob.ts')).default;
        await OutboxJob.updateOne({ _id: job._id }, { $set: { status: 'leased', leaseUntil: new Date(Date.now() + 60_000) } });
        await until(async () => (await OutboxJob.findById(job._id).lean()).status === 'done');
        expect(jobs).toHaveLength(1);
    }, 30_000);

    test('a printer that can’t be reached: the job waits with the reason, and nothing is counted', async () => {
        await new Promise((r) => fake.close(r));
        const order = await receivedOrder(7);
        const job = (await agents.technician.post(`/api/v1/printers/${printer._id}/print`).send({ specimens: [order.specimens[0]._id] })).body;
        const waiting = await until(async () => {
            const j = (await agents.technician.get(`/api/v1/print-jobs/${job._id}`)).body;
            return j.lastError && j;
        });
        expect(waiting).toMatchObject({ status: 'pending', lastError: 'ECONNREFUSED' });
        expect((await Specimen.findById(order.specimens[0]._id).lean()).labelsPrinted).toBe(0);
        await agents.technician.post(`/api/v1/print-jobs/${job._id}/cancel`);
    }, 30_000);
});

describe('EMR → bridge → Scopex', () => {
    let emrPort, Order;

    beforeAll(async () => {
        ({ default: Order } = await import('./models/Order.js'));
        emrPort = await freePort();
        const res = await agents.admin.post('/api/v1/endpoints').send({
            name: 'Ward EMR',
            bridge: loadIdentity(dir).bridgeId,
            ordersIn: { enabled: true, host: '127.0.0.1', port: emrPort, allowFrom: ['127.0.0.1'] },
            codeMap: [{ code: 'FBC', panel: 'CBC' }],
        });
        expect(res.status).toBe(201);
    });

    test('an order from the EMR becomes a Scopex order; a cancel cancels it', async () => {
        await until(() => service.endpoints.states().some((s) => s.state === 'listening'), { timeout: 30_000 });
        const patient = { mrn: 'E2E-EMR-1', family: 'Ward', given: 'Ola', dob: '19700707', sex: 'F' };
        const tests = [{ placer: 'E2E-P1', code: 'FBC' }];
        expect(await sendTo('127.0.0.1', emrPort, [ormMessage({ patient, tests, urgent: true })])).toEqual(['AA']);
        const order = await until(() => Order.findOne({ placerKeys: { $regex: ':E2E-P1$' } }).lean());
        expect(order).toMatchObject({ source: 'hl7', priority: 'urgent', placerTests: [{ panel: 'CBC', placer: 'E2E-P1', code: 'FBC' }] });

        expect(await sendTo('127.0.0.1', emrPort, [ormMessage({ patient, tests, control: 'CA' })])).toEqual(['AA']);
        await until(async () => (await Order.findById(order._id).lean()).status === 'cancelled');
        await until(() => service.queue.stats().pending === 0);
    }, 45_000);
});

describe('Scopex → bridge → EMR', () => {
    let Delivery, Order, emrServer, received, answer;
    const CBC_OK = { Hemoglobin: '13.1', 'Red blood cells': '4.5', Hematocrit: '40', MCV: '90', MCH: '30', MCHC: '34' };

    beforeAll(async () => {
        ({ default: Delivery } = await import('./models/Delivery.ts'));
        ({ default: Order } = await import('./models/Order.js'));
        const emrPort = await freePort();
        received = [];
        answer = 'AA';
        emrServer = await fakeEmr(emrPort, (hl7) => received.push(hl7), { answer: () => answer });
        const ordersPort = await freePort();
        const res = await agents.admin.post('/api/v1/endpoints').send({
            name: 'Results EMR',
            bridge: loadIdentity(dir).bridgeId,
            ordersIn: { enabled: true, host: '127.0.0.1', port: ordersPort, allowFrom: ['127.0.0.1'] },
            resultsOut: { enabled: true, kind: 'mllp', host: '127.0.0.1', port: emrPort },
            codeMap: [{ code: 'FBC', panel: 'CBC' }],
        });
        expect(res.status).toBe(201);
        await until(() => service.endpoints.states().some((st) => st.state === 'listening' && st.id === res.body._id), { timeout: 30_000 });
        // Orders in, so the results have a placer number to go back to.
        for (const placer of ['E2E-R1', 'E2E-R2']) {
            const patient = { mrn: `E2E-${placer}`, family: 'Ward', given: 'Ola', dob: '19700707', sex: 'F' };
            expect(await sendTo('127.0.0.1', ordersPort, [ormMessage({ patient, tests: [{ placer, code: 'FBC' }] })])).toEqual(['AA']);
        }
    }, 60_000);

    afterAll(() => emrServer?.close());

    async function release(placer) {
        const order = await until(() => Order.findOne({ placerKeys: { $regex: `:${placer}$` } }).lean());
        const detail = await agents.technician.get(`/api/v1/orders/${order.accession}`);
        for (const sp of detail.body.specimens) await agents.technician.post(`/api/v1/specimens/${sp._id}/receive`);
        expect((await agents.technician.post(`/api/v1/reports/${order.accession}/CBC/submit`).send({ values: CBC_OK })).status).toBe(200);
        expect((await agents.verifier.post(`/api/v1/reports/${order.accession}/CBC/verify`).send({ password: PASSWORD })).status).toBe(200);
        return order.accession;
    }

    test('released results reach the EMR, which answers AA', async () => {
        const accession = await release('E2E-R1');
        const done = await until(async () => {
            const d = await Delivery.findOne({ accession }).lean();
            return d?.status === 'done' ? d : null;
        }, { timeout: 30_000 });
        expect(done.ackCode).toBe('AA');
        const sent = received.find((m) => m.includes(`|${done.controlId}|`));
        expect(sent).toMatch(/OBR\|1\|E2E-R1\|/);
    }, 45_000);

    test('refused (AE), then sent again, the EMR gets a second message and takes it', async () => {
        answer = 'AE';
        const accession = await release('E2E-R2');
        const refused = await until(async () => {
            const d = await Delivery.findOne({ accession }).lean();
            return d?.status === 'rejected' ? d : null;
        }, { timeout: 30_000 });
        const before = received.length;
        answer = 'AA';
        expect((await agents.admin.post(`/api/v1/deliveries/${refused._id}/resend`)).status).toBe(200);
        const done = await until(async () => {
            const d = await Delivery.findById(refused._id).lean();
            return d?.status === 'done' ? d : null;
        }, { timeout: 30_000 });
        expect(done.controlId).not.toBe(refused.controlId);
        expect(received.length).toBe(before + 1);
    }, 60_000);

    test('results as a file on an SFTP server: the bridge logs in with its own key, after checking the host key', async () => {
        const key = await loadSshKey(dir);
        // The bridge says which key is its own.
        await until(async () => (await agents.admin.get('/api/v1/bridges')).body.find((b) => b._id === loadIdentity(dir).bridgeId)?.sshKey === key.publicKey, { timeout: 15_000 });
        const files = mkdtempSync(path.join(tmpdir(), 'scopex-sftp-e2e-'));
        mkdirSync(path.join(files, 'inbox'));
        const sftp = await fakeSftp(0, files, { authorizedKey: key.publicKey, user: 'lab' });
        try {
            const res = await agents.admin.post('/api/v1/endpoints').send({
                name: 'Records SFTP',
                bridge: loadIdentity(dir).bridgeId,
                resultsOut: { enabled: true, kind: 'sftp', host: '127.0.0.1', port: sftp.port, username: 'lab', folder: '/inbox', hostKey: sftp.hostKey, scope: 'all' },
            });
            expect(res.status, JSON.stringify(res.body)).toBe(201);
            const made = await agents.technician.post('/api/v1/orders').send({ patient: { familyName: 'Filed', givenName: 'Ina', dob: '1982-03-03', sex: 'F', mrn: 'E2E-SFTP' }, panels: ['CBC'] });
            const accession = made.body.order.accession;
            for (const sp of (await agents.technician.get(`/api/v1/orders/${accession}`)).body.specimens) await agents.technician.post(`/api/v1/specimens/${sp._id}/receive`);
            expect((await agents.technician.post(`/api/v1/reports/${accession}/CBC/submit`).send({ values: CBC_OK })).status).toBe(200);
            expect((await agents.verifier.post(`/api/v1/reports/${accession}/CBC/verify`).send({ password: PASSWORD })).status).toBe(200);
            const done = await until(async () => {
                const d = await Delivery.findOne({ accession, endpoint: res.body._id }).lean();
                return d?.status === 'done' ? d : null;
            }, { timeout: 30_000 });
            expect(readdirSync(path.join(files, 'inbox'))).toEqual([`${done.controlId}.hl7`]);
            expect(readFileSync(path.join(files, 'inbox', `${done.controlId}.hl7`), 'utf8')).toMatch(new RegExp(`OBR\\|1\\|\\|${accession}\\|`));
            await agents.admin.put(`/api/v1/endpoints/${res.body._id}`).send({ name: 'Records SFTP', bridge: loadIdentity(dir).bridgeId, active: false, resultsOut: { enabled: false } });
        } finally {
            await sftp.close();
            rmSync(files, { recursive: true, force: true });
        }
    }, 60_000);
});
