import { createHash } from 'node:crypto';
import { fieldOf, repeatsOf, type AstmMessage, type AstmRecord, type Delimiters } from '@scopex/shared/astm/records';
import type { Part } from '../imports/hl7.ts';
import type { ResultTarget } from '../imports/results.ts';
import { Problem } from '../problem.ts';
import type { MessageSummary } from './summary.ts';

// ASTM E1394 result messages from analyzers: each order (O) record and the
// results (R) under it go to one order, matched by the specimen ID (O.3,
// else the instrument's own, O.4). The patient (P) record before it is
// checked against the order's patient. Field numbers are the standard's.

const fail = (code: string, message: string) => new Problem(422, code, message);

// R.9. Final and corrected results are saved; preliminary ones as a draft;
// "can't be done" and "pending" are no result.
const FINAL = new Set(['F', 'C', 'R', 'V', '']);
const PRELIMINARY = new Set(['P', 'S']);
const NO_RESULT: Record<string, string> = { X: 'can’t be done', I: 'still in the instrument' };

export interface AstmPart extends Part {
    // O.12 action code Q: a quality-control sample.
    qc: boolean;
}

// The test code in a universal test ID (^^^code^…): the manufacturer's
// code (component 4), else the first component.
const testCode = (rep: string[]) => (rep[3] ?? '').trim() || (rep[0] ?? '').trim();

// YYYYMMDD[…] to YYYY-MM-DD, or null when it isn't a date.
function astmDate(text: string): string | null {
    const m = /^(\d{4})(\d{2})(\d{2})/.exec(text.trim());
    if (!m) return null;
    const [, y, mo, d] = m;
    const date = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));
    return date.getUTCMonth() === Number(mo) - 1 && date.getUTCDate() === Number(d) ? `${y}-${mo}-${d}` : null;
}

function patientOf(p: AstmRecord, d: Delimiters): ResultTarget['patient'] {
    const mrn = fieldOf(p, 3, d) || fieldOf(p, 4, d);
    const familyName = fieldOf(p, 6, d);
    const givenName = fieldOf(p, 6, d, { component: 2 });
    const dobText = fieldOf(p, 8, d);
    const dob = dobText ? astmDate(dobText) : '';
    if (dob === null) throw fail('bad_date', 'The date of birth (P.8) isn’t a real date');
    if (!mrn && !familyName && !givenName && !dob) return undefined;
    return { mrn, familyName, givenName, dob };
}

export function astmParts(message: AstmMessage): AstmPart[] {
    const d = message.delimiters;
    const parts: AstmPart[] = [];
    let patient: ResultTarget['patient'];
    let current: AstmPart | null = null;
    let resultNumber = 0;
    for (const record of message.records) {
        if (record.type === 'P') {
            patient = patientOf(record, d);
            current = null;
        } else if (record.type === 'O') {
            const ids = [fieldOf(record, 3, d), fieldOf(record, 4, d)];
            const tests = repeatsOf(record, 5, d).map(testCode).filter(Boolean);
            current = {
                target: { rows: [], orderIds: ids, panel: '', results: [], ...(patient ? { patient } : {}) },
                notes: [],
                qc: fieldOf(record, 12, d).toUpperCase() === 'Q',
            };
            // One test named: it is the test the results belong to.
            if (tests.length === 1) current.target.panel = tests[0]!;
            parts.push(current);
        } else if (record.type === 'R') {
            resultNumber += 1;
            if (!current) throw fail('bad_message', `Result ${resultNumber} comes before any order (O) record`);
            const code = testCode(repeatsOf(record, 3, d)[0] ?? []);
            const label = code || `Result ${resultNumber}`;
            if (!code) throw fail('no_code', `${label} has no test ID (R.3)`);
            const status = fieldOf(record, 9, d).toUpperCase();
            if (status in NO_RESULT) {
                current.notes.push({ code: 'no_result', message: `${label}: no result (${NO_RESULT[status]})` });
                continue;
            }
            if (!FINAL.has(status) && !PRELIMINARY.has(status)) throw fail('bad_status', `${label}: the result status ${status} isn’t known`);
            current.target.results.push({
                row: resultNumber,
                code,
                alt: [],
                panel: current.target.panel,
                // R.4 may have components (such as a qualitative result and a number): the first is the value.
                value: fieldOf(record, 4, d),
                unit: fieldOf(record, 5, d),
                preliminary: PRELIMINARY.has(status),
            });
        }
    }
    if (!parts.length) throw fail('no_results', 'The message has no order (O) record');
    return parts;
}

// The message's identity for spotting a repeat: the instrument and its
// records. The header (with its time) is left out: an analyzer that missed
// the bridge's acknowledgement sends the same message again, often with a
// new header time.
export function astmKey(message: AstmMessage, instrumentId: string) {
    const body = message.records
        .filter((r) => r.type !== 'H' && r.type !== 'L')
        .map((r) => r.fields.join('|'))
        .join('\r');
    const header = message.records[0]!;
    return {
        // The content key: this instrument and its records.
        key: { sender: `instrument:${instrumentId}`, controlId: createHash('sha256').update(body, 'utf8').digest('hex').slice(0, 32), sentAt: '' },
        // For the message log: the analyzer's name and its header time.
        sender: fieldOf(header, 5, message.delimiters).slice(0, 200),
        sentAt: fieldOf(header, 14, message.delimiters).slice(0, 40),
    };
}

export function astmSummary(message: AstmMessage): MessageSummary {
    const d = message.delimiters;
    const parts: MessageSummary['parts'] = [];
    let current: MessageSummary['parts'][number] | undefined;
    for (const r of message.records) {
        if (r.type === 'O') {
            current = {
                specimenIds: [fieldOf(r, 3, d), fieldOf(r, 4, d)].filter(Boolean),
                test: repeatsOf(r, 5, d).map(testCode).filter(Boolean).join(', '),
                results: [],
            };
            parts.push(current);
        } else if (r.type === 'R' && current) {
            const rep = repeatsOf(r, 3, d)[0] ?? [];
            current.results.push({ code: testCode(rep), name: (rep[1] ?? '').trim(), value: fieldOf(r, 4, d).slice(0, 500), unit: fieldOf(r, 5, d), status: fieldOf(r, 9, d) });
        }
    }
    return { parts };
}
