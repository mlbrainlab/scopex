import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ACK, AstmLink, buildFrames, checksum, ENQ, EOT, ETB, ETX, NAK } from './link.ts';

// A stream that records what the link writes, and lets the test play the analyzer.
class Wire extends EventEmitter {
    out: number[] = [];
    write(chunk: Buffer) {
        this.out.push(...chunk);
        return true;
    }
    from(...bytes: (number | Buffer)[]) {
        for (const b of bytes) this.emit('data', typeof b === 'number' ? Buffer.from([b]) : b);
    }
    take() {
        const o = this.out;
        this.out = [];
        return o;
    }
}

const log = { info: vi.fn(), warn: vi.fn() };
const message = 'H|\\^&|||ANALYZER\rP|1\rO|1|261211000101||^^^HGB\rR|1|^^^HGB|13.4|g/dL||||F\rL|1|N\r';

function setup(onMessage: (text: string) => boolean = () => true) {
    const wire = new Wire();
    const link = new AstmLink(wire, { onMessage, log });
    return { wire, link };
}

beforeEach(() => {
    vi.useFakeTimers();
    log.warn.mockClear();
});
afterEach(() => {
    vi.useRealTimers();
});

describe('frames', () => {
    test('checksums match ones worked out by hand', () => {
        expect(checksum(Buffer.from('1H|\\^&\r\x03', 'latin1'))).toBe('E5');
        expect(checksum(Buffer.from('2L|1|N\r\x03', 'latin1'))).toBe('05');
        const [first] = buildFrames('H|\\^&\rL|1|N');
        expect(first).toEqual(Buffer.from('\x021H|\\^&\r\x03E5\r\n', 'latin1'));
    });

    test('a long record splits at 240 characters; frame numbers go 1–7, then 0', () => {
        const long = `C|1|I|${'x'.repeat(600)}`;
        const frames = buildFrames(`H|\\^&\r${long}\r${'R|1\r'.repeat(6)}L|1`);
        const ends = frames.map((f) => f[f.length - 5]);
        expect(frames[1]!.length).toBe(240 + 7);
        expect(ends.slice(0, 5)).toEqual([ETX, ETB, ETB, ETX, ETX]);
        expect(frames.map((f) => String.fromCharCode(f[1]!)).join('')).toBe('12345670123');
    });
});

describe('receiving from an analyzer', () => {
    test('ACKs each frame, and the message’s last only after it is stored', () => {
        const stored: string[] = [];
        const { wire } = setup((text) => {
            stored.push(text);
            expect(wire.out.at(-1)).not.toBe(ACK); // not yet acknowledged while storing
            return true;
        });
        wire.from(ENQ);
        expect(wire.take()).toEqual([ACK]);
        const frames = buildFrames(message);
        for (const f of frames) {
            wire.from(f);
            expect(wire.take()).toEqual([ACK]);
        }
        wire.from(EOT);
        expect(stored).toEqual([message]);
    });

    test('a frame arriving in pieces, and noise between frames', () => {
        const stored: string[] = [];
        const { wire } = setup((t) => (stored.push(t), true));
        wire.from(ENQ);
        const all = Buffer.concat(buildFrames(message).flatMap((f) => [Buffer.from('?'), f]));
        for (let i = 0; i < all.length; i += 7) wire.from(all.subarray(i, i + 7));
        wire.from(EOT);
        expect(stored).toEqual([message]);
    });

    test('a damaged frame gets NAK; the analyzer’s resend is accepted', () => {
        const stored: string[] = [];
        const { wire } = setup((t) => (stored.push(t), true));
        wire.from(ENQ);
        wire.take();
        const [first, ...rest] = buildFrames(message);
        const bad = Buffer.from(first!);
        bad[3] = 0x58; // a changed byte: the checksum no longer matches
        wire.from(bad);
        expect(wire.take()).toEqual([NAK]);
        wire.from(first!);
        expect(wire.take()).toEqual([ACK]);
        // Our ACK lost: the analyzer sends the same frame again; it is not added twice.
        wire.from(first!);
        expect(wire.take()).toEqual([ACK]);
        for (const f of rest) wire.from(f);
        wire.from(EOT);
        expect(stored).toEqual([message]);
    });

    test('if the message can’t be stored, its last frame gets NAK and the resend is stored', () => {
        let fail = true;
        const stored: string[] = [];
        const { wire } = setup((t) => {
            if (fail) throw new Error('disk full');
            stored.push(t);
            return true;
        });
        wire.from(ENQ);
        const frames = buildFrames(message);
        for (const f of frames.slice(0, -1)) wire.from(f);
        wire.take();
        wire.from(frames.at(-1)!);
        expect(wire.take()).toEqual([NAK]);
        fail = false;
        wire.from(frames.at(-1)!);
        expect(wire.take()).toEqual([ACK]);
        expect(stored).toEqual([message]);
    });

    test('a frame out of order gets NAK', () => {
        const { wire } = setup();
        wire.from(ENQ);
        wire.take();
        wire.from(buildFrames(message)[1]!);
        expect(wire.take()).toEqual([NAK]);
    });

    test('silence mid-message drops the part received; EOT without L keeps what was acknowledged', () => {
        const stored: string[] = [];
        const { wire } = setup((t) => (stored.push(t), true));
        wire.from(ENQ);
        const frames = buildFrames(message);
        wire.from(frames[0]!, frames[1]!);
        vi.advanceTimersByTime(30_001);
        expect(stored).toEqual([]);
        expect(log.warn).toHaveBeenCalled();

        wire.from(ENQ, frames[0]!, frames[1]!, EOT);
        expect(stored).toEqual(['H|\\^&|||ANALYZER\rP|1\r']);
    });
});

