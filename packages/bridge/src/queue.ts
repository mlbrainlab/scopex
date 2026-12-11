import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type { CachedOrder } from '@scopex/shared/bridge/contract';

// The bridge's durable queue, one SQLite file. A message from an analyzer is
// answered only after it is written here, so it survives a crash, a restart
// or a day without internet; the uploader sends it to Scopex when it can.
// WAL with synchronous=FULL: a write that returned is on disk.

export type Channel = 'instrument' | 'emr';

export interface InboundRow {
    id: string;
    // instrument: from an analyzer; emr: orders from an EMR interface (the
    // endpoint's id is in instrument).
    channel: Channel;
    instrument: string;
    protocol: string;
    receivedAt: string;
    raw: string;
    attempts: number;
}

export interface JobResult {
    id: string;
    // print: a print job; delivery: results sent to an EMR.
    kind: 'print' | 'delivery';
    // Finished for good: printed, or (delivery) the EMR answered. Otherwise
    // the attempt failed, and Scopex may hand the job out again.
    ok: boolean;
    error: string;
    // delivery: accepted, rejected or failed, and the EMR's ACK code.
    outcome: string;
    code: string;
    acked: boolean;
}

export interface QueueStats {
    pending: number;
    oldestPendingAt: string | null;
}

interface JobRow {
    id: string;
    kind: string;
    ok: number;
    error: string;
    outcome: string;
    code: string;
    acked: number;
}
const jobOf = (r: JobRow): JobResult => ({ id: r.id, kind: r.kind === 'delivery' ? 'delivery' : 'print', ok: Boolean(r.ok), error: r.error, outcome: r.outcome, code: r.code, acked: Boolean(r.acked) });

export class Queue {
    private readonly db: DatabaseSync;

    constructor(file: string) {
        this.db = new DatabaseSync(file);
        this.db.exec(`
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = FULL;
            CREATE TABLE IF NOT EXISTS inbound (
                id TEXT PRIMARY KEY,
                instrument TEXT NOT NULL,
                protocol TEXT NOT NULL,
                received_at TEXT NOT NULL,
                raw TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'pending',
                attempts INTEGER NOT NULL DEFAULT 0,
                last_error TEXT,
                outcome TEXT,
                delivered_at TEXT
            );
            CREATE INDEX IF NOT EXISTS inbound_pending ON inbound (status, received_at);
            CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, data TEXT NOT NULL, fetched_at TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS jobs (
                id TEXT PRIMARY KEY,
                ok INTEGER NOT NULL,
                error TEXT NOT NULL DEFAULT '',
                acked INTEGER NOT NULL DEFAULT 0,
                finished_at TEXT NOT NULL
            );
        `);
        // Added with EMR interfaces: a queue from an older bridge gains it.
        const columns = this.db.prepare('PRAGMA table_info(inbound)').all() as { name: string }[];
        if (!columns.some((c) => c.name === 'channel')) this.db.exec("ALTER TABLE inbound ADD COLUMN channel TEXT NOT NULL DEFAULT 'instrument'");
        // Added with results for EMRs.
        const jobColumns = (this.db.prepare('PRAGMA table_info(jobs)').all() as { name: string }[]).map((c) => c.name);
        if (!jobColumns.includes('kind')) {
            this.db.exec(`ALTER TABLE jobs ADD COLUMN kind TEXT NOT NULL DEFAULT 'print';
                ALTER TABLE jobs ADD COLUMN outcome TEXT NOT NULL DEFAULT '';
                ALTER TABLE jobs ADD COLUMN code TEXT NOT NULL DEFAULT '';`);
        }
    }

    // Stores a message as received; returns its id. Throws if it couldn't be
    // written, and then the analyzer must not be told it arrived.
    add(instrument: string, protocol: string, raw: string, receivedAt = new Date(), channel: Channel = 'instrument'): string {
        const id = randomUUID();
        this.db
            .prepare('INSERT INTO inbound (id, channel, instrument, protocol, received_at, raw) VALUES (?, ?, ?, ?, ?, ?)')
            .run(id, channel, instrument, protocol, receivedAt.toISOString(), raw);
        return id;
    }

    // The oldest messages not yet delivered, up to `limit` and about `maxBytes` of text.
    pending(limit: number, maxBytes: number): InboundRow[] {
        const rows = this.db
            .prepare("SELECT id, channel, instrument, protocol, received_at AS receivedAt, raw, attempts FROM inbound WHERE status = 'pending' ORDER BY received_at, rowid LIMIT ?")
            .all(limit) as unknown as InboundRow[];
        const out: InboundRow[] = [];
        let bytes = 0;
        for (const row of rows) {
            bytes += Buffer.byteLength(row.raw);
            if (out.length && bytes > maxBytes) break;
            out.push(row);
        }
        return out;
    }

