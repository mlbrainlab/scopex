import { describe, expect, test } from 'vitest';
import { MllpDecoder, frameMllp, MAX_MLLP_MESSAGE } from './mllp.ts';

const msg = (n: number) => `MSH|^~\\&|A|B|C|D|20261211||ORU^R01|M${n}|P|2.5.1\rOBR|1||X${n}\r`;
const bytes = (...parts: (string | Buffer)[]) => Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p, 'utf8') : p)));

describe('MLLP framing', () => {
    test('a framed message round-trips, UTF-8 included', () => {
        const text = msg(1) + 'OBX|1|NM|X||5|×10⁹/L\r';
        expect(new MllpDecoder().push(frameMllp(text))).toEqual([text]);
    });

    test('a message split over chunks of any size, byte by byte included', () => {
        const framed = bytes(frameMllp(msg(1)), frameMllp(msg(2)));
        const d = new MllpDecoder();
        const out: string[] = [];
        for (let i = 0; i < framed.length; i++) out.push(...d.push(framed.subarray(i, i + 1)));
        expect(out).toEqual([msg(1), msg(2)]);
    });

    test('several messages in one chunk; noise between frames is dropped', () => {
        const d = new MllpDecoder();
        expect(d.push(bytes('\r\njunk', frameMllp(msg(1)), '\r', frameMllp(msg(2)), 'tail'))).toEqual([msg(1), msg(2)]);
    });

    test('an FS without CR is part of the message; a new VT abandons a cut-off frame', () => {
        const d = new MllpDecoder();
        expect(d.push(bytes(Buffer.from([0x0b]), 'A', Buffer.from([0x1c]), 'B', Buffer.from([0x1c, 0x0d])))).toEqual(['A\x1cB']);
        expect(d.push(bytes(Buffer.from([0x0b]), 'cut off', frameMllp(msg(3))))).toEqual([msg(3)]);
    });

    test('a message past the size limit is dropped and reported', () => {
        let reported = 0;
        const d = new MllpDecoder(() => reported++);
        d.push(bytes(Buffer.from([0x0b]), Buffer.alloc(MAX_MLLP_MESSAGE + 10, 0x41)));
        expect(reported).toBe(1);
        expect(d.push(frameMllp(msg(4)))).toEqual([msg(4)]);
    });
});
