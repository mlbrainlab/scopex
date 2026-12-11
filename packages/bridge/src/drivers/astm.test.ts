import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { SerialPortMock } from 'serialport';
import { fieldOf, parseAstm, repeatsOf } from '@scopex/shared/astm/records';
import type { CachedOrder } from '@scopex/shared/bridge/contract';
import { ACK, buildFrames, ENQ, EOT } from '../astm/link.ts';
import { queryAnswer } from '../astm/hostQuery.ts';
import { astmSession } from './astm.ts';
import { Instruments } from '../instruments.ts';
import { Queue } from '../queue.ts';
import { createLog } from '../log.ts';
import type { SerialPortClass } from '../transports/serial.ts';

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
    while (cleanup.length) await cleanup.pop()!();
});

function tempQueue() {
    const dir = mkdtempSync(path.join(tmpdir(), 'scopex-astm-'));
    const queue = new Queue(path.join(dir, 'queue.db'));
    cleanup.push(() => {
        queue.close();
        rmSync(dir, { recursive: true, force: true });
    });
    return queue;
}

class Wire extends EventEmitter {
    out: number[] = [];
    write(chunk: Buffer) {
        this.out.push(...chunk);
        return true;
    }
    from(...parts: (number | Buffer)[]) {
        for (const p of parts) this.emit('data', typeof p === 'number' ? Buffer.from([p]) : p);
    }
}

const log = createLog('silent');
const results = 'H|\\^&|||ANALYZER\rP|1\rO|1|261211000101||^^^HGB\rR|1|^^^HGB|13.4|g/dL||||F\rL|1|N\r';
const query = 'H|\\^&|||ANALYZER\rQ|1|^261211000101\\^UNKNOWN-1||ALL||||||||O\rL|1|N\r';
const order: CachedOrder = {
    ids: ['261211000101', '261211-0001'],
    accession: '261211-0001',
    panels: ['CBC', 'CHEM'],
    priority: 'urgent',
    patient: { mrn: 'P-000001', familyName: 'Synthetic', givenName: 'Alpha', dob: '1980-04-02', sex: 'F' },
};

describe('ASTM sessions', () => {
    test('results are queued; a header-and-terminator check message is not', () => {
        const queue = tempQueue();
        const wire = new Wire();
        let queued = 0;
        astmSession(wire, { instrumentId: 'i1', queue, log, onQueued: () => queued++ });
        wire.from(ENQ, ...buildFrames(results), EOT);
        wire.from(ENQ, ...buildFrames('H|\\^&\rL|1|N'), EOT);
        expect(queued).toBe(1);
        const [row] = queue.pending(10, 1e6);
        expect(row).toMatchObject({ instrument: 'i1', protocol: 'astm', raw: results });
    });

    test('a host query is answered after the analyzer’s EOT, and not queued', async () => {
        const queue = tempQueue();
        const wire = new Wire();
        const hostQuery = vi.fn(async (ids: string[]) => queryAnswer([{ id: ids[0]!, order }, { id: ids[1]!, order: null }], (p) => (p === 'CBC' ? ['HGB', 'WBC'] : [p])));
        astmSession(wire, { instrumentId: 'i1', queue, log, onQueued: () => {}, hostQuery });
        wire.from(ENQ, ...buildFrames(query), EOT);
        expect(hostQuery).toHaveBeenCalledWith(['261211000101', 'UNKNOWN-1']);
        await vi.waitFor(() => expect(wire.out.at(-1)).toBe(ENQ));
        expect(queue.stats().pending).toBe(0);
    });
});

