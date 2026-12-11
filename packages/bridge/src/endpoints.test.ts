import { afterEach, describe, expect, test } from 'vitest';
import net from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Endpoints, allowed } from './endpoints.ts';
import { Queue } from './queue.ts';
import { createLog } from './log.ts';
import { ormMessage, sendTo } from './simulator.ts';

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
    while (cleanup.length) await cleanup.pop()!();
});

function tempQueue() {
    const dir = mkdtempSync(path.join(tmpdir(), 'scopex-emr-'));
    const queue = new Queue(path.join(dir, 'queue.db'));
    cleanup.push(() => {
        queue.close();
        rmSync(dir, { recursive: true, force: true });
    });
    return queue;
}

const freePort = () =>
    new Promise<number>((resolve) => {
        const s = net.createServer().listen(0, '127.0.0.1', () => {
            const { port } = s.address() as net.AddressInfo;
            s.close(() => resolve(port));
        });
    });

const ID = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const patient = { mrn: 'SIM-9', family: 'Test', given: 'Pat', dob: '19900101', sex: 'U' as const };

async function start(allowFrom: string[]) {
    const queue = tempQueue();
    let queued = 0;
    const endpoints = new Endpoints(queue, createLog('silent'), () => queued++);
    cleanup.push(() => endpoints.stop());
    const port = await freePort();
    await endpoints.apply([{ id: ID, name: 'EMR', active: true, ordersIn: { host: '127.0.0.1', port, allowFrom } }]);
    await new Promise((r) => setTimeout(r, 50));
    return { queue, endpoints, port, queued: () => queued };
}

describe('EMR interfaces on the bridge', () => {
    test('orders are queued as EMR messages, then acknowledged AA', async () => {
        const { queue, endpoints, port, queued } = await start([]);
        expect(endpoints.states()).toMatchObject([{ id: ID, state: 'listening' }]);
        const message = ormMessage({ patient, tests: [{ placer: 'P1', code: 'CBC' }] });
        expect(await sendTo('127.0.0.1', port, [message])).toEqual(['AA']);
        expect(queued()).toBe(1);
        expect(queue.pending(10, 1e6)).toMatchObject([{ channel: 'emr', instrument: ID, raw: message }]);
    });

    test('a connection from an address not allowed is closed, and nothing is queued', async () => {
        const { queue, port } = await start(['10.9.9.9']);
        expect(await sendTo('127.0.0.1', port, [ormMessage({ patient, tests: [{ placer: 'P2', code: 'CBC' }] })], 500).catch(() => ['closed'])).not.toEqual(['AA']);
        expect(queue.stats().pending).toBe(0);
    });

    test('an interface turned off stops listening; an older config is ignored', async () => {
        const { endpoints, port } = await start([]);
        await endpoints.apply([{ id: ID, name: 'EMR', active: false, ordersIn: { host: '127.0.0.1', port, allowFrom: [] } }, { junk: true }]);
        expect(endpoints.states()).toEqual([]);
        await expect(sendTo('127.0.0.1', port, ['x'], 300)).rejects.toThrow();
    });

    test('allowed addresses match IPv4 on dual-stack sockets', () => {
        expect(allowed('::ffff:10.1.2.3', ['10.1.2.3'])).toBe(true);
        expect(allowed('10.1.2.4', ['10.1.2.3'])).toBe(false);
        expect(allowed('10.1.2.4', [])).toBe(true);
    });
});
