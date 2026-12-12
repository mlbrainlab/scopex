// @vitest-environment node
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import request from 'supertest';
import { startTestApp } from './test-helpers.js';

// Readiness and metrics for monitoring. All data is synthetic.
const TOKEN = randomBytes(24).toString('base64url');
process.env.MONITORING_TOKEN = TOKEN;
let ctx, app, agents, config, Bridge, Instrument;

beforeAll(async () => {
    ctx = await startTestApp();
    ({ app, agents } = ctx);
    ({ config } = await import('./config.js'));
    ({ default: Bridge } = await import('./models/Bridge.ts'));
    ({ default: Instrument } = await import('./models/Instrument.ts'));
}, 120_000);

afterAll(async () => {
    await ctx?.stop();
});

const metrics = (token = TOKEN) => request(app).get('/api/v1/metrics').set('Authorization', `Bearer ${token}`);

describe('health', () => {
    test('liveness and readiness say ok or not, nothing else', async () => {
        expect((await request(app).get('/api/v1/health')).body).toEqual({ ok: true });
        const ready = await request(app).get('/api/v1/health/ready');
        expect(ready.status).toBe(200);
        expect(ready.body).toEqual({ ok: true });
        expect(ready.headers['cache-control']).toBe('no-store');
    });

    test('the version is the package’s', async () => {
        const { VERSION } = await import('./version.ts');
        expect(VERSION).toBe(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
    });
});

describe('metrics', () => {
    test('only with the monitoring token; a session cookie is not enough', async () => {
        expect((await request(app).get('/api/v1/metrics')).status).toBe(401);
        expect((await metrics('wrong-token-wrong-token-wrong-token')).status).toBe(401);
        expect((await agents.admin.get('/api/v1/metrics')).status).toBe(401);
        const saved = config.monitoringToken;
        config.monitoringToken = '';
        try {
            expect((await metrics()).status).toBe(404);
        } finally {
            config.monitoringToken = saved;
        }
    });

    test('Prometheus text with bridges, queues and counts, and no patient data', async () => {
        // A patient and an order, to be sure none of it shows.
        expect((await agents.admin.post('/api/v1/panels/examples')).status).toBe(200);
        const made = await agents.technician.post('/api/v1/orders').send({ patient: { familyName: 'Monitorova', givenName: 'Ida', dob: '1970-01-01', sex: 'F', mrn: 'MON-1' }, panels: ['CBC'] });
        expect(made.status).toBe(201);
        const bridge = await Bridge.create({ name: 'Main lab', publicKey: 'x', pairedAt: new Date(), lastSeenAt: new Date(Date.now() - 42_000) });
        const instrument = await Instrument.create({ name: 'Hema "one"', bridge: bridge._id, driver: 'hl7', transport: { kind: 'tcp-server', port: 5100 } });
        await Bridge.updateOne({ _id: bridge._id }, { $set: { status: { pending: 3, oldestPendingAt: new Date(Date.now() - 90_000), instruments: [{ id: String(instrument._id), state: 'connected' }] } } });
        const res = await metrics();
        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toMatch(/^text\/plain; version=0\.0\.4/);
        const text = res.text;
        expect(text).toMatch(/^# HELP scopex_info /m);
        expect(text).toMatch(/^scopex_info\{version="\d+\.\d+\.\d+"\} 1$/m);
        expect(text).toMatch(/^scopex_bridge_last_seen_age_seconds\{bridge="[0-9a-f]{24}",name="Main lab"\} 4[2-9]$/m);
        expect(text).toMatch(/^scopex_bridge_queue_pending\{bridge="[0-9a-f]{24}",name="Main lab"\} 3$/m);
        expect(text).toMatch(/^scopex_bridge_queue_oldest_age_seconds\{[^}]*\} (9\d|1\d\d)$/m);
        expect(text).toMatch(/^scopex_instrument_connection\{[^}]*instrument_name="Hema \\"one\\"",state="connected"\} 1$/m);
        expect(text).toMatch(/^scopex_instrument_connection\{[^}]*state="error"\} 0$/m);
        expect(text).toMatch(/^scopex_deliveries\{status="failed"\} 0$/m);
        expect(text).toMatch(/^scopex_unmatched_results_open 0$/m);
        expect(text).toMatch(/^scopex_messages_last_24h\{status="error"\} 0$/m);
        expect(text).not.toContain('Monitorova');
        expect(text).not.toContain('MON-1');
        // Every sample line is a name, optional labels and a number.
        for (const line of text.trim().split('\n').filter((l) => !l.startsWith('#'))) expect(line, JSON.stringify(line)).toMatch(/^[a-z_][a-z0-9_]*(\{.*\})? -?\d+$/);
    });
});