describe('host query answers', () => {
    test('patient, tests in the analyzer’s codes, priority; Y for a tube without an order', () => {
        const text = queryAnswer([{ id: '261211000101', order }, { id: 'UNKNOWN-1', order: null }], (p) => (p === 'CBC' ? ['HGB', 'WBC'] : [p]), new Date(Date.UTC(2026, 11, 11, 9, 30)));
        const { delimiters: d, records } = parseAstm(text);
        expect(records.map((r) => r.type).join('')).toBe('HPOPOL');
        expect(fieldOf(records[0]!, 5, d)).toBe('Scopex');
        expect(fieldOf(records[0]!, 14, d)).toBe('20261211093000');
        const [, p, o, , missing, l] = records;
        expect([fieldOf(p!, 3, d), fieldOf(p!, 6, d), fieldOf(p!, 6, d, { component: 2 }), fieldOf(p!, 8, d), fieldOf(p!, 9, d)]).toEqual(['P-000001', 'Synthetic', 'Alpha', '19800402', 'F']);
        expect(fieldOf(o!, 3, d)).toBe('261211000101');
        expect(repeatsOf(o!, 5, d).map((r) => r[3])).toEqual(['HGB', 'WBC', 'CHEM']);
        expect(fieldOf(o!, 6, d)).toBe('S');
        expect(fieldOf(o!, 12, d)).toBe('N');
        expect(fieldOf(o!, 26, d)).toBe('O');
        expect([fieldOf(missing!, 3, d), fieldOf(missing!, 26, d)]).toEqual(['UNKNOWN-1', 'Y']);
        expect(fieldOf(l!, 3, d)).toBe('N');
    });

    test('no order for any tube: terminator I; a name with a delimiter is escaped', () => {
        expect(queryAnswer([{ id: 'X', order: null }], () => []).trim().split('\r').at(-1)).toBe('L|1|I');
        const odd = { ...order, patient: { ...order.patient, familyName: 'O|Brien^Smith' } };
        const { delimiters: d, records } = parseAstm(queryAnswer([{ id: '1', order: odd }], (p) => [p]));
        expect(fieldOf(records[1]!, 6, d)).toBe('O|Brien^Smith');
    });
});

describe('instruments', () => {
    test('an ASTM analyzer on a serial port', async () => {
        SerialPortMock.binding.createPort('/dev/TESTASTM', { echo: false, record: true });
        const queue = tempQueue();
        let queued = 0;
        const instruments = new Instruments(queue, log, () => queued++, { serialPort: SerialPortMock as unknown as SerialPortClass });
        cleanup.push(() => instruments.stop());
        await instruments.apply([
            {
                id: 'a'.repeat(24),
                name: 'Chem',
                driver: 'astm',
                transport: { kind: 'serial', path: '/dev/TESTASTM', baudRate: 9600, dataBits: 8, parity: 'none', stopBits: 1 },
                active: true,
            },
        ]);
        await vi.waitFor(() => expect(instruments.states()[0]?.state).toBe('connected'));
        // Play the analyzer on the mock port's other end.
        const binding = await findOpenMock('/dev/TESTASTM');
        binding.emitData(Buffer.from([ENQ]));
        await vi.waitFor(() => expect([...binding.recording]).toEqual([ACK]));
        for (const f of buildFrames(results)) binding.emitData(f);
        binding.emitData(Buffer.from([EOT]));
        await vi.waitFor(() => expect(queued).toBe(1));
        expect(queue.pending(10, 1e6)[0]?.raw).toBe(results);
    });

    test('an instrument this bridge doesn’t understand is reported, the others run', async () => {
        const queue = tempQueue();
        const instruments = new Instruments(queue, log, () => {});
        cleanup.push(() => instruments.stop());
        await instruments.apply([
            { id: 'b'.repeat(24), name: 'Future', driver: 'poct1a', transport: { kind: 'tcp-server', host: '127.0.0.1', port: 0 }, active: true },
            { id: 'c'.repeat(24), name: 'Hema', driver: 'hl7', transport: { kind: 'tcp-server', host: '127.0.0.1', port: 40000 + Math.floor(Math.random() * 20000) }, active: true },
        ]);
        const states = instruments.states();
        expect(states.find((s) => s.id === 'b'.repeat(24))).toMatchObject({ state: 'unsupported' });
        expect(states.find((s) => s.id === 'c'.repeat(24))?.state).not.toBe('unsupported');
    });
});

// The mock binding of an open port, where a test plays the other end.
async function findOpenMock(path: string): Promise<{ emitData(b: Buffer): void; recording: Buffer }> {
    let found: { emitData(b: Buffer): void; recording: Buffer } | undefined;
    await vi.waitFor(() => {
        found = openBindings.find((b) => (b as { openOptions?: { path: string } }).openOptions?.path === path) as typeof found;
        expect(found).toBeTruthy();
    });
    return found!;
}

const openBindings: unknown[] = [];
const originalOpen = SerialPortMock.binding.open.bind(SerialPortMock.binding);
SerialPortMock.binding.open = async (options: Parameters<typeof originalOpen>[0]) => {
    const binding = await originalOpen(options);
    openBindings.push(binding);
    return binding;
};
