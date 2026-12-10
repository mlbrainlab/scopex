import { z } from 'zod';
import { DATE_FORMATS, type DateFormat } from '@scopex/shared/cells';
import { Problem, type Actor } from '../problem.ts';

export const MAX_ROWS = 10_000;
export const CHUNK = 200;

export const optionsSchema = z.object({
    layout: z.enum(['wide', 'long']).default('wide'),
    dateFormat: z.enum(DATE_FORMATS).default('YYYY-MM-DD'),
    // Results: submit each test for review once complete.
    submit: z.boolean().default(false),
    // Bulk orders: create a patient even when one with the same name and
    // date of birth exists.
    createDuplicates: z.boolean().default(false),
});
export type ImportOptions = z.infer<typeof optionsSchema>;

export const cell = (max = 200) => z.string().max(max).default('');
export const rowNumbers = z.array(z.number().int().positive()).min(1).max(1000);

export interface Context {
    batch: string;
    actor: Actor;
    options: ImportOptions & { dateFormat: DateFormat };
    dryRun: boolean;
}

export interface Note {
    code: string;
    message: string;
}

// What happened, or in a preview would happen, to one item.
// Preview: ready, warning (imports, with something to look at), skip, error.
// Import: imported, skipped, failed.
export type PreviewStatus = 'ready' | 'warning' | 'skip' | 'error';
export type CommitStatus = 'imported' | 'skipped' | 'failed';
export interface ItemOutcome {
    rows: number[];
    status: PreviewStatus | CommitStatus;
    code?: string;
    message?: string;
    accession?: string;
    panels?: string[];
    warnings?: Note[];
    changes?: { panel: string; key: string; label: string; from: string; to: string }[];
    // Results: the revision of each test's results as previewed, sent back
    // with the import so changes made in between are caught.
    revs?: Record<string, number>;
    // Bulk orders: whether the patient exists or is new.
    patient?: 'existing' | 'new';
    patientId?: string;
    patientKey?: string;
}

// Refusals that mean "nothing to do here" rather than "something is wrong".
const SKIPS = new Set([
    'awaiting_review',
    'released',
    'specimen_not_received',
    'specimen_rejected',
    'cancelled',
    'changed',
    'unchanged',
    'duplicate_external_id',
    'possible_duplicate',
    'already_done',
    'duplicate_message',
]);

export function refused(rows: number[], err: unknown, dryRun: boolean, extra: Partial<ItemOutcome> = {}): ItemOutcome {
    if (!(err instanceof Problem)) throw err;
    const skip = SKIPS.has(err.code);
    const status = dryRun ? (skip ? 'skip' : 'error') : skip ? 'skipped' : 'failed';
    const message = err.code === 'changed' ? 'The results changed after the preview. Preview the file again.' : err.message;
    return { rows, ...extra, status, code: err.code, message };
}

export const fail = (code: string, message: string, extra?: Record<string, unknown>) => new Problem(400, code, message, extra);
export const skip = (code: string, message: string) => new Problem(409, code, message);

// Names compare without case, accents or extra spaces.
export const sameName = (a: unknown, b: unknown) => foldName(a) === foldName(b);
export const foldName = (s: unknown) =>
    String(s ?? '')
        .normalize('NFKD')
        .replace(/\p{M}/gu, '')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim();
