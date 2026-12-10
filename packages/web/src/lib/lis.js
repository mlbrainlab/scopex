import { t } from '../i18n';

// Small helpers shared by the patient, order and specimen screens.

export function patientName(p) {
    if (!p) return '—';
    return [p.familyName && p.familyName.toUpperCase(), p.givenName].filter(Boolean).join(', ');
}

export function patientInitials(p) {
    return [p?.givenName, p?.familyName]
        .filter(Boolean)
        .map((s) => s[0].toUpperCase())
        .join('') || '?';
}

// Age in whole years (or months for infants) from a YYYY-MM-DD date of birth.
export function ageText(dob, on = new Date()) {
    if (!dob) return '';
    const [y, m, d] = dob.split('-').map(Number);
    let months = (on.getFullYear() - y) * 12 + (on.getMonth() + 1 - m);
    if (on.getDate() < d) months -= 1;
    if (months < 0) return '';
    return months < 24 ? t('age.months', { count: months }) : t('age.years', { count: Math.floor(months / 12) });
}

export const SEXES = ['F', 'M', 'O', 'U'];
export const sexLabel = (sex) => t(`sex.${sex || 'U'}`);

// A calendar date (YYYY-MM-DD) shown without timezone shifts.
export function formatDay(day) {
    if (!day) return '—';
    const [y, m, d] = day.split('-').map(Number);
    return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(y, m - 1, d));
}

const dateTimeFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export function formatDateTime(value) {
    if (!value) return '—';
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? '—' : dateTimeFmt.format(d);
}

// The day only: for imported records, whose times the earlier system didn't give.
const dateFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
export function formatDate(value) {
    if (!value) return '—';
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? '—' : dateFmt.format(d);
}

// With the year, for anything kept (the patient report) or possibly old.
const fullDateTimeFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
export function formatFullDateTime(value) {
    if (!value) return '—';
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? '—' : fullDateTimeFmt.format(d);
}

// Barcode as printed on a label: 261208004201 → 261208-0042 · 01.
export function printedBarcode(barcode) {
    const m = /^(\d{6})(\d+)(\d{2})$/.exec(barcode ?? '');
    return m ? `${m[1]}-${m[2]} · ${m[3]}` : barcode;
}

export const panelColor = (n) => `var(--tpl-${n >= 1 && n <= 6 ? n : 1})`;

// A report's state as shown to people: a released report being corrected
// reads "Correction in progress" until the new version is released.
export function reportState(report) {
    if (!report) return 'not_started';
    if (report.status === 'draft' && report.versions.length > 1) return 'correcting';
    return report.status;
}

export const currentVersion = (report) => report?.versions?.at(-1) ?? null;
export const releasedVersion = (report) => [...(report?.versions ?? [])].reverse().find((v) => v.verifiedAt) ?? null;
