import { DEMO_ACCOUNTS } from './demoAccounts.js';

// Roles that must sign in with a second factor: they release results and
// manage the lab.
export const TWO_FACTOR_ROLES = ['verifier', 'admin'];
const DEMO_EMAILS = new Set(DEMO_ACCOUNTS.map((a) => a.email));

// Whether this user must set up two-factor sign-in before doing anything
// else. The demo accounts are exempt, and only while demo mode is on.
export function twoFactorRequired(user, { demo = false } = {}) {
    if (!TWO_FACTOR_ROLES.includes(user.role) || user.twoFactorEnabled) return false;
    return !(demo && DEMO_EMAILS.has(user.email));
}
