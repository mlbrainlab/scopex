import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { transport } from '@scopex/shared/bridge/contract';
import Instrument from '../models/Instrument.ts';
import Bridge from '../models/Bridge.ts';
import Endpoint from '../models/Endpoint.ts';
import Panel from '../models/Panel.js';
import { actorOf, requireAuth, requireRole } from '../middleware/session.js';
import { validate } from '../middleware/errors.js';
import { auditReq } from '../audit.js';
import { handle, Problem } from '../problem.ts';

// Analyzers. Everyone can see them and how they are connected; admins set
// them up. The bridge picks up a change on its next poll.

const instrumentSchema = z.object({
    name: z.string().trim().min(1).max(80),
    bridge: z.string().refine((id) => mongoose.isValidObjectId(id), 'Choose a bridge'),
    driver: z.enum(['hl7', 'astm']),
    transport,
    // ASTM analyzers only: answer the analyzer's questions about which tests to run.
    hostQuery: z.boolean().default(false),
    resultMode: z.enum(['draft', 'review']).default('draft'),
    qcPrefixes: z.array(z.string().trim().min(1).max(20)).max(20).default([]),
    // An analyte code maps to one result; a code with no analyte maps a test
    // code (OBR-4) to a panel.
    codeMap: z
        .array(z.object({ code: z.string().trim().min(1).max(80), panel: z.string().trim().toUpperCase().min(1).max(40), analyte: z.string().trim().max(80).default('') }))
        .max(500)
        .default([]),
    active: z.boolean().default(true),
});
type InstrumentInput = z.infer<typeof instrumentSchema>;

async function load(id: string) {
    const instrument = mongoose.isValidObjectId(id) ? await Instrument.findById(id).lean() : null;
    if (!instrument) throw new Problem(404, 'not_found', 'Not found');
    return instrument;
}

// The bridge must exist and not be removed; codes must name real results;
// two instruments on one bridge can't listen on the same port.
async function check(body: InstrumentInput, selfId?: unknown) {
    const bridge = await Bridge.findById(body.bridge).lean();
    if (!bridge || bridge.revokedAt) throw new Problem(400, 'bad_bridge', 'Choose a bridge that is set up');
    const seen = new Set<string>();
    const panels = new Map((await Panel.find({}, { code: 1, analytes: 1 }).lean()).map((p) => [p.code, p]));
    for (const [i, entry] of body.codeMap.entries()) {
        const key = entry.code.toLowerCase();
        if (seen.has(key)) throw new Problem(400, 'duplicate_code', `The code ${entry.code} is mapped twice`, { row: i });
        seen.add(key);
        const panel = panels.get(entry.panel);
        if (!panel) throw new Problem(400, 'unknown_panel', `${entry.code}: test ${entry.panel} isn’t in the catalogue`, { row: i });
        if (entry.analyte && !panel.analytes.some((a) => a.key === entry.analyte)) {
            throw new Problem(400, 'unknown_analyte', `${entry.code}: ${entry.panel} has no result ${entry.analyte}`, { row: i });
        }
    }
    if (body.hostQuery && body.driver !== 'astm') throw new Problem(400, 'host_query_astm', 'Host query is for ASTM analyzers');
    if (body.transport.kind === 'serial') {
        const clash = await Instrument.findOne({ bridge: body.bridge, 'transport.kind': 'serial', 'transport.path': body.transport.path, _id: { $ne: selfId } }).lean();
        if (clash) throw new Problem(409, 'port_in_use', `${clash.name} already uses ${body.transport.path} on this bridge`);
    }
    if (body.transport.kind === 'tcp-server') {
        const clash = await Instrument.findOne({ bridge: body.bridge, 'transport.kind': 'tcp-server', 'transport.port': body.transport.port, _id: { $ne: selfId } }).lean();
        if (clash) throw new Problem(409, 'port_in_use', `${clash.name} already listens on port ${body.transport.port} on this bridge`);
        const emr = await Endpoint.findOne({ bridge: body.bridge, 'ordersIn.enabled': true, 'ordersIn.port': body.transport.port }).lean();
        if (emr) throw new Problem(409, 'port_in_use', `${emr.name} already listens on port ${body.transport.port} on this bridge`);
    }
}

// An instrument with its bridge's name and its last reported connection.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function withState(instruments: Record<string, any>[]) {
    const bridges = new Map((await Bridge.find({ _id: { $in: instruments.map((i) => i.bridge) } }).lean()).map((b) => [String(b._id), b]));
    return instruments.map((i) => {
        const bridge = bridges.get(String(i.bridge));
        const connection = bridge?.status?.instruments?.find((s) => s.id === String(i._id));
        return {
            ...i,
            bridgeName: bridge?.name ?? '',
            bridgeRevoked: Boolean(bridge?.revokedAt),
            bridgeLastSeenAt: bridge?.lastSeenAt,
            connection: connection ? { state: connection.state, detail: connection.detail, since: connection.since } : null,
        };
    });
}

export function instrumentsRouter() {
    const router = Router();

    router.get(
        '/',
        requireAuth,
        handle(async (_req, res) => {
            res.json(await withState(await Instrument.find().sort({ active: -1, name: 1 }).lean()));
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
        validate(instrumentSchema),
        handle(async (req, res) => {
            const body = req.valid!.body as InstrumentInput;
            await check(body);
            const instrument = await Instrument.create({ ...body, createdBy: actorOf(req) });
            await auditReq(req, { action: 'instrument.created', entity: 'instrument', entityId: instrument._id, details: { name: body.name, driver: body.driver } });
            const [one] = await withState([instrument.toObject()]);
            res.status(201).json(one);
        }),
    );

    router.put(
        '/:id',
        requireRole('admin'),
        validate(instrumentSchema),
        handle(async (req, res) => {
            const before = await load(String(req.params.id));
            const body = req.valid!.body as InstrumentInput;
            await check(body, before._id);
            const after = await Instrument.findByIdAndUpdate(before._id, { $set: { ...body, updatedBy: actorOf(req) } }, { returnDocument: 'after' }).lean();
            const fields = (Object.keys(body) as (keyof InstrumentInput)[]).filter((k) => JSON.stringify(body[k]) !== JSON.stringify(k === 'bridge' ? String(before.bridge) : before[k]));
            await auditReq(req, { action: 'instrument.updated', entity: 'instrument', entityId: before._id, details: { fields } });
            const [one] = await withState([after!]);
            res.json(one);
        }),
    );

    return router;
}
