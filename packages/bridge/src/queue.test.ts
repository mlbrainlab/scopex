import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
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

    test('EMR orders are queued with their channel; a queue from an older bridge gains the column', () => {
        queue.add('e1', 'hl7', 'order', new Date(), 'emr');
        queue.add('i1', 'hl7', 'result');
        expect(queue.pending(10, 1e6).map((r) => [r.channel, r.instrument])).toEqual([
            ['emr', 'e1'],
            ['instrument', 'i1'],
        ]);
        queue.close();
        const file = path.join(dir, 'old.db');
        const old = new DatabaseSync(file);
        old.exec(`CREATE TABLE inbound (id TEXT PRIMARY KEY, instrument TEXT NOT NULL, protocol TEXT NOT NULL, received_at TEXT NOT NULL, raw TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, outcome TEXT, delivered_at TEXT);
            INSERT INTO inbound (id, instrument, protocol, received_at, raw) VALUES ('old1', 'i1', 'hl7', '2026-12-01T00:00:00.000Z', 'kept');
            CREATE TABLE jobs (id TEXT PRIMARY KEY, ok INTEGER NOT NULL, error TEXT NOT NULL DEFAULT '', acked INTEGER NOT NULL DEFAULT 0, finished_at TEXT NOT NULL);
            INSERT INTO jobs (id, ok, finished_at) VALUES ('p1', 1, '2026-12-01T00:00:00.000Z');`);
        old.close();
        queue = new Queue(file);
        expect(queue.pending(10, 1e6)).toMatchObject([{ id: 'old1', channel: 'instrument', raw: 'kept' }]);
        // Print jobs from before results out are print jobs.
        expect(queue.jobResult('p1')).toMatchObject({ kind: 'print', ok: true, outcome: '' });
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

    test('print job outcomes wait until Scopex has heard, then go after a week', () => {
        const at = new Date('2026-12-01T08:00:00Z');
        queue.jobFinished('j1', true, '', at);
        queue.jobFinished('j2', false, 'ECONNREFUSED', at);
        expect(queue.unackedJobs().map((j) => j.id)).toEqual(['j1', 'j2']);
        queue.jobAcked('j1');
        expect(queue.jobResult('j1')).toEqual({ id: 'j1', kind: 'print', ok: true, error: '', outcome: '', code: '', acked: true });
        expect(queue.unackedJobs()).toEqual([{ id: 'j2', kind: 'print', ok: false, error: 'ECONNREFUSED', outcome: '', code: '', acked: false }]);
        // A retry that printed replaces the failure.
        queue.jobFinished('j2', true, '', at);
        expect(queue.jobResult('j2')).toMatchObject({ ok: true, error: '', acked: false });
        queue.jobAcked('j2');
        queue.purge(7, at.getTime() + 8 * 86_400_000);
        expect(queue.jobResult('j1')).toBeNull();
    });

    test('a delivery’s outcome keeps the EMR’s answer, to report again', () => {
        queue.jobFinished('d1:SX01', true, 'Unknown patient', new Date(), { kind: 'delivery', outcome: 'rejected', code: 'AE' });
        expect(queue.jobResult('d1:SX01')).toMatchObject({ kind: 'delivery', ok: true, outcome: 'rejected', code: 'AE', acked: false });
        // Sent again under a new control ID: a different message.
        expect(queue.jobResult('d1:SX02')).toBeNull();
    });
});
