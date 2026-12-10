import mongoose from 'mongoose';
import { FLAGS, flagFor } from '@scopex/shared/flags';
import { isExponentForm, parseDate } from '@scopex/shared/cells';
import Order from '../models/Order.js';
import Patient from '../models/Patient.js';
import Panel from '../models/Panel.js';
import Specimen from '../models/Specimen.js';
import Report from '../models/Report.js';
import { getSettings } from '../models/Settings.js';
import { buildPatient, patientSchema } from '../routes/patients.js';
import { dayStart, isoLabDay } from '../routes/stats.js';
import { barcodeFor, nextAccession } from '../orders/numbers.js';
import { buildValues } from '../results/entry.js';
import { patientContext } from '../results/save.ts';
import { findAnalyte, findPanel, sameUnit } from '../catalogue/match.ts';
import { fail, refused, sameName, skip, type Context, type ItemOutcome } from './common.ts';
import { SEX } from './orders.ts';

// Released records from an earlier system, one old order at a time. They
// skip review, which is why only admins import them and why the source file
// is kept: each record is marked "Imported record" with the original
// verifier, and is dated on the day the specimen was collected.

export interface HistoricalItem {
    rows: number[];
    externalId?: string;
    mrn?: string;
    familyName?: string;
    givenName?: string;
    dob?: string;
    sex?: string;
    collected?: string;
    released?: string;
    verifier?: string;
    results: { row: number; panel?: string; code: string; value: string; unit: string; range?: string; flag?: string }[];
}

const HOUR = 3_600_000;

// Collections must exist before they're written inside a transaction.
let collectionsReady: Promise<unknown> | undefined;
const ensureCollections = () => (collectionsReady ??= Promise.all([Patient.init(), Order.init(), Specimen.init(), Report.init()]));
const FLAG_WORDS: Record<string, string> = { LOW: 'L', HIGH: 'H', NORMAL: 'N', ABNORMAL: 'A', '': '' };

// A cell's date (a time after it is ignored), as YYYY-MM-DD.
function day(text: string | undefined, ctx: Context, label: string) {
    const s = (text ?? '').trim().split(/[\sT]/)[0] ?? '';
    if (!s) return '';
    const d = parseDate(s, ctx.options.dateFormat);
    if (!d) throw fail('bad_date', `The ${label} isn’t a real date in the format ${ctx.options.dateFormat}`);
    return d;
}

// "12-15.5", "<5", ">10" or a text range.
function rangeOf(text: string) {
    const s = text.trim();
    if (!s) return null;
    const num = String.raw`(-?\d+(?:[.,]\d+)?)`;
    const n = (v: string) => Number(v.replace(',', '.'));
    let m = new RegExp(`^${num}\\s*[-–]\\s*${num}$`).exec(s);
    if (m) return { low: n(m[1]!), high: n(m[2]!), text: undefined as string | undefined };
    m = new RegExp(`^(<=?|≤)\\s*${num}$`).exec(s);
    if (m) return { low: undefined, high: n(m[2]!), text: undefined };
    m = new RegExp(`^(>=?|≥)\\s*${num}$`).exec(s);
    if (m) return { low: n(m[2]!), high: undefined, text: undefined };
    return { low: undefined, high: undefined, text: s };
}

type PanelDoc = Awaited<ReturnType<typeof loadPanels>>[number];
const loadPanels = () => Panel.find().lean();

// The patient by MRN, whose name and date of birth must agree; or a new one.
async function patientFor(item: HistoricalItem, dob: string, ctx: Context) {
    const mrn = (item.mrn ?? '').trim();
    const found = await Patient.findOne({ mrn });
    if (found) {
        const differs =
            (item.familyName?.trim() && !sameName(item.familyName, found.familyName)) ||
            (item.givenName?.trim() && !sameName(item.givenName, found.givenName)) ||
            (dob && found.dob && dob !== found.dob);
        if (differs) throw fail('patient_mismatch', 'A patient with this MRN exists with a different name or date of birth');
        return { patient: found, isNew: false };
    }
    const sex = SEX[(item.sex ?? '').trim().toLowerCase()];
    if (!sex) throw fail('bad_sex', 'Sex must be F, M, O or U (or female, male, other, unknown)');
    const fields = patientSchema.safeParse({ mrn, familyName: item.familyName ?? '', givenName: item.givenName ?? '', dob, sex, phone: '' });
    if (!fields.success) {
        const which = [...new Set(fields.error.issues.map((i) => String(i.path[0])))].join(', ');
        throw fail('invalid_patient', `Check the patient’s ${which}`);
    }
    return { patient: await buildPatient(fields.data, ctx.actor), isNew: true };
}