    delivered(id: string, outcome: string) {
        this.db.prepare("UPDATE inbound SET status = 'delivered', outcome = ?, delivered_at = ?, last_error = NULL WHERE id = ?").run(outcome, new Date().toISOString(), id);
    }

    // A delivery that didn't happen, or that Scopex hasn't finished with.
    attempted(ids: string[], error: string) {
        const stmt = this.db.prepare('UPDATE inbound SET attempts = attempts + 1, last_error = ? WHERE id = ?');
        for (const id of ids) stmt.run(error.slice(0, 300), id);
    }

    stats(): QueueStats {
        const row = this.db.prepare("SELECT COUNT(*) AS pending, MIN(received_at) AS oldest FROM inbound WHERE status = 'pending'").get() as { pending: number; oldest: string | null };
        return { pending: Number(row.pending), oldestPendingAt: row.oldest };
    }

    // Delivered messages keep their text for `days` (to look into a problem
    // with Scopex's copy), then only the record that they were delivered,
    // which goes after 90 days.
    purge(days: number, now = Date.now()) {
        const textBefore = new Date(now - days * 86_400_000).toISOString();
        const rowBefore = new Date(now - 90 * 86_400_000).toISOString();
        const cleared = this.db.prepare("UPDATE inbound SET raw = '' WHERE status = 'delivered' AND raw != '' AND delivered_at < ?").run(textBefore).changes;
        const removed = this.db.prepare("DELETE FROM inbound WHERE status = 'delivered' AND delivered_at < ?").run(rowBefore).changes;
        // Patient details for host queries: none older than a week, even
        // when Scopex hasn't been reachable to replace them.
        this.db.prepare('DELETE FROM orders WHERE fetched_at < ?').run(new Date(now - 7 * 86_400_000).toISOString());
        this.db.prepare('DELETE FROM jobs WHERE acked = 1 AND finished_at < ?').run(new Date(now - 7 * 86_400_000).toISOString());
        return { cleared: Number(cleared), removed: Number(removed) };
    }

    // ---------- Order cache, for host queries when Scopex can't be reached ----------

    // Replaces the whole cache: orders closed since the last fetch go.
    replaceOrders(orders: CachedOrder[], now = new Date()) {
        const at = now.toISOString();
        this.db.exec('BEGIN');
        try {
            this.db.exec('DELETE FROM orders');
            const insert = this.db.prepare('INSERT OR REPLACE INTO orders (id, data, fetched_at) VALUES (?, ?, ?)');
            for (const order of orders) {
                const data = JSON.stringify(order);
                for (const id of order.ids) if (orderKey(id)) insert.run(orderKey(id), data, at);
            }
            this.db.exec('COMMIT');
        } catch (err) {
            this.db.exec('ROLLBACK');
            throw err;
        }
    }

    findOrder(id: string): CachedOrder | null {
        const row = this.db.prepare('SELECT data FROM orders WHERE id = ?').get(orderKey(id)) as { data: string } | undefined;
        return row ? (JSON.parse(row.data) as CachedOrder) : null;
    }

    // ---------- Jobs: what happened to each, until Scopex has heard ----------
    // A job Scopex sends again after it was printed (the answer was lost) is
    // answered again rather than printed twice. Only the outcome is kept,
    // never the labels.

    jobResult(id: string): JobResult | null {
        const row = this.db.prepare('SELECT id, kind, ok, error, outcome, code, acked FROM jobs WHERE id = ?').get(id) as unknown as JobRow | undefined;
        return row ? jobOf(row) : null;
    }

    jobFinished(id: string, ok: boolean, error = '', now = new Date(), { kind = 'print', outcome = '', code = '' }: { kind?: JobResult['kind']; outcome?: string; code?: string } = {}) {
        this.db
            .prepare(
                `INSERT INTO jobs (id, kind, ok, error, outcome, code, acked, finished_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)
                 ON CONFLICT(id) DO UPDATE SET ok = excluded.ok, error = excluded.error, outcome = excluded.outcome, code = excluded.code, acked = 0, finished_at = excluded.finished_at`,
            )
            .run(id, kind, ok ? 1 : 0, error.slice(0, 300), outcome, code.slice(0, 2), now.toISOString());
    }

    jobAcked(id: string) {
        this.db.prepare('UPDATE jobs SET acked = 1 WHERE id = ?').run(id);
    }

    unackedJobs(): JobResult[] {
        return (this.db.prepare('SELECT id, kind, ok, error, outcome, code, acked FROM jobs WHERE acked = 0 ORDER BY finished_at').all() as unknown as JobRow[]).map(jobOf);
    }

    get(key: string): string | null {
        const row = this.db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined;
        return row?.value ?? null;
    }

    set(key: string, value: string) {
        this.db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
    }

    close() {
        if (this.db.isOpen) this.db.close();
    }
}

// Barcodes and accessions compare without case, spaces or dashes.
export const orderKey = (id: string) => id.trim().toUpperCase().replace(/[\s-]/g, '');
