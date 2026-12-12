import express, { Router, type Request } from 'express';
import { createHash } from 'node:crypto';
import type { Types } from 'mongoose';
import { z } from 'zod';
import { deliveryAck, jobAck, MAX_PUSH_BYTES, pairRequest, pollRequest, pushRequest, queryRequest, type BridgeConfig, type Transport } from '@scopex/shared/bridge/contract';
import { readPublicKey } from '@scopex/shared/bridge/sign';
import Bridge from '../models/Bridge.ts';
import Instrument from '../models/Instrument.ts';
import Endpoint from '../models/Endpoint.ts';
import { ingestOrders, type EmrIngestOutcome } from '../emr/ordersIn.ts';
import { audit } from '../audit.js';
import { handle, Problem } from '../problem.ts';
import { bridgeActor, hashCode, pairingFailed, pairingLimit, requireBridge } from '../bridge/auth.ts';
import { ingest } from '../bridge/ingest.ts';
import { openOrders, orderCodes, ordersStamp, queryOrders } from '../bridge/orders.ts';
import { ackJob, leaseJobs } from '../bridge/jobs.ts';
import { ackDelivery, leaseDeliveries } from '../emr/deliveries.ts';
import mongoose from 'mongoose';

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
    const list = instruments.map((i) => {
        const t = i.transport;
        const transport: Transport =
            t?.kind === 'serial'
                ? {
                      kind: 'serial',
                      path: t.path ?? '',
                      baudRate: (t.baudRate ?? 9600) as Extract<Transport, { kind: 'serial' }>['baudRate'],
                      dataBits: t.dataBits === 7 ? 7 : 8,
                      parity: (t.parity ?? 'none') as 'none' | 'even' | 'odd',
                      stopBits: t.stopBits === 2 ? 2 : 1,
                  }
                : t?.kind === 'tcp-client'
                  ? { kind: 'tcp-client', host: t.host ?? '', port: Number(t.port) }
                  : { kind: 'tcp-server', host: t?.host ?? '', port: Number(t?.port) };
        const hostQuery = Boolean(i.hostQuery);
        return {
            id: String(i._id),
            name: i.name,
            driver: i.driver as 'hl7' | 'astm',
            transport,
            active: Boolean(i.active),
            // Sent only for the instruments that use them (older bridges
            // ignore what they don't know).
            ...(hostQuery ? { hostQuery, orderCodes: orderCodes(i) } : {}),
        };
    });
    const endpoints = (await Endpoint.find({ bridge: bridge._id, 'ordersIn.enabled': true }).sort({ name: 1 }).lean()).map((e) => ({
        id: String(e._id),
        name: e.name,
        active: Boolean(e.active),
        ordersIn: e.ordersIn?.port ? { host: e.ordersIn.host ?? '', port: Number(e.ordersIn.port), allowFrom: e.ordersIn.allowFrom ?? [] } : null,
    }));
    const body = { bridge: { id: String(bridge._id), name: bridge.name }, instruments: list, endpoints };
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
                        ...(body.sshKey ? { sshKey: body.sshKey } : {}),
                        status: {
                            features: body.features,
                            pending: body.queue.pending,
                            oldestPendingAt: body.queue.oldestPendingAt ? new Date(body.queue.oldestPendingAt) : undefined,
                            instruments: body.instruments.map((i) => ({ ...i, since: new Date(i.since) })),
                        },
                    },
                },
            );
            const config = await bridgeConfig(bridge);
            const stamp = await ordersStamp(bridge._id);
            // Print jobs only for a bridge that can print: an older one would
            // hold them until they failed.
            const jobs = body.features.includes('print') ? await leaseJobs(bridge) : [];
            // Results for EMRs, likewise, only for a bridge that sends them.
            const deliveries = body.features.includes('emr-results') ? await leaseDeliveries(bridge, body.features) : [];
            res.json({ configVersion: config.version, serverTime: new Date().toISOString(), ...(stamp ? { ordersStamp: stamp } : {}), jobs, deliveries });
        }),
    );

    router.get(
        '/config',
        handle(async (req, res) => {
            res.json(await bridgeConfig(req.bridge!));
        }),
    );

    // Host query: the open orders this bridge's analyzers may ask about, for
    // its cache. Patient details: audited, with the count only.
    router.get(
        '/orders',
        handle(async (req, res) => {
            const bridge = req.bridge!;
            // The stamp first: an order changed meanwhile changes the next
            // stamp, so the bridge fetches again.
            const stamp = await ordersStamp(bridge._id);
            const orders = await openOrders(bridge._id);
            await audit({ actor: bridgeActor(bridge), ip: req.ip, action: 'bridge.orders_fetched', entity: 'bridge', entityId: bridge._id, details: { orders: orders.length } });
            res.json({ stamp: stamp ?? '', orders });
        }),
    );

    // Host query, live: an analyzer asks about the tubes in front of it.
    router.post(
        '/query',
        handle(async (req, res) => {
            const bridge = req.bridge!;
            const body = parse(queryRequest, req);
            const orders = await queryOrders(bridge._id, body.instrument, body.ids);
            await audit({
                actor: bridgeActor(bridge),
                ip: req.ip,
                action: 'instrument.host_query',
                entity: 'instrument',
                entityId: body.instrument,
                details: { asked: body.ids.length, found: orders.length },
            });
            res.json({ orders });
        }),
    );

    // Messages the bridge took from analyzers, oldest first. One audit row per request.
    router.post(
        '/messages',
        handle(async (req, res) => {
            const bridge = req.bridge!;
            const body = parse(pushRequest, req);
            const outcomes: EmrIngestOutcome[] = [];
            const emr: EmrIngestOutcome[] = [];
            const fromInstruments: EmrIngestOutcome[] = [];
            for (const pushed of body.messages) {
                const o = pushed.channel === 'emr' ? await ingestOrders(bridge, pushed) : await ingest(bridge, pushed);
                (pushed.channel === 'emr' ? emr : fromInstruments).push(o);
                outcomes.push(o);
            }
            if (emr.length) {
                const t = emr.reduce((s, o) => ({ created: s.created + (o.orders?.created ?? 0), cancelled: s.cancelled + (o.orders?.cancelled ?? 0), problems: s.problems + (o.orders?.problems ?? 0) }), {
                    created: 0,
                    cancelled: 0,
                    problems: 0,
                });
                await audit({ actor: bridgeActor(bridge), ip: req.ip, action: 'emr.orders_received', entity: 'bridge', entityId: bridge._id, details: { messages: emr.length, ...t } });
            }
            const tally: Record<string, number> = {};
            for (const o of fromInstruments) tally[o.status] = (tally[o.status] ?? 0) + 1;
            const results = fromInstruments.reduce(
                (sum, o) => ({
                    results: sum.results + (o.counts?.results ?? 0),
                    matched: sum.matched + (o.counts?.matched ?? 0),
                    unmatched: sum.unmatched + (o.counts?.unmatched ?? 0),
                    qc: sum.qc + (o.counts?.qc ?? 0),
                }),
                { results: 0, matched: 0, unmatched: 0, qc: 0 },
            );
            if (fromInstruments.length) await audit({
                actor: bridgeActor(bridge),
                ip: req.ip,
                action: 'instrument.results_received',
                entity: 'bridge',
                entityId: bridge._id,
                details: { messages: fromInstruments.length, ...tally, ...results },
            });
            await Bridge.updateOne({ _id: bridge._id }, { $set: { lastSeenAt: new Date() } });
            res.json({ outcomes: outcomes.map(({ counts: _counts, orders: _orders, ...o }) => o) });
        }),
    );

    // The bridge's answer for a job it was given.
    router.post(
        '/jobs/:id/ack',
        handle(async (req, res) => {
            const bridge = req.bridge!;
            const body = parse(jobAck, req);
            const id = String(req.params.id);
            const status = mongoose.isValidObjectId(id) ? await ackJob(bridge, id, body) : null;
            if (!status) throw new Problem(404, 'not_found', 'No such job for this bridge');
            res.json({ status });
        }),
    );

    // The bridge's answer for results it was given to send.
    router.post(
        '/deliveries/:id/ack',
        handle(async (req, res) => {
            const bridge = req.bridge!;
            const body = parse(deliveryAck, req);
            const id = String(req.params.id);
            const status = mongoose.isValidObjectId(id) ? await ackDelivery(bridge, id, body) : null;
            if (!status) throw new Problem(404, 'not_found', 'No such delivery for this bridge');
            res.json({ status });
        }),
    );

    return router;
}
