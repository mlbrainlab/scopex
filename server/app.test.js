// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';

// All data here is synthetic.
const ORIGIN = 'http://localhost:4600';
const PASSWORD = 'correct-horse-battery';

let mongo, tmp, app, auth, AuditLog, FormSubmission, disconnectDb, createLocalStorage;
const agents = {};

async function signedInAgent(email) {
    const agent = request.agent(app);
    const res = await agent.post('/api/auth/sign-in/email').set('Origin', ORIGIN).send({ email, password: PASSWORD });
    expect(res.status, `sign in ${email}`).toBe(200);
    return agent;
}

beforeAll(async () => {
    mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    process.env.MONGO_URI = mongo.getUri('scopex_test');
    tmp = await mkdtemp(path.join(tmpdir(), 'scopex-test-'));

    ({ createLocalStorage } = await import('./storage/local.js'));
    const { createApp } = await import('./app.js');
    ({ getAuth: auth } = await import('./auth.js'));
    ({ default: AuditLog } = await import('./models/AuditLog.js'));
    ({ default: FormSubmission } = await import('./models/FormSubmission.js'));
    ({ disconnectDb } = await import('./db.js'));

    app = createApp({ storage: createLocalStorage({ dir: path.join(tmp, 'uploads') }), serveStatic: false });

    const a = await auth();
    for (const role of ['technician', 'verifier', 'admin']) {
        await a.api.createUser({ body: { email: `${role}@lab.test`, name: `Test ${role}`, password: PASSWORD, role } });
        agents[role] = await signedInAgent(`${role}@lab.test`);
    }
    agents.anonymous = request.agent(app);
}, 120_000);

afterAll(async () => {
    await disconnectDb?.();
    await mongo?.stop();
    if (tmp) await rm(tmp, { recursive: true, force: true });
});

const report = { templateName: 'Blood Test', formData: { Date: '2026-01-05', Hemoglobin: '13.1', patientName: 'Test Patient', labID: 'L-1' } };

describe('access control', () => {
    // [method, path, body] → expected status per role
    const cases = [
        ['get', '/api/v1/submissions', null, { anonymous: 401, technician: 200, verifier: 200, admin: 200 }],
        ['post', '/api/v1/submissions', report, { anonymous: 401, technician: 201, verifier: 201, admin: 201 }],
        ['get', '/api/v1/attachments/000000000000000000000000', null, { anonymous: 401, technician: 404, verifier: 404, admin: 404 }],
        ['get', '/api/auth/admin/list-users', null, { anonymous: 401, technician: 403, verifier: 403, admin: 200 }],
        [
            'post',
            '/api/auth/admin/create-user',
            { email: 'new@lab.test', name: 'New', password: PASSWORD, role: 'technician' },
            { anonymous: 401, technician: 403, verifier: 403, admin: 200 },
        ],
    ];

    for (const [method, url, body, expected] of cases) {
        for (const [role, status] of Object.entries(expected)) {
            test(`${role} ${method.toUpperCase()} ${url} → ${status}`, async () => {
                let req = agents[role][method](url).set('Origin', ORIGIN);
                if (body) req = req.send(body);
                expect((await req).status).toBe(status);
            });
        }
    }

    test('anonymous upload is rejected', async () => {
        const res = await agents.anonymous.post('/api/v1/attachments').set('Origin', ORIGIN).attach('file', Buffer.from('x'), 'a.txt');
        expect(res.status).toBe(401);
    });

    test('public sign-up is disabled', async () => {
        const res = await request(app).post('/api/auth/sign-up/email').set('Origin', ORIGIN).send({ email: 'x@lab.test', password: PASSWORD, name: 'X' });
        expect(res.status).toBeGreaterThanOrEqual(400);
    });

    test('an admin cannot assign a role that does not exist', async () => {
        const res = await agents.admin
            .post('/api/auth/admin/create-user')
            .set('Origin', ORIGIN)
            .send({ email: 'ghost@lab.test', name: 'Ghost', password: PASSWORD, role: 'superuser' });
        expect(res.status).toBe(400);
    });

    test('health check is public', async () => {
        expect((await request(app).get('/api/v1/health')).status).toBe(200);
    });

    test('unknown API routes return JSON 404', async () => {
        const res = await agents.technician.get('/api/v1/nope');
        expect(res.status).toBe(404);
        expect(res.body.error).toBe('Not found');
    });
});

