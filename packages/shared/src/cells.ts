// Reading cells from imported files. Every cell is text: nothing is turned
// into a number unless the field is a result, so leading zeros in IDs stay.

export const DATE_FORMATS = ['YYYY-MM-DD', 'DD/MM/YYYY', 'MM/DD/YYYY'] as const;
export type DateFormat = (typeof DATE_FORMATS)[number];

// A calendar date in the given format, as YYYY-MM-DD, or null when the text
// doesn't fit the format or names a day that doesn't exist (31/02/2000).
// Day and month may have one digit; "-" and "." work as well as "/". The
// format is always chosen, never guessed: 03/04/2000 is March or April.
export function parseDate(text: unknown, format: DateFormat): string | null {
    const s = String(text ?? '').trim();
    let y: number, m: number, d: number;
    if (format === 'YYYY-MM-DD') {
        const r = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
        if (!r) return null;
        [y, m, d] = [Number(r[1]), Number(r[2]), Number(r[3])];
    } else {
        const r = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
        if (!r) return null;
        const [a, b] = [Number(r[1]), Number(r[2])];
        [y, m, d] = format === 'DD/MM/YYYY' ? [Number(r[3]), b, a] : [Number(r[3]), a, b];
    }
    const date = new Date(Date.UTC(y, m - 1, d));
    if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
    return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

// A date as text in the given format, for cells a spreadsheet stored as dates.
export function formatDate(iso: string, format: DateFormat): string {
    const [y, m, d] = iso.split('-');
    if (format === 'DD/MM/YYYY') return `${d}/${m}/${y}`;
    if (format === 'MM/DD/YYYY') return `${m}/${d}/${y}`;
    return iso;
}

// "2.61208E+11": an ID a spreadsheet turned into a number and then wrote in
// exponent form. Its digits are lost, so it is refused rather than guessed.
export const isExponentForm = (text: unknown): boolean => /^[-+]?\d+(\.\d+)?e[-+]?\d+$/i.test(String(text ?? '').trim());

// A list in one cell: "CBC; LFT", "CBC,LFT" or "CBC | LFT".
export const splitList = (text: unknown): string[] =>
    String(text ?? '')
        .split(/[;,|]/)
        .map((s) => s.trim())
        .filter(Boolean);