// The stored values of one test: matched, checked, flagged.
function valuesFor(panel: PanelDoc, results: HistoricalItem['results'], at: { sex?: string; ageDays?: number | null }) {
    const raw: Record<string, string> = {};
    const fromFile = new Map<string, { range: ReturnType<typeof rangeOf>; flag: string | null }>();
    for (const r of results) {
        const match = findAnalyte([panel], r.code);
        if (!match) throw fail('unknown_analyte', `${r.code} doesn’t match a result of test ${panel.code}`);
        if ('ambiguous' in match) throw fail('ambiguous_analyte', `${r.code} matches more than one result of test ${panel.code}`);
        const { analyte } = match;
        if (analyte.active === false) throw fail('inactive_analyte', `${analyte.label} is switched off in the catalogue`);
        if (r.unit.trim() && analyte.unit && !sameUnit(r.unit, analyte.unit)) {
            throw fail('unit_mismatch', `${analyte.label}: the unit ${r.unit.trim()} isn’t the catalogue unit ${analyte.unit}`);
        }
        const value = r.value.trim();
        if (raw[analyte.key] != null && raw[analyte.key] !== value) throw fail('conflict', `${analyte.label} has two different values in the file`);
        raw[analyte.key] = value;
        const word = (r.flag ?? '').trim().toUpperCase();
        const flag = word in FLAG_WORDS ? FLAG_WORDS[word]! : word;
        if (flag && !(FLAGS as readonly string[]).includes(flag)) throw fail('bad_flag', `${analyte.label}: the flag ${r.flag} isn’t one of ${FLAGS.join(', ')}`);
        fromFile.set(analyte.key, { range: rangeOf(r.range ?? ''), flag: flag || null });
    }
    const built = buildValues(panel, raw, at);
    if (built.invalid.length) throw fail('invalid', `Not valid for test ${panel.code}: ${built.invalid.join(', ')}`);
    return built.values.map((v: Record<string, any>) => {
        const file = fromFile.get(v.key);
        if (!file) return v;
        const refRange = file.range ? Object.fromEntries(Object.entries(file.range).filter(([, x]) => x !== undefined)) : v.refRange;
        if (file.flag) return { ...v, refRange, flag: file.flag };
        // No flag in the file: from the range the file gave, else the
        // current catalogue's; either way marked as computed at import.
        const analyte = panel.analytes.find((a) => a.key === v.key)!;
        const flag = file.range ? (flagFor(analyte as never, v.value, file.range as never) ?? undefined) : v.flag;
        return { ...v, refRange, flag, flagComputed: true };
    });
}

