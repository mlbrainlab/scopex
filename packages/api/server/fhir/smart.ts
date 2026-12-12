import { createHash, createPublicKey, randomBytes, verify, type KeyObject } from 'node:crypto';
import type { Types } from 'mongoose';
import FhirClient, { FhirJti, FhirToken } from '../models/FhirClient.ts';

// SMART Backend Services (client_credentials with a signed JWT): the
// client signs an assertion with its private key; Scopex checks it with the
// public keys it was given, then hands out a short-lived opaque token.
// Only RS384 and ES384, as SMART asks; only keys registered in Scopex (no
// jwks_uri: Scopex never fetches a URL a client names).

export const FHIR_RESOURCES = ['Patient', 'ServiceRequest', 'DiagnosticReport', 'Observation'] as const;
export const TOKEN_SECONDS = 300;
// How far ahead an assertion may expire, and how much clock skew is allowed.
const MAX_ASSERTION_SECONDS = 300;
const SKEW_SECONDS = 60;
const MAX_JWKS_BYTES = 20_000;

export class OAuthError extends Error {
    status: number;
    error: string;
    constructor(status: number, error: string, description: string) {
        super(description);
        this.status = status;
        this.error = error;
    }
}

type Jwk = Record<string, unknown>;
const PRIVATE_MEMBERS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'k'];

// A JWK set an admin pasted: public RSA keys of 2048 bits or more, or P-384
// keys. Returns the set as stored, or throws with what's wrong.
export function checkJwks(text: string): string {
    if (Buffer.byteLength(text, 'utf8') > MAX_JWKS_BYTES) throw new Error('The key set is too large');
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        throw new Error('The key set isn’t JSON');
    }
    const keys = (parsed && typeof parsed === 'object' && Array.isArray((parsed as { keys?: unknown }).keys) ? (parsed as { keys: unknown[] }).keys : [parsed]) as Jwk[];
    if (!keys.length || keys.length > 5) throw new Error('Give one to five keys');
    for (const k of keys) {
        if (!k || typeof k !== 'object') throw new Error('A key isn’t a JSON object');
        if (PRIVATE_MEMBERS.some((m) => m in k)) throw new Error('A key holds private parts: give only the public key');
        if (k.kty === 'RSA') {
            if (k.alg !== undefined && k.alg !== 'RS384') throw new Error('RSA keys are for RS384');
        } else if (k.kty === 'EC') {
            if (k.crv !== 'P-384') throw new Error('EC keys must be on P-384 (ES384)');
            if (k.alg !== undefined && k.alg !== 'ES384') throw new Error('EC keys are for ES384');
        } else {
            throw new Error('Keys must be RSA or EC');
        }
        const key = importKey(k);
        if (!key) throw new Error('A key can’t be read');
        if (k.kty === 'RSA' && (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) throw new Error('RSA keys must be 2048 bits or more');
    }
    return JSON.stringify({ keys });
}

function importKey(jwk: Jwk): KeyObject | null {
    try {
        const { kty, n, e, crv, x, y } = jwk as Record<string, string>;
        return createPublicKey({ key: kty === 'RSA' ? { kty, n, e } : { kty, crv, x, y }, format: 'jwk' });
    } catch {
        return null;
    }
}

const b64json = (part: string) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>;

