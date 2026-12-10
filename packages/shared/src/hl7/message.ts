// HL7 v2 messages: parsing, escapes and reading fields. Our own small codec
// (see docs/roadmap.md): the API reads result files with it now, and the lab
// bridge and the EMR interface reuse it later.
//
// A message is segments ending in a carriage return; segments are fields
// split by the field separator; a field may repeat, and has components and
// subcomponents. MSH says which characters do what: in "MSH|^~\&|..." the
// field separator is "|" (MSH-1) and "^~\&" (MSH-2) are the component,
// repetition, escape and subcomponent separators.

export interface Encoding {
    field: string;
    component: string;
    repetition: string;
    escape: string;
    subcomponent: string;
}

export interface Segment {
    name: string;
    // fields[n] is field n as it appears in the message, escapes and all.
    // fields[0] is the segment name; for MSH, fields[1] is the field
    // separator itself and fields[2] the encoding characters, so MSH-n is
    // fields[n] like every other segment.
    fields: string[];
}

export interface Message {
    encoding: Encoding;
    segments: Segment[];
    // The message as one string, segments ending in \r: what is hashed and kept.
    text: string;
}

export class Hl7Error extends Error {
    code: string;
    constructor(code: string, message: string) {
        super(message);
        this.code = code;
    }
}

export const DEFAULT_ENCODING: Encoding = { field: '|', component: '^', repetition: '~', escape: '\\', subcomponent: '&' };

const SEGMENT_NAME = /^[A-Z][A-Z0-9]{2}$/;
// MLLP frames a message with a vertical tab before and a file separator and
// carriage return after.
const MLLP = /[\x0b\x1c]/g;

// Segments of a message or file: MLLP bytes removed, any line ending
// (\r, \n or \r\n) taken as a segment end, blank lines dropped.
export function segmentLines(text: string): string[] {
    return text
        .replace(MLLP, '')
        .split(/\r\n|\r|\n/)
        .filter((line) => line.trim() !== '');
}

export function readEncoding(mshLine: string): Encoding {
    if (!mshLine.startsWith('MSH') || mshLine.length < 8) throw new Hl7Error('not_hl7', 'The message doesn’t start with an MSH segment');
    const field = mshLine[3]!;
    const end = mshLine.indexOf(field, 4);
    const chars = end < 0 ? mshLine.slice(4) : mshLine.slice(4, end);
    // Four characters; HL7 v2.7 adds a fifth, the truncation character.
    if (chars.length < 4 || chars.length > 5) throw new Hl7Error('bad_encoding', 'MSH-2 must hold the four encoding characters, like ^~\\&');
    const [component, repetition, escape, subcomponent] = chars as unknown as string[];
    const all = [field, ...chars];
    if (new Set(all).size !== all.length || all.some((c) => /[A-Za-z0-9\s]/.test(c))) {
        throw new Hl7Error('bad_encoding', 'The separators in MSH-1 and MSH-2 must be different punctuation characters');
    }
    return { field, component: component!, repetition: repetition!, escape: escape!, subcomponent: subcomponent! };
}

function splitSegment(line: string, enc: Encoding, number: number): Segment {
    const name = line.slice(0, 3);
    if (!SEGMENT_NAME.test(name) || (line.length > 3 && line[3] !== enc.field)) {
        throw new Hl7Error('bad_segment', `Segment ${number} doesn’t start with a three-letter segment name`);
    }
    if (name === 'MSH') {
        const rest = line.slice(4).split(enc.field);
        return { name, fields: [name, enc.field, ...rest] };
    }
    return { name, fields: line.split(enc.field) };
}

// One message. Throws Hl7Error when it isn't one.
export function parseMessage(text: string): Message {
    const lines = segmentLines(text);
    if (!lines.length) throw new Hl7Error('empty', 'The message is empty');
    const encoding = readEncoding(lines[0]!);
    const segments = lines.map((line, i) => splitSegment(line, encoding, i + 1));
    if (segments.slice(1).some((s) => s.name === 'MSH')) throw new Hl7Error('bad_segment', 'One message has more than one MSH segment');
    return { encoding, segments, text: lines.join('\r') + '\r' };
}

