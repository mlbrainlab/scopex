import type { ClientSession } from 'mongoose';
import { ageInDays } from '@scopex/shared/flags';
import Report, { currentVersion } from '../models/Report.js';
import Order from '../models/Order.js';
import Patient from '../models/Patient.js';
import Panel from '../models/Panel.js';
import Specimen from '../models/Specimen.js';
import { buildValues } from './entry.js';
import { refreshOrderStatus } from '../orders/status.ts';
import { Problem, changed, type Actor } from '../problem.ts';

export type ResultSourceKind = 'manual' | 'import' | 'hl7' | 'historical' | 'instrument';
export interface ResultSource {
    kind: ResultSourceKind;
    // The import batch, or for an analyzer the message.
    batch?: string;
    // The analyzer's name, for "from <analyzer>" beside the results.
    instrument?: string;
}
type RawValues = Record<string, string | number | null>;

export interface SaveResultsInput {
    accession: string;
    code: string;
    values: RawValues;
    // replace: the values are the whole version (the entry form sends every
    // analyte). merge: only the values given change; the rest are kept.
    mode: 'replace' | 'merge';
    comment?: string;
    // The revision the caller read; 0 when no results existed yet.
    rev?: number;
    submit: boolean;
    actor: Actor;
    source?: ResultSource;
    // Runs every check and reports what would happen, without writing.
    dryRun?: boolean;
}

export interface ValueChange {
    key: string;
    label: string;
    from: string;
    to: string;
}

export interface SaveResultsOutcome {
    report: unknown;
    rev: number;
    version: number;
    status: 'draft' | 'awaiting_review';
    // Problems a draft may keep but a submission may not.
    missing: string[];
    invalid: string[];
    // Asked to submit, but required results are missing (merge mode only).
    notSubmitted: boolean;
    // Existing values this save overwrites with different ones.
    changes: ValueChange[];
    // Values given where there was none before.
    added: number;
    // The stored values, with units, ranges and flags.
    values: { key: string; label?: string; value?: string; comparator?: string; flag?: string; refRange?: unknown; criticalLow?: number; criticalHigh?: number }[];
}

export async function loadContext(accession: string, rawCode: string) {
    const code = rawCode.toUpperCase();
    const order = await Order.findOne({ accession }).lean();
    const ordered = order?.panels.find((p) => p.code === code);
    if (!order || !ordered) throw new Problem(404, 'not_found', 'Not found');
    const [report, specimen, patient] = await Promise.all([
        Report.findOne({ order: order._id, 'panel.code': code }).lean(),
        Specimen.findOne({ order: order._id, panelCodes: code }).lean(),
        Patient.findById(order.patient).lean(),
    ]);
    return { order, ordered, code, report, specimen, patient };
}
export type ResultContext = Awaited<ReturnType<typeof loadContext>>;

// Results need a live order and a received specimen, checked on every write.
export function requireWorkable({ order, specimen }: Pick<ResultContext, 'order' | 'specimen'>) {
    if (order.status === 'cancelled') throw new Problem(409, 'cancelled', 'The order was cancelled');
    if (!specimen || specimen.status === 'rejected') throw new Problem(409, 'specimen_rejected', 'The specimen for this test was rejected');
    if (specimen.status !== 'received') throw new Problem(409, 'specimen_not_received', 'The specimen for this test has not been received yet');
}

export const patientContext = (patient: ResultContext['patient'], specimen: ResultContext['specimen']) => ({
    sex: patient?.sex,
    ageDays: ageInDays(patient?.dob, specimen?.collectedAt ?? specimen?.receivedAt ?? new Date()),
});

// Applies an update only to the revision that was read, so two people can't
// overwrite each other, and a version can't change while it is being verified.
export async function writeReport(report: { _id: unknown; rev: number }, clientRev: number | undefined, update: Record<string, unknown>, session?: ClientSession) {
    if (clientRev != null && clientRev !== report.rev) throw changed();
    const res = await Report.updateOne({ _id: report._id, rev: report.rev }, { ...update, $inc: { rev: 1 } }, { session });
    if (res.matchedCount === 0) throw changed();
}

const blank = (v: unknown) => v == null || String(v).trim() === '';

