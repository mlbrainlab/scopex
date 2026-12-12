import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import FhirClient, { FhirToken } from '../models/FhirClient.ts';
import { actorOf, requireRole } from '../middleware/session.js';
import { validate } from '../middleware/errors.js';
import { auditReq } from '../audit.js';
import { handle, Problem } from '../problem.ts';
import { checkJwks, FHIR_RESOURCES } from '../fhir/smart.ts';
import { fhirBase, tokenUrl } from '../fhir/common.ts';

// Systems allowed to read Scopex over FHIR, managed by admins. Each is
// given a client ID and keeps its own private key; Scopex keeps its public
// keys (a JWK set) and which resource types it may read.

const body = z.object({
    name: z.string().trim().min(1).max(80),
    jwks: z.string().trim().min(2).max(20_000),
    resources: z.array(z.enum(FHIR_RESOURCES)).min(1, 'Choose what it may read'),
    active: z.boolean().default(true),
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const view = (c: Record<string, any>) => ({
    _id: c._id,
    name: c.name,
    clientId: c.clientId,
    jwks: c.jwks,
    resources: c.resources ?? [],
    active: Boolean(c.active),
    lastTokenAt: c.lastTokenAt,
    createdAt: c.createdAt,
    createdBy: c.createdBy,
});

const jwks = (text: string) => {
    try {
        return checkJwks(text);
    } catch (err) {
        throw new Problem(400, 'bad_jwks', (err as Error).message);
    }
};

export function fhirClientsRouter() {
    const router = Router();
    router.use(requireRole('admin'));

    router.get(
        '/',
        handle(async (_req, res) => {
            const clients = await FhirClient.find().sort({ active: -1, name: 1 }).lean();
            res.json({ fhirBase: fhirBase(), tokenUrl: tokenUrl(), resources: FHIR_RESOURCES, clients: clients.map(view) });
        }),
    );

    router.post(
        '/',
        validate(body),
        handle(async (req, res) => {
            const b = req.valid!.body as z.infer<typeof body>;
            const client = await FhirClient.create({ ...b, jwks: jwks(b.jwks), clientId: `scopex-${randomBytes(12).toString('hex')}`, createdBy: actorOf(req) });
            await auditReq(req, { action: 'fhir_client.created', entity: 'fhir_client', entityId: client._id, details: { name: b.name, resources: b.resources } });
            res.status(201).json(view(client.toObject()));
        }),
    );

    router.put(
        '/:id',
        validate(body),
        handle(async (req, res) => {
            const id = String(req.params.id);
            const before = mongoose.isValidObjectId(id) ? await FhirClient.findById(id).lean() : null;
            if (!before) throw new Problem(404, 'not_found', 'Not found');
            const b = req.valid!.body as z.infer<typeof body>;
            const keys = jwks(b.jwks);
            const after = await FhirClient.findByIdAndUpdate(before._id, { $set: { name: b.name, jwks: keys, resources: b.resources, active: b.active } }, { returnDocument: 'after' }).lean();
            // New keys, fewer rights or turned off: tokens already given out stop now.
            const narrowed = keys !== before.jwks || !b.active || (before.resources ?? []).some((r) => !b.resources.includes(r as (typeof FHIR_RESOURCES)[number]));
            if (narrowed) await FhirToken.deleteMany({ client: before._id });
            await auditReq(req, {
                action: 'fhir_client.updated',
                entity: 'fhir_client',
                entityId: before._id,
                details: { name: b.name, resources: b.resources, active: b.active, keysChanged: keys !== before.jwks },
            });
            res.json(view(after!));
        }),
    );

    return router;
}
