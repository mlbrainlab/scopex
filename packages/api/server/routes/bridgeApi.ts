import express, { Router, type Request } from 'express';
import { createHash } from 'node:crypto';
import type { Types } from 'mongoose';
import { z } from 'zod';
import { MAX_PUSH_BYTES, pairRequest, pollRequest, pushRequest, type BridgeConfig } from '@scopex/shared/bridge/contract';
import { readPublicKey } from '@scopex/shared/bridge/sign';
import Bridge from '../models/Bridge.ts';
import Instrument from '../models/Instrument.ts';
import { audit } from '../audit.js';
import { handle, Problem } from '../problem.ts';
import { bridgeActor, hashCode, pairingFailed, pairingLimit, requireBridge } from '../bridge/auth.ts';
import { ingest } from '../bridge/ingest.ts';

// The API the lab bridge calls: /api/v1/bridge/*. Mounted before the app's
// JSON parser, because every request but pairing is signed over its exact
// bytes (see bridge/auth.ts).

const parse = <T extends z.ZodType>(schema: T, req: Request): z.infer<T> => {
    const result = schema.safeParse(req.body);
    if (!result.success) throw new Problem(400, 'invalid', 'Invalid request', { issues: result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
    return result.data;
};

// What the bridge needs to run its instruments.
export async function bridgeConfig(bridge: { _id: Types.ObjectId; name: string }): Promise<BridgeConfig> {
    const instruments = await Instrument.find({ bridge: bridge._id }).sort({ name: 1 }).lean();
    const list = instruments.map((i) => ({
        id: String(i._id),
        name: i.name,
        driver: i.driver as 'hl7',
        transport:
            i.transport?.kind === 'tcp-client'
                ? { kind: 'tcp-client' as const, host: i.transport.host ?? '', port: Number(i.transport.port) }
                : { kind: 'tcp-server' as const, host: i.transport?.host ?? '', port: Number(i.transport?.port) },
        active: Boolean(i.active),
    }));
    const body = { bridge: { id: String(bridge._id), name: bridge.name }, instruments: list };
    return { version: createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 16), ...body };
}

export function bridgeApiRouter() {
    const router = Router();
    router.use(express.raw({ type: () => true, limit: MAX_PUSH_BYTES }));

    // Pairing: the code an admin created, once, within its time.
    router.post(
        '/pair',
        pairingLimit,
        handle(async (req, res) => {
            try {
                req.body = JSON.parse(Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '');
            } catch {
                throw new Problem(400, 'bad_json', 'The body isn’t JSON');
            }
            const body = parse(pairRequest, req);
            try {
                readPublicKey(body.publicKey);
            } catch {
                throw new Problem(400, 'bad_key', 'The public key isn’t an Ed25519 key');
            }
            const bridge = await Bridge.findOneAndUpdate(
                { 'pairing.codeHash': hashCode(body.code), 'pairing.expiresAt': { $gt: new Date() }, revokedAt: { $exists: false } },
                {
                    $set: { publicKey: body.publicKey, pairedAt: new Date(), version: body.version, hostname: body.hostname },
                    $unset: { pairing: 1 },
                },
                { returnDocument: 'after' },
            ).lean();
            if (!bridge) pairingFailed(req);
            if (!bridge) throw new Problem(400, 'bad_code', 'This pairing code isn’t valid or has expired. Ask an admin for a new one.');
            await audit({ actor: bridgeActor(bridge), ip: req.ip, action: 'bridge.paired', entity: 'bridge', entityId: bridge._id, details: { version: body.version } });
            res.json({ bridgeId: String(bridge._id), name: bridge.name });
        }),
    );

    router.use(requireBridge);

    // The heartbeat: the bridge's queue and its instruments' connections.
    router.post(
        '/poll',
        handle(async (req, res) => {
            const bridge = req.bridge!;
            const body = parse(pollRequest, req);
            await Bridge.updateOne(
                { _id: bridge._id },
                {
                    $set: {
                        lastSeenAt: new Date(),
                        version: body.version,
                        status: {
                            pending: body.queue.pending,
                            oldestPendingAt: body.queue.oldestPendingAt ? new Date(body.queue.oldestPendingAt) : undefined,
                            instruments: body.instruments.map((i) => ({ ...i, since: new Date(i.since) })),
                        },
                    },
                },
            );
            const config = await bridgeConfig(bridge);
            res.json({ configVersion: config.version, serverTime: new Date().toISOString() });
        }),
    );

    router.get(
        '/config',
        handle(async (req, res) => {
            res.json(await bridgeConfig(req.bridge!));
        }),
    );

    // Messages the bridge took from analyzers, oldest first. One audit row per request.
    router.post(
        '/messages',
        handle(async (req, res) => {
            const bridge = req.bridge!;
            const body = parse(pushRequest, req);
            const outcomes = [];
            for (const pushed of body.messages) outcomes.push(await ingest(bridge, pushed));
            const tally: Record<string, number> = {};
            for (const o of outcomes) tally[o.status] = (tally[o.status] ?? 0) + 1;
            const results = outcomes.reduce(
                (sum, o) => ({
                    results: sum.results + (o.counts?.results ?? 0),
                    matched: sum.matched + (o.counts?.matched ?? 0),
                    unmatched: sum.unmatched + (o.counts?.unmatched ?? 0),
                    qc: sum.qc + (o.counts?.qc ?? 0),
                }),
                { results: 0, matched: 0, unmatched: 0, qc: 0 },
            );
            await audit({
                actor: bridgeActor(bridge),
                ip: req.ip,
                action: 'instrument.results_received',
                entity: 'bridge',
                entityId: bridge._id,
                details: { messages: outcomes.length, ...tally, ...results },
            });
            await Bridge.updateOne({ _id: bridge._id }, { $set: { lastSeenAt: new Date() } });
            res.json({ outcomes: outcomes.map(({ counts: _counts, ...o }) => o) });
        }),
    );

    return router;
}
