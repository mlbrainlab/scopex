import mongoose, { type Types } from 'mongoose';
import type { Patient as FhirPatient } from '@medplum/fhirtypes';
import Patient from '../models/Patient.js';
import Order from '../models/Order.js';
import { getSettings } from '../models/Settings.js';
import { dateFilter, escapeRegex, FhirError, MRN_SYSTEM, token, type Search } from './common.ts';

// Patients. Only what a clinical system needs to match one: the MRN, the
// name, the date of birth and sex (no phone number). A patient whose orders
// are all historical records is shown only while the lab exports those.

export const PATIENT_SEARCH = ['_id', 'identifier', 'family', 'given', 'name', 'birthdate', 'gender'];

const GENDER: Record<string, FhirPatient['gender']> = { F: 'female', M: 'male', O: 'other', U: 'unknown' };
const SEX = Object.fromEntries(Object.entries(GENDER).map(([k, v]) => [v, k]));

type PatientDoc = { _id: Types.ObjectId; mrn: string; familyName: string; givenName?: string | null; dob?: string | null; sex?: string | null; updatedAt?: Date };

export function toPatient(p: PatientDoc): FhirPatient {
    return {
        resourceType: 'Patient',
        id: String(p._id),
        ...(p.updatedAt ? { meta: { lastUpdated: new Date(p.updatedAt).toISOString() } } : {}),
        identifier: [{ use: 'usual', type: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v2-0203', code: 'MR' }] }, system: MRN_SYSTEM, value: p.mrn }],
        name: [{ use: 'official', family: p.familyName, ...(p.givenName ? { given: [p.givenName] } : {}) }],
        gender: GENDER[p.sex ?? 'U'] ?? 'unknown',
        ...(p.dob ? { birthDate: p.dob } : {}),
    };
}

// Of these patients, those that may be shown.
export async function visiblePatients(ids: Types.ObjectId[]): Promise<Set<string>> {
    if ((await getSettings()).exportHistorical) return new Set(ids.map(String));
    const withOrders = new Set((await Order.distinct('patient', { patient: { $in: ids } })).map(String));
    const withLive = new Set((await Order.distinct('patient', { patient: { $in: ids }, source: { $ne: 'historical' } })).map(String));
    return new Set(ids.map(String).filter((id) => !withOrders.has(id) || withLive.has(id)));
}

export async function readPatient(id: string): Promise<FhirPatient> {
    const p = mongoose.isValidObjectId(id) ? await Patient.findById(id).lean() : null;
    if (!p || !(await visiblePatients([p._id])).has(String(p._id))) throw new FhirError(404, 'not-found', `Patient/${id.slice(0, 64)} is not known`);
    return toPatient(p);
}

const anyOf = (value: string) => value.split(',').map((v) => v.trim()).filter(Boolean);
const startsWith = (s: string) => new RegExp(`^${escapeRegex(s.toLowerCase())}`, 'i');

function filterOf(params: Map<string, string>) {
    const and: Record<string, unknown>[] = [];
    for (const [name, value] of params) {
        if (!value) throw new FhirError(400, 'invalid', `${name} needs a value`);
        if (name === '_id') and.push({ _id: { $in: anyOf(value).filter((id) => mongoose.isValidObjectId(id)) } });
        else if (name === 'identifier') {
            const mrns = anyOf(value).flatMap((v) => {
                const [system, code] = token(v);
                return system === undefined || system === '' || system === MRN_SYSTEM ? [code] : [];
            });
            and.push({ mrn: { $in: mrns } });
        } else if (name === 'family') and.push({ familyName: startsWith(value) });
        else if (name === 'given') and.push({ givenName: startsWith(value) });
        // Any part of the name: the start of a word in "family given".
        else if (name === 'name') and.push({ search: new RegExp(`(^| )${escapeRegex(value.toLowerCase())}`) });
        else if (name === 'birthdate') and.push({ dob: dateFilter(value) });
        else if (name === 'gender') {
            const sexes = anyOf(value).map((g) => SEX[g]);
            if (sexes.some((s) => !s)) throw new FhirError(400, 'invalid', 'gender is male, female, other or unknown');
            and.push({ sex: { $in: sexes } });
        }
    }
    return and.length ? { $and: and } : {};
}

// One page, oldest first, by id. Patients that can't be shown are skipped,
// so a page is filled from further on.
export async function searchPatients(search: Search): Promise<{ resources: FhirPatient[]; next: string | null }> {
    const filter = filterOf(search.params);
    const out: FhirPatient[] = [];
    let after = search.cursor ? new mongoose.Types.ObjectId(search.cursor) : null;
    for (;;) {
        const need = search.count - out.length;
        const batch = await Patient.find({ ...filter, ...(after ? { _id: { $gt: after } } : {}) })
            .sort({ _id: 1 })
            .limit(need + 1)
            .lean();
        const visible = await visiblePatients(batch.map((p) => p._id));
        for (const p of batch) {
            // Full, with this one still to come: there is a next page.
            if (out.length === search.count) return { resources: out, next: String(after) };
            after = p._id;
            if (visible.has(String(p._id))) out.push(toPatient(p));
        }
        if (batch.length <= need) return { resources: out, next: null };
    }
}
