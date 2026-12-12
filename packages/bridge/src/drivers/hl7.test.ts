import { afterEach, describe, expect, test } from 'vitest';
import net from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { hl7Session } from './hl7.ts';
import { Queue } from '../queue.ts';
import { createLog } from '../log.ts';
import { oruMessage, sendTo, bloodCount, hl7Query, qbpMessage, workOrderOf } from '../simulator.ts';
import type { Hl7Session } from './hl7.ts';
import { parseMessage, value } from '@scopex/shared/hl7/message';
import { queriedIds, queryResponse, workOrder } from '../hl7/hostQuery.ts';

const cleanup: (() => void)[] = [];
afterEach(() => {
    while (cleanup.length) cleanup.pop()!();
});

async function serve(queue: Queue, hostQuery?: Hl7Session['hostQuery']) {
    let queued = 0;
    const server = net.createServer((socket) => hl7Session(socket, { instrumentId: 'i1', queue, log: createLog('silent'), onQueued: () => queued++, ...(hostQuery ? { hostQuery } : {}) }));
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

// Synthetic data only.
const order = {
    ids: ['261211000101', '261211-0001'],
    accession: '261211-0001',
    panels: ['CBC'],
    priority: 'urgent' as const,
    patient: { mrn: 'T^1', familyName: 'Wire|Person', givenName: 'Eve', dob: '1975-03-03', sex: 'F' },
};

describe('HL7 host query (QBP^Q11)', () => {
    test('the answer names the query; the work carries the analyzer’s codes, escaped', () => {
        const q = parseMessage(qbpMessage('261211000101', { id: 'Q1' }));
        expect(queriedIds(q)).toEqual(['261211000101']);
        expect(queriedIds(parseMessage(oruMessage({ sampleId: '1', results: bloodCount() })))).toBeNull();

        const rsp = parseMessage(queryResponse(q, true, 'A1'));
        const seg = (m: ReturnType<typeof parseMessage>, n: string) => m.segments.find((s) => s.name === n);
        expect(value(seg(rsp, 'MSH'), 9, rsp.encoding, { component: 2 })).toBe('K11');
        expect([value(seg(rsp, 'MSA'), 1, rsp.encoding), value(seg(rsp, 'MSA'), 2, rsp.encoding)]).toEqual(['AA', 'Q1']);
        expect([value(seg(rsp, 'QAK'), 1, rsp.encoding), value(seg(rsp, 'QAK'), 2, rsp.encoding)]).toEqual(['Q1', 'OK']);
        expect(value(seg(rsp, 'QPD'), 3, rsp.encoding)).toBe('261211000101');

        const oml = workOrder(q, { id: '261211000101', order }, () => ['HEMA', 'DIFF'], 'W1')!;
        const work = parseMessage(oml);
        expect(work.segments.map((s) => s.name)).toEqual(['MSH', 'PID', 'SPM', 'ORC', 'TQ1', 'OBR', 'ORC', 'TQ1', 'OBR']);
        expect(value(seg(work, 'PID'), 5, work.encoding)).toBe('Wire|Person');
        expect(workOrderOf(oml)).toEqual({ sampleId: '261211000101', tests: ['HEMA', 'DIFF'], priority: 'S' });
        expect(workOrder(q, { id: 'x', order: null }, () => [], 'W2')).toBeNull();
    });

    test('with host query on, a query is answered and not queued; ORL answers are not queued either', async () => {
        const queue = tempQueue();
        const { port, queued } = await serve(queue, async (ids) => ({ answers: ids.map((id) => ({ id, order: id === '261211000101' ? order : null })), codesFor: () => ['HEMA'] }));
        expect(await hl7Query('127.0.0.1', port, '261211000101', { quietMs: 300 })).toMatchObject({ status: 'OK', orders: [expect.stringContaining('OML^O33')] });
        expect(await hl7Query('127.0.0.1', port, '999', { quietMs: 300 })).toEqual({ status: 'NF', orders: [] });
        expect(queued()).toBe(0);
        expect(queue.stats().pending).toBe(0);
    });

    test('with host query off, a query is recorded for Scopex like any message', async () => {
        const queue = tempQueue();
        const { port } = await serve(queue);
        expect(await sendTo('127.0.0.1', port, [qbpMessage('261211000101')])).toEqual(['AA']);
        expect(queue.stats().pending).toBe(1);
    });
});
