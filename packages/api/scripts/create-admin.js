// Creates the first admin account (or another admin later).
//
//   npm run create-admin
//   ADMIN_EMAIL=a@lab.example ADMIN_NAME="Lab Admin" ADMIN_PASSWORD=... npm run create-admin
//   docker compose run --rm app npm run create-admin
//
// Without the environment variables it asks interactively.
import { createInterface } from 'node:readline/promises';
import { stdin, stdout, env, exit } from 'node:process';
import { getAuth } from '../server/auth.js';
import { disconnectDb, settleBeforeExit } from '../server/db.js';
import { audit } from '../server/audit.js';

settleBeforeExit();

async function ask(rl, question, { hidden = false } = {}) {
    if (!hidden) return (await rl.question(question)).trim();
    // Hide the password while it is typed.
    const write = rl._writeToOutput;
    rl._writeToOutput = (s) => (s.includes(question) ? write.call(rl, s) : write.call(rl, '*'));
    const answer = await rl.question(question);
    rl._writeToOutput = write;
    stdout.write('\n');
    return answer;
}

const rl = env.ADMIN_PASSWORD ? null : createInterface({ input: stdin, output: stdout, terminal: true });
try {
    const email = env.ADMIN_EMAIL || (await ask(rl, 'Admin email: '));
    const name = env.ADMIN_NAME || (await ask(rl, 'Full name: ')) || 'Administrator';
    const password = env.ADMIN_PASSWORD || (await ask(rl, 'Password (at least 10 characters): ', { hidden: true }));
    if (!email || password.length < 10) throw new Error('An email and a password of at least 10 characters are required.');

    const auth = await getAuth();
    const { user } = await auth.api.createUser({ body: { email, name, password, role: 'admin' } });
    await audit({ actor: { email: 'command line' }, action: 'user.create-admin', entity: 'user', entityId: user.id, details: { role: 'admin' } });
    console.log(`Created admin ${user.email}. Sign in at the Scopex web app.`);
} catch (err) {
    console.error(`Could not create the admin: ${err.body?.message ?? err.message}`);
    exit(1);
} finally {
    rl?.close();
    await disconnectDb();
}