describe('sending to an analyzer', () => {
    test('ENQ, frames, EOT; a NAK’d frame is sent again', () => {
        const { wire, link } = setup();
        link.send('H|\\^&\rL|1|N');
        expect(wire.take()).toEqual([ENQ]);
        wire.from(ACK);
        const frames = buildFrames('H|\\^&\rL|1|N');
        expect(Buffer.from(wire.take())).toEqual(frames[0]);
        wire.from(NAK);
        expect(Buffer.from(wire.take())).toEqual(frames[0]);
        wire.from(ACK);
        expect(Buffer.from(wire.take())).toEqual(frames[1]);
        wire.from(ACK);
        expect(wire.take()).toEqual([EOT]);
        expect(link.busy).toBe(false);
    });

    test('gives up after 6 refusals of one frame', () => {
        const { wire, link } = setup();
        link.send('H|\\^&\rL|1|N');
        wire.from(ACK);
        for (let i = 0; i < 6; i++) wire.from(NAK);
        expect(wire.out.at(-1)).toBe(EOT);
        expect(link.busy).toBe(false);
    });

    test('contention: the analyzer goes first; the bridge tries again 20 s later', () => {
        const stored: string[] = [];
        const { wire, link } = setup((t) => (stored.push(t), true));
        link.send('H|\\^&\rL|1|N');
        expect(wire.take()).toEqual([ENQ]);
        wire.from(ENQ); // the analyzer's ENQ crossed ours
        expect(wire.take()).toEqual([]); // no answer: it sends ENQ again
        wire.from(ENQ);
        expect(wire.take()).toEqual([ACK]);
        for (const f of buildFrames(message)) wire.from(f);
        wire.from(EOT);
        expect(stored).toEqual([message]);
        wire.take();
        vi.advanceTimersByTime(19_000);
        expect(wire.take()).toEqual([]);
        vi.advanceTimersByTime(1_500);
        expect(wire.take()).toEqual([ENQ]);
    });

    test('no answer to ENQ: EOT, and try again later', () => {
        const { wire, link } = setup();
        link.send('H|\\^&\rL|1|N');
        wire.take();
        vi.advanceTimersByTime(15_001);
        expect(wire.take()).toEqual([EOT]);
        vi.advanceTimersByTime(10_001);
        expect(wire.take()).toEqual([ENQ]);
    });
});