describe('submissions', () => {
    test('validates the body', async () => {
        const bad = await agents.technician.post('/api/v1/submissions').send({ templateName: 7, formData: 'x' });
        expect(bad.status).toBe(400);
        expect(bad.body.issues.length).toBeGreaterThan(0);
    });

    test('drops client-supplied legacy file paths and records the author', async () => {
        const res = await agents.technician
            .post('/api/v1/submissions')
            .send({ templateName: 'Stool Examination', formData: { ...report.formData, filePath: '/etc/passwd' } });
        expect(res.status).toBe(201);
        const saved = await FormSubmission.findById(res.body.id).lean();
        expect(saved.formData.filePath).toBeUndefined();
        expect(saved.createdBy).toBeTruthy();
    });

    test('rejects an unknown attachment id', async () => {
        const res = await agents.technician
            .post('/api/v1/submissions')
            .send({ templateName: 'Blood Test', formData: { ...report.formData, attachmentId: '000000000000000000000000' } });
        expect(res.status).toBe(400);
    });

    test('filters by template and date', async () => {
        await agents.technician.post('/api/v1/submissions').send({ templateName: 'Semen Examination', formData: { Date: '2025-03-01' } });
        const res = await agents.verifier.get('/api/v1/submissions?templateName=Semen%20Examination&dateFrom=2025-01-01&dateTo=2025-12-31');
        expect(res.status).toBe(200);
        expect(res.body.length).toBe(1);
        expect(res.body[0].templateName).toBe('Semen Examination');
    });
});

describe('attachments', () => {
    test('upload, link to a report, and download through the API', async () => {
        const bytes = Buffer.from('synthetic slide image bytes');
        const up = await agents.technician.post('/api/v1/attachments').attach('file', bytes, { filename: 'slide 1 ü.png', contentType: 'image/png' });
        expect(up.status).toBe(201);

        const sub = await agents.technician
            .post('/api/v1/submissions')
            .send({ templateName: 'Blood Test', formData: { ...report.formData, attachmentId: up.body.id } });
        expect(sub.status).toBe(201);

        const down = await agents.verifier.get(`/api/v1/attachments/${up.body.id}`).buffer(true).parse((res, cb) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => cb(null, Buffer.concat(chunks)));
        });
        expect(down.status).toBe(200);
        expect(down.body.equals(bytes)).toBe(true);
        expect(down.headers['content-disposition']).toMatch(/^attachment;/);
        expect(down.headers['content-disposition']).toContain("filename*=UTF-8''slide%201%20%C3%BC.png");
        expect(down.headers['x-content-type-options']).toBe('nosniff');
    });
});

describe('audit log', () => {
    let before;
    beforeEach(async () => {
        before = new Date();
    });

    test('records reads, writes, uploads and downloads with the actor', async () => {
        const created = await agents.technician.post('/api/v1/submissions').send(report);
        await agents.verifier.get('/api/v1/submissions');
        const up = await agents.technician.post('/api/v1/attachments').attach('file', Buffer.from('a'), 'a.txt');
        await agents.admin.get(`/api/v1/attachments/${up.body.id}`);

        const rows = await AuditLog.find({ at: { $gte: before } }).lean();
        const byAction = Object.fromEntries(rows.map((r) => [r.action, r]));
        expect(byAction['submission.create'].entityId).toBe(created.body.id);
        expect(byAction['submission.create'].actor.role).toBe('technician');
        expect(byAction['submission.list'].actor.role).toBe('verifier');
        expect(byAction['attachment.upload']).toBeTruthy();
        expect(byAction['attachment.download'].actor.role).toBe('admin');
        // No result values or patient names in audit rows.
        expect(JSON.stringify(rows)).not.toContain('Test Patient');
        expect(JSON.stringify(rows)).not.toContain('13.1');
    });

    test('records sign-ins, failed sign-ins and admin actions', async () => {
        await signedInAgent('verifier@lab.test');
        await request(app).post('/api/auth/sign-in/email').set('Origin', ORIGIN).send({ email: 'verifier@lab.test', password: 'wrong-password' });
        await agents.admin
            .post('/api/auth/admin/create-user')
            .set('Origin', ORIGIN)
            .send({ email: 'audited@lab.test', name: 'Audited', password: PASSWORD, role: 'verifier' });

        const signedOut = await signedInAgent('technician@lab.test');
        await signedOut.post('/api/auth/sign-out').set('Origin', ORIGIN).send({});

        const rows = await AuditLog.find({ at: { $gte: before } }).lean();
        const actions = rows.map((r) => r.action);
        expect(actions).toEqual(expect.arrayContaining(['auth.sign_in', 'auth.sign_in_failed', 'auth.sign_out', 'user.create-user']));
        expect(rows.find((r) => r.action === 'auth.sign_in').actor).toMatchObject({ email: 'verifier@lab.test', role: 'verifier' });
        expect(rows.find((r) => r.action === 'auth.sign_out').actor).toMatchObject({ email: 'technician@lab.test', role: 'technician' });
        expect(rows.find((r) => r.action === 'user.create-user').actor.role).toBe('admin');
    });

    test('is append-only', async () => {
        await expect(AuditLog.updateOne({}, { action: 'tampered' })).rejects.toThrow(/append-only/);
        await expect(AuditLog.deleteMany({})).rejects.toThrow(/append-only/);
    });
});

