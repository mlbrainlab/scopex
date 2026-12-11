import { createHash, randomInt } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import mongoose, { type Types } from 'mongoose';
import { HEADERS, MAX_SKEW_SECONDS, checkSignature, readPublicKey, signingString } from '@scopex/shared/bridge/sign';
import Bridge, { BridgeNonce } from '../models/Bridge.ts';

// Pairing codes: 12 characters from an alphabet without look-alikes (no 0/O,
// 1/I), shown as XXXX-XXXX-XXXX. Only their hash is stored.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const PAIRING_MINUTES = 15;

export const hashCode = (code: string) => createHash('sha256').update(code.toUpperCase().replace(/-/g, '')).digest('hex');

export function newPairingCode() {
    const chars = Array.from({ length: 12 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
    const code = `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8)}`;
    return { code, pairing: { codeHash: hashCode(code), expiresAt: new Date(Date.now() + PAIRING_MINUTES * 60_000) } };
}

export type BridgeDoc = NonNullable<Awaited<ReturnType<typeof loadBridge>>>;
const loadBridge = (id: string) => Bridge.findById(id).lean();

declare module 'express-serve-static-core' {
    interface Request {
        bridge?: BridgeDoc;
    }
}

const refuse = (res: Response, code: string, error: string) => res.status(401).json({ error, code });

// Checks a signed request from a bridge: a known, paired, unrevoked bridge,
// a time within MAX_SKEW_SECONDS, a nonce not seen before and a signature
// over the exact bytes received. Then parses the JSON body. Mounted with
// express.raw so the body is the bytes as sent.
export async function requireBridge(req: Request, res: Response, next: NextFunction) {
    try {
        const id = req.get(HEADERS.bridge) ?? '';
        const timestamp = req.get(HEADERS.timestamp) ?? '';
        const nonce = req.get(HEADERS.nonce) ?? '';
        const signature = req.get(HEADERS.signature) ?? '';
        if (!mongoose.isValidObjectId(id) || !/^\d{1,12}$/.test(timestamp) || !/^[A-Za-z0-9_-]{16,64}$/.test(nonce) || !signature) {
            return refuse(res, 'unsigned', 'This request isn’t signed by a bridge');
        }
        const bridge = await loadBridge(id);
        if (!bridge?.publicKey) return refuse(res, 'unknown_bridge', 'This bridge isn’t paired with Scopex');
        if (bridge.revokedAt) return refuse(res, 'revoked', 'This bridge was removed from Scopex. Pair it again to reconnect.');
        const skew = Math.abs(Date.now() / 1000 - Number(timestamp));
        if (skew > MAX_SKEW_SECONDS) return refuse(res, 'clock_skew', 'The bridge’s clock is more than 5 minutes off. Set its time.');
        const body: Buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        const signed = signingString(req.method, req.originalUrl, timestamp, nonce, body);
        if (!checkSignature(readPublicKey(bridge.publicKey), signed, signature)) return refuse(res, 'bad_signature', 'The request’s signature doesn’t match');
        try {
            await BridgeNonce.create({ bridge: bridge._id, nonce });
        } catch (err) {
            if ((err as { code?: number }).code === 11000) return refuse(res, 'replay', 'This request was already received');
            throw err;
        }
        if (body.length) {
            try {
                req.body = JSON.parse(body.toString('utf8'));
            } catch {
                return res.status(400).json({ error: 'The body isn’t JSON', code: 'bad_json' });
            }
        } else {
            req.body = {};
        }
        req.bridge = bridge;
        next();
    } catch (err) {
        next(err);
    }
}

// Failed pairing attempts per address: a person mistyping a code needs a
// few a minute at most. Per process; the code itself has 60 bits and lasts
// minutes.
const failures = new Map<string, number[]>();
const recentFailures = (key: string) => (failures.get(key) ?? []).filter((t) => Date.now() - t < 60_000);
export function pairingLimit(req: Request, res: Response, next: NextFunction) {
    if (recentFailures(req.ip ?? 'unknown').length >= 10) {
        return res.status(429).json({ error: 'Too many pairing attempts. Wait a minute and try again.', code: 'rate_limited' });
    }
    next();
}
export function pairingFailed(req: Request) {
    const key = req.ip ?? 'unknown';
    if (failures.size > 10_000) failures.clear();
    failures.set(key, [...recentFailures(key), Date.now()]);
}

// The actor written to the audit log for a bridge's own requests.
export const bridgeActor = (bridge: { _id: Types.ObjectId; name: string }) => ({ id: `bridge:${String(bridge._id)}`, name: bridge.name, role: 'bridge' });
