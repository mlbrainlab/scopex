import AuditLog from './models/AuditLog.js';
import { logger } from './logger.js';

// Write one audit row. An audit failure is logged loudly but does not undo
// the action that already happened.
export async function audit({ actor, action, entity, entityId, ip, details }) {
    try {
        await AuditLog.create({
            actor: actor ? { id: actor.id, email: actor.email, role: actor.role } : undefined,
            action,
            entity,
            entityId: entityId != null ? String(entityId) : undefined,
            ip,
            details,
        });
    } catch (err) {
        logger.error({ err: err.message, action }, 'audit write failed');
    }
}

// Same, taking the actor and IP from an Express request.
export function auditReq(req, entry) {
    return audit({ actor: req.user, ip: req.ip, ...entry });
}
