// Two-factor sign-in (TOTP) for verifiers and admins. All data is synthetic.
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import request from 'supertest';
import { ORIGIN, PASSWORD, enrolTwoFactor, signIn, startTestApp, totp } from './test-helpers.js';

let ctx, AuditLog;
const post = (agent, path, body = {}) => agent.post(path).set('Origin', ORIGIN).send(body);
let n = 0;
async function newUser(role) {
    n += 1;
    const email = `${role}${n}@lab.test`;
    await ctx.auth.api.createUser({ body: { email, name: `Person ${n}`, password: PASSWORD, role } });
    return email;
}
const rowsFor = async (action) => AuditLog.find({ action }).lean();

beforeAll(async () => {
    ctx = await startTestApp();
    ({ default: AuditLog } = await import('./models/AuditLog.js'));
}, 120_000);

afterAll(() => ctx?.stop());

describe('who must set it up', () => {
    test('verifiers and admins can’t use the API until they have; technicians can', async () => {
        for (const role of ['verifier', 'admin']) {
            const agent = await signIn(ctx.app, await newUser(role));
            const res = await agent.get('/api/v1/orders');
            expect(res.status).toBe(403);
            expect(res.body.code).toBe('2fa_setup_required');
            expect((await agent.get('/api/v1/me')).body).toEqual({ twoFactorEnabled: false, twoFactorRequired: true });
        }
        const tech = await signIn(ctx.app, await newUser('technician'));
        expect((await tech.get('/api/v1/orders')).status).toBe(200);
        expect((await tech.get('/api/v1/me')).body).toEqual({ twoFactorEnabled: false, twoFactorRequired: false });
    });

    test('an admin who hasn’t set it up can’t manage users either', async () => {
        const email = await newUser('admin');
        const agent = await signIn(ctx.app, email);
        const create = () => post(agent, '/api/auth/admin/create-user', { email: `made-${Date.now()}@lab.test`, name: 'Made', password: PASSWORD, role: 'admin' });
        const refused = await create();
        expect(refused.status).toBe(403);
        expect(refused.body.code).toBe('2FA_SETUP_REQUIRED');
        expect((await agent.get('/api/auth/admin/list-users')).status).toBe(403);
        await enrolTwoFactor(agent);
        expect((await create()).status).toBe(200);
    });

    test('setting it up needs the password and a working code, then the API opens', async () => {
        const email = await newUser('verifier');
        const agent = await signIn(ctx.app, email);
        expect((await post(agent, '/api/auth/two-factor/enable', { password: 'wrong-password' })).status).toBe(400);

        const enabled = await post(agent, '/api/auth/two-factor/enable', { password: PASSWORD });
        expect(enabled.status).toBe(200);
        expect(enabled.body.totpURI).toMatch(/^otpauth:\/\/totp\/Scopex:/);
        expect(enabled.body.backupCodes).toHaveLength(10);
        const secret = new URL(enabled.body.totpURI).searchParams.get('secret');

        // Not on until a code from the app has been entered.
        expect((await agent.get('/api/v1/orders')).status).toBe(403);
        expect((await post(agent, '/api/auth/two-factor/verify-totp', { code: '000000' })).status).toBe(401);
        expect((await post(agent, '/api/auth/two-factor/verify-totp', { code: totp(secret) })).status).toBe(200);
        expect((await agent.get('/api/v1/orders')).status).toBe(200);
        expect((await agent.get('/api/v1/me')).body).toEqual({ twoFactorEnabled: true, twoFactorRequired: false });

        const rows = await AuditLog.find({ 'actor.email': email, action: /^auth\.2fa/ }).sort({ seq: 1 }).lean();
        expect(rows.map((r) => r.action)).toEqual(['auth.2fa_setup_failed', 'auth.2fa_enabled']);
        const setupFailed = await AuditLog.findOne({ action: 'auth.2fa_setup_failed', 'actor.email': email }).lean();
        expect(setupFailed.actor.role).toBe('verifier');
    });
});

