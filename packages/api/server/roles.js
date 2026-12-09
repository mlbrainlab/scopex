import { createAccessControl } from 'better-auth/plugins/access';
import { defaultStatements } from 'better-auth/plugins/admin/access';

// Roles. Phase 1 only separates admins (user management) from everyone else;
// later phases give verifiers the right to sign off results.
export const ROLES = ['technician', 'verifier', 'admin'];

const ac = createAccessControl(defaultStatements);

const noAdminRights = { user: [], session: [] };

export const accessControl = ac;
export const roleDefinitions = {
    technician: ac.newRole(noAdminRights),
    verifier: ac.newRole(noAdminRights),
    // Everything the admin plugin offers except impersonating other users,
    // which would make the audit trail ambiguous.
    admin: ac.newRole({
        user: ['create', 'list', 'set-role', 'ban', 'delete', 'set-password', 'set-email', 'get', 'update'],
        session: ['list', 'revoke', 'delete'],
    }),
};
