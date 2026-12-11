import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';

// The bridge's durable queue, one SQLite file. A message from an analyzer is
// answered only after it is written here, so it survives a crash, a restart
// or a day without internet; the uploader sends it to Scopex when it can.
// WAL with synchronous=FULL: a write that returned is on disk.

export interface InboundRow {
    id: string;
    instrument: string;
    protocol: string;
    receivedAt: string;
    raw: string;
    attempts: number;
}

export interface QueueStats {
    pending: number;
    oldestPendingAt: string | null;
}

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
        `);
    }

    // Stores a message as received; returns its id. Throws if it couldn't be
    // written, and then the analyzer must not be told it arrived.
    add(instrument: string, protocol: string, raw: string, receivedAt = new Date()): string {
        const id = randomUUID();
        this.db.prepare('INSERT INTO inbound (id, instrument, protocol, received_at, raw) VALUES (?, ?, ?, ?, ?)').run(id, instrument, protocol, receivedAt.toISOString(), raw);
        return id;
    }

    // The oldest messages not yet delivered, up to `limit` and about `maxBytes` of text.
    pending(limit: number, maxBytes: number): InboundRow[] {
        const rows = this.db
            .prepare("SELECT id, instrument, protocol, received_at AS receivedAt, raw, attempts FROM inbound WHERE status = 'pending' ORDER BY received_at, rowid LIMIT ?")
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
        return { cleared: Number(cleared), removed: Number(removed) };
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
