import { Router } from 'express';
import { requireRole } from '../middleware/session.js';
import { auditReq } from '../audit.js';
import { verifyAuditLog } from '../auditVerify.js';

export function auditRouter() {
    const router = Router();

    // Checks the whole hash chain. Admins only; the check itself is recorded.
    router.post('/verify', requireRole('admin'), async (req, res, next) => {
        try {
            const result = await verifyAuditLog();
            await auditReq(req, {
                action: 'audit.verify',
                entity: 'auditLog',
                details: { ok: result.ok, rows: result.rows, problems: result.problemCount, latestSeq: result.latest?.seq },
            });
            res.set('Cache-Control', 'no-store').json(result);
        } catch (err) {
            next(err);
        }
    });

    return router;
}
