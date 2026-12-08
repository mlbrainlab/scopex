// Shared setup for API tests: a throwaway MongoDB replica set, the app, and a
// signed-in supertest agent per role. All data in tests is synthetic.
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const ORIGIN = 'http://localhost:4600';
export const PASSWORD = 'correct-horse-battery';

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

    const agents = { anonymous: request.agent(app) };
    for (const role of ['technician', 'verifier', 'admin']) {
        await auth.api.createUser({ body: { email: `${role}@lab.test`, name: `Test ${role}`, password: PASSWORD, role } });
        const agent = request.agent(app);
        const res = await agent.post('/api/auth/sign-in/email').set('Origin', ORIGIN).send({ email: `${role}@lab.test`, password: PASSWORD });
        if (res.status !== 200) throw new Error(`sign in ${role}: ${res.status}`);
        agents[role] = agent;
    }

    async function stop() {
        await disconnectDb();
        await mongo.stop();
        await rm(tmp, { recursive: true, force: true });
    }

    return { app, auth, agents, stop };
}
