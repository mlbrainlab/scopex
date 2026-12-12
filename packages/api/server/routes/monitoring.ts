import { createHash, timingSafeEqual } from 'node:crypto';
import express, { type Request, type Response } from 'express';
import mongoose, { type Model } from 'mongoose';
import { CONNECTION_STATES } from '@scopex/shared/bridge/contract';
import { config } from '../config.js';
import { connectDb } from '../db.js';
import Bridge from '../models/Bridge.ts';
import Delivery, { DELIVERY_STATUSES } from '../models/Delivery.ts';
import Instrument from '../models/Instrument.ts';
import Message from '../models/Message.ts';
import OutboxJob, { JOB_STATUSES } from '../models/OutboxJob.ts';
import Report, { REPORT_STATUSES } from '../models/Report.js';
import UnmatchedResult from '../models/UnmatchedResult.ts';
import { VERSION } from '../version.ts';

// Monitoring. /api/v1/health/ready says whether this instance can reach the
// database (for a load balancer or an uptime check: ok or not, nothing
// else). /api/v1/metrics gives counts for Prometheus or any scraper, only
// with the MONITORING_TOKEN; without one set it doesn't exist. Neither
// ever holds patient data: counts, ages, and the names admins gave bridges
// and instruments.

const READY_TIMEOUT_MS = 3000;

async function databaseUp() {
    const ping = (async () => {
        await connectDb();
        await mongoose.connection.db!.admin().ping();
        return true;
    })();
    const timeout = new Promise<boolean>((resolve) => setTimeout(() => resolve(false), READY_TIMEOUT_MS).unref());
    try {
        return await Promise.race([ping, timeout]);
    } catch {
        return false;
    }
}

// The token, compared in constant time (hashes are of equal length).
function allowed(req: Request) {
    const token = config.monitoringToken;
    const header = req.get('authorization') ?? '';
    if (!token || !header.startsWith('Bearer ')) return false;
    const digest = (s: string) => createHash('sha256').update(s).digest();
    return timingSafeEqual(digest(header.slice(7)), digest(token));
}

// Prometheus text format, version 0.0.4.
const escape = (v: string) => v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
class Metrics {
    lines: string[] = [];
    metric(name: string, help: string, samples: [Record<string, string>, number][]) {
        this.lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} gauge`);
        for (const [labels, value] of samples) {
            const text = Object.entries(labels)
                .map(([k, v]) => `${k}="${escape(v)}"`)
                .join(',');
            this.lines.push(`${name}${text ? `{${text}}` : ''} ${Number.isFinite(value) ? value : 0}`);
        }
    }
    toString() {
        return `${this.lines.join('\n')}\n`;
    }
}

async function countBy(model: Model<any>, values: readonly string[], match: Record<string, unknown> = {}) {
    const rows = await model.aggregate<{ _id: string; n: number }>([{ $match: match }, { $group: { _id: '$status', n: { $sum: 1 } } }]);
    const found = new Map(rows.map((r) => [r._id, r.n]));
    return values.map((v) => [{ status: v }, found.get(v) ?? 0] as [Record<string, string>, number]);
}

async function collect(now = new Date()) {
    const m = new Metrics();
    const age = (d?: Date | null) => (d ? Math.max(0, Math.round((now.getTime() - new Date(d).getTime()) / 1000)) : -1);
    m.metric('scopex_info', 'Scopex version.', [[{ version: VERSION }, 1]]);

    const bridges = await Bridge.find({ revokedAt: { $exists: false }, pairedAt: { $exists: true } }, { name: 1, lastSeenAt: 1, version: 1, status: 1 }).lean();
    const instruments = new Map((await Instrument.find({}, { name: 1 }).lean()).map((i) => [String(i._id), i.name as string]));
    const label = (b: (typeof bridges)[number]) => ({ bridge: String(b._id), name: b.name ?? '' });
    m.metric('scopex_bridge_last_seen_age_seconds', 'Seconds since each paired bridge last polled; -1 if never.', bridges.map((b) => [label(b), age(b.lastSeenAt)]));
    m.metric('scopex_bridge_queue_pending', 'Messages waiting on each bridge to be sent to Scopex, at its last poll.', bridges.map((b) => [label(b), b.status?.pending ?? 0]));
    m.metric('scopex_bridge_queue_oldest_age_seconds', 'Age of the oldest message waiting on each bridge; -1 if none.', bridges.map((b) => [label(b), age(b.status?.oldestPendingAt)]));
    m.metric(
        'scopex_instrument_connection',
        'Each instrument’s connection at its bridge’s last poll: 1 for the state it is in.',
        bridges.flatMap((b) =>
            (b.status?.instruments ?? []).flatMap((i) =>
                CONNECTION_STATES.map((state) => [{ ...label(b), instrument: i.id ?? '', instrument_name: instruments.get(i.id ?? '') ?? '', state }, i.state === state ? 1 : 0] as [Record<string, string>, number]),
            ),
        ),
    );

    m.metric('scopex_deliveries', 'Results for other systems, by status.', await countBy(Delivery, DELIVERY_STATUSES));
    m.metric('scopex_outbox_jobs', 'Jobs for bridges, such as printing, by status.', await countBy(OutboxJob, JOB_STATUSES));
    m.metric('scopex_reports', 'Test reports, by status.', await countBy(Report, REPORT_STATUSES));
    m.metric('scopex_unmatched_results_open', 'Analyzer results waiting for someone to match them.', [[{}, await UnmatchedResult.countDocuments({ status: 'open' })]]);
    const day = new Date(now.getTime() - 24 * 3600 * 1000);
    m.metric('scopex_messages_last_24h', 'Messages from analyzers, EMRs and files in the last 24 hours, by status.', await countBy(Message, ['matched', 'partial', 'unmatched', 'qc', 'duplicate', 'error', 'rejected', 'failed'], { createdAt: { $gte: day } }));
    return m.toString();
}

export default function monitoringRouter() {
    const router = express.Router();

    router.get('/health/ready', async (_req: Request, res: Response) => {
        const up = await databaseUp();
        res.set('Cache-Control', 'no-store')
            .status(up ? 200 : 503)
            .json({ ok: up });
    });

    router.get('/metrics', async (req: Request, res: Response, next) => {
        if (!config.monitoringToken) return res.status(404).json({ error: 'Not found' });
        if (!allowed(req)) return res.status(401).set('WWW-Authenticate', 'Bearer').json({ error: 'Not signed in' });
        try {
            await connectDb();
            res.set('Cache-Control', 'no-store').type('text/plain; version=0.0.4').send(await collect());
        } catch (err) {
            next(err);
        }
    });

    return router;
}
