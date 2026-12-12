// @vitest-environment node
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createHmac, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import request from 'supertest';
import { startTestApp } from './test-helpers.js';

// FHIR R4 with SMART Backend Services. Every key is made here, at run time;
// all data is synthetic.
let ctx, app, agents, AuditLog, Order, Patient, Settings, verifyAuditLog;
let tokenUrl, rsa, ec, client;

const b64 = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

function keyPair(kind) {
    const pair = kind === 'rsa' ? generateKeyPairSync('rsa', { modulusLength: 2048 }) : generateKeyPairSync('ec', { namedCurve: 'P-384' });
    return { ...pair, jwk: { ...pair.publicKey.export({ format: 'jwk' }), kid: randomUUID(), alg: kind === 'rsa' ? 'RS384' : 'ES384' } };
}

// A client assertion, signed (or not) as asked.
function assertion(clientId, key, { alg = key.jwk.alg, aud = tokenUrl, exp = Math.floor(Date.now() / 1000) + 240, jti = randomUUID(), sub = clientId, kid = key.jwk.kid, signature } = {}) {
    const head = `${b64({ alg, typ: 'JWT', kid })}.${b64({ iss: clientId, sub, aud, exp, jti })}`;
    const sig =
        signature ??
        (alg === 'RS384' ? sign('sha384', Buffer.from(head), key.privateKey) : alg === 'ES384' ? sign('sha384', Buffer.from(head), { key: key.privateKey, dsaEncoding: 'ieee-p1363' }) : Buffer.alloc(0));
    return `${head}.${Buffer.from(sig).toString('base64url')}`;
}

const tokenRequest = (fields) => request(app).post('/fhir/r4/auth/token').type('form').send(new URLSearchParams(fields).toString());
const ask = (clientId, key, scope = 'system/Patient.read', opts = {}) =>
    tokenRequest({ grant_type: 'client_credentials', scope, client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: assertion(clientId, key, opts) });
async function tokenFor(c = client, key = rsa, scope) {
    const res = await ask(c.clientId, key, scope);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.access_token;
}
const fhir = (token, path) => request(app).get(`/fhir/r4${path}`).set('Authorization', `Bearer ${token}`);

beforeAll(async () => {
    ctx = await startTestApp();
    ({ app, agents } = ctx);
    ({ default: AuditLog } = await import('./models/AuditLog.js'));
    ({ default: Order } = await import('./models/Order.js'));
    ({ default: Patient } = await import('./models/Patient.js'));
    ({ default: Settings } = await import('./models/Settings.js'));
    ({ verifyAuditLog } = await import('./auditVerify.js'));
    rsa = keyPair('rsa');
    ec = keyPair('ec');
}, 120_000);

afterAll(async () => {
    await ctx?.stop();
});

describe('discovery', () => {
    test('the CapabilityStatement and SMART configuration need no token', async () => {
        const meta = await request(app).get('/fhir/r4/metadata');
        expect(meta.status).toBe(200);
        expect(meta.headers['content-type']).toMatch(/^application\/fhir\+json/);
        expect(meta.body).toMatchObject({ resourceType: 'CapabilityStatement', fhirVersion: '4.0.1', rest: [{ mode: 'server' }] });
        expect(meta.body.rest[0].resource[0].type).toBe('Patient');
        const smart = await request(app).get('/fhir/r4/.well-known/smart-configuration');
        expect(smart.body).toMatchObject({ grant_types_supported: ['client_credentials'], token_endpoint_auth_signing_alg_values_supported: ['RS384', 'ES384'] });
        tokenUrl = smart.body.token_endpoint;
        expect(tokenUrl).toMatch(/\/fhir\/r4\/auth\/token$/);
        expect(meta.body.rest[0].security.extension[0].extension[0].valueUri).toBe(tokenUrl);
    });
});

