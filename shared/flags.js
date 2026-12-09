// Result flags, shared by the server (which stores them) and the browser
// (which previews them while results are typed). No dependencies.
//
// Flags: N normal, L low, H high, LL critically low, HH critically high,
// A abnormal (a choice outside the normal choices). No flag (null) means
// there is nothing to compare against.
//
// Limits are inclusive of normal: a value equal to a range limit is normal,
// and a value equal to a critical limit is not critical.

export const FLAGS = ['N', 'L', 'H', 'LL', 'HH', 'A'];

const DAY = 86_400_000;

// Whole days from a YYYY-MM-DD birth date to a moment, or null if unknown.
export function ageInDays(dob, on = new Date()) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dob ?? '');
    if (!m) return null;
    const born = Date.UTC(+m[1], +m[2] - 1, +m[3]);
    const at = new Date(on);
    const day = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate());
    const days = Math.floor((day - born) / DAY);
    return days >= 0 ? days : null;
}

// The reference range that applies to a patient. A range limited by sex only
// applies to that sex; one limited by age only applies when the age is known.
// A range for the patient's own sex wins over one for any sex.
export function pickRange(ranges, { sex, ageDays } = {}) {
    const fits = (r) => {
        const sexOk = !r.sex || r.sex === 'any' || r.sex === sex;
        const bounded = r.ageFromDays != null || r.ageToDays != null;
        const ageOk = !bounded || (ageDays != null && (r.ageFromDays == null || ageDays >= r.ageFromDays) && (r.ageToDays == null || ageDays < r.ageToDays));
        return sexOk && ageOk;
    };
    const candidates = (ranges ?? []).filter(fits);
    return candidates.find((r) => r.sex === sex) ?? candidates[0] ?? null;
}

// A typed number, accepting a decimal comma. Anything else is null.
export function parseNumber(raw) {
    if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
    const s = String(raw ?? '').trim().replace(',', '.');
    return /^[-+]?(\d+(\.\d*)?|\.\d+)$/.test(s) ? Number(s) : null;
}

const isBlank = (v) => v == null || String(v).trim() === '';

export function flagFor(analyte, value, range) {
    if (isBlank(value)) return null;
    if (analyte.type === 'numeric') {
        const n = parseNumber(value);
        if (n == null) return null;
        if (analyte.criticalLow != null && n < analyte.criticalLow) return 'LL';
        if (analyte.criticalHigh != null && n > analyte.criticalHigh) return 'HH';
        if (range?.low != null && n < range.low) return 'L';
        if (range?.high != null && n > range.high) return 'H';
        return range && (range.low != null || range.high != null) ? 'N' : null;
    }
    if (analyte.type === 'choice' && analyte.normalChoices?.length) {
        return analyte.normalChoices.includes(String(value)) ? 'N' : 'A';
    }
    return null;
}

export const isCritical = (flag) => flag === 'LL' || flag === 'HH';
export const isAbnormal = (flag) => flag != null && flag !== 'N';

// "12–15.5", "< 5", "> 40" or the range's own text.
export function rangeText(range) {
    if (!range) return '';
    if (range.text) return range.text;
    const { low, high } = range;
    if (low != null && high != null) return `${low}–${high}`;
    if (high != null) return `≤ ${high}`;
    if (low != null) return `≥ ${low}`;
    return '';
}
