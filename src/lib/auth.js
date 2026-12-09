import { createAuthClient } from 'better-auth/react';
import { adminClient, twoFactorClient } from 'better-auth/client/plugins';
import { t } from '../i18n';

// Talks to /api/auth on the same origin. The sign-in page handles the
// two-factor step itself, so no redirect is configured here.
export const authClient = createAuthClient({
    plugins: [adminClient(), twoFactorClient()],
});

// Roles that must use two-factor sign-in (the server enforces it).
export const TWO_FACTOR_ROLES = ['verifier', 'admin'];

export const ROLES = ['technician', 'verifier', 'admin'].map((value) => ({
    value,
    get label() {
        return t(`role.${value}`);
    },
    get description() {
        return t(`role.${value}.description`);
    },
}));

export function roleLabel(role) {
    return ROLES.find((r) => r.value === role)?.label ?? role ?? '—';
}
