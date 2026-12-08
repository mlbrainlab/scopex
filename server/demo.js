import { Router } from 'express';
import { getAuth } from './auth.js';
import { audit } from './audit.js';

// Test accounts for trying Scopex out. With DEMO_MODE=true they are created
// on first use and listed on the sign-in screen, password included, so anyone
// who can open the site can sign in as them, admin included. Never turn demo
// mode on for an install that holds real patient data.
export const DEMO_PASSWORD = 'scopex-demo-password';
export const DEMO_ACCOUNTS = [
    { email: 'admin@demo.test', name: 'Demo Admin', role: 'admin' },
    { email: 'tech@demo.test', name: 'Demo Technician', role: 'technician' },
];

let ready;

// Creates any demo account that doesn't exist yet. Runs once per process.
export function ensureDemoAccounts() {
    ready ??= createMissing().catch((err) => {
        ready = undefined;
        throw err;
    });
    return ready;
}

async function createMissing() {
    const auth = await getAuth();
    const { internalAdapter } = await auth.$context;
    for (const account of DEMO_ACCOUNTS) {
        if (await internalAdapter.findUserByEmail(account.email)) continue;
        const { user } = await auth.api.createUser({ body: { ...account, password: DEMO_PASSWORD } });
        await audit({
            actor: { email: 'demo mode' },
            action: 'user.create-demo',
            entity: 'user',
            entityId: user.id,
            details: { email: account.email, role: account.role },
        });
    }
}

export function demoRouter() {
    const router = Router();
    router.get('/accounts', async (_req, res, next) => {
        try {
            await ensureDemoAccounts();
            res.set('Cache-Control', 'no-store').json({
                accounts: DEMO_ACCOUNTS.map((a) => ({ ...a, password: DEMO_PASSWORD })),
            });
        } catch (err) {
            next(err);
        }
    });
    return router;
}
