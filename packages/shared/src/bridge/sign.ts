import { createHash, createPublicKey, randomBytes, sign, verify, type KeyObject } from 'node:crypto';

// Requests from the lab bridge are signed with the bridge's Ed25519 key. The
// API keeps only the public key, so a database leak gives no way to pose as
// a bridge. The signature covers the method, path, time, a one-time nonce
// and the body's hash; the API refuses old times and reused nonces.

export const HEADERS = {
    bridge: 'x-scopex-bridge',
    timestamp: 'x-scopex-timestamp',
    nonce: 'x-scopex-nonce',
    signature: 'x-scopex-signature',
} as const;

// How far apart the bridge's and the API's clocks may be.
export const MAX_SKEW_SECONDS = 300;

export const bodyHash = (body: Uint8Array | string) => createHash('sha256').update(body).digest('hex');

export function signingString(method: string, path: string, timestamp: string, nonce: string, body: Uint8Array | string): string {
    return [method.toUpperCase(), path, timestamp, nonce, bodyHash(body)].join('\n');
}

// The headers for one request.
export function signRequest(key: KeyObject, bridgeId: string, method: string, path: string, body: string, now = Date.now()): Record<string, string> {
    const timestamp = String(Math.floor(now / 1000));
    const nonce = randomBytes(18).toString('base64url');
    const signature = sign(null, Buffer.from(signingString(method, path, timestamp, nonce, body)), key).toString('base64');
    return { [HEADERS.bridge]: bridgeId, [HEADERS.timestamp]: timestamp, [HEADERS.nonce]: nonce, [HEADERS.signature]: signature };
}

// A public key as the bridge sends it at pairing: SPKI DER, base64. Throws
// when it isn't an Ed25519 key.
export function readPublicKey(base64: string): KeyObject {
    const key = createPublicKey({ key: Buffer.from(base64, 'base64'), format: 'der', type: 'spki' });
    if (key.asymmetricKeyType !== 'ed25519') throw new Error('not an Ed25519 key');
    return key;
}

export function checkSignature(publicKey: KeyObject, signed: string, signature: string): boolean {
    try {
        return verify(null, Buffer.from(signed), publicKey, Buffer.from(signature, 'base64'));
    } catch {
        return false;
    }
}
