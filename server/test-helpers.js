// Shared setup for API tests: a throwaway MongoDB replica set, the app, and a
// signed-in supertest agent per role. All data in tests is synthetic.
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { createHmac } from 'node:crypto';
import request from 'supertest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const ORIGIN = 'http://localhost:4600';
export const PASSWORD = 'correct-horse-battery';

// An authenticator app's current code (RFC 6238: SHA-1, 30 s, 6 digits) for a
// base32 secret, written out here so the tests don't trust the code under test.
export function totp(secret, at = Date.now()) {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    let bits = '';
    for (const ch of secret.replace(/=+$/, '').toUpperCase()) bits += alphabet.indexOf(ch).toString(2).padStart(5, '0');
    const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
    const counter = Buffer.alloc(8);
    counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
    const h = createHmac('sha1', key).update(counter).digest();
    const offset = h[h.length - 1] & 0xf;
    return String((h.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

// Sets up two-factor sign-in for a signed-in agent, as a person would on the
// setup screen. Returns the secret and backup codes.
export async function enrolTwoFactor(agent, password = PASSWORD) {
    const res = await agent.post('/api/auth/two-factor/enable').set('Origin', ORIGIN).send({ password });
    if (res.status !== 200) throw new Error(`enable 2FA: ${res.status} ${JSON.stringify(res.body)}`);
    const secret = new URL(res.body.totpURI).searchParams.get('secret');
    const ok = await agent.post('/api/auth/two-factor/verify-totp').set('Origin', ORIGIN).send({ code: totp(secret) });
    if (ok.status !== 200) throw new Error(`verify 2FA: ${ok.status} ${JSON.stringify(ok.body)}`);
    return { secret, backupCodes: res.body.backupCodes };
}

// Signs in with a password and, when asked for one, a code.
export async function signIn(app, email, { password = PASSWORD, secret } = {}) {
    const agent = request.agent(app);
    const res = await agent.post('/api/auth/sign-in/email').set('Origin', ORIGIN).send({ email, password });
    if (res.status !== 200) throw new Error(`sign in ${email}: ${res.status}`);
    if (res.body.twoFactorRedirect) {
        const ok = await agent.post('/api/auth/two-factor/verify-totp').set('Origin', ORIGIN).send({ code: totp(secret) });
        if (ok.status !== 200) throw new Error(`code for ${email}: ${ok.status}`);
    }
    return agent;
}

export async function startTestApp(options = {}) {
    const mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    process.env.MONGO_URI = mongo.getUri('scopex_test');
    const tmp = await mkdtemp(path.join(tmpdir(), 'scopex-test-'));

    const { createLocalStorage } = await import('./storage/local.js');
    const { createApp } = await import('./app.js');
    const { getAuth } = await import('./auth.js');
    const { disconnectDb } = await import('./db.js');

    const app = createApp({ storage: createLocalStorage({ dir: path.join(tmp, 'uploads') }), serveStatic: false, ...options });
    const auth = await getAuth();

    // Verifiers and admins set up two-factor sign-in, as they must.
    const agents = { anonymous: request.agent(app) };
    const secrets = {};
    for (const role of ['technician', 'verifier', 'admin']) {
        await auth.api.createUser({ body: { email: `${role}@lab.test`, name: `Test ${role}`, password: PASSWORD, role } });
        agents[role] = await signIn(app, `${role}@lab.test`);
        if (role !== 'technician') secrets[role] = (await enrolTwoFactor(agents[role])).secret;
    }

    async function stop() {
        await disconnectDb();
        await mongo.stop();
        await rm(tmp, { recursive: true, force: true });
    }

    return { app, auth, agents, secrets, stop };
}
