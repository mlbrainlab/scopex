import { createAuthClient } from 'better-auth/react';
import { adminClient } from 'better-auth/client/plugins';

// Talks to /api/auth on the same origin.
export const authClient = createAuthClient({
    plugins: [adminClient()],
});

export const ROLES = [
    { value: 'technician', label: 'Technician', description: 'Enters results and views reports' },
    { value: 'verifier', label: 'Verifier', description: 'Everything a technician can do; will sign off results' },
    { value: 'admin', label: 'Admin', description: 'Manages users and settings' },
];

export function roleLabel(role) {
    return ROLES.find((r) => r.value === role)?.label ?? role ?? '—';
}