// Checks a client assertion; returns the client it names.
export async function verifyAssertion(assertion: string, tokenUrl: string, now = Date.now()) {
    const bad = (why: string) => new OAuthError(401, 'invalid_client', why);
    const parts = assertion.split('.');
    if (parts.length !== 3 || parts.some((p) => !/^[A-Za-z0-9_-]*$/.test(p))) throw bad('The client assertion isn’t a signed JWT');
    let header: Record<string, unknown>;
    let claims: Record<string, unknown>;
    try {
        header = b64json(parts[0]!);
        claims = b64json(parts[1]!);
    } catch {
        throw bad('The client assertion can’t be read');
    }
    const alg = header.alg;
    if (alg !== 'RS384' && alg !== 'ES384') throw bad('The client assertion must be signed with RS384 or ES384');
    const iss = claims.iss;
    if (typeof iss !== 'string' || claims.sub !== iss) throw bad('iss and sub must both be the client ID');
    const client = await FhirClient.findOne({ clientId: iss }).lean();
    if (!client || !client.active) throw bad('Unknown or inactive client');

    const keys = (JSON.parse(client.jwks) as { keys: Jwk[] }).keys.filter((k) => (alg === 'RS384' ? k.kty === 'RSA' : k.kty === 'EC') && (header.kid === undefined || k.kid === header.kid));
    const data = Buffer.from(`${parts[0]}.${parts[1]}`);
    const signature = Buffer.from(parts[2]!, 'base64url');
    const ok = keys.some((k) => {
        const key = importKey(k);
        if (!key) return false;
        try {
            return alg === 'RS384' ? verify('sha384', data, key, signature) : verify('sha384', data, { key, dsaEncoding: 'ieee-p1363' }, signature);
        } catch {
            return false;
        }
    });
    if (!ok) throw bad('The client assertion’s signature doesn’t match the client’s keys');

    const aud = claims.aud;
    if (!(aud === tokenUrl || (Array.isArray(aud) && aud.includes(tokenUrl)))) throw bad(`aud must be ${tokenUrl}`);
    const seconds = now / 1000;
    if (typeof claims.exp !== 'number' || claims.exp < seconds - SKEW_SECONDS) throw bad('The client assertion has expired');
    if (claims.exp > seconds + MAX_ASSERTION_SECONDS + SKEW_SECONDS) throw bad('The client assertion must expire within five minutes');
    if (typeof claims.nbf === 'number' && claims.nbf > seconds + SKEW_SECONDS) throw bad('The client assertion isn’t valid yet');
    const jti = claims.jti;
    if (typeof jti !== 'string' || !jti || jti.length > 256) throw bad('The client assertion needs a jti');
    try {
        await FhirJti.create({ client: client._id, jti });
    } catch {
        throw bad('This client assertion was used before');
    }
    return client;
}

// Scopes as asked ("system/Patient.read system/*.rs") → grants the client
// has ("Patient.r", "Patient.s"), and the scope string to give back.
export function grantScopes(asked: string, allowed: readonly string[]): { grants: string[]; scope: string } {
    const grants = new Set<string>();
    const given: string[] = [];
    for (const s of asked.split(/\s+/).filter(Boolean)) {
        const m = /^system\/(\*|[A-Za-z]+)\.(read|\*|[cruds]+)$/.exec(s);
        if (!m) continue;
        const [, type, perm] = m as unknown as [string, string, string];
        const types = type === '*' ? allowed.filter((t) => (FHIR_RESOURCES as readonly string[]).includes(t)) : allowed.includes(type) ? [type] : [];
        const ops = perm === 'read' || perm === '*' ? ['r', 's'] : [...perm].filter((c) => c === 'r' || c === 's');
        // Only reading is offered: a scope asking only to write grants nothing.
        if (!ops.length) continue;
        for (const t of types) {
            for (const op of ops) grants.add(`${t}.${op}`);
            given.push(perm === 'read' || perm === '*' ? `system/${t}.read` : `system/${t}.${ops.join('')}`);
        }
    }
    return { grants: [...grants], scope: [...new Set(given)].join(' ') };
}

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export async function issueToken(client: { _id: Types.ObjectId }, grants: string[], now = Date.now()) {
    const token = randomBytes(32).toString('base64url');
    await FhirToken.create({ hash: hashToken(token), client: client._id, grants, expiresAt: new Date(now + TOKEN_SECONDS * 1000) });
    await FhirClient.updateOne({ _id: client._id }, { $set: { lastTokenAt: new Date(now) } });
    return token;
}

// The client and its grants for a bearer token, or null. A client turned
// off loses its tokens at once.
export async function tokenOwner(token: string, now = new Date()) {
    if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
    const row = await FhirToken.findOne({ hash: hashToken(token), expiresAt: { $gt: now } }).lean();
    if (!row) return null;
    const client = await FhirClient.findById(row.client).lean();
    if (!client?.active) return null;
    return { client, grants: new Set(row.grants) };
}
