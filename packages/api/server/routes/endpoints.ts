import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { EXPORT_FOLDER, HOST_KEY, SFTP_FOLDER, SFTP_USER } from '@scopex/shared/bridge/contract';
import Endpoint from '../models/Endpoint.ts';
import Instrument from '../models/Instrument.ts';
import Bridge from '../models/Bridge.ts';
import Message from '../models/Message.ts';
import Delivery from '../models/Delivery.ts';
import { endpointChanged, resendEndpoint } from '../emr/deliveries.ts';
import Panel from '../models/Panel.js';
import { actorOf, requireAuth, requireRole } from '../middleware/session.js';
import { validate } from '../middleware/errors.js';
import { auditReq } from '../audit.js';
import { handle, Problem } from '../problem.ts';

// EMR interfaces. Everyone can see them and whether they are connected;
// admins set them up. The bridge picks up a change on its next poll.

// An address the EMR connects from: IPv4 or IPv6, no names (the bridge
// compares the connection's address).
const address = z
    .string()
    .trim()
    .regex(/^(\d{1,3}(\.\d{1,3}){3}|[0-9a-fA-F:]{2,39})$/, 'An IP address');

const endpointSchema = z.object({
    name: z.string().trim().min(1).max(80),
    bridge: z.string().refine((id) => mongoose.isValidObjectId(id), 'Choose a bridge'),
    senderApp: z.string().trim().max(180).default(''),
    senderFacility: z.string().trim().max(180).default(''),
    ordersIn: z
        .object({
            enabled: z.boolean().default(false),
            host: z.string().trim().max(255).default(''),
            port: z.number().int().min(1).max(65535).optional(),
            allowFrom: z.array(address).max(20).default([]),
        })
        .default({ enabled: false, host: '', allowFrom: [] })
        .refine((o) => !o.enabled || o.port, { message: 'Choose the port the bridge listens on', path: ['port'] }),
    // Results out: over MLLP to the EMR (the bridge connects to host:port),
    // as files in a folder under the bridge's export folder, or as files on
    // the EMR's SFTP server (the bridge logs in with its own SSH key and
    // trusts only the host key given).
    resultsOut: z
        .object({
            enabled: z.boolean().default(false),
            kind: z.enum(['mllp', 'file', 'sftp']).default('mllp'),
            host: z
                .string()
                .trim()
                .max(255)
                .regex(/^[A-Za-z0-9.:-]*$/, 'A host name or IP address')
                .default(''),
            port: z.number().int().min(1).max(65535).optional(),
            folder: z.string().trim().max(520).default(''),
            username: z.string().trim().max(64).default(''),
            hostKey: z.string().trim().max(60).default(''),
            scope: z.enum(['ordered', 'all']).default('ordered'),
        })
        .default({ enabled: false, kind: 'mllp', host: '', folder: '', username: '', hostKey: '', scope: 'ordered' })
        .refine((o) => !o.enabled || o.kind !== 'mllp' || (o.host && o.port), { message: 'Give the EMR’s address and port', path: ['host'] })
        .refine((o) => !o.enabled || o.kind !== 'file' || EXPORT_FOLDER.test(o.folder), { message: 'A folder name: letters, digits, dot, dash and underscore, no ".."', path: ['folder'] })
        .refine((o) => !o.enabled || o.kind !== 'sftp' || o.host, { message: 'Give the SFTP server’s address', path: ['host'] })
        .refine((o) => !o.enabled || o.kind !== 'sftp' || SFTP_USER.test(o.username), { message: 'The user the bridge logs in as: letters, digits, dot, dash and underscore', path: ['username'] })
        .refine((o) => !o.enabled || o.kind !== 'sftp' || SFTP_FOLDER.test(o.folder), { message: 'A folder on the server, such as /inbox/lab: letters, digits, dot, dash and underscore, no ".."', path: ['folder'] })
        .refine((o) => !o.enabled || o.kind !== 'sftp' || HOST_KEY.test(o.hostKey), { message: 'The server’s host key as ssh-keygen -l shows it: SHA256: then 43 characters', path: ['hostKey'] })
        .transform((o) => (o.kind === 'sftp' ? { ...o, port: o.port ?? 22 } : o)),
    codeMap: z
        .array(z.object({ code: z.string().trim().min(1).max(80), panel: z.string().trim().toUpperCase().min(1).max(40) }))
        .max(1000)
        .default([]),
    active: z.boolean().default(true),
});
type EndpointInput = z.infer<typeof endpointSchema>;

async function load(id: string) {
    const endpoint = mongoose.isValidObjectId(id) ? await Endpoint.findById(id).lean() : null;
    if (!endpoint) throw new Problem(404, 'not_found', 'Not found');
    return endpoint;
}

// The bridge must exist; codes must name catalogue tests; nothing else on
// the bridge may listen on the same port.
async function check(body: EndpointInput, selfId?: unknown) {
    const bridge = await Bridge.findById(body.bridge).lean();
    if (!bridge || bridge.revokedAt) throw new Problem(400, 'bad_bridge', 'Choose a bridge that is set up');
    const panels = new Set((await Panel.find({}, { code: 1 }).lean()).map((p) => p.code));
    const seen = new Set<string>();
    for (const [i, entry] of body.codeMap.entries()) {
        const key = entry.code.toLowerCase();
        if (seen.has(key)) throw new Problem(400, 'duplicate_code', `The code ${entry.code} is mapped twice`, { row: i });
        seen.add(key);
        if (!panels.has(entry.panel)) throw new Problem(400, 'unknown_panel', `${entry.code}: test ${entry.panel} isn’t in the catalogue`, { row: i });
    }
    const port = body.ordersIn.enabled ? body.ordersIn.port : undefined;
    if (port) {
        const instrument = await Instrument.findOne({ bridge: body.bridge, 'transport.kind': 'tcp-server', 'transport.port': port }).lean();
        if (instrument) throw new Problem(409, 'port_in_use', `${instrument.name} already listens on port ${port} on this bridge`);
        const other = await Endpoint.findOne({ bridge: body.bridge, 'ordersIn.enabled': true, 'ordersIn.port': port, _id: { $ne: selfId } }).lean();
        if (other) throw new Problem(409, 'port_in_use', `${other.name} already listens on port ${port} on this bridge`);
    }
}

