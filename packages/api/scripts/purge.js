// Deletes records past the lab's retention period (Lab settings), or with
// no --yes only counts what would be deleted. Audit rows are never deleted.
//
//   npm run purge                  count only
//   npm run purge -- --yes         delete
//   docker compose run --rm app npm run purge -- --yes
//
// Take a backup first: a purge can't be undone (except by restoring one).
import { argv, exit } from 'node:process';
import { disconnectDb, connectDb, settleBeforeExit } from '../server/db.js';
import { createStorage } from '../server/storage/index.js';
import { audit } from '../server/audit.js';
import { addCounts, emptyCounts, emptyKept } from '../server/retention/purge.ts';
import { previewStep, retentionYears, startRun, stepRun } from '../server/retention/runs.ts';

settleBeforeExit();

const yes = argv.includes('--yes');
const actor = {
    id: 'command-line',
    name: 'Command line (npm run purge)',
    email: 'command line',
};
const show = (title, counts, kept) => {
    console.log(title);
    for (const [k, n] of Object.entries(counts)) if (n) console.log(`  ${k.padEnd(16)} ${n}`);
    if (!Object.values(counts).some(Boolean)) console.log('  nothing');
    console.log('Kept although old:');
    console.log(`  orders still in progress   ${kept.openOrders}`);
    console.log(`  results not yet released   ${kept.unfinishedResults}`);
    console.log(`  results still being sent   ${kept.sending}`);
};

let code = 1;
try {
    await connectDb();
    const years = await retentionYears();
    if (!years) throw new Error('No retention period is set (Lab settings → Records retention).');
    const storage = createStorage();
    if (!yes) {
        const counts = emptyCounts();
        const kept = emptyKept();
        let cursor;
        let cutoff;
        do {
            const step = await previewStep(cursor, storage);
            cutoff = step.cutoff;
            addCounts(counts, step.counts);
            addCounts(kept, step.kept);
            cursor = step.next;
        } while (cursor);
        await audit({
            actor,
            action: 'retention.preview',
            entity: 'retention',
            details: { years },
        });
        show(`Records whose work ended before ${cutoff.toISOString().slice(0, 10)} (${years} years). Would delete:`, counts, kept);
        console.log('\nNothing was deleted. Take a backup, then run again with --yes to delete.');
    } else {
        const run = await startRun(actor);
        console.log(`Deleting records whose work ended before ${run.cutoff.toISOString().slice(0, 10)} (${years} years)…`);
        let result;
        do {
            result = await stepRun(String(run._id), actor, storage);
            process.stdout.write('.');
        } while (!result.done);
        console.log('');
        show('Deleted:', result.counts, result.kept);
    }
    code = 0;
} catch (err) {
    console.error(`Purge stopped: ${err.message}`);
} finally {
    await disconnectDb();
}
exit(code);
