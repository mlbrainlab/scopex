import { audit } from '../audit.js';
import PurgeRun from '../models/PurgeRun.ts';
import { getSettings } from '../models/Settings.js';
import { Problem } from '../problem.ts';
import { addCounts, cutoffFor, emptyCounts, emptyKept, parseCursor, purgeStep, validYears, type Counts, type Kept, type Storage } from './purge.ts';

// A purge run, step by step, shared by the admin page and npm run purge.

type Actor = { id: string; name: string; email?: string; role?: string };
const STEP_LEASE_MS = 6 * 60 * 1000;
// A run left unfinished this long can't be continued: start a new one.
const RUN_LIFETIME_MS = 24 * 60 * 60 * 1000;

export async function retentionYears(): Promise<number | null> {
    const years = (await getSettings()).retentionYears;
    return validYears(years) ? years : null;
}

export async function startRun(by: Actor, ip?: string) {
    const years = await retentionYears();
    if (!years) throw new Problem(409, 'no_retention', 'Set a retention period in Lab settings first.');
    const cutoff = cutoffFor(years);
    const run = await PurgeRun.create({
        startedBy: { id: by.id, name: by.name },
        years,
        cutoff,
        cursor: { phase: 'orders' },
        counts: emptyCounts(),
        kept: emptyKept(),
    });
    // Recorded before anything is deleted.
    await audit({
        actor: by,
        ip,
        action: 'retention.purge_started',
        entity: 'retention',
        entityId: String(run._id),
        details: { years, cutoff: cutoff.toISOString() },
    });
    return run;
}

export interface StepResult {
    run: string;
    done: boolean;
    phase: string | null;
    counts: Counts;
    kept: Kept;
}

export async function stepRun(runId: string, by: Actor, storage: Storage, ip?: string): Promise<StepResult> {
    const now = new Date();
    const run = await PurgeRun.findOneAndUpdate(
        {
            _id: runId,
            'startedBy.id': by.id,
            finishedAt: { $exists: false },
            startedAt: { $gt: new Date(now.getTime() - RUN_LIFETIME_MS) },
            $or: [{ busyUntil: { $exists: false } }, { busyUntil: null }, { busyUntil: { $lt: now } }],
        },
        { $set: { busyUntil: new Date(now.getTime() + STEP_LEASE_MS) } },
        { returnDocument: 'after' },
    ).lean();
    if (!run) {
        const exists = await PurgeRun.findOne({
            _id: runId,
            'startedBy.id': by.id,
        }).lean();
        if (!exists) throw new Problem(404, 'not_found', 'No such purge run.');
        if (exists.finishedAt) throw new Problem(409, 'finished', 'This purge run has finished.');
        throw new Problem(409, 'busy', 'This purge run is busy or too old to continue: start a new one.');
    }
    const cursor = parseCursor(run.cursor);
    if (!cursor) throw new Problem(409, 'finished', 'This purge run has finished.');
    const step = await purgeStep({
        cutoff: run.cutoff,
        cursor,
        storage,
        dryRun: false,
    });
    const counts = addCounts({ ...emptyCounts(), ...(run.counts as Counts) }, step.counts);
    const kept = addCounts({ ...emptyKept(), ...(run.kept as Kept) }, step.kept);
    const done = !step.next;
    await PurgeRun.updateOne(
        { _id: run._id },
        {
            $set: {
                cursor: step.next ?? undefined,
                counts,
                kept,
                lastStepAt: new Date(),
                ...(done ? { finishedAt: new Date() } : {}),
            },
            $unset: { busyUntil: 1, ...(done ? { cursor: 1 } : {}) },
        },
    );
    const deleted = Object.fromEntries(Object.entries(step.counts).filter(([, n]) => n > 0));
    if (Object.keys(deleted).length) {
        await audit({
            actor: by,
            ip,
            action: 'retention.purge_step',
            entity: 'retention',
            entityId: String(run._id),
            details: { phase: cursor.phase, deleted },
        });
    }
    if (done)
        await audit({
            actor: by,
            ip,
            action: 'retention.purge_finished',
            entity: 'retention',
            entityId: String(run._id),
            details: { deleted: counts, kept },
        });
    return {
        run: String(run._id),
        done,
        phase: step.next?.phase ?? null,
        counts,
        kept,
    };
}

// Counting what a purge would delete now, step by step (nothing deleted).
export async function previewStep(cursorValue: unknown, storage: Storage) {
    const years = await retentionYears();
    if (!years) throw new Problem(409, 'no_retention', 'Set a retention period in Lab settings first.');
    const cursor = cursorValue === undefined || cursorValue === null ? { phase: 'orders' as const } : parseCursor(cursorValue);
    if (!cursor) throw new Problem(400, 'bad_cursor', 'Start the preview again.');
    const cutoff = cutoffFor(years);
    const step = await purgeStep({ cutoff, cursor, storage, dryRun: true });
    return { years, cutoff, ...step };
}