// Messages from an EMR that couldn't be used and still wait for someone.
// Messages that aren't orders (an EMR often sends ADT on the same link) are
// recorded but wait for nobody.
export const OPEN_PROBLEMS = { endpoint: { $exists: true }, direction: 'in', status: { $in: ['error', 'partial'] }, code: { $nin: ['not_order'] } } as const;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function withState(endpoints: Record<string, any>[]) {
    const bridges = new Map((await Bridge.find({ _id: { $in: endpoints.map((e) => e.bridge) } }).lean()).map((b) => [String(b._id), b]));
    const problems = new Map(
        (await Message.aggregate([{ $match: { ...OPEN_PROBLEMS, endpoint: { $in: endpoints.map((e) => e._id) } } }, { $group: { _id: '$endpoint', n: { $sum: 1 } } }])).map((r) => [String(r._id), r.n]),
    );
    const byStatus = await Delivery.aggregate([
        { $match: { endpoint: { $in: endpoints.map((e) => e._id) }, status: { $in: ['failed', 'rejected', 'pending', 'leased'] } } },
        { $group: { _id: { endpoint: '$endpoint', open: { $in: ['$status', ['pending', 'leased']] } }, n: { $sum: 1 }, oldest: { $min: '$queuedAt' } } },
    ]);
    const undelivered = new Map(byStatus.filter((r) => !r._id.open).map((r) => [String(r._id.endpoint), r.n]));
    // Waiting to be sent: a bridge that is offline, or doesn't send results yet.
    const waiting = new Map(byStatus.filter((r) => r._id.open).map((r) => [String(r._id.endpoint), { n: r.n, oldest: r.oldest }]));
    return endpoints.map((e) => {
        const bridge = bridges.get(String(e.bridge));
        const connection = bridge?.status?.instruments?.find((s) => s.id === String(e._id));
        return {
            ...e,
            bridgeName: bridge?.name ?? '',
            bridgeRevoked: Boolean(bridge?.revokedAt),
            bridgeLastSeenAt: bridge?.lastSeenAt,
            // Seen, but too old to listen for EMR orders.
            bridgeOutdated:
                Boolean(bridge?.lastSeenAt) &&
                [e.ordersIn?.enabled && 'emr-orders', e.resultsOut?.enabled && 'emr-results', e.resultsOut?.enabled && e.resultsOut.kind === 'sftp' && 'emr-sftp'].some((f) => f && !(bridge?.status?.features ?? []).includes(f)),
            connection: connection ? { state: connection.state, detail: connection.detail, since: connection.since } : null,
            problems: problems.get(String(e._id)) ?? 0,
            undelivered: undelivered.get(String(e._id)) ?? 0,
            waiting: waiting.get(String(e._id))?.n ?? 0,
            oldestWaitingAt: waiting.get(String(e._id))?.oldest ?? null,
        };
    });
}

export function endpointsRouter() {
    const router = Router();

    router.get(
        '/',
        requireAuth,
        handle(async (_req, res) => {
            res.json(await withState(await Endpoint.find().sort({ active: -1, name: 1 }).lean()));
        }),
    );

    router.get(
        '/:id',
        requireAuth,
        handle(async (req, res) => {
            const [one] = await withState([await load(String(req.params.id))]);
            res.json(one);
        }),
    );

    router.post(
        '/',
        requireRole('admin'),
        validate(endpointSchema),
        handle(async (req, res) => {
            const body = req.valid!.body as EndpointInput;
            await check(body);
            const endpoint = await Endpoint.create({ ...body, createdBy: actorOf(req) });
            await auditReq(req, { action: 'endpoint.created', entity: 'endpoint', entityId: endpoint._id, details: { name: body.name, ordersIn: body.ordersIn.enabled, resultsOut: body.resultsOut.enabled } });
            const [one] = await withState([endpoint.toObject()]);
            res.status(201).json(one);
        }),
    );

    router.put(
        '/:id',
        requireRole('admin'),
        validate(endpointSchema),
        handle(async (req, res) => {
            const before = await load(String(req.params.id));
            const body = req.valid!.body as EndpointInput;
            await check(body, before._id);
            const after = await Endpoint.findByIdAndUpdate(before._id, { $set: { ...body, updatedBy: actorOf(req) } }, { returnDocument: 'after' }).lean();
            const fields = (Object.keys(body) as (keyof EndpointInput)[]).filter((k) => JSON.stringify(body[k]) !== JSON.stringify(k === 'bridge' ? String(before.bridge) : before[k]));
            await auditReq(req, { action: 'endpoint.updated', entity: 'endpoint', entityId: before._id, details: { fields } });
            await endpointChanged(after!, actorOf(req));
            const [one] = await withState([after!]);
            res.json(one);
        }),
    );

    // Sends everything that failed or was refused for this interface again.
    router.post(
        '/:id/resend',
        requireRole('admin'),
        handle(async (req, res) => {
            const endpoint = await load(String(req.params.id));
            res.json({ queued: await resendEndpoint(String(endpoint._id), actorOf(req)) });
        }),
    );

    return router;
}
