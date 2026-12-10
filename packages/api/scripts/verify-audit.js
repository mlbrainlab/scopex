// Checks the audit log's hash chain (see docs/audit-log.md).
//
//   npm run audit:verify
//   npm run audit:verify -- --expect 1234:<hash>   # a row recorded earlier
//   docker compose run --rm app npm run audit:verify
//
// Exits with 1 when anything is wrong.
import { argv, exit } from 'node:process';
import { connectDb, disconnectDb, settleBeforeExit } from '../server/db.js';
import { audit } from '../server/audit.js';
import { verifyAuditLog } from '../server/auditVerify.js';

settleBeforeExit();

const DESCRIBE = {
    edited: (p) => `row ${p.seq}: contents changed since it was written`,
    link: (p) => `row ${p.seq}: doesn't follow the row before it (a row was inserted, removed or moved)`,
    missing: (p) => (p.upTo > p.seq ? `rows ${p.seq}–${p.upTo} are missing` : `row ${p.seq} is missing`),
    repeated: (p) => `row ${p.seq} appears more than once`,
    start: () => 'the chain has no proper first row',
    earlier: (p) => `rows from before the chain changed (recorded ${p.expected}, found ${p.found})`,
    unchained: (p) => `row ${p.id} was written without the chain after it started`,
    expected_changed: (p) => `row ${p.seq} no longer has the hash you recorded`,
    expected_missing: (p) => `row ${p.seq}, which you recorded, is gone`,
};

let expect;
const at = argv.indexOf('--expect');
if (at !== -1) {
    const m = /^(\d+):([0-9a-f]{64})$/i.exec(argv[at + 1] ?? '');
    if (!m) {
        console.error('Use --expect <seq>:<hash>, for example --expect 1234:9f86d0…');
        exit(2);
    }
    expect = { seq: Number(m[1]), hash: m[2].toLowerCase() };
}

let failed = true;
try {
    await connectDb();
    const r = await verifyAuditLog({ expect });
    failed = !r.ok;
    console.log(`Chained rows: ${r.rows}. Rows from before the chain: ${r.earlier.rows}.`);
    if (r.latest) console.log(`Latest row: ${r.latest.seq}  ${r.latest.hash}  (${new Date(r.latest.at).toISOString()})`);
    if (r.ok) console.log('OK: no changes found.');
    else {
        console.log(`PROBLEMS: ${r.problemCount}`);
        for (const p of r.problems) console.log(`  - ${DESCRIBE[p.kind]?.(p) ?? JSON.stringify(p)}`);
        if (r.problemCount > r.problems.length) console.log(`  … and ${r.problemCount - r.problems.length} more`);
    }
    await audit({ actor: { email: 'command line' }, action: 'audit.verify', entity: 'auditLog', details: { ok: r.ok, rows: r.rows, problems: r.problemCount, latestSeq: r.latest?.seq } });
} catch (err) {
    console.error(`Could not check the audit log: ${err.message}`);
} finally {
    await disconnectDb();
}
exit(failed ? 1 : 0);
