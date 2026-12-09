import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import AuditLog from './models/AuditLog.js';
import { logger } from './logger.js';

// The audit log is a hash chain: row n stores the hash of row n-1, and its own
// hash covers that and its contents. docs/audit-log.md explains the design.

export const GENESIS = '0'.repeat(64);
const MAX_ATTEMPTS = 100;

// The form a row is stored and hashed in: plain JSON values (ids and dates as
// strings), no undefined values and no empty objects.
export function normalise(value) {
    if (value === undefined) return undefined;
    return prune(JSON.parse(JSON.stringify(value)), false);
}

function prune(value, keepEmpty) {
    if (Array.isArray(value)) return value.map((v) => prune(v, true));
    if (value && typeof value === 'object') {
        const out = {};
        for (const [k, v] of Object.entries(value)) {
            const p = prune(v, false);
            if (p !== undefined) out[k] = p;
        }
        return keepEmpty || Object.keys(out).length ? out : undefined;
    }
    return value;
}

// JSON with keys sorted at every level.
export function canonical(value) {
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
    if (value && typeof value === 'object') {
        return `{${Object.keys(value)
            .sort()
            .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
            .join(',')}}`;
    }
    return JSON.stringify(value);
}

const sha256 = (...parts) => {
    const h = createHash('sha256');
    for (const p of parts) h.update(p);
    return h.digest('hex');
};

// The hashed fields of a row, stored or about to be.
export function rowFields(row) {
    return (
        normalise({
            seq: row.seq,
            at: new Date(row.at).toISOString(),
            actor: row.actor,
            action: row.action,
            entity: row.entity,
            entityId: row.entityId,
            ip: row.ip,
            details: row.details,
        }) ?? {}
    );
}

export function hashRow(prevHash, row) {
    return sha256(prevHash, canonical(rowFields(row)));
}

// SHA-256 of nothing: the earlier-rows hash when there were none.
export const NO_ROWS_HASH = createHash('sha256').digest('hex');

// Rows from before the chain, in _id order: how many, the last _id, and one
// hash over all of them. Recorded in the chain's first row, checked later.
export async function earlierRows(upToId) {
    const filter = { seq: { $exists: false } };
    if (upToId) filter._id = { $lte: upToId };
    const h = createHash('sha256');
    let count = 0;
    let lastId;
    for await (const row of AuditLog.find(filter).sort({ _id: 1 }).lean().cursor()) {
        h.update(canonical(normalise({ ...row, at: row.at ? new Date(row.at).toISOString() : undefined })));
        h.update('\n');
        count += 1;
        lastId = row._id;
    }
    return { count, hash: h.digest('hex'), lastId };
}

let indexReady;
let last = null; // { seq, hash } of the last row this process wrote
let queue = Promise.resolve();

function latest() {
    return AuditLog.findOne({ seq: { $exists: true } }, { seq: 1, hash: 1 }).sort({ seq: -1 }).lean();
}

// Builds row `seq` after `prevHash` and inserts it as is (no Mongoose casting
// or defaults), so what is stored is exactly what was hashed. Returns false
// when another writer took that number first.
async function insertRow(seq, prevHash, entry) {
    const fields = rowFields({ ...entry, seq });
    const doc = { ...fields, at: new Date(fields.at), prevHash, hash: sha256(prevHash, canonical(fields)) };
    try {
        await AuditLog.collection.insertOne(doc);
        last = { seq, hash: doc.hash };
        return true;
    } catch (err) {
        if (err?.code === 11000) {
            last = null;
            return false;
        }
        throw err;
    }
}

async function writeChained(entry) {
    indexReady ??= AuditLog.init().catch((err) => {
        indexReady = undefined;
        throw err;
    });
    await indexReady;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        const head = last ?? (await latest());
        if (!head) {
            const earlier = await earlierRows();
            await insertRow(1, GENESIS, {
                at: new Date(),
                actor: { email: 'system' },
                action: 'audit.chain_start',
                entity: 'auditLog',
                details: { earlierRows: earlier.count, earlierHash: earlier.hash, lastEarlierId: earlier.lastId },
            });
            continue; // whoever won, row 1 exists now
        }
        if (await insertRow(head.seq + 1, head.hash, entry)) return;
        await sleep(2 + Math.random() * 10 * Math.min(attempt, 5));
    }
    throw new Error(`no free audit sequence number after ${MAX_ATTEMPTS} attempts`);
}

// Write one audit row. An audit failure is logged loudly but does not undo
// the action that already happened. Writes from this process go one at a
// time; other processes are handled by the unique sequence number.
export function audit({ actor, action, entity, entityId, ip, details }) {
    const entry = {
        at: new Date(),
        actor: actor ? { id: actor.id, email: actor.email, role: actor.role } : undefined,
        action,
        entity,
        entityId: entityId != null ? String(entityId) : undefined,
        ip,
        details,
    };
    const run = queue.then(() => writeChained(entry));
    queue = run.catch(() => {});
    return run.catch((err) => {
        logger.error({ err: err.message, action }, 'audit write failed');
    });
}

// Same, taking the actor and IP from an Express request.
export function auditReq(req, entry) {
    return audit({ actor: req.user, ip: req.ip, ...entry });
}

// Forget what this process last wrote (tests that clear the collection).
export function resetAuditState() {
    last = null;
    indexReady = undefined;
}
