import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { AstmError, buildRecord, escapeAstm, fieldOf, parseAstm, queriedSpecimens, repeatsOf, unescapeAstm } from './records.ts';

// The sample file is written from the LIS2-A2 field positions, not with this
// module's builder, so the two can't share a mistake.
const sample = readFileSync(new URL('../../../../docs/samples/astm-results.txt', import.meta.url), 'latin1');

describe('ASTM E1394 records', () => {
    test('reads the sample: delimiters from the header, fields by the standard’s numbers', () => {
        const { delimiters: d, records } = parseAstm(sample);
        expect(d).toEqual({ field: '|', repeat: '\\', component: '^', escape: '&' });
        expect(records.map((r) => r.type).join('')).toBe('HPORRCPORL');
        const [h, p, o, r] = records;
        expect(fieldOf(h!, 5, d)).toBe('SIMULATOR');
        expect(fieldOf(h!, 5, d, { component: 3 })).toBe('SN-0001');
        expect(fieldOf(h!, 14, d)).toBe('20261211093000');
        expect(fieldOf(p!, 3, d)).toBe('P-000001');
        expect(fieldOf(p!, 6, d)).toBe('SYNTHETIC');
        expect(fieldOf(p!, 6, d, { component: 2 })).toBe('ALPHA');
        expect(fieldOf(p!, 8, d)).toBe('19800402');
        expect(fieldOf(p!, 9, d)).toBe('F');
        expect(fieldOf(o!, 3, d)).toBe('261211000101');
        expect(repeatsOf(o!, 5, d).map((rep) => rep[3])).toEqual(['HGB', 'WBC']);
        expect(fieldOf(o!, 12, d)).toBe('N');
        expect(fieldOf(o!, 26, d)).toBe('F');
        expect(fieldOf(r!, 3, d, { component: 4 })).toBe('HGB');
        expect(fieldOf(r!, 4, d)).toBe('13.4');
        expect(fieldOf(r!, 5, d)).toBe('g/dL');
        expect(fieldOf(r!, 9, d)).toBe('F');
        expect(fieldOf(records[5]!, 4, d)).toBe('Checked by operator 2|no flags');
        expect(fieldOf(records[7]!, 12, d)).toBe('Q');
    });

    test('other delimiters, CR-only lines, and stray framing characters', () => {
        const { delimiters: d, records } = parseAstm('\x02H#~!$###ANALYZER\rR#1#!!!GLU#5.5$S$x#mmol/L\rL#1\r');
        expect(d).toEqual({ field: '#', repeat: '~', component: '!', escape: '$' });
        expect(fieldOf(records[1]!, 3, d, { component: 4 })).toBe('GLU');
        expect(fieldOf(records[1]!, 4, d)).toBe('5.5!x');
    });

    test('escapes round-trip; built records drop empty trailing fields', () => {
        const d = parseAstm(sample).delimiters;
        const text = 'a|b^c\\d&e';
        expect(escapeAstm(text)).toBe('a&F&b&S&c&R&d&E&e');
        expect(unescapeAstm(escapeAstm(text), d)).toBe(text);
        expect(escapeAstm('line\rbreak')).toBe('line break');
        expect(buildRecord('P', ['1', '', 'P-1', '', [['DOE', 'JO|E']], '', '', ''])).toBe('P|1||P-1||DOE^JO&F&E');
    });

    test('the specimens a request (Q) record asks about', () => {
        expect(queriedSpecimens(parseAstm('H|\\^&\rQ|1|^261211000101\\^261211000201||ALL||||||||O\rL|1|N'))).toEqual(['261211000101', '261211000201']);
        expect(queriedSpecimens(parseAstm('H|\\^&\rQ|1|SAMPLE-9||ALL\rL|1|N'))).toEqual(['SAMPLE-9']);
    });

    test('refuses a message without a header', () => {
        expect(() => parseAstm('P|1\rL|1')).toThrow(AstmError);
        expect(() => parseAstm('H|||&|')).toThrow(/delimiters/);
    });
});
