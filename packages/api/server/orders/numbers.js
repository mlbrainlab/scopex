import { nextSeq } from '../models/Counter.js';

// YYMMDD for `date` as seen in the lab's timezone.
export function labDay(date, timeZone) {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone, year: '2-digit', month: '2-digit', day: '2-digit' }).formatToParts(date);
    const get = (type) => parts.find((p) => p.type === type).value;
    return `${get('year')}${get('month')}${get('day')}`;
}

// Accession numbers are YYMMDD-NNNN, counting up from 1 each lab day.
export async function nextAccession(timeZone, now = new Date()) {
    const day = labDay(now, timeZone);
    const n = await nextSeq(`accession:${day}`);
    return `${day}-${String(n).padStart(4, '0')}`;
}

export async function nextMrn() {
    return `P-${String(await nextSeq('patient')).padStart(6, '0')}`;
}

// Accession digits plus a two-digit container index: 261208-0042, 1 → 261208004201.
export function barcodeFor(accession, index) {
    return accession.replace(/\D/g, '') + String(index).padStart(2, '0');
}

// Scanners and people may give the printed form ("261208-0042 · 01"); compare digits only.
export function normalizeBarcode(code) {
    return String(code).replace(/\D/g, '');
}

export function isValidTimeZone(timeZone) {
    try {
        new Intl.DateTimeFormat('en', { timeZone });
        return true;
    } catch {
        return false;
    }
}
