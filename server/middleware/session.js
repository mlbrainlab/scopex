import { fromNodeHeaders } from 'better-auth/node';
import { getAuth } from '../auth.js';

// Attach the signed-in user (if any) to req.user.
export async function loadSession(req, _res, next) {
    try {
        const auth = await getAuth();
        const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
        if (session && !session.user.banned) {
            req.user = { id: session.user.id, email: session.user.email, name: session.user.name, role: session.user.role };
        }
        next();
    } catch (err) {
        next(err);
    }
}

export function requireAuth(req, res, next) {
    if (!req.user) return res.status(401).json({ error: 'Sign in required' });
    next();
}

export function requireRole(...roles) {
    return (req, res, next) => {
        if (!req.user) return res.status(401).json({ error: 'Sign in required' });
        if (!roles.includes(req.user.role)) return res.status(403).json({ error: 'Not allowed for your role' });
        next();
    };
}

// Who did something, as stored on records: id plus a display name.
export function actorOf(req) {
    return { id: req.user.id, name: req.user.name || req.user.email };
}
