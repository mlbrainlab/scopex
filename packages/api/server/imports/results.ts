import { z } from 'zod';
import { isExponentForm, parseDate } from '@scopex/shared/cells';
import Order from '../models/Order.js';
import Patient from '../models/Patient.js';
import Panel from '../models/Panel.js';
import Specimen from '../models/Specimen.js';
import { normalizeBarcode } from '../orders/numbers.js';
import { findAnalyte, findPanel, sameUnit } from '../catalogue/match.ts';
import { saveResults, type SaveResultsOutcome } from '../results/save.ts';
import { Problem } from '../problem.ts';
import { cell, fail, refused, rowNumbers, sameName, skip, type Context, type ItemOutcome, type Note } from './common.ts';

// One order's results from a file: one row (wide layout) or several rows
// (long layout), grouped by the browser before sending. With no panel column,
// each result is matched among all the order's tests.
export const resultItem = z.object({
    rows: rowNumbers,
    accession: cell(60),
    panel: cell(40),
    results: z
        .array(z.object({ row: z.number().int().positive(), code: z.string().trim().min(1).max(80), value: cell(5000), unit: cell(30) }))
        .min(1)
        .max(300),
    patient: z.object({ mrn: cell(40), familyName: cell(100), givenName: cell(100), dob: cell(20) }).partial().optional(),
    revs: z.record(z.string(), z.number().int().nonnegative()).optional(),
});
export type ResultItem = z.infer<typeof resultItem>;

async function findOrder(id: string) {
    const text = id.trim();
    if (!text) throw fail('missing_order', 'The row has no accession or barcode');
    if (isExponentForm(text)) {
        throw fail('number_format', 'The accession or barcode was turned into a number (like 2.6E+11). Format the column as text and export the file again.');
    }
    const order = (await Order.findOne({ accession: text }).lean()) ?? (await Specimen.findOne({ barcode: normalizeBarcode(text) }, { order: 1 }).lean().then((s) => (s ? Order.findById(s.order).lean() : null)));
    if (!order) throw fail('order_not_found', 'No order has this accession or barcode');
    return order;
}

// When the file names the patient, it must be the order's patient.
async function checkPatient(patientId: unknown, given: ResultItem['patient'], ctx: Context) {
    if (!given || !Object.values(given).some((v) => v?.trim())) return;
    const patient = await Patient.findById(patientId).lean();
    const mismatch = () => fail('wrong_patient', 'The patient in the file doesn’t match the patient on the order');
    if (given.mrn?.trim() && given.mrn.trim().toLowerCase() !== String(patient?.mrn).toLowerCase()) throw mismatch();
    if (given.familyName?.trim() && !sameName(given.familyName, patient?.familyName)) throw mismatch();
    if (given.givenName?.trim() && !sameName(given.givenName, patient?.givenName)) throw mismatch();
    if (given.dob?.trim()) {
        const dob = parseDate(given.dob, ctx.options.dateFormat);
        if (!dob) throw fail('bad_date', `The date of birth isn’t a real date in the format ${ctx.options.dateFormat}`);
        if (dob !== patient?.dob) throw mismatch();
    }
}

// Bounds such as "<5" that can't be flagged against the range.
function unflaggedBounds(values: SaveResultsOutcome['values'], keys: Set<string>): Note[] {
    return values
        .filter((v) => keys.has(v.key) && v.comparator && !v.flag && (v.refRange || v.criticalLow != null || v.criticalHigh != null))
        .map((v) => ({ code: 'bound_no_flag', message: `${v.label ?? v.key}: ${v.value} can’t be flagged against the range; check it` }));
}

