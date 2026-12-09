// The audit log's hash chain (docs/audit-log.md). All data is synthetic.
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import mongoose from 'mongoose';
import { startTestApp } from './test-helpers.js';

let ctx, agents, AuditLog, audit, resetAuditState, verifyAuditLog, GENESIS;
const raw = () => AuditLog.collection; // bypasses the append-only guard, like someone with database access

beforeAll(async () => {
    ctx = await startTestApp();
    agents = ctx.agents;
    ({ default: AuditLog } = await import('./models/AuditLog.js'));
    ({ audit, resetAuditState, GENESIS } = await import('./audit.js'));
    ({ verifyAuditLog } = await import('./auditVerify.js'));
}, 120_000);

afterAll(() => ctx?.stop());

// Each test starts from an empty log.
beforeEach(async () => {
    await raw().deleteMany({});
    resetAuditState();
});

const write = (n, extra = {}) =>
    Promise.all(Array.from({ length: n }, (_, i) => audit({ actor: { id: `u${i}`, email: 'tech@lab.test', role: 'technician' }, action: 'test.write', entity: 'order', entityId: i, ...extra })));
const kinds = (r) => r.problems.map((p) => p.kind);

describe('writing', () => {
    test('parallel writes get numbers 1..n with no gaps, after a first row', async () => {
        await write(60);
        const rows = await AuditLog.find({}).sort({ seq: 1 }).lean();
        expect(rows.map((r) => r.seq)).toEqual(Array.from({ length: 61 }, (_, i) => i + 1));
        expect(rows[0]).toMatchObject({ action: 'audit.chain_start', prevHash: GENESIS, details: { earlierRows: 0 } });
        for (let i = 1; i < rows.length; i++) expect(rows[i].prevHash).toBe(rows[i - 1].hash);
        const r = await verifyAuditLog();
        expect(r).toMatchObject({ ok: true, rows: 61, problemCount: 0 });
        expect(r.latest.seq).toBe(61);
    });

    test('details survive the database round trip unchanged', async () => {
        await audit({
            actor: { id: 'x', email: 'a@lab.test', role: undefined },
            action: 'test.details',
            entityId: new mongoose.Types.ObjectId(),
            details: {
                id: new mongoose.Types.ObjectId(),
                when: new Date('2026-12-09T10:00:00.123Z'),
                empty: {},
                nested: { gone: undefined, blank: {}, list: [{}, { a: 1 }, null, 'x'] },
                n: 0.1 + 0.2,
                big: 2 ** 40,
                text: 'Ünïcode ✓',
            },
        });
        await audit({ action: 'test.bare' });
        expect((await verifyAuditLog()).ok).toBe(true);
    });

    test('another process writing in between is picked up, not overwritten', async () => {
        await write(3);
        // A second process appends row 5 properly; this one still believes row 4 is next.
        const { hashRow } = await import('./audit.js');
        const head = await AuditLog.findOne({}).sort({ seq: -1 }).lean();
        const other = { seq: head.seq + 1, at: new Date(), action: 'test.other', entity: 'order' };
        await raw().insertOne({ ...other, prevHash: head.hash, hash: hashRow(head.hash, other) });
        await write(2);
        const r = await verifyAuditLog();
        expect(r).toMatchObject({ ok: true, rows: 7 });
    });
});

describe('detecting changes', () => {
    test('an edited row', async () => {
        await write(5);
        await raw().updateOne({ seq: 3 }, { $set: { 'actor.email': 'someone-else@lab.test' } });
        const r = await verifyAuditLog();
        expect(r.ok).toBe(false);
        expect(r.problems).toEqual([{ kind: 'edited', seq: 3 }]);
    });

    test('an edited row whose hash was recomputed still breaks the next link', async () => {
        await write(5);
        const { hashRow } = await import('./audit.js');
        const row = await AuditLog.findOne({ seq: 3 }).lean();
        const changed = { ...row, action: 'test.forged' };
        await raw().updateOne({ seq: 3 }, { $set: { action: 'test.forged', hash: hashRow(row.prevHash, changed) } });
        expect((await verifyAuditLog()).problems).toEqual([{ kind: 'link', seq: 4 }]);
    });

    test('a removed row', async () => {
        await write(5);
        await raw().deleteOne({ seq: 4 });
        const r = await verifyAuditLog();
        expect(kinds(r)).toEqual(['missing', 'link']);
        expect(r.problems[0]).toMatchObject({ seq: 4, upTo: 4 });
    });

    test('a row added without the chain', async () => {
        await write(2);
        await raw().insertOne({ at: new Date(), action: 'test.forged', entity: 'order' });
        expect(kinds(await verifyAuditLog())).toEqual(['unchained']);
    });

    test('rewriting the newest row is caught against a recorded hash', async () => {
        await write(4);
        const recorded = (await verifyAuditLog()).latest;
        const { hashRow } = await import('./audit.js');
        const row = await AuditLog.findOne({ seq: recorded.seq }).lean();
        const changed = { ...row, entityId: '999' };
        await raw().updateOne({ seq: row.seq }, { $set: { entityId: '999', hash: hashRow(row.prevHash, changed) } });
        expect((await verifyAuditLog()).ok).toBe(true); // undetectable from the chain alone…
        const r = await verifyAuditLog({ expect: { seq: recorded.seq, hash: recorded.hash } });
        expect(r.problems).toEqual([{ kind: 'expected_changed', seq: recorded.seq }]); // …but not against a recorded hash
        await raw().deleteOne({ seq: recorded.seq });
        expect(kinds(await verifyAuditLog({ expect: recorded }))).toEqual(['expected_missing']);
    });
});

describe('rows from before the chain', () => {
    test('are counted and hashed into the first row, and changes to them are found', async () => {
        await raw().insertMany([
            { at: new Date('2026-01-01T08:00:00Z'), action: 'auth.sign_in', entity: 'session', actor: { email: 'old@lab.test' } },
            { at: new Date('2026-01-02T08:00:00Z'), action: 'submission.create', entity: 'submission', entityId: 'abc', details: { template: 'cbc' } },
        ]);
        await write(2);
        const start = await AuditLog.findOne({ seq: 1 }).lean();
        expect(start.details.earlierRows).toBe(2);
        let r = await verifyAuditLog();
        expect(r).toMatchObject({ ok: true, earlier: { rows: 2 }, unchained: 0 });

        await raw().updateOne({ action: 'submission.create' }, { $set: { entityId: 'def' } });
        r = await verifyAuditLog();
        expect(kinds(r)).toEqual(['earlier']);
    });
});

describe('the integrity check endpoint', () => {
    test('is for admins only, and is itself recorded', async () => {
        await write(2);
        expect((await agents.verifier.post('/api/v1/audit/verify')).status).toBe(403);
        expect((await agents.anonymous.post('/api/v1/audit/verify')).status).toBe(401);
        const res = await agents.admin.post('/api/v1/audit/verify');
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ ok: true, rows: 3, problemCount: 0 });
        const row = await AuditLog.findOne({ action: 'audit.verify' }).lean();
        expect(row.details).toMatchObject({ ok: true, rows: 3, problems: 0 });
        expect((await verifyAuditLog()).ok).toBe(true);
    });
});
