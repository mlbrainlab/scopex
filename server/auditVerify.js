import mongoose from 'mongoose';
import AuditLog from './models/AuditLog.js';
import { GENESIS, NO_ROWS_HASH, earlierRows, hashRow } from './audit.js';

const MAX_LISTED = 50;

// Walks the audit chain in order and reports every break: edited rows, broken
// links, missing or repeated numbers, changed earlier rows, and rows written
// without a chain after it started. `expect` ({seq, hash}) checks a row
// recorded outside the database is still there unchanged.
export async function verifyAuditLog({ expect } = {}) {
    const problems = [];
    let problemCount = 0;
    const report = (p) => {
        problemCount += 1;
        if (problems.length < MAX_LISTED) problems.push(p);
    };

    let prevHash = GENESIS;
    let nextSeq = 1;
    let rows = 0;
    let latest = null;
    let start = null;
    let expectFound = false;

    for await (const row of AuditLog.find({ seq: { $exists: true } }).sort({ seq: 1, _id: 1 }).lean().cursor()) {
        rows += 1;
        if (row.seq > nextSeq) report({ kind: 'missing', seq: nextSeq, upTo: row.seq - 1 });
        if (row.seq < nextSeq) report({ kind: 'repeated', seq: row.seq });
        if (row.prevHash !== prevHash) report({ kind: 'link', seq: row.seq });
        if (hashRow(row.prevHash, row) !== row.hash) report({ kind: 'edited', seq: row.seq });
        if (row.seq === 1) {
            start = row;
            if (row.action !== 'audit.chain_start') report({ kind: 'start', seq: 1 });
        }
        if (expect && row.seq === expect.seq) {
            expectFound = true;
            if (row.hash !== expect.hash) report({ kind: 'expected_changed', seq: row.seq });
        }
        prevHash = row.hash;
        nextSeq = Math.max(nextSeq, row.seq + 1);
        latest = { seq: row.seq, hash: row.hash, at: row.at };
    }
    if (expect && !expectFound) report({ kind: 'expected_missing', seq: expect.seq });

    // Rows without a chain: before it started (covered by row 1) or after.
    let earlier = { rows: 0 };
    let unchained = 0;
    if (start) {
        const lastId = start.details?.lastEarlierId;
        const upTo = lastId && mongoose.isValidObjectId(lastId) ? new mongoose.Types.ObjectId(lastId) : null;
        // With no earlier rows recorded, any row without a chain counts as "after".
        const now = upTo ? await earlierRows(upTo) : { count: 0, hash: NO_ROWS_HASH };
        earlier = { rows: now.count };
        if (now.count !== start.details?.earlierRows || now.hash !== start.details?.earlierHash) {
            report({ kind: 'earlier', expected: start.details?.earlierRows, found: now.count });
        }
        const after = { seq: { $exists: false }, ...(upTo ? { _id: { $gt: upTo } } : {}) };
        unchained = await AuditLog.countDocuments(after);
        if (unchained) {
            const ids = await AuditLog.find(after, { _id: 1 }).sort({ _id: 1 }).limit(MAX_LISTED).lean();
            for (const { _id } of ids) report({ kind: 'unchained', id: String(_id) });
            problemCount += unchained - ids.length;
        }
    } else if (rows) {
        report({ kind: 'start', seq: 1 });
    }

    return { ok: problemCount === 0, rows, latest, earlier, unchained, problemCount, problems };
}
