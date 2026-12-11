import { afterEach, describe, expect, test } from 'vitest';
import net from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { hl7Session } from './hl7.ts';
import { Queue } from '../queue.ts';
import { createLog } from '../log.ts';
import { oruMessage, sendTo, bloodCount } from '../simulator.ts';

const cleanup: (() => void)[] = [];
afterEach(() => {
    while (cleanup.length) cleanup.pop()!();
});

async function serve(queue: Queue) {
    let queued = 0;
    const server = net.createServer((socket) => hl7Session(socket, { instrumentId: 'i1', queue, log: createLog('silent'), onQueued: () => queued++ }));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanup.push(() => server.close());
    return { port: (server.address() as net.AddressInfo).port, queued: () => queued };
}

function tempQueue() {
    const dir = mkdtempSync(path.join(tmpdir(), 'scopex-hl7-'));
    const queue = new Queue(path.join(dir, 'queue.db'));
    cleanup.push(() => {
        queue.close();
        rmSync(dir, { recursive: true, force: true });
    });
    return queue;
}

describe('HL7 over MLLP', () => {
    test('each message is queued, then acknowledged AA', async () => {
        const queue = tempQueue();
        const { port, queued } = await serve(queue);
        const messages = [oruMessage({ sampleId: '261211000101', results: bloodCount() }), oruMessage({ sampleId: '261211000201', results: bloodCount() })];
        expect(await sendTo('127.0.0.1', port, messages)).toEqual(['AA', 'AA']);
        expect(queued()).toBe(2);
        expect(queue.pending(10, 1e6).map((r) => r.raw)).toEqual(messages);
    });

    test('a message that can’t be stored is answered AR, never AA', async () => {
        const queue = tempQueue();
        queue.add = () => {
            throw new Error('disk full');
        };
        const { port, queued } = await serve(queue);
        expect(await sendTo('127.0.0.1', port, [oruMessage({ sampleId: '1', results: bloodCount() })])).toEqual(['AR']);
        expect(queued()).toBe(0);
    });

    test('a message too broken to read is queued (for Scopex to record) but not answered', async () => {
        const queue = tempQueue();
        const { port } = await serve(queue);
        expect(await sendTo('127.0.0.1', port, ['garbage'], 300)).toEqual(['timeout']);
        expect(queue.stats().pending).toBe(1);
    });
});
