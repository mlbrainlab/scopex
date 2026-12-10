import { flagFor, parseMeasurement, pickRange } from '@scopex/shared/flags';

// Turns typed results into stored values for one panel: each value carries
// its unit, reference range, critical limits and flag as they are now.
// Blank results are left out, and so are results the catalogue has since
// switched off (a correction may still carry them). Returns the problems too,
// so the caller decides what a draft may keep and what blocks a submission.
export function buildValues(panel, raw, patient) {
    const active = panel.analytes.filter((a) => a.active !== false);
    const known = new Set(panel.analytes.map((a) => a.key));
    const unknown = Object.keys(raw).filter((k) => !known.has(k));
    const values = [];
    const missing = [];
    const invalid = [];

    for (const a of active) {
        const value = raw[a.key] == null ? '' : String(raw[a.key]).trim();
        if (!value) {
            if (a.required) missing.push(a.key);
            continue;
        }
        const range = a.type === 'numeric' ? pickRange(a.refRanges, patient) : null;
        // A numeric result is a number or a bound such as "<5"; a bound
        // stores its limit in num and its comparator beside it.
        let measured;
        if (a.type === 'numeric') {
            measured = parseMeasurement(value);
            if (!measured) invalid.push(a.key);
        }
        if (a.type === 'choice' && a.choices?.length && !a.choices.includes(value)) invalid.push(a.key);
        values.push({
            key: a.key,
            label: a.label,
            type: a.type,
            value,
            num: measured?.num ?? undefined,
            comparator: measured?.comparator ?? undefined,
            unit: a.unit || undefined,
            refRange: range ? { low: range.low, high: range.high, text: range.text } : undefined,
            criticalLow: a.criticalLow ?? undefined,
            criticalHigh: a.criticalHigh ?? undefined,
            flag: flagFor(a, value, range) ?? undefined,
        });
    }
    return { values, unknown, missing, invalid };
}