describe('signing in', () => {
    let email, secret, backupCodes;
    beforeAll(async () => {
        email = await newUser('admin');
        ({ secret, backupCodes } = await enrolTwoFactor(await signIn(ctx.app, email)));
    });

    test('a password alone gives no session; the code does', async () => {
        const agent = request.agent(ctx.app);
        const first = await post(agent, '/api/auth/sign-in/email', { email, password: PASSWORD });
        expect(first.status).toBe(200);
        expect(first.body).toMatchObject({ twoFactorRedirect: true, twoFactorMethods: ['totp'] });
        expect((await agent.get('/api/v1/me')).status).toBe(401);

        expect((await post(agent, '/api/auth/two-factor/verify-totp', { code: '123456' })).status).toBe(401);
        expect((await post(agent, '/api/auth/two-factor/verify-totp', { code: totp(secret) })).status).toBe(200);
        expect((await agent.get('/api/v1/orders')).status).toBe(200);

        const mine = await AuditLog.find({ 'actor.email': email, action: /^auth\.sign_in/ }).sort({ seq: 1 }).lean();
        expect(mine.map((r) => r.action)).toEqual(['auth.sign_in', 'auth.sign_in_code_required', 'auth.sign_in']);
        expect(mine.at(-1).details).toEqual({ method: 'totp' });
        const failed = await AuditLog.findOne({ action: 'auth.sign_in_failed', 'details.step': 'code' }).lean();
        expect(failed).toBeTruthy();
    });

    test('a backup code works once', async () => {
        const code = backupCodes[0];
        const agent = request.agent(ctx.app);
        await post(agent, '/api/auth/sign-in/email', { email, password: PASSWORD });
        expect((await post(agent, '/api/auth/two-factor/verify-backup-code', { code })).status).toBe(200);
        expect((await agent.get('/api/v1/orders')).status).toBe(200);

        const again = request.agent(ctx.app);
        await post(again, '/api/auth/sign-in/email', { email, password: PASSWORD });
        expect((await post(again, '/api/auth/two-factor/verify-backup-code', { code })).status).toBe(401);
        expect((await again.get('/api/v1/me')).status).toBe(401);
    });

    test('a device can’t be remembered to skip the code', async () => {
        const agent = request.agent(ctx.app);
        await post(agent, '/api/auth/sign-in/email', { email, password: PASSWORD });
        const res = await post(agent, '/api/auth/two-factor/verify-totp', { code: totp(secret), trustDevice: true });
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('TRUST_DEVICE_DISABLED');
        expect((await agent.get('/api/v1/me')).status).toBe(401);
    });
});

describe('admin reset', () => {
    test('turns it off and signs the person out; only for other admins to do', async () => {
        const email = await newUser('verifier');
        const agent = await signIn(ctx.app, email);
        await enrolTwoFactor(agent);
        const id = (await agent.get('/api/auth/get-session')).body.user.id;

        expect((await post(ctx.agents.technician, `/api/v1/users/${id}/reset-2fa`)).status).toBe(403);
        expect((await post(ctx.agents.verifier, `/api/v1/users/${id}/reset-2fa`)).status).toBe(403);
        const adminId = (await ctx.agents.admin.get('/api/auth/get-session')).body.user.id;
        expect((await post(ctx.agents.admin, `/api/v1/users/${adminId}/reset-2fa`)).body.code).toBe('self');
        expect((await post(ctx.agents.admin, '/api/v1/users/nobody/reset-2fa')).status).toBe(404);

        expect((await post(ctx.agents.admin, `/api/v1/users/${id}/reset-2fa`)).status).toBe(204);
        expect((await agent.get('/api/v1/me')).status).toBe(401); // signed out
        const again = await signIn(ctx.app, email); // password only now…
        expect((await again.get('/api/v1/orders')).body.code).toBe('2fa_setup_required'); // …and must set it up again
        const row = await AuditLog.findOne({ action: 'user.reset_2fa', entityId: id }).lean();
        expect(row.actor.role).toBe('admin');
    });
});

describe('demo mode', () => {
    test('exempts only the demo accounts, and only while it is on', async () => {
        const { createApp } = await import('./app.js');
        const { createLocalStorage } = await import('./storage/local.js');
        const { DEMO_ACCOUNTS, DEMO_PASSWORD } = await import('./demo.js');
        const demoApp = createApp({ storage: createLocalStorage({ dir: '/tmp/scopex-unused' }), serveStatic: false, demo: true });
        await request(demoApp).get('/api/v1/demo/accounts'); // creates them

        const demoVerifier = DEMO_ACCOUNTS.find((a) => a.role === 'verifier').email;
        const inDemo = await signIn(demoApp, demoVerifier, { password: DEMO_PASSWORD });
        expect((await inDemo.get('/api/v1/orders')).status).toBe(200);
        const otherVerifier = await signIn(demoApp, await newUser('verifier'));
        expect((await otherVerifier.get('/api/v1/orders')).body.code).toBe('2fa_setup_required');
        // The same account on an install without demo mode must set it up.
        const outside = await signIn(ctx.app, demoVerifier, { password: DEMO_PASSWORD });
        expect((await outside.get('/api/v1/orders')).body.code).toBe('2fa_setup_required');
    });
});

test('secrets and codes never reach the audit log', async () => {
    const agent = await signIn(ctx.app, await newUser('admin'));
    const { secret, backupCodes } = await enrolTwoFactor(agent);
    const text = JSON.stringify(await AuditLog.find({}, { at: 0, hash: 0, prevHash: 0 }).lean());
    expect(text).not.toContain(secret);
    for (const code of backupCodes) expect(text).not.toContain(code);
});
