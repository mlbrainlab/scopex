import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Queue } from './queue.ts';

let dir: string;
let queue: Queue;
beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'scopex-queue-'));
    queue = new Queue(path.join(dir, 'queue.db'));
});
afterEach(() => {
    queue.close();
    rmSync(dir, { recursive: true, force: true });
});

describe('the bridge’s queue', () => {
    test('messages wait in order until delivered, and survive reopening', () => {
        const a = queue.add('i1', 'hl7', 'first', new Date('2026-12-11T08:00:00Z'));
        const b = queue.add('i1', 'hl7', 'second', new Date('2026-12-11T08:00:01Z'));
        expect(queue.stats()).toEqual({ pending: 2, oldestPendingAt: '2026-12-11T08:00:00.000Z' });
        queue.close();
        queue = new Queue(path.join(dir, 'queue.db'));
        expect(queue.pending(10, 1_000_000).map((r) => r.id)).toEqual([a, b]);
        queue.delivered(a, 'matched');
        queue.attempted([b], 'offline');
        expect(queue.pending(10, 1_000_000)).toMatchObject([{ id: b, attempts: 1 }]);
        expect(queue.stats().pending).toBe(1);
    });

    test('a batch stops at the byte limit, but always holds one message', () => {
        queue.add('i1', 'hl7', 'x'.repeat(600));
        queue.add('i1', 'hl7', 'y'.repeat(600));
        expect(queue.pending(10, 1000)).toHaveLength(1);
        expect(queue.pending(10, 100)).toHaveLength(1);
    });

    test('delivered messages lose their text after the retention days, and their record after 90', () => {
        const id = queue.add('i1', 'hl7', 'patient data');
        queue.delivered(id, 'matched');
        expect(queue.purge(7)).toEqual({ cleared: 0, removed: 0 });
        expect(queue.purge(7, Date.now() + 8 * 86_400_000)).toEqual({ cleared: 1, removed: 0 });
        expect(queue.purge(7, Date.now() + 91 * 86_400_000)).toEqual({ cleared: 0, removed: 1 });
        // Messages not yet delivered are never cleared.
        queue.add('i1', 'hl7', 'waiting');
        queue.purge(7, Date.now() + 365 * 86_400_000);
        expect(queue.pending(10, 1_000_000)[0]!.raw).toBe('waiting');
    });

    test('settings are kept', () => {
        expect(queue.get('config')).toBeNull();
        queue.set('config', '{"a":1}');
        queue.set('config', '{"a":2}');
        expect(queue.get('config')).toBe('{"a":2}');
    });
});

describe('pairing address', () => {
    test('HTTPS, or plain HTTP only on this machine unless allowed', async () => {
        const { addressProblem } = await import('./config.ts');
        expect(addressProblem('https://lab.example.org')).toBeNull();
        expect(addressProblem('http://127.0.0.1:4600')).toBeNull();
        expect(addressProblem('http://localhost:4600')).toBeNull();
        expect(addressProblem('http://labpc:4600')).toMatch(/https/);
        expect(addressProblem('http://app:4600', true)).toBeNull();
        expect(addressProblem('http://[::1]:4600')).toBeNull();
        expect(addressProblem('http://lab.example.org')).toMatch(/https/);
        expect(addressProblem('http://192.168.1.10:4600')).toMatch(/https/);
        expect(addressProblem('http://192.168.1.10:4600', true)).toBeNull();
        expect(addressProblem('ftp://lab.example.org')).toMatch(/https/);
        expect(addressProblem('lab')).toMatch(/Not a web address/);
    });
});
