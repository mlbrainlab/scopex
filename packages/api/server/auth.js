import { betterAuth } from 'better-auth';
import { mongodbAdapter } from 'better-auth/adapters/mongodb';
import { createAuthMiddleware, getSessionFromCtx, APIError } from 'better-auth/api';
import { admin, twoFactor } from 'better-auth/plugins';
import { config } from './config.js';
import { connectDb } from './db.js';
import { audit } from './audit.js';
import { accessControl, roleDefinitions } from './roles.js';
import { twoFactorRequired } from './twoFactor.js';

const HOUR = 60 * 60;

// Where a second-factor code is checked, for sign-in or while setting it up.
const CODE_PATHS = new Set(['/two-factor/verify-totp', '/two-factor/verify-backup-code']);
// The signed-in user behind a code request (setting up), or null (signing
// in). Set in the before hook, read in the after hook.
const codeRequestUser = new WeakMap();

// The address a request came from, as better-auth records it for sessions.
function ipOf(ctx) {
    return ctx.request?.headers.get('x-forwarded-for')?.split(',')[0].trim() || undefined;
}

// Turns two-factor sign-in off for one user and ends their sessions, so their
// next sign-in asks them to set it up again. Used by admins and the command line.
export async function resetTwoFactor(userId) {
    const auth = await getAuth();
    const ctx = await auth.$context;
    const user = await ctx.internalAdapter.findUserById(userId);
    if (!user) return null;
    await ctx.internalAdapter.updateUser(userId, { twoFactorEnabled: false });
    await ctx.adapter.deleteMany({ model: 'twoFactor', where: [{ field: 'userId', value: userId }] });
    await ctx.internalAdapter.deleteUserSessions(userId);
    return user;
}

function createAuth(db) {
    return betterAuth({
        appName: 'Scopex',
        baseURL: config.auth.baseURL,
        secret: config.auth.secret,
        trustedOrigins: config.auth.trustedOrigins,
        // No client passed, so no multi-document transactions: works on a
        // plain mongod as well as a replica set.
        database: mongodbAdapter(db),
        emailAndPassword: {
            enabled: true,
            // Accounts are created by an admin (or scripts/create-admin.js), never by sign-up.
            disableSignUp: true,
            minPasswordLength: 10,
        },
        session: {
            expiresIn: 12 * HOUR, // a working shift
            updateAge: HOUR,
        },
        rateLimit: {
            enabled: !config.isTest,
            storage: 'database', // shared across serverless instances
        },
        telemetry: { enabled: false },
        plugins: [
            admin({
                ac: accessControl,
                roles: roleDefinitions,
                defaultRole: 'technician',
                adminRoles: ['admin'],
            }),
            // Authenticator-app codes (TOTP) plus one-time backup codes.
            // Required for verifiers and admins (see middleware/session.js).
            twoFactor({ issuer: 'Scopex' }),
        ],
        hooks: {
            before: createAuthMiddleware(async (ctx) => {
                // Sign-out ends the session, so record who it was before it goes.
                if (ctx.path === '/sign-out') {
                    const session = await getSessionFromCtx(ctx).catch(() => null);
                    if (session) await audit({ actor: session.user, action: 'auth.sign_out', entity: 'session' });
                }
                // Managing users is closed until the admin has set up two-factor
                // sign-in, like the rest of the API (middleware/session.js).
                if (ctx.path.startsWith('/admin/')) {
                    const session = await getSessionFromCtx(ctx).catch(() => null);
                    if (session && twoFactorRequired(session.user, { demo: config.demo })) {
                        throw new APIError('FORBIDDEN', { message: 'Set up two-factor sign-in to continue', code: '2FA_SETUP_REQUIRED' });
                    }
                }
                if (CODE_PATHS.has(ctx.path)) {
                    // Lab computers are shared: a device is never trusted to skip the code.
                    if (ctx.body?.trustDevice) {
                        throw new APIError('BAD_REQUEST', { message: 'Scopex asks for a code at every sign-in; devices can’t be remembered.', code: 'TRUST_DEVICE_DISABLED' });
                    }
                    if (ctx.request) codeRequestUser.set(ctx.request, (await getSessionFromCtx(ctx).catch(() => null))?.user ?? null);
                }
            }),
            after: createAuthMiddleware(async (ctx) => {
                const returned = ctx.context.returned;
                const failed = returned instanceof APIError;
                const ip = ipOf(ctx);
                if (ctx.path === '/sign-in/email') {
                    if (failed) {
                        await audit({ actor: { email: String(ctx.body?.email ?? '').toLowerCase() }, action: 'auth.sign_in_failed', entity: 'session', ip });
                    } else if (returned?.user) {
                        // This hook runs before the two-factor plugin's: with it on,
                        // the password was right but a code is still needed.
                        const u = returned.user;
                        await audit({
                            actor: { id: u.id, email: u.email, role: u.role },
                            action: u.twoFactorEnabled ? 'auth.sign_in_code_required' : 'auth.sign_in',
                            entity: 'session',
                            ip,
                        });
                    }
                }
                if (CODE_PATHS.has(ctx.path)) {
                    const method = ctx.path.endsWith('backup-code') ? 'backup_code' : 'totp';
                    const setupBy = ctx.request ? codeRequestUser.get(ctx.request) : null;
                    const setup = Boolean(setupBy);
                    const u = returned?.user;
                    if (failed) {
                        // During sign-in nobody is signed in yet, so only the address is known.
                        await audit({ actor: setupBy ?? undefined, action: setup ? 'auth.2fa_setup_failed' : 'auth.sign_in_failed', entity: 'session', ip, details: { step: 'code', method } });
                    } else if (u) {
                        await audit({ actor: { id: u.id, email: u.email, role: u.role }, action: setup ? 'auth.2fa_enabled' : 'auth.sign_in', entity: 'session', ip, details: { method } });
                    }
                }
                if (!failed && ctx.path === '/two-factor/disable') {
                    await audit({ actor: ctx.context.session?.user, action: 'auth.2fa_disabled', entity: 'user', entityId: ctx.context.session?.user?.id, ip });
                }
                if (!failed && ctx.path === '/two-factor/generate-backup-codes') {
                    await audit({ actor: ctx.context.session?.user, action: 'auth.2fa_backup_codes_renewed', entity: 'user', entityId: ctx.context.session?.user?.id, ip });
                }
                if (ctx.path.startsWith('/admin/') && ctx.request?.method === 'POST') {
                    const actor = ctx.context.session?.user;
                    const returned = ctx.context.returned;
                    await audit({
                        actor,
                        action: `user.${ctx.path.slice('/admin/'.length)}${failed ? '_denied' : ''}`,
                        entity: 'user',
                        entityId: ctx.body?.userId ?? returned?.user?.id,
                        details: ctx.body?.role ? { role: ctx.body.role } : undefined,
                    });
                }
            }),
        },
    });
}

// The auth instance needs a live database handle, so it is built on first use.
let authPromise = null;
export function getAuth() {
    if (!authPromise) {
        authPromise = connectDb()
            .then((conn) => createAuth(conn.db))
            .catch((err) => {
                authPromise = null;
                throw err;
            });
    }
    return authPromise;
}

export function resetAuth() {
    authPromise = null;
}
