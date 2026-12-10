import { describe, expect, test } from 'vitest';
import { DEFAULT_ENCODING, Hl7Error, components, escape, hl7Date, parseMessage, readEncoding, repetitions, text, unescape, value } from './message.ts';
import { splitMessages } from './file.ts';

// Synthetic messages only.
const ORU = [
    'MSH|^~\\&|ANALYZER|LAB|SCOPEX|LAB|20261211093000||ORU^R01^ORU_R01|MSG0001|P|2.5.1',
    'PID|1||000123^^^HOSP^MR~XY99^^^OTHER||Sampleton^Ada^Q||19840229|F',
    'OBR|1|PLACER-1|261211-0001|CBC^Blood count^L',
    'OBX|1|NM|718-7^Hemoglobin^LN||13.4|g/dL|12-15.5|N|||F',
    'OBX|2|FT|COMMENT^Comment^L||Line one\\.br\\Pipe \\F\\ and caret \\S\\ and \\E\\ done||||||F',
].join('\r');

describe('parsing a message', () => {
    test('fields count from 1, MSH included', () => {
        const m = parseMessage(ORU);
        const [msh, pid, obr, obx] = m.segments;
        expect(m.encoding).toEqual(DEFAULT_ENCODING);
        expect(value(msh, 1, m.encoding)).toBe('|');
        expect(value(msh, 2, m.encoding)).toBe('^~\\&');
        expect(value(msh, 3, m.encoding)).toBe('ANALYZER');
        expect(value(msh, 7, m.encoding)).toBe('20261211093000');
        expect(value(msh, 9, m.encoding, { component: 2 })).toBe('R01');
        expect(value(msh, 10, m.encoding)).toBe('MSG0001');
        expect(value(obr, 3, m.encoding)).toBe('261211-0001');
        expect(components(obx, 3, m.encoding)).toEqual(['718-7', 'Hemoglobin', 'LN']);
        expect(value(pid, 5, m.encoding, { component: 2 })).toBe('Ada');
    });

    test('repetitions, and absent fields are empty', () => {
        const m = parseMessage(ORU);
        const pid = m.segments[1];
        expect(repetitions(pid, 3, m.encoding)).toHaveLength(2);
        expect(value(pid, 3, m.encoding, { rep: 1 })).toBe('XY99');
        expect(value(pid, 3, m.encoding, { rep: 1, component: 4 })).toBe('OTHER');
        expect(value(pid, 30, m.encoding)).toBe('');
        expect(value(pid, 3, m.encoding, { rep: 5 })).toBe('');
    });

    test('escapes are read back to the characters they stand for', () => {
        const m = parseMessage(ORU);
        expect(text(m.segments[4], 5, m.encoding)).toBe('Line one\nPipe | and caret ^ and \\ done');
        expect(unescape('\\T\\ \\R\\ \\X4869C3A9\\ \\H\\bold\\N\\ \\Zcustom\\')).toBe('& ~ Hié bold \\Zcustom\\');
        expect(unescape('no end \\F')).toBe('no end \\F');
    });

    test('escape and unescape round-trip', () => {
        const s = 'a|b^c~d&e\\f\nnext';
        expect(escape(s)).toBe('a\\F\\b\\S\\c\\R\\d\\T\\e\\E\\f\\.br\\next');
        expect(unescape(escape(s))).toBe(s);
    });

    test('other separators, and a fifth encoding character (v2.7)', () => {
        const m = parseMessage('MSH#$*!@#APP\rPID#1##A$B*C!D@E');
        expect(m.encoding).toEqual({ field: '#', component: '$', repetition: '*', escape: '!', subcomponent: '@' });
        expect(value(m.segments[1], 3, m.encoding, { rep: 1, component: 1, subcomponent: 2 })).toBe('E');
        expect(value(m.segments[1], 3, m.encoding, { rep: 0, component: 2 })).toBe('B');
        const v27 = parseMessage('MSH|^~\\&#|APP|FAC\rPID|1');
        expect(value(v27.segments[0], 2, v27.encoding)).toBe('^~\\&#');
        expect(value(v27.segments[0], 3, v27.encoding)).toBe('APP');
    });

    test('any line ending; MLLP framing; the stored text uses \\r', () => {
        for (const sep of ['\r', '\n', '\r\n']) {
            const m = parseMessage(`\x0b${ORU.split('\r').join(sep)}${sep}\x1c\r`);
            expect(m.segments).toHaveLength(5);
            expect(m.text).toBe(`${ORU}\r`);
        }
    });

    test('clear errors for what isn’t a message', () => {
        const code = (s: string) => {
            try {
                parseMessage(s);
            } catch (err) {
                expect(err).toBeInstanceOf(Hl7Error);
                return (err as Hl7Error).code;
            }
            return 'parsed';
        };
        expect(code('')).toBe('empty');
        expect(code('PID|1||123')).toBe('not_hl7');
        expect(code('MSH|^~|APP')).toBe('bad_encoding');
        expect(code('MSH|^^\\&|APP')).toBe('bad_encoding');
        expect(code('MSH|^~\\&|APP\rpid|1')).toBe('bad_segment');
        expect(code('MSH|^~\\&|APP\rPIDX|1')).toBe('bad_segment');
        expect(code('MSH|^~\\&|APP\rMSH|^~\\&|APP')).toBe('bad_segment');
        expect(() => readEncoding('MSH|^~\\&|')).not.toThrow();
    });

    test('dates', () => {
        expect(hl7Date('19840229')).toBe('1984-02-29');
        expect(hl7Date('198402291230+0100')).toBe('1984-02-29');
        expect(hl7Date('19850229')).toBeNull();
        expect(hl7Date('1984')).toBeNull();
    });
});

describe('splitting a file', () => {
    const second = ORU.replace('MSG0001', 'MSG0002');

    test('messages one after another', () => {
        const f = splitMessages(`${ORU}\n${second}\n`);
        expect(f.messages).toHaveLength(2);
        expect(parseMessage(f.messages[1]!).segments[0]!.fields[10]).toBe('MSG0002');
    });

    test('a batch file: headers and trailers are set aside', () => {
        const f = splitMessages(['FHS|^~\\&|LAB', 'BHS|^~\\&|LAB', ORU, second, 'BTS|2', 'FTS|1'].join('\r\n'));
        expect(f.messages).toHaveLength(2);
        expect(f.declaredCount).toBe(2);
        expect(f.messages.every((m) => !/FHS|BHS|BTS|FTS/.test(m))).toBe(true);
    });

    test('MLLP-framed messages captured from a link', () => {
        const f = splitMessages(`\x0b${ORU}\r\x1c\r\x0b${second}\r\x1c\r`);
        expect(f.messages).toEqual([`${ORU}\r`, `${second}\r`]);
    });

    test('not HL7', () => {
        expect(() => splitMessages('Sample ID,Hemoglobin\nA1,13')).toThrow(Hl7Error);
        expect(() => splitMessages('PID|1\rMSH|^~\\&|A')).toThrow(/before the first MSH/);
        expect(() => splitMessages('\n\n')).toThrow(/no HL7 message/);
    });
});