// Escape sequences: \F\ \S\ \T\ \R\ \E\ stand for the separators, \Xhh..\
// for bytes (read as UTF-8), \.br\ for a line break. Highlighting (\H\, \N\)
// is dropped; any other sequence is kept as it is.
export function unescape(text: string, enc: Encoding = DEFAULT_ENCODING): string {
    const e = enc.escape;
    if (!e || !text.includes(e)) return text;
    let out = '';
    let i = 0;
    while (i < text.length) {
        const ch = text[i]!;
        if (ch !== e) {
            out += ch;
            i += 1;
            continue;
        }
        const end = text.indexOf(e, i + 1);
        if (end < 0) {
            out += text.slice(i);
            break;
        }
        const seq = text.slice(i + 1, end);
        const named: Record<string, string> = { F: enc.field, S: enc.component, T: enc.subcomponent, R: enc.repetition, E: e, '.br': '\n', H: '', N: '' };
        if (seq in named) out += named[seq];
        else if (/^X([0-9A-Fa-f]{2})+$/.test(seq)) out += new TextDecoder().decode(Uint8Array.from(seq.slice(1).match(/../g)!.map((h) => parseInt(h, 16))));
        else out += e + seq + e;
        i = end + 1;
    }
    return out;
}

// The reverse, for text put into a message.
export function escape(text: string, enc: Encoding = DEFAULT_ENCODING): string {
    const e = enc.escape;
    const map = new Map([
        [e, 'E'],
        [enc.field, 'F'],
        [enc.component, 'S'],
        [enc.subcomponent, 'T'],
        [enc.repetition, 'R'],
    ]);
    let out = '';
    for (const ch of text.replace(/\r\n|\r|\n/g, '\n')) {
        if (ch === '\n') out += `${e}.br${e}`;
        else if (map.has(ch)) out += `${e}${map.get(ch)}${e}`;
        else out += ch;
    }
    return out;
}

// Reading values. Positions count from 1 as HL7 does: field 3, component 1,
// subcomponent 1; repetitions count from 0.
export interface Position {
    rep?: number;
    component?: number;
    subcomponent?: number;
}

export function rawField(segment: Segment | undefined, field: number): string {
    return segment?.fields[field] ?? '';
}

export function repetitions(segment: Segment | undefined, field: number, enc: Encoding): string[] {
    const raw = rawField(segment, field);
    // MSH-1 and MSH-2 are separators, not data.
    if (segment?.name === 'MSH' && field <= 2) return [raw];
    return raw === '' ? [] : raw.split(enc.repetition);
}

// One value, unescaped; '' when absent.
export function value(segment: Segment | undefined, field: number, enc: Encoding, { rep = 0, component = 1, subcomponent = 1 }: Position = {}): string {
    if (segment?.name === 'MSH' && field <= 2) return rawField(segment, field);
    const r = repetitions(segment, field, enc)[rep] ?? '';
    const c = r.split(enc.component)[component - 1] ?? '';
    const s = c.split(enc.subcomponent)[subcomponent - 1] ?? '';
    return unescape(s, enc);
}

// Every component of one repetition, unescaped (first subcomponent each).
export function components(segment: Segment | undefined, field: number, enc: Encoding, rep = 0): string[] {
    const r = repetitions(segment, field, enc)[rep] ?? '';
    return r === '' ? [] : r.split(enc.component).map((c) => unescape(c.split(enc.subcomponent)[0] ?? '', enc));
}

// A whole field as text: components joined with ^ after unescaping, for
// fields such as an OBX-5 of type FT that may hold separators.
export function text(segment: Segment | undefined, field: number, enc: Encoding, rep = 0): string {
    const r = repetitions(segment, field, enc)[rep] ?? '';
    return r
        .split(enc.component)
        .map((c) => unescape(c, enc))
        .join(enc.component)
        .replace(/\s+$/, '');
}

// The calendar date of an HL7 date or date-time (YYYYMMDD...), as
// YYYY-MM-DD, or null when it isn't a real day.
export function hl7Date(dtm: string): string | null {
    const m = /^(\d{4})(\d{2})(\d{2})/.exec(dtm.trim());
    if (!m) return null;
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const date = new Date(Date.UTC(y, mo - 1, d));
    if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null;
    return `${m[1]}-${m[2]}-${m[3]}`;
}