export async function importResultItem(item: ResultItem, ctx: Context): Promise<ItemOutcome> {
    const { rows } = item;
    let accession: string | undefined;
    try {
        const order = await findOrder(item.accession);
        accession = order.accession;
        await checkPatient(order.patient, item.patient, ctx);
        const panels = await Panel.find({ code: { $in: order.panels.map((p) => String(p.code)) } }).lean();
        let candidates = panels;
        if (item.panel.trim()) {
            const panel = findPanel(panels, item.panel);
            if (!panel) throw fail('panel_not_on_order', `Test ${item.panel.trim()} isn’t on this order`);
            candidates = [panel];
        }

        // Values per test, by analyte key.
        const byPanel = new Map<string, Record<string, string>>();
        for (const r of item.results) {
            const value = r.value.trim();
            if (!value) continue;
            const match = findAnalyte(candidates, r.code);
            if (!match) throw fail('unknown_analyte', `${r.code} doesn’t match a result of ${candidates.length === 1 ? `test ${candidates[0]!.code}` : 'the tests on this order'}`);
            if ('ambiguous' in match) throw fail('ambiguous_analyte', `${r.code} matches results in more than one test (${match.ambiguous.join(', ')}); add a test column`);
            const { panel, analyte } = match;
            if (r.unit.trim() && analyte.unit && !sameUnit(r.unit, analyte.unit)) {
                throw fail('unit_mismatch', `${analyte.label}: the unit ${r.unit.trim()} isn’t the catalogue unit ${analyte.unit}`);
            }
            const values = byPanel.get(panel.code) ?? {};
            if (values[analyte.key] != null && values[analyte.key] !== value) throw fail('conflict', `${analyte.label} has two different values in the file`);
            values[analyte.key] = value;
            byPanel.set(panel.code, values);
        }
        if (!byPanel.size) throw fail('no_values', 'The row has no results');

        // Check every test first, so a refusal leaves nothing half done.
        const plans = [];
        for (const [code, values] of byPanel) {
            // The import itself only applies to the revision the preview saw.
            const save = (dryRun: boolean) =>
                saveResults({
                    accession: order.accession,
                    code,
                    values,
                    mode: 'merge',
                    rev: dryRun ? undefined : (item.revs?.[code] ?? -1),
                    submit: ctx.options.submit,
                    actor: ctx.actor,
                    source: { kind: 'import', batch: ctx.batch },
                    dryRun,
                });
            plans.push({ code, values, save, preview: await save(true) });
        }
        const panelCodes = plans.map((p) => p.code);
        const unchanged = plans.every((p) => p.preview.report && !p.preview.changes.length && !p.preview.added && p.preview.status === 'draft');
        if (unchanged) throw skip('unchanged', 'These results are already in Scopex');

        const warnings: Note[] = [];
        const changes: NonNullable<ItemOutcome['changes']> = [];
        const revs: Record<string, number> = {};
        for (const p of plans) {
            revs[p.code] = p.preview.rev;
            changes.push(...p.preview.changes.map((c) => ({ panel: p.code, ...c })));
            if (p.preview.notSubmitted) warnings.push({ code: 'not_submitted', message: `${p.code}: required results are missing, so it stays a draft` });
            warnings.push(...unflaggedBounds(p.preview.values, new Set(Object.keys(p.values))));
        }
        if (changes.length) warnings.unshift({ code: 'overwrites', message: `Replaces ${changes.length} value${changes.length === 1 ? '' : 's'} already entered` });
        if (ctx.dryRun) return { rows, status: warnings.length ? 'warning' : 'ready', accession, panels: panelCodes, warnings, changes, revs };

        const done: string[] = [];
        try {
            for (const p of plans) {
                await p.save(false);
                done.push(p.code);
            }
        } catch (err) {
            if (!done.length || !(err instanceof Problem)) throw err;
            return refused(rows, new Problem(409, err.code, `${err.message} (${done.join(', ')} imported)`), false, { accession, panels: done });
        }
        return { rows, status: 'imported', accession, panels: panelCodes, warnings };
    } catch (err) {
        return refused(rows, err, ctx.dryRun, { accession });
    }
}
