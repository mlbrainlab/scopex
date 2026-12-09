import { fromNodeHeaders } from 'better-auth/node';
import { getAuth } from '../auth.js';
import { twoFactorRequired } from '../twoFactor.js';

// Attach the signed-in user (if any) to req.user.
export async function loadSession(req, _res, next) {
    try {
        const auth = await getAuth();
        const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
        if (session && !session.user.banned) {
            const u = session.user;
            req.user = { id: u.id, email: u.email, name: u.name, role: u.role, twoFactorEnabled: Boolean(u.twoFactorEnabled) };
            req.twoFactorSetupRequired = twoFactorRequired(req.user, { demo: Boolean(req.app.locals.demo) });
        }
        next();
    } catch (err) {
        next(err);
    }
}

function setupRequired(req, res) {
    if (!req.twoFactorSetupRequired) return false;
    res.status(403).json({ error: 'Set up two-factor sign-in to continue', code: '2fa_setup_required' });
    return true;
}

// Signed in, second factor set up where required.
export function requireAuth(req, res, next) {
    if (!req.user) return res.status(401).json({ error: 'Sign in required' });
    if (setupRequired(req, res)) return;
    next();
}

export function requireRole(...roles) {
    return (req, res, next) => {
        if (!req.user) return res.status(401).json({ error: 'Sign in required' });
        if (setupRequired(req, res)) return;
        if (!roles.includes(req.user.role)) return res.status(403).json({ error: 'Not allowed for your role' });
        next();
    };
}

// Signed in, even before two-factor setup (for the setup screen itself).
export function requireSession(req, res, next) {
    if (!req.user) return res.status(401).json({ error: 'Sign in required' });
    next();
}

// Who did something, as stored on records: id plus a display name.
export function actorOf(req) {
    return { id: req.user.id, name: req.user.name || req.user.email };
}