describe('logging', () => {
    test('redacts patient data and never logs query strings', async () => {
        const { createLogger, requestLogger } = await import('./logger.js');
        const lines = [];
        const sink = new Writable({
            write(chunk, _enc, cb) {
                lines.push(chunk.toString());
                cb();
            },
        });
        const log = createLogger({ level: 'info', destination: sink });
        log.info({ formData: { Hemoglobin: '13.1' }, patientName: 'Test Patient', user: { email: 'tech@lab.test' } }, 'x');
        log.info({ patient: { familyName: 'Zedperson', dob: '1971-02-03' }, mrn: 'MRN-555', report: { values: [{ key: 'Hb', value: '9.9' }], comment: 'Sample note' } }, 'y');

        const express = (await import('express')).default;
        const mini = express();
        mini.use(requestLogger(log));
        mini.get('/r', (_req, res) => res.send('ok'));
        await request(mini).get('/r?patient=Test%20Patient');

        const out = lines.join('');
        expect(out).not.toContain('Test Patient');
        expect(out).not.toContain('13.1');
        expect(out).not.toContain('tech@lab.test');
        for (const secret of ['Zedperson', '1971-02-03', 'MRN-555', '9.9', 'Sample note']) expect(out).not.toContain(secret);
        expect(out).toContain('"path":"/r"');
    });
});

describe('static serving', () => {
    test('serves the SPA for client routes and keeps API 404s as JSON', async () => {
        const { createApp } = await import('./app.js');
        const dir = path.join(tmp, 'build');
        await (await import('node:fs/promises')).mkdir(dir, { recursive: true });
        await writeFile(path.join(dir, 'index.html'), '<!doctype html><title>Scopex</title>');
        const served = createApp({ storage: createLocalStorage({ dir: tmp }), serveStatic: true, staticDir: dir });

        const page = await request(served).get('/admin');
        expect(page.status).toBe(200);
        expect(page.text).toContain('<title>Scopex</title>');
        expect(page.headers['content-security-policy']).toContain("default-src 'self'");

        const api = await request(served).get('/api/v1/missing');
        expect(api.status).toBe(404);
        expect(api.body.error).toBe('Not found');
    });
});

describe('demo mode', () => {
    test('is off by default', async () => {
        const res = await request(app).get('/api/v1/demo/accounts');
        expect(res.status).toBe(404);
    });

    test('creates the demo accounts once and they can sign in with their roles', async () => {
        const { createApp } = await import('./app.js');
        const demoApp = createApp({ storage: createLocalStorage({ dir: tmp }), serveStatic: false, demo: true });

        const [first, second] = await Promise.all([request(demoApp).get('/api/v1/demo/accounts'), request(demoApp).get('/api/v1/demo/accounts')]);
        expect(first.status).toBe(200);
        expect(second.body).toEqual(first.body);
        expect(first.headers['cache-control']).toBe('no-store');
        const accounts = first.body.accounts;
        expect(accounts.map((a) => a.role).sort()).toEqual(['admin', 'technician', 'verifier']);

        await request(demoApp).get('/api/v1/demo/accounts');
        const { default: mongoose } = await import('mongoose');
        expect(await mongoose.connection.collection('user').countDocuments({ email: /@demo\.test$/ })).toBe(3);
        expect(await mongoose.connection.collection('panels').countDocuments({ example: true })).toBe(6);

        for (const account of accounts) {
            const agent = request.agent(demoApp);
            const res = await agent.post('/api/auth/sign-in/email').set('Origin', ORIGIN).send({ email: account.email, password: account.password });
            expect(res.status, account.email).toBe(200);
            const session = await agent.get('/api/auth/get-session');
            expect(session.body.user.role).toBe(account.role);
        }
        expect(await AuditLog.countDocuments({ action: 'user.create-demo' })).toBe(3);
    });
});
