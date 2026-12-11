import type { CachedOrder } from '@scopex/shared/bridge/contract';
import { astmNow, buildRecord, headerDelimiters } from '@scopex/shared/astm/records';

// The answer to an analyzer's request (Q) records: for each specimen asked
// about, a patient (P) and an order (O) record listing the tests to run, in
// the analyzer's own codes. A specimen with no open order is answered with
// report type Y (no order on record); when none has one, the terminator
// says I (no information available).

export interface QueryAnswer {
    id: string;
    order: CachedOrder | null;
}

// The analyzer's codes for a catalogue test: as the instrument maps them,
// else the test's own code.
export type CodesFor = (panel: string) => string[];

const astmDate = (dob: string) => dob.replace(/-/g, '').slice(0, 8);
const SEX: Record<string, string> = { F: 'F', M: 'M', O: 'U', U: 'U' };

export function queryAnswer(answers: QueryAnswer[], codesFor: CodesFor, now = new Date()): string {
    const records = [buildRecord('H', [headerDelimiters(), '', '', [['Scopex', 'LIS']], '', '', '', '', '', '', 'P', 'LIS2-A2', astmNow(now)])];
    // H.2 is the delimiter definition itself: put it back unescaped.
    records[0] = records[0]!.replace(/^H\|[^|]*/, `H|${headerDelimiters()}`);
    let n = 0;
    for (const { id, order } of answers) {
        n += 1;
        if (!order) {
            records.push(buildRecord('P', [String(n)]));
            records.push(buildRecord('O', ['1', id, '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', 'Y']));
            continue;
        }
        const codes = [...new Set(order.panels.flatMap((p) => codesFor(p)))];
        const p = order.patient;
        records.push(buildRecord('P', [String(n), p.mrn, '', '', [[p.familyName, p.givenName]], '', astmDate(p.dob), SEX[p.sex] ?? 'U']));
        records.push(
            buildRecord('O', [
                '1',
                id,
                '',
                codes.map((c) => ['', '', '', c]),
                order.priority === 'urgent' ? 'S' : 'R',
                '',
                '',
                '',
                '',
                '',
                'N',
                '',
                '',
                '',
                '',
                '',
                '',
                '',
                '',
                '',
                '',
                '',
                '',
                '',
                'O',
            ]),
        );
    }
    records.push(`L|1|${answers.some((a) => a.order) ? 'N' : 'I'}`);
    return `${records.join('\r')}\r`;
}