describe('FHIR clients', () => {
    test('only admins add them; only public keys of a fair size are taken', async () => {
        const jwks = JSON.stringify({ keys: [rsa.jwk, ec.jwk] });
        expect((await agents.technician.post('/api/v1/fhir-clients').send({ name: 'Ward EMR', jwks, resources: ['Patient'] })).status).toBe(403);
        const weak = generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey.export({ format: 'jwk' });
        const p256 = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'jwk' });
        const privateJwk = rsa.privateKey.export({ format: 'jwk' });
        for (const bad of ['not json', JSON.stringify({ keys: [weak] }), JSON.stringify({ keys: [p256] }), JSON.stringify({ keys: [privateJwk] }), JSON.stringify({ kty: 'oct', k: 'c2VjcmV0' })]) {
            const res = await agents.admin.post('/api/v1/fhir-clients').send({ name: 'Bad', jwks: bad, resources: ['Patient'] });
            expect(res.status, bad.slice(0, 40)).toBe(400);
        }
        expect((await agents.admin.post('/api/v1/fhir-clients').send({ name: 'Bad', jwks, resources: ['Encounter'] })).status).toBe(400);
        const res = await agents.admin.post('/api/v1/fhir-clients').send({ name: 'Ward EMR', jwks, resources: ['Patient'] });
        expect(res.status, JSON.stringify(res.body)).toBe(201);
        expect(res.body.clientId).toMatch(/^scopex-[0-9a-f]{24}$/);
        client = res.body;
        const list = await agents.admin.get('/api/v1/fhir-clients');
        expect(list.body.resources).toEqual(['Patient', 'ServiceRequest', 'DiagnosticReport', 'Observation']);
        expect(list.body).toMatchObject({ tokenUrl, clients: [{ name: 'Ward EMR', active: true }] });
    });
});

describe('access tokens (SMART Backend Services)', () => {
    test('a JWT signed with RS384 or ES384 by a registered key gets a short-lived token', async () => {
        const res = await ask(client.clientId, rsa);
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        expect(res.headers['cache-control']).toBe('no-store');
        expect(res.body).toMatchObject({ token_type: 'bearer', expires_in: 300, scope: 'system/Patient.read' });
        expect(res.body.access_token).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect((await ask(client.clientId, ec, 'system/*.rs')).body.scope).toBe('system/Patient.rs');
    });

    test('anything else is refused', async () => {
        const id = client.clientId;
        const other = keyPair('rsa');
        const now = Math.floor(Date.now() / 1000);
        const head = (alg) => `${b64({ alg, typ: 'JWT' })}.${b64({ iss: id, sub: id, aud: tokenUrl, exp: now + 60, jti: randomUUID() })}`;
        const hmac = createHmac('sha384', rsa.publicKey.export({ type: 'spki', format: 'pem' })).update(head('HS384')).digest();
        const cases = {
            none: tokenRequest({ grant_type: 'client_credentials', scope: 'system/Patient.read', client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: `${head('none')}.` }),
            hs384: tokenRequest({ grant_type: 'client_credentials', scope: 'system/Patient.read', client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: `${head('HS384')}.${hmac.toString('base64url')}` }),
            otherKey: ask(id, { ...other, jwk: { ...other.jwk, kid: undefined } }, 'system/Patient.read', { kid: undefined }),
            wrongAud: ask(id, rsa, 'system/Patient.read', { aud: 'https://elsewhere.example/token' }),
            expired: ask(id, rsa, 'system/Patient.read', { exp: now - 600 }),
            tooLong: ask(id, rsa, 'system/Patient.read', { exp: now + 3600 }),
            subDiffers: ask(id, rsa, 'system/Patient.read', { sub: 'someone-else' }),
            unknownClient: ask('scopex-000000000000000000000000', rsa),
        };
        for (const [name, pending] of Object.entries(cases)) {
            const res = await pending;
            expect([res.status, res.body.error], name).toEqual([401, 'invalid_client']);
        }
        const jti = randomUUID();
        expect((await ask(id, rsa, 'system/Patient.read', { jti })).status).toBe(200);
        expect((await ask(id, rsa, 'system/Patient.read', { jti })).body.error_description).toMatch(/used before/);
        expect((await ask(id, rsa, 'system/Observation.read')).body.error).toBe('invalid_scope');
        expect((await ask(id, rsa, 'system/Patient.cud')).body.error).toBe('invalid_scope');
        expect((await tokenRequest({ grant_type: 'password' })).body.error).toBe('unsupported_grant_type');
    });
});

