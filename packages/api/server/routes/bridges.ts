import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import Bridge from '../models/Bridge.ts';
import Instrument from '../models/Instrument.ts';
import { actorOf, requireRole } from '../middleware/session.js';
import { validate } from '../middleware/errors.js';
import { auditReq } from '../audit.js';
import { handle, Problem } from '../problem.ts';
import { newPairingCode } from '../bridge/auth.ts';

// Lab bridges, managed by admins. Adding one (or asking for a new code)
// shows a pairing code once; the bridge uses it to send its public key.

const nameSchema = z.object({ name: z.string().trim().min(1).max(80) });

async function load(id: string) {
    const bridge = mongoose.isValidObjectId(id) ? await Bridge.findById(id).lean() : null;
    if (!bridge) throw new Problem(404, 'not_found', 'Not found');
    return bridge;
}

// A bridge as the admin pages show it: never the key or the code's hash.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function bridgeView(b: Record<string, any>, instruments = 0) {
    return {
        _id: b._id,
        name: b.name,
        paired: Boolean(b.publicKey),
        pairedAt: b.pairedAt,
        pairingExpiresAt: b.pairing?.expiresAt,
        hostname: b.hostname,
        version: b.version,
        lastSeenAt: b.lastSeenAt,
        sshKey: b.sshKey ?? '',
        status: b.status,
        revokedAt: b.revokedAt,
        revokedBy: b.revokedBy,
        createdAt: b.createdAt,
        instruments,
    };
}

export function bridgesRouter() {
    const router = Router();
    router.use(requireRole('admin'));

    router.get(
        '/',
        handle(async (_req, res) => {
            const [bridges, counts] = await Promise.all([
                Bridge.find().sort({ revokedAt: 1, name: 1 }).lean(),
                Instrument.aggregate<{ _id: unknown; n: number }>([{ $group: { _id: '$bridge', n: { $sum: 1 } } }]),
            ]);
            const n = new Map(counts.map((c) => [String(c._id), c.n]));
            res.json(bridges.map((b) => bridgeView(b, n.get(String(b._id)) ?? 0)));
        }),
    );

    router.post(
        '/',
        validate(nameSchema),
        handle(async (req, res) => {
            const { code, pairing } = newPairingCode();
            const bridge = await Bridge.create({ name: req.valid!.body.name, pairing, createdBy: actorOf(req) });
            await auditReq(req, { action: 'bridge.created', entity: 'bridge', entityId: bridge._id, details: { name: bridge.name } });
            res.status(201).json({ bridge: bridgeView(bridge.toObject()), code, expiresAt: pairing.expiresAt });
        }),
    );

    router.patch(
        '/:id',
        validate(nameSchema),
        handle(async (req, res) => {
            const bridge = await load(String(req.params.id));
            await Bridge.updateOne({ _id: bridge._id }, { $set: { name: req.valid!.body.name } });
            await auditReq(req, { action: 'bridge.renamed', entity: 'bridge', entityId: bridge._id, details: { name: req.valid!.body.name } });
            res.json(bridgeView({ ...bridge, name: req.valid!.body.name }));
        }),
    );

    // A new code: to pair a bridge for the first time after the code ran
    // out, or to move it to another computer. The old key keeps working
    // until the new pairing replaces it.
    router.post(
        '/:id/pairing',
        handle(async (req, res) => {
            const bridge = await load(String(req.params.id));
            if (bridge.revokedAt) throw new Problem(409, 'revoked', 'This bridge was removed. Add a new one instead.');
            const { code, pairing } = newPairingCode();
            await Bridge.updateOne({ _id: bridge._id }, { $set: { pairing } });
            await auditReq(req, { action: 'bridge.pairing_code', entity: 'bridge', entityId: bridge._id });
            res.json({ code, expiresAt: pairing.expiresAt });
        }),
    );

    // Removing a bridge stops its key working at once. Its instruments stay,
    // with their messages, so the history is kept.
    router.post(
        '/:id/revoke',
        handle(async (req, res) => {
            const bridge = await load(String(req.params.id));
            if (bridge.revokedAt) throw new Problem(409, 'revoked', 'This bridge was already removed');
            const revoked = await Bridge.findByIdAndUpdate(
                bridge._id,
                { $set: { revokedAt: new Date(), revokedBy: actorOf(req) }, $unset: { pairing: 1 } },
                { returnDocument: 'after' },
            ).lean();
            await auditReq(req, { action: 'bridge.revoked', entity: 'bridge', entityId: bridge._id });
            res.json(bridgeView(revoked!));
        }),
    );

    return router;
}