export async function importHistoricalItem(item: HistoricalItem, ctx: Context): Promise<ItemOutcome> {
    const { rows } = item;
    try {
        const externalId = (item.externalId ?? '').trim();
        if (!externalId) throw fail('missing_external_id', 'The row has no old order ID');
        const mrn = (item.mrn ?? '').trim();
        if (!mrn) throw fail('missing_mrn', 'Historical records need the patient’s MRN');
        for (const [v, label] of [
            [externalId, 'order ID'],
            [mrn, 'MRN'],
        ] as const) {
            if (isExponentForm(v)) throw fail('number_format', `The ${label} was turned into a number (like 2.6E+11). Format the column as text and export the file again.`);
        }

        const { timezone } = await getSettings();
        const today = isoLabDay(new Date(), timezone);
        const collected = day(item.collected, ctx, 'collection date');
        if (!collected) throw fail('missing_collected', 'The row has no collection date');
        const released = day(item.released, ctx, 'release date') || collected;
        if (collected > today || released > today) throw fail('future_date', 'The collection or release date is in the future');
        if (released < collected) throw fail('released_before_collected', 'The release date is before the collection date');
        const dob = day(item.dob, ctx, 'date of birth');
        // Noon on the day, in the lab's timezone: the accession and every
        // date of the record fall on that day wherever the server is.
        const collectedAt = new Date(dayStart(collected, timezone).getTime() + 12 * HOUR);
        const releasedAt = released === collected ? collectedAt : new Date(dayStart(released, timezone).getTime() + 12 * HOUR);

        if (await Order.exists({ source: 'historical', externalId })) throw skip('duplicate_external_id', 'This old order was already imported');
        const { patient, isNew } = await patientFor(item, dob, ctx);

        // Results by test.
        const panels = await loadPanels();
        const byPanel = new Map<string, { panel: PanelDoc; results: HistoricalItem['results'] }>();
        for (const r of item.results) {
            if (!r.code.trim() || !r.value.trim()) continue;
            const code = (r.panel ?? '').trim();
            if (!code) throw fail('no_test', 'The row doesn’t say which test it is for. Map a test column or choose the test.');
            const panel = findPanel(panels, code);
            if (!panel) throw fail('unknown_panel', `${code} isn’t a test in the catalogue`);
            const group = byPanel.get(panel.code) ?? { panel, results: [] };
            group.results.push(r);
            byPanel.set(panel.code, group);
        }
        if (!byPanel.size) throw fail('no_values', 'The row has no results');
        const at = patientContext({ sex: patient.sex, dob: patient.dob } as never, { collectedAt } as never);
        const reports = [...byPanel.values()].map(({ panel, results }) => ({ panel, values: valuesFor(panel, results, at) }));
        const panelCodes = reports.map((r) => r.panel.code);
        const extra = { panels: panelCodes, patient: isNew ? ('new' as const) : ('existing' as const) };
        if (ctx.dryRun) return { rows, status: 'ready', ...extra };

        const accession = await nextAccession(timezone, collectedAt);
        const verifier = { id: '', name: `${(item.verifier ?? '').trim() || 'Not recorded'} (imported)` };
        const stamp = (at: Date) => ({ createdAt: at, updatedAt: at });
        const containers = new Map<string, string[]>();
        for (const { panel } of reports) containers.set(panel.containerType, [...(containers.get(panel.containerType) ?? []), panel.code]);

        await ensureCollections();
        const session = await mongoose.startSession();
        try {
            await session.withTransaction(async () => {
                if (isNew) await patient.save({ session });
                const [order] = await Order.create(
                    [
                        {
                            accession,
                            patient: patient._id,
                            panels: reports.map(({ panel }) => ({ code: panel.code, name: panel.name, color: panel.color })),
                            source: 'historical',
                            externalId,
                            importBatch: ctx.batch,
                            status: 'completed',
                            createdBy: ctx.actor,
                            ...stamp(collectedAt),
                        },
                    ],
                    { session, timestamps: false },
                );
                let index = 0;
                await Specimen.create(
                    [...containers].map(([containerType, codes]) => {
                        index += 1;
                        return {
                            barcode: barcodeFor(accession, index),
                            order: order!._id,
                            accession,
                            index,
                            containerType,
                            panelCodes: codes,
                            status: 'received',
                            collectedAt,
                            receivedAt: collectedAt,
                            ...stamp(collectedAt),
                        };
                    }),
                    { session, ordered: true, timestamps: false },
                );
                await Report.create(
                    reports.map(({ panel, values }) => ({
                        order: order!._id,
                        accession,
                        patient: patient._id,
                        panel: { code: panel.code, name: panel.name, color: panel.color },
                        status: 'released',
                        releasedAt,
                        rev: 1,
                        versions: [
                            {
                                n: 1,
                                values,
                                comment: '',
                                editors: [ctx.actor],
                                enteredBy: ctx.actor,
                                submittedAt: releasedAt,
                                verifiedBy: verifier,
                                verifiedAt: releasedAt,
                                source: { kind: 'historical', batch: ctx.batch },
                                createdAt: releasedAt,
                            },
                        ],
                        ...stamp(releasedAt),
                    })),
                    { session, ordered: true, timestamps: false },
                );
            });
        } catch (err) {
            if ((err as { code?: number }).code === 11000 && 'externalId' in ((err as { keyPattern?: object }).keyPattern ?? {})) {
                throw skip('duplicate_external_id', 'This old order was already imported');
            }
            throw err;
        } finally {
            await session.endSession();
        }
        return { rows, status: 'imported', accession, ...extra, patientId: String(patient._id) };
    } catch (err) {
        return refused(rows, err, ctx.dryRun);
    }
}
