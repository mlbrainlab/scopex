// @vitest-environment node
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { ApiClient } from '@scopex/bridge/client';
import { saveIdentity, loadIdentity } from '@scopex/bridge/config';
import { createLog } from '@scopex/bridge/log';
import { BridgeService } from '@scopex/bridge/service';
import { astmOrdersIn, astmQuery, astmResults, astmTo, bloodCount, oruMessage, sendTo, sendWhenConnected } from '@scopex/bridge/simulator';
import { startTestApp } from './test-helpers.js';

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
        service = new BridgeService({ identity: loadIdentity(dir), dir, settings: { pollSeconds: 2, retentionDays: 7 }, log: createLog('silent'), ordersEveryMs: 1000 });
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