describe('Patient', () => {
    let token, eve, adam, archived;

    beforeAll(async () => {
        token = await tokenFor();
        eve = await Patient.create({ mrn: 'FHIR-1', familyName: 'Fhirston', givenName: 'Eve', dob: '1975-03-03', sex: 'F', phone: '555-0100' });
        adam = await Patient.create({ mrn: 'FHIR-2', familyName: 'Fhirston', givenName: 'Adam', dob: '1980-07-01', sex: 'M' });
        // Known only from historical records.
        archived = await Patient.create({ mrn: 'FHIR-3', familyName: 'Fhirston', givenName: 'Old', dob: '1940-01-01', sex: 'F' });
        await Order.create({ accession: '250101-9001', patient: archived._id, source: 'historical', panels: [{ code: 'CBC', name: 'Blood count' }] });
        await Order.create({ accession: '261212-9001', patient: adam._id, panels: [{ code: 'CBC', name: 'Blood count' }] });
    });

    test('no token, a bad token or a session cookie: 401; a FHIR token doesn’t open the lab API', async () => {
        const none = await request(app).get('/fhir/r4/Patient');
        expect(none.status).toBe(401);
        expect(none.headers['www-authenticate']).toBe('Bearer realm="scopex"');
        expect(none.body).toMatchObject({ resourceType: 'OperationOutcome' });
        expect((await fhir('x'.repeat(43), '/Patient')).headers['www-authenticate']).toMatch(/invalid_token/);
        expect((await agents.admin.get('/fhir/r4/Patient')).status).toBe(401);
        expect((await request(app).get('/api/v1/patients').set('Authorization', `Bearer ${token}`)).status).toBe(401);
    });

    test('read: the MRN, name, birth date and sex only', async () => {
        const res = await fhir(token, `/Patient/${eve._id}`);
        expect(res.status).toBe(200);
        expect(res.body).toEqual({
            resourceType: 'Patient',
            id: String(eve._id),
            meta: { lastUpdated: expect.any(String) },
            identifier: [{ use: 'usual', type: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v2-0203', code: 'MR' }] }, system: 'urn:scopex:mrn', value: 'FHIR-1' }],
            name: [{ use: 'official', family: 'Fhirston', given: ['Eve'] }],
            gender: 'female',
            birthDate: '1975-03-03',
        });
        expect((await fhir(token, '/Patient/000000000000000000000000')).status).toBe(404);
        expect((await fhir(token, '/Patient/not-an-id')).status).toBe(404);
    });

    test('search by identifier, name, birth date and sex; unknown or repeated parameters are refused', async () => {
        const ids = async (q) => {
            const res = await fhir(token, `/Patient?${q}`);
            expect(res.status, JSON.stringify(res.body)).toBe(200);
            expect(res.body).toMatchObject({ resourceType: 'Bundle', type: 'searchset' });
            return (res.body.entry ?? []).map((e) => e.resource.identifier[0].value);
        };
        expect(await ids('identifier=urn:scopex:mrn|FHIR-1')).toEqual(['FHIR-1']);
        expect(await ids('identifier=FHIR-2')).toEqual(['FHIR-2']);
        expect(await ids('identifier=urn:other|FHIR-1')).toEqual([]);
        expect(await ids('family=fhirs')).toEqual(['FHIR-1', 'FHIR-2']);
        expect(await ids('name=adam')).toEqual(['FHIR-2']);
        expect(await ids('family=Fhirston&birthdate=1975-03-03')).toEqual(['FHIR-1']);
        expect(await ids('family=Fhirston&birthdate=ge1978-01-01')).toEqual(['FHIR-2']);
        expect(await ids('family=Fhirston&birthdate=1980')).toEqual(['FHIR-2']);
        expect(await ids('family=Fhirston&gender=female')).toEqual(['FHIR-1']);
        expect(await ids('family=Fhir.*')).toEqual([]);

        for (const q of ['patient=1', 'family:exact=Fhirston', 'family=a&family=b', 'gender=woman', 'birthdate=03/03/1975', '_count=0', '_format=xml']) {
            const res = await fhir(token, `/Patient?${q}`);
            expect(res.status, q).toBeGreaterThanOrEqual(400);
            expect(res.body.resourceType, q).toBe('OperationOutcome');
        }
        const posted = await request(app).post('/fhir/r4/Patient/_search').set('Authorization', `Bearer ${token}`).type('form').send('identifier=FHIR-1');
        expect(posted.body.entry.map((e) => e.resource.id)).toEqual([String(eve._id)]);
    });

    test('pages follow the next link', async () => {
        const first = await fhir(token, '/Patient?family=Fhirston&_count=1');
        expect(first.body.entry).toHaveLength(1);
        const next = first.body.link.find((l) => l.relation === 'next').url;
        const second = await fhir(token, next.slice(next.indexOf('/Patient')));
        expect(second.body.entry).toHaveLength(1);
        expect(second.body.entry[0].resource.id).not.toBe(first.body.entry[0].resource.id);
        const last = second.body.link.find((l) => l.relation === 'next');
        if (last) expect((await fhir(token, last.url.slice(last.url.indexOf('/Patient')))).body.entry ?? []).toEqual([]);
    });

    test('a patient known only from historical records is shown only while the lab exports them', async () => {
        expect((await fhir(token, `/Patient/${archived._id}`)).status).toBe(404);
        expect((await fhir(token, '/Patient?identifier=FHIR-3')).body.entry ?? []).toEqual([]);
        await Settings.updateOne({ _id: 'lab' }, { $set: { exportHistorical: true } }, { upsert: true });
        try {
            expect((await fhir(token, `/Patient/${archived._id}`)).status).toBe(200);
        } finally {
            await Settings.updateOne({ _id: 'lab' }, { $set: { exportHistorical: false } });
        }
    });

    test('scopes are kept to: read only, or search only', async () => {
        const readOnly = await tokenFor(client, rsa, 'system/Patient.r');
        expect((await fhir(readOnly, `/Patient/${eve._id}`)).status).toBe(200);
        expect((await fhir(readOnly, '/Patient?identifier=FHIR-1')).status).toBe(403);
        const searchOnly = await tokenFor(client, rsa, 'system/Patient.s');
        expect((await fhir(searchOnly, `/Patient/${eve._id}`)).status).toBe(403);
    });

    test('turning a client off or changing its keys stops its tokens at once; reads are audited with counts only', async () => {
        await fhir(token, '/Patient?identifier=FHIR-1');
        const rows = await AuditLog.find({ action: { $in: ['fhir.read', 'fhir.search', 'fhir.token_issued'] } }).lean();
        expect(rows.length).toBeGreaterThan(3);
        // Without times and hashes, which may contain any digits.
        expect(JSON.stringify(rows.map(({ at, hash, prevHash, ...said }) => said))).not.toMatch(/Fhirston|FHIR-1|1975/);
        expect(rows.find((r) => r.action === 'fhir.search').details).toMatchObject({ resource: 'Patient', count: 1 });

        const update = (fields) => agents.admin.put(`/api/v1/fhir-clients/${client._id}`).send({ name: client.name, jwks: client.jwks, resources: ['Patient'], active: true, ...fields });
        expect((await update({ active: false })).status).toBe(200);
        expect((await fhir(token, `/Patient/${eve._id}`)).status).toBe(401);
        expect((await ask(client.clientId, rsa)).status).toBe(401);
        expect((await update({})).status).toBe(200);
        const fresh = await tokenFor();
        expect((await update({ jwks: JSON.stringify({ keys: [ec.jwk] }) })).status).toBe(200);
        expect((await fhir(fresh, `/Patient/${eve._id}`)).status).toBe(401);
        expect((await ask(client.clientId, rsa)).status).toBe(401);
        expect((await ask(client.clientId, ec)).status).toBe(200);
        expect(await verifyAuditLog()).toMatchObject({ ok: true });
    });

    test('anything else under /fhir/r4 is an OperationOutcome, never the web app', async () => {
        const res = await fhir(token, '/Basic/1');
        expect(res.status).toBe(401);
        const authed = await fhir(await tokenFor(client, ec), '/Basic/1');
        expect(authed.status).toBe(404);
        expect(authed.body.resourceType).toBe('OperationOutcome');
    });
});
