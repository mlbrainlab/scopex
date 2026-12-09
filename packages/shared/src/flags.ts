// Result flags, shared by the server (which stores them) and the browser
// (which previews them while results are typed). No dependencies.
//
// Flags: N normal, L low, H high, LL critically low, HH critically high,
// A abnormal (a choice outside the normal choices). No flag (null) means
// there is nothing to compare against.
//
// Limits are inclusive of normal: a value equal to a range limit is normal,
// and a value equal to a critical limit is not critical.

export const FLAGS = ['N', 'L', 'H', 'LL', 'HH', 'A'] as const;
export type Flag = (typeof FLAGS)[number];

// Values from the database may be null as well as missing.
type Maybe<T> = T | null | undefined;

export type Sex = 'F' | 'M' | 'O' | 'U';

export interface RefRange {
    // 'any', 'F' or 'M'; anything else never matches a patient's sex.
    sex?: Maybe<string>;
    ageFromDays?: Maybe<number>;
    ageToDays?: Maybe<number>;
    low?: Maybe<number>;
    high?: Maybe<number>;
    text?: Maybe<string>;
}

// The parts of a catalogue analyte that flagging looks at.
export interface FlaggableAnalyte {
    type?: Maybe<string>;
    criticalLow?: Maybe<number>;
    criticalHigh?: Maybe<number>;
    choices?: Maybe<readonly string[]>;
    normalChoices?: Maybe<readonly string[]>;
}

export interface PatientContext {
    sex?: Maybe<string>;
    ageDays?: Maybe<number>;
}

const DAY = 86_400_000;

// Whole days from a YYYY-MM-DD birth date to a moment, or null if unknown.
export function ageInDays(dob: Maybe<string>, on: Date | string | number = new Date()): number | null {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dob ?? '');
    if (!m) return null;
    const [, year, month, day0] = m.map(Number) as [number, number, number, number];
    const born = Date.UTC(year, month - 1, day0);
    const at = new Date(on);
    const day = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate());
    const days = Math.floor((day - born) / DAY);
    return days >= 0 ? days : null;
}

// The reference range that applies to a patient. A range limited by sex only
// applies to that sex; one limited by age only applies when the age is known.
// A range for the patient's own sex wins over one for any sex.
export function pickRange<R extends RefRange>(ranges: Maybe<readonly R[]>, { sex, ageDays }: PatientContext = {}): R | null {
    const fits = (r: R): boolean => {
        const sexOk = !r.sex || r.sex === 'any' || r.sex === sex;
        const bounded = r.ageFromDays != null || r.ageToDays != null;
        const ageOk = !bounded || (ageDays != null && (r.ageFromDays == null || ageDays >= r.ageFromDays) && (r.ageToDays == null || ageDays < r.ageToDays));
        return sexOk && ageOk;
    };
    const candidates = (ranges ?? []).filter(fits);
    return candidates.find((r) => r.sex === sex) ?? candidates[0] ?? null;
}

// A typed number, accepting a decimal comma. Anything else is null.
export function parseNumber(raw: unknown): number | null {
    if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
    const s = String(raw ?? '').trim().replace(',', '.');
    return /^[-+]?(\d+(\.\d*)?|\.\d+)$/.test(s) ? Number(s) : null;
}

const isBlank = (v: unknown): boolean => v == null || String(v).trim() === '';

export function flagFor(analyte: FlaggableAnalyte, value: unknown, range?: Maybe<RefRange>): Flag | null {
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

export const isCritical = (flag: Maybe<string>): boolean => flag === 'LL' || flag === 'HH';
export const isAbnormal = (flag: Maybe<string>): boolean => flag != null && flag !== 'N';

// "12–15.5", "< 5", "> 40" or the range's own text.
export function rangeText(range: Maybe<RefRange>): string {
    if (!range) return '';
    if (range.text) return range.text;
    const { low, high } = range;
    if (low != null && high != null) return `${low}–${high}`;
    if (high != null) return `≤ ${high}`;
    if (low != null) return `≥ ${low}`;
    return '';
}
