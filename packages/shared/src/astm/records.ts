// ASTM E1394 (CLSI LIS2-A2) records: the message an analyzer sends once
// the link layer (E1381, LIS1-A) has taken the frames apart.
//
// A message is records separated by CR: H (header), P (patient),
// O (order), R (result), C (comment), Q (request), L (terminator). The
// header's first characters define the delimiters, as in H|\^&|…: field |,
// repeat \, component ^, escape &. Fields are numbered from 1, the record
// type being field 1, as the standard numbers them (O.3 is the specimen ID).

export interface Delimiters {
    field: string;
    repeat: string;
    component: string;
    escape: string;
}

export const DEFAULT_DELIMITERS: Delimiters = { field: '|', repeat: '\\', component: '^', escape: '&' };

export interface AstmRecord {
    // H, P, O, R, C, Q, L, or a manufacturer's M.
    type: string;
    // fields[0] is the record type; fields[n - 1] is field n.
    fields: string[];
}

export interface AstmMessage {
    delimiters: Delimiters;
    records: AstmRecord[];
}

export class AstmError extends Error {
    readonly code: string;
    constructor(code: string, message: string) {
        super(message);
        this.code = code;
    }
}

// Splits a message into records. Lines may end in CR, LF or CR LF.
export function parseAstm(text: string): AstmMessage {
    const lines = text
        .split(/\r\n|\r|\n/)
        .map((l) => l.replace(/^[\x02\x03\x04\x05]+/, ''))
        .filter((l) => l.trim());
    const header = lines[0];
    if (!header || header[0]?.toUpperCase() !== 'H' || header.length < 5) throw new AstmError('no_header', 'The message doesn’t start with a header (H) record');
    const delimiters: Delimiters = { field: header[1]!, repeat: header[2]!, component: header[3]!, escape: header[4]! };
    const set = new Set(Object.values(delimiters));
    if (set.size !== 4 || /[A-Za-z0-9\s]/.test([...set].join(''))) throw new AstmError('bad_delimiters', 'The header doesn’t define four different delimiters');
    const records = lines.map((line, i) => {
        // The header's delimiter field (H.2) is taken as it stands.
        const fields = i === 0 ? ['H', `${delimiters.repeat}${delimiters.component}${delimiters.escape}`, ...line.slice(5).split(delimiters.field).slice(1)] : line.split(delimiters.field);
        return { type: (fields[0] ?? '').trim().toUpperCase().slice(0, 1), fields };
    });
    return { delimiters, records };
}

// &F& &S& &R& &E& stand for the delimiters inside a value.
export function unescapeAstm(text: string, d: Delimiters): string {
    if (!text.includes(d.escape)) return text;
    const e = d.escape.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return text.replace(new RegExp(`${e}([FSRE])${e}`, 'g'), (_, c: string) => ({ F: d.field, S: d.component, R: d.repeat, E: d.escape })[c] ?? '');
}

export function escapeAstm(text: string, d: Delimiters = DEFAULT_DELIMITERS): string {
    let out = '';
    for (const ch of text) {
        if (ch === d.escape) out += `${d.escape}E${d.escape}`;
        else if (ch === d.field) out += `${d.escape}F${d.escape}`;
        else if (ch === d.component) out += `${d.escape}S${d.escape}`;
        else if (ch === d.repeat) out += `${d.escape}R${d.escape}`;
        // Control characters would break the framing.
        else if (ch < ' ') out += ' ';
        else out += ch;
    }
    return out;
}

// Field n, with its repeats, each split into components, unescaped.
export function repeatsOf(record: AstmRecord, n: number, d: Delimiters): string[][] {
    const raw = record.fields[n - 1] ?? '';
    if (record.type === 'H' && n === 2) return [[raw]];
    return raw.split(d.repeat).map((rep) => rep.split(d.component).map((c) => unescapeAstm(c, d)));
}

// One component of one field (both counted from 1), trimmed.
export function fieldOf(record: AstmRecord, n: number, d: Delimiters, { component = 1, repeat = 0 }: { component?: number; repeat?: number } = {}): string {
    return (repeatsOf(record, n, d)[repeat]?.[component - 1] ?? '').trim();
}

// Builds a record from its fields after the type; each field is a string, or
// repeats of components (string[][]), escaped here.
export function buildRecord(type: string, fields: (string | string[][])[], d: Delimiters = DEFAULT_DELIMITERS): string {
    const parts = fields.map((f) => (typeof f === 'string' ? escapeAstm(f, d) : f.map((rep) => rep.map((c) => escapeAstm(c, d)).join(d.component)).join(d.repeat)));
    return [type, ...parts].join(d.field).replace(new RegExp(`${d.field.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}+$`), '');
}

export const headerDelimiters = (d: Delimiters = DEFAULT_DELIMITERS) => `${d.repeat}${d.component}${d.escape}`;

// YYYYMMDDHHMMSS, as ASTM times are written.
// ASTM times carry no time zone: analyzers read them as local time, so
// this is the local time of the computer (the bridge, in the lab).
export function astmNow(at = new Date()): string {
    const p = (n: number) => String(n).padStart(2, '0');
    return `${at.getFullYear()}${p(at.getMonth() + 1)}${p(at.getDate())}${p(at.getHours())}${p(at.getMinutes())}${p(at.getSeconds())}`;
}

// The specimen IDs a request (Q) record asks about: Q.3, each repeat's
// second component (the computer system's specimen ID), else its first.
export function queriedSpecimens(message: AstmMessage): string[] {
    const d = message.delimiters;
    const ids: string[] = [];
    for (const r of message.records.filter((x) => x.type === 'Q')) {
        for (const rep of repeatsOf(r, 3, d)) {
            const id = (rep[1] ?? '').trim() || (rep[0] ?? '').trim();
            if (id && !ids.includes(id)) ids.push(id);
        }
    }
    return ids;
}
