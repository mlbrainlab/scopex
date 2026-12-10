import { z } from 'zod';
import { isExponentForm, parseDate, splitList } from '@scopex/shared/cells';
import Patient from '../models/Patient.js';
import Panel from '../models/Panel.js';
import Order from '../models/Order.js';
import { ImportRow } from '../models/Import.ts';
import { buildPatient, patientSchema } from '../routes/patients.js';
import { createOrder, resolvePanels } from '../orders/create.ts';
import { findPanel } from '../catalogue/match.ts';
import { cell, fail, foldName, refused, rowNumbers, sameName, skip, type Context, type ItemOutcome } from './common.ts';

// One new order, and its patient if new, from one file row.
export const orderItem = z.object({
    rows: rowNumbers.max(1),
    mrn: cell(40),
    familyName: cell(100),
    givenName: cell(100),
    dob: cell(20),
    sex: cell(20),
    phone: cell(40),
    panels: cell(500),
    priority: cell(20),
    clinician: cell(120),
    notes: cell(2000),
    externalId: cell(80),
});
export type OrderItem = z.infer<typeof orderItem>;

export const SEX: Record<string, 'F' | 'M' | 'O' | 'U'> = { f: 'F', female: 'F', w: 'F', woman: 'F', m: 'M', male: 'M', man: 'M', o: 'O', other: 'O', '': 'U', u: 'U', unknown: 'U' };
const PRIORITY: Record<string, 'routine' | 'urgent'> = { '': 'routine', routine: 'routine', r: 'routine', urgent: 'urgent', u: 'urgent', stat: 'urgent' };
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function readRow(item: OrderItem, ctx: Context) {
    for (const [field, label] of [['mrn', 'MRN'], ['externalId', 'order ID']] as const) {
        if (isExponentForm(item[field])) {
            throw fail('number_format', `The ${label} was turned into a number (like 2.6E+11). Format the column as text and export the file again.`);
        }
    }
    let dob = '';
    if (item.dob.trim()) {
        dob = parseDate(item.dob, ctx.options.dateFormat) ?? '';
        if (!dob) throw fail('bad_date', `The date of birth isn’t a real date in the format ${ctx.options.dateFormat}`);
    }
    const sex = SEX[item.sex.trim().toLowerCase()];
    if (!sex) throw fail('bad_sex', 'Sex must be F, M, O or U (or female, male, other, unknown)');
    const priority = PRIORITY[item.priority.trim().toLowerCase()];
    if (!priority) throw fail('bad_priority', 'Priority must be routine or urgent');
    const fields = patientSchema.safeParse({ mrn: item.mrn.trim(), familyName: item.familyName, givenName: item.givenName, dob, sex, phone: item.phone });
    if (!fields.success) {
        const which = [...new Set(fields.error.issues.map((i) => String(i.path[0])))].join(', ');
        throw fail('invalid_patient', `Check the patient’s ${which}`);
    }
    return { patient: fields.data, priority, externalId: item.externalId.trim() };
}

async function panelCodes(text: string) {
    const names = splitList(text);
    if (!names.length) throw fail('no_tests', 'The row has no tests');
    const active = (await Panel.find({ active: true }, { code: 1, codes: 1 }).lean()).map((p) => ({ code: p.code, codes: p.codes, analytes: [] }));
    const codes = names.map((n) => {
        const p = findPanel(active, n);
        if (!p) throw fail('unknown_panel', `${n} isn’t an orderable test`);
        return p.code;
    });
    return [...new Set(codes)];
}

// The patient a row is for: found by MRN (whose name and date of birth must
// agree), made earlier in this batch, or new. Without an MRN, a patient on
// file with the same name and date of birth stops the row unless the
// person importing chose to create new patients anyway.
async function resolvePatient(fields: ReturnType<typeof readRow>['patient'], ctx: Context) {
    if (fields.mrn) {
        const found = await Patient.findOne({ mrn: fields.mrn });
        if (found) {
            const differs =
                !sameName(fields.familyName, found.familyName) || (fields.givenName && !sameName(fields.givenName, found.givenName)) || (fields.dob && found.dob && fields.dob !== found.dob);
            if (differs) throw fail('patient_mismatch', 'A patient with this MRN exists with a different name or date of birth');
            return { patient: found, isNew: false, key: `mrn:${fields.mrn.toLowerCase()}` };
        }
        return { patient: await buildPatient(fields, ctx.actor), isNew: true, key: `mrn:${fields.mrn.toLowerCase()}` };
    }
    const key = `${foldName(fields.familyName)}|${foldName(fields.givenName)}|${fields.dob ?? ''}`;
    const earlier = await ImportRow.findOne({ batch: ctx.batch, patientKey: key, status: 'imported' }, { patient: 1 }).lean();
    const fromBatch = earlier?.patient ? await Patient.findById(earlier.patient) : null;
    if (fromBatch) return { patient: fromBatch, isNew: false, key };
    if (!ctx.options.createDuplicates) {
        const prefix = `^${escapeRegex(fields.familyName.toLowerCase())}`;
        const same = await Patient.find({ search: { $regex: prefix }, ...(fields.dob ? { dob: fields.dob } : {}) }, { familyName: 1, givenName: 1, dob: 1 }).limit(50).lean();
        if (same.some((p) => sameName(p.familyName, fields.familyName) && sameName(p.givenName, fields.givenName) && (!fields.dob || p.dob === fields.dob))) {
            throw skip('possible_duplicate', 'A patient with the same name and date of birth is already on file. Add the MRN, or choose to create new patients anyway.');
        }
    }
    return { patient: await buildPatient(fields, ctx.actor), isNew: true, key };
}

export async function importOrderItem(item: OrderItem, ctx: Context): Promise<ItemOutcome> {
    const { rows } = item;
    try {
        const { patient: fields, priority, externalId } = readRow(item, ctx);
        const codes = await panelCodes(item.panels);
        await resolvePanels(codes);
        if (externalId && (await Order.exists({ source: 'bulk', externalId }))) throw skip('duplicate_external_id', 'An order with this order ID was already imported');
        const { patient, isNew, key } = await resolvePatient(fields, ctx);
        const extra = { panels: codes, patient: isNew ? ('new' as const) : ('existing' as const), patientKey: key };
        if (ctx.dryRun) return { rows, status: 'ready', ...extra };

        const accession = await createOrder({
            patient,
            panels: codes,
            clinician: item.clinician.trim(),
            priority,
            notes: item.notes.trim(),
            source: 'bulk',
            ...(externalId ? { externalId } : {}),
            actor: ctx.actor,
        });
        return { rows, status: 'imported', accession, ...extra, patientId: String(patient._id) };
    } catch (err) {
        return refused(rows, err, ctx.dryRun);
    }
}