// Saves results for one test on one order: the entry form, every importer and
// (later) instrument messages all come through here, so the checks are the same.
// It does not audit: the caller records one row per request or per chunk.
export async function saveResults(input: SaveResultsInput): Promise<SaveResultsOutcome> {
    const { accession, code: rawCode, mode, submit, actor, dryRun = false } = input;
    const ctx = await loadContext(accession, rawCode);
    requireWorkable(ctx);
    const { report } = ctx;
    if (report && report.status !== 'draft') {
        throw new Problem(
            409,
            report.status,
            report.status === 'released'
                ? 'These results were released. Start a correction to change them.'
                : 'These results are waiting for review. They can be changed once they are sent back.',
        );
    }
    if (input.rev != null && input.rev !== (report?.rev ?? 0)) throw changed();
    const panel = await Panel.findOne({ code: ctx.code }).lean();
    if (!panel) throw new Problem(409, 'unknown_panel', 'This test is no longer in the catalogue');

    const version = currentVersion(report);
    const existing: RawValues = Object.fromEntries((version?.values ?? []).map((v: { key: string; value?: string }) => [v.key, v.value ?? '']));
    const raw = mode === 'merge' ? { ...existing, ...Object.fromEntries(Object.entries(input.values).filter(([, v]) => !blank(v))) } : input.values;
    const comment = mode === 'merge' ? (version?.comment ?? '') : (input.comment ?? '');

    const built = buildValues(panel, raw, patientContext(ctx.patient, ctx.specimen));
    if (built.unknown.length) throw new Problem(400, 'unknown', 'Some results are not part of this test', { fields: built.unknown });
    // A form may keep a value it can't read yet as a draft; an import may not
    // bring one in.
    const badImported = mode === 'merge' ? built.invalid.filter((k: string) => !blank(input.values[k])) : [];
    if (badImported.length) throw new Problem(400, 'invalid', 'Some results are not valid', { fields: badImported });
    let notSubmitted = false;
    if (submit && (built.missing.length || built.invalid.length)) {
        if (mode === 'replace') {
            if (built.missing.length) throw new Problem(400, 'missing', 'Some required results are missing', { fields: built.missing });
            throw new Problem(400, 'invalid', 'Some results are not valid', { fields: built.invalid });
        }
        notSubmitted = true;
    }
    const submitting = submit && !notSubmitted;

    const labels = new Map(panel.analytes.map((a) => [a.key, a.label]));
    const changes: ValueChange[] = Object.entries(raw)
        .filter(([k, v]) => !blank(existing[k]) && String(existing[k]).trim() !== String(v ?? '').trim())
        .map(([k, v]) => ({ key: k, label: labels.get(k) ?? k, from: String(existing[k]), to: String(v ?? '') }));

    const added = Object.entries(input.values).filter(([k, v]) => !blank(v) && blank(existing[k])).length;
    const status = submitting ? 'awaiting_review' : 'draft';
    const n = version?.n ?? 1;
    const outcome = (saved: unknown, rev: number): SaveResultsOutcome => ({
        report: saved,
        rev,
        version: n,
        status,
        missing: built.missing,
        invalid: built.invalid,
        notSubmitted,
        changes,
        added,
        values: built.values,
    });
    if (dryRun) return outcome(report, report?.rev ?? 0);

    const submitted = submitting ? { enteredBy: actor, submittedAt: new Date() } : {};
    const source = input.source && input.source.kind !== 'manual' ? { source: input.source } : {};
    if (!report) {
        try {
            await Report.create({
                order: ctx.order._id,
                accession: ctx.order.accession,
                patient: ctx.order.patient,
                panel: ctx.ordered,
                status,
                versions: [{ n, values: built.values, comment, editors: [actor], ...submitted, ...source }],
                rev: 1,
            });
        } catch (err) {
            if ((err as { code?: number }).code === 11000) throw changed();
            throw err;
        }
    } else {
        const i = report.versions.length - 1;
        const editors = version.editors.some((e: Actor) => e.id === actor.id) ? version.editors : [...version.editors, actor];
        await writeReport(report, input.rev, {
            $set: { [`versions.${i}`]: { ...version, values: built.values, comment, editors, ...submitted, ...source }, status },
        });
    }
    await refreshOrderStatus(ctx.order._id);
    const saved = await Report.findOne({ order: ctx.order._id, 'panel.code': ctx.code }).lean();
    return outcome(saved, saved?.rev ?? 0);
}
