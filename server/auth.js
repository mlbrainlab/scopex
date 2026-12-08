import { betterAuth } from 'better-auth';
import { mongodbAdapter } from 'better-auth/adapters/mongodb';
import { createAuthMiddleware, getSessionFromCtx, APIError } from 'better-auth/api';
import { admin } from 'better-auth/plugins';
import { config } from './config.js';
import { connectDb } from './db.js';
import { audit } from './audit.js';
import { accessControl, roleDefinitions } from './roles.js';

const HOUR = 60 * 60;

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
        ],
        databaseHooks: {
            session: {
                create: {
                    after: async (session, ctx) => {
                        const user = await ctx?.context.internalAdapter.findUserById(session.userId).catch(() => null);
                        await audit({
                            actor: { id: session.userId, email: user?.email, role: user?.role },
                            action: 'auth.sign_in',
                            entity: 'session',
                            ip: session.ipAddress,
                        });
                    },
                },
            },
        },
        hooks: {
            // Sign-out ends the session, so record who it was before it goes.
            before: createAuthMiddleware(async (ctx) => {
                if (ctx.path === '/sign-out') {
                    const session = await getSessionFromCtx(ctx).catch(() => null);
                    if (session) await audit({ actor: session.user, action: 'auth.sign_out', entity: 'session' });
                }
            }),
            after: createAuthMiddleware(async (ctx) => {
                const failed = ctx.context.returned instanceof APIError;
                if (ctx.path === '/sign-in/email' && failed) {
                    await audit({ actor: { email: String(ctx.body?.email ?? '').toLowerCase() }, action: 'auth.sign_in_failed', entity: 'session' });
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
