// Turns off two-factor sign-in for one account, for someone (often the only
// admin) who lost their authenticator and their backup codes. They are signed
// out everywhere and set it up again at their next sign-in.
//
//   npm run reset-2fa -- someone@lab.example
//   docker compose run --rm app npm run reset-2fa -- someone@lab.example
import { argv, exit } from 'node:process';
import { getAuth, resetTwoFactor } from '../server/auth.js';
import { disconnectDb, settleBeforeExit } from '../server/db.js';
import { audit } from '../server/audit.js';

settleBeforeExit();

const email = (argv[2] ?? '').trim().toLowerCase();
if (!email) {
    console.error('Usage: npm run reset-2fa -- <email>');
    exit(2);
}
let code = 1;
try {
    const auth = await getAuth();
    const { internalAdapter } = await auth.$context;
    const found = await internalAdapter.findUserByEmail(email);
    if (!found) throw new Error(`No account with the email ${email}.`);
    await resetTwoFactor(found.user.id);
    await audit({ actor: { email: 'command line' }, action: 'user.reset_2fa', entity: 'user', entityId: found.user.id });
    console.log(`Two-factor sign-in was reset for ${email}. They set it up again at their next sign-in.`);
    code = 0;
} catch (err) {
    console.error(`Could not reset two-factor sign-in: ${err.body?.message ?? err.message}`);
} finally {
    await disconnectDb();
}
exit(code);
