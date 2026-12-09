import { Router } from 'express';
import { requireRole, requireSession } from '../middleware/session.js';
import { auditReq } from '../audit.js';
import { resetTwoFactor } from '../auth.js';

// The signed-in user's own security state, readable before two-factor setup
// so the web app knows whether to show the setup screen.
export function meRouter() {
    const router = Router();
    router.get('/', requireSession, (req, res) => {
        res.set('Cache-Control', 'no-store').json({
            twoFactorEnabled: req.user.twoFactorEnabled,
            twoFactorRequired: req.twoFactorSetupRequired,
        });
    });
    return router;
}

// User management that better-auth's admin plugin doesn't cover.
export function usersRouter() {
    const router = Router();

    // For someone who lost their authenticator and backup codes: turns their
    // two-factor sign-in off and signs them out everywhere. Not for yourself:
    // another admin, or `npm run reset-2fa` on the server, does that.
    router.post('/:id/reset-2fa', requireRole('admin'), async (req, res, next) => {
        try {
            if (req.params.id === req.user.id) {
                return res.status(400).json({ error: 'Ask another admin to reset your two-factor sign-in.', code: 'self' });
            }
            const user = await resetTwoFactor(req.params.id);
            if (!user) return res.status(404).json({ error: 'Not found' });
            await auditReq(req, { action: 'user.reset_2fa', entity: 'user', entityId: user.id });
            res.status(204).end();
        } catch (err) {
            next(err);
        }
    });

    return router;
}
