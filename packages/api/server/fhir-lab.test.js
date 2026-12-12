// @vitest-environment node
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import mongoose from 'mongoose';
import request from 'supertest';
import { startTestApp, PASSWORD } from './test-helpers.js';

// FHIR R4: ServiceRequest, DiagnosticReport and Observation. Only released
// results are offered. Every key is made here, at run time; all data is
// synthetic.
let ctx, app, agents, AuditLog, Order, Report, Settings;
let tokenUrl, key, client, token;
let released, draft, twoTests, historical;

const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
function assertion(clientId) {
    const head = `${b64({ alg: 'ES384', typ: 'JWT', kid: key.jwk.kid })}.${b64({ iss: clientId, sub: clientId, aud: tokenUrl, exp: Math.floor(Date.now() / 1000) + 240, jti: randomUUID() })}`;
    return `${head}.${sign('sha384', Buffer.from(head), { key: key.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}
async function tokenFor(c, scope = 'system/*.read') {
    const res = await request(app)
        .post('/fhir/r4/auth/token')
        .type('form')
        .send(new URLSearchParams({ grant_type: 'client_credentials', scope, client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: assertion(c.clientId) }).toString());
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.access_token;
}
const fhir = (path, t = token) => request(app).get(`/fhir/r4${path}`).set('Authorization', `Bearer ${t}`);
const entries = async (path) => {
    const res = await fhir(path);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body.entry ?? []).map((e) => e.resource);
};
const follow = (url) => fhir(url.slice(url.indexOf('/fhir/r4') + '/fhir/r4'.length));

const CBC = { Hemoglobin: '13.1', 'Red blood cells': '4.5', Hematocrit: '40', MCV: '90', MCH: '30', MCHC: '34' };
const rurl = (accession, action) => `/api/v1/reports/${accession}/CBC/${action}`;

async function newOrder(mrn, panels = ['CBC']) {
    const made = await agents.technician.post('/api/v1/orders').send({ patient: { familyName: 'Labfhir', givenName: mrn, dob: '1982-03-04', sex: 'F', mrn }, panels });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const { accession } = made.body.order;
    const detail = await agents.technician.get(`/api/v1/orders/${accession}`);
    for (const s of detail.body.specimens) {
        if (s.status === 'awaiting_collection') expect((await agents.technician.post(`/api/v1/specimens/${s._id}/collect`).send({})).status).toBe(200);
        expect((await agents.technician.post(`/api/v1/specimens/${s._id}/receive`)).status).toBe(200);
    }
    return Order.findOne({ accession }).lean();
}
async function submit(order, values = CBC) {
    const res = await agents.technician.post(rurl(order.accession, 'submit')).send({ values });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
}
async function verify(order) {
    expect((await agents.verifier.post(rurl(order.accession, 'verify')).send({ password: PASSWORD })).status).toBe(200);
}

beforeAll(async () => {
    ctx = await startTestApp();
    ({ app, agents } = ctx);
    ({ default: AuditLog } = await import('./models/AuditLog.js'));
    ({ default: Order } = await import('./models/Order.js'));
    ({ default: Report } = await import('./models/Report.js'));
    ({ default: Settings } = await import('./models/Settings.js'));
    expect((await agents.admin.post('/api/v1/panels/examples')).status).toBe(200);
    tokenUrl = (await request(app).get('/fhir/r4/.well-known/smart-configuration')).body.token_endpoint;
    const pair = generateKeyPairSync('ec', { namedCurve: 'P-384' });
    key = { ...pair, jwk: { ...pair.publicKey.export({ format: 'jwk' }), kid: randomUUID(), alg: 'ES384' } };
    const res = await agents.admin.post('/api/v1/fhir-clients').send({ name: 'Warehouse', jwks: JSON.stringify({ keys: [key.jwk] }), resources: ['Patient', 'ServiceRequest', 'DiagnosticReport', 'Observation'] });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    client = res.body;
    token = await tokenFor(client);

    released = await newOrder('LABF-1');
    await submit(released);
    await verify(released);
    draft = await newOrder('LABF-2');
    await submit(draft);
    twoTests = await newOrder('LABF-3', ['CBC', 'BIOCHEM']);
    await Order.updateOne({ _id: twoTests._id }, { $set: { endpoint: new mongoose.Types.ObjectId(), placerTests: [{ panel: 'CBC', placer: 'PL-CBC-9', code: 'FBC' }] } });
    // A record from an earlier system, released there.
    const old = await agents.technician.post('/api/v1/patients').send({ familyName: 'Labfhir', givenName: 'Old', dob: '1950-01-01', sex: 'M', mrn: 'LABF-OLD' });
    historical = await Order.create({ accession: '200101-0001', patient: old.body._id, panels: [{ code: 'CBC', name: 'Blood count' }], source: 'historical', status: 'completed' });
    await Report.create({
        order: historical._id,
        accession: historical.accession,
        patient: historical.patient,
        panel: { code: 'CBC', name: 'Blood count' },
        status: 'released',
        versions: [{ n: 1, values: [{ key: 'Hemoglobin', label: 'Hemoglobin', type: 'numeric', value: '12', num: 12, unit: 'g/dL' }], verifiedAt: new Date('2020-01-02T10:00:00Z') }],
    });
}, 120_000);

afterAll(async () => {
    await ctx?.stop();
});

describe('discovery', () => {
    test('the CapabilityStatement lists all four types and their search parameters', async () => {
        const meta = await request(app).get('/fhir/r4/metadata');
        const types = meta.body.rest[0].resource.map((r) => r.type);
        expect(types).toEqual(['Patient', 'ServiceRequest', 'DiagnosticReport', 'Observation']);
        const obs = meta.body.rest[0].resource.find((r) => r.type === 'Observation');
        expect(obs.searchParam).toContainEqual({ name: 'date', type: 'date' });
        expect(obs.searchParam).toContainEqual({ name: 'patient', type: 'reference' });
    });
});

describe('released results', () => {
    test('a released test is a completed ServiceRequest, a final DiagnosticReport and its Observations', async () => {
        const srId = `${released._id}-CBC`;
        const sr = (await fhir(`/ServiceRequest/${srId}`)).body;
        expect(sr).toMatchObject({ resourceType: 'ServiceRequest', status: 'completed', intent: 'order', subject: { reference: `Patient/${released.patient}` }, requisition: { system: 'urn:scopex:accession', value: released.accession } });
        expect(sr.code.coding[0]).toMatchObject({ system: 'urn:scopex:test', code: 'CBC' });

        const [dr] = await entries(`/DiagnosticReport?patient=${released.patient}`);
        expect(dr).toMatchObject({ status: 'final', meta: { versionId: '1' }, basedOn: [{ reference: `ServiceRequest/${srId}` }], identifier: [{ value: `${released.accession}-CBC` }] });
        expect(dr.effectiveDateTime).toBeTruthy();
        expect(dr.result).toHaveLength(6);

        const hb = (await fhir(`/${dr.result[0].reference}`)).body;
        expect(hb).toMatchObject({
            resourceType: 'Observation',
            status: 'final',
            category: [{ coding: [{ code: 'laboratory' }] }],
            valueQuantity: { value: 13.1, unit: 'g/dL' },
            interpretation: [{ coding: [{ code: 'N' }] }],
            referenceRange: [{ low: { value: 12 }, high: { value: 15.5 } }],
            subject: { reference: `Patient/${released.patient}` },
            basedOn: [{ reference: `ServiceRequest/${srId}` }],
        });
        expect(hb.code.coding).toContainEqual({ system: 'http://loinc.org', code: '718-7', display: 'Hemoglobin' });
        // A unit typed in the catalogue is shown, never claimed as UCUM.
        expect(hb.valueQuantity.system).toBeUndefined();
        expect(hb.id).toMatch(/^[A-Za-z0-9.-]{1,64}$/);
    });

    test('results not yet verified are never offered', async () => {
        const report = await Report.findOne({ order: draft._id }).lean();
        expect((await fhir(`/DiagnosticReport/${report._id}`)).status).toBe(404);
        expect(await entries(`/DiagnosticReport?patient=${draft.patient}`)).toEqual([]);
        expect(await entries(`/Observation?patient=${draft.patient}`)).toEqual([]);
        const [sr] = await entries(`/ServiceRequest?patient=${draft.patient}`);
        expect(sr.status).toBe('active');
    });

    test('a correction under review leaves the released results; once verified they are corrected, with the same ids', async () => {
        const [before] = await entries(`/DiagnosticReport?patient=${released.patient}`);
        expect((await agents.technician.post(rurl(released.accession, 'correct')).send({ reason: 'Transcription error' })).status).toBe(200);
        await submit(released, { ...CBC, Hemoglobin: '13.6' });
        const [during] = await entries(`/DiagnosticReport?patient=${released.patient}`);
        expect(during).toMatchObject({ status: 'final', meta: { versionId: '1' } });
        expect((await fhir(`/${during.result[0].reference}`)).body.valueQuantity.value).toBe(13.1);

        await verify(released);
        const [after] = await entries(`/DiagnosticReport?patient=${released.patient}`);
        expect(after).toMatchObject({ id: before.id, status: 'corrected', meta: { versionId: '2' } });
        expect(after.result).toEqual(before.result);
        const hb = (await fhir(`/${after.result[0].reference}`)).body;
        expect(hb).toMatchObject({ status: 'corrected', meta: { versionId: '2' }, valueQuantity: { value: 13.6 } });
    });
});

describe('search', () => {
    test('Observations by LOINC code, the lab’s own key, and date', async () => {
        const p = released.patient;
        expect((await entries(`/Observation?patient=${p}&code=http://loinc.org|718-7`)).map((o) => o.code.text)).toEqual(['Hemoglobin']);
        expect(await entries(`/Observation?patient=${p}&code=urn:scopex:analyte|MCV`)).toHaveLength(1);
        const today = new Date().toISOString().slice(0, 10);
        expect(await entries(`/Observation?patient=${p}&date=${today}`)).toHaveLength(6);
        expect(await entries(`/Observation?patient=${p}&date=lt2020-01-01`)).toEqual([]);
        expect(await entries(`/Observation?subject=Patient/${p}&category=laboratory`)).toHaveLength(6);
        expect(await entries(`/Observation?patient=${p}&category=vital-signs`)).toEqual([]);
    });

    test('DiagnosticReports by accession identifier, issued date and the test they answer', async () => {
        expect(await entries(`/DiagnosticReport?identifier=${released.accession}-CBC`)).toHaveLength(1);
        // The accession alone isn't a report's identifier.
        expect(await entries(`/DiagnosticReport?identifier=${released.accession}`)).toEqual([]);
        const today = new Date().toISOString().slice(0, 10);
        expect(await entries(`/DiagnosticReport?patient=${released.patient}&issued=${today}`)).toHaveLength(1);
        expect(await entries(`/DiagnosticReport?patient=${released.patient}&issued=2020-01-01`)).toEqual([]);
        expect(await entries(`/DiagnosticReport?based-on=ServiceRequest/${released._id}-CBC`)).toHaveLength(1);
        expect((await fhir('/DiagnosticReport?based-on=nonsense')).status).toBe(400);
    });

    test('ServiceRequest filters pick tests, not whole orders', async () => {
        const all = await entries(`/ServiceRequest?patient=${twoTests.patient}`);
        expect(all.map((s) => s.code.coding[0].code).sort()).toEqual(['BIOCHEM', 'CBC']);
        expect((await entries(`/ServiceRequest?_id=${twoTests._id}-CBC,${released._id}-BIOCHEM`)).map((s) => s.id)).toEqual([`${twoTests._id}-CBC`]);
        const byPlacer = await entries('/ServiceRequest?identifier=PL-CBC-9');
        expect(byPlacer.map((s) => s.code.coding[0].code)).toEqual(['CBC']);
        expect(byPlacer[0].identifier[0]).toMatchObject({ value: 'PL-CBC-9', type: { coding: [{ code: 'PLAC' }] } });
        expect((await entries(`/ServiceRequest?patient=${twoTests.patient}&code=BIOCHEM`)).map((s) => s.code.coding[0].code)).toEqual(['BIOCHEM']);
        expect(await entries(`/ServiceRequest?_id=${twoTests._id}-CBC&code=BIOCHEM`)).toEqual([]);
        expect((await entries(`/ServiceRequest?requisition=${released.accession}&status=completed`)).map((s) => s.id)).toEqual([`${released._id}-CBC`]);
    });

    test('a page can end inside a report, or exactly at its end', async () => {
        const first = await fhir(`/Observation?patient=${released.patient}&_count=4`);
        expect(first.body.entry).toHaveLength(4);
        const second = await follow(first.body.link.find((l) => l.relation === 'next').url);
        expect(second.body.entry).toHaveLength(2);
        expect(second.body.link.find((l) => l.relation === 'next')).toBeUndefined();
        const ids = [...first.body.entry, ...second.body.entry].map((e) => e.resource.id);
        expect(new Set(ids).size).toBe(6);

        const exact = await fhir(`/Observation?patient=${released.patient}&_count=6`);
        expect(exact.body.entry).toHaveLength(6);
        expect(exact.body.link.find((l) => l.relation === 'next')).toBeUndefined();
    });

    test('unsupported parameters are refused', async () => {
        for (const path of ['/Observation?value-quantity=gt5', '/DiagnosticReport?status=final', '/ServiceRequest?code:text=blood', '/Observation?patient=not-an-id']) {
            const res = await fhir(path);
            expect(res.status, path).toBe(400);
            expect(res.body.resourceType).toBe('OperationOutcome');
        }
    });
});

describe('historical records and scopes', () => {
    test('historical records are offered only while the lab exports them', async () => {
        const report = await Report.findOne({ order: historical._id }).lean();
        expect((await fhir(`/DiagnosticReport/${report._id}`)).status).toBe(404);
        expect((await fhir(`/ServiceRequest/${historical._id}-CBC`)).status).toBe(404);
        expect(await entries(`/Observation?patient=${historical.patient}`)).toEqual([]);
        await Settings.updateOne({ _id: 'lab' }, { $set: { exportHistorical: true } }, { upsert: true });
        try {
            expect((await fhir(`/DiagnosticReport/${report._id}`)).body).toMatchObject({ status: 'final', issued: '2020-01-02T10:00:00.000Z' });
            expect((await fhir(`/ServiceRequest/${historical._id}-CBC`)).body.status).toBe('completed');
            expect(await entries(`/Observation?patient=${historical.patient}`)).toHaveLength(1);
        } finally {
            await Settings.updateOne({ _id: 'lab' }, { $set: { exportHistorical: false } });
        }
    });

    test('a client that may read patients only gets nothing else', async () => {
        const res = await agents.admin.post('/api/v1/fhir-clients').send({ name: 'Patients only', jwks: JSON.stringify({ keys: [key.jwk] }), resources: ['Patient'] });
        const patientsOnly = await tokenFor(res.body);
        expect((await fhir(`/Observation?patient=${released.patient}`, patientsOnly)).status).toBe(403);
        expect((await fhir(`/ServiceRequest/${released._id}-CBC`, patientsOnly)).status).toBe(403);
        expect((await fhir(`/Patient/${released.patient}`, patientsOnly)).status).toBe(200);
    });

    test('the audit log has counts, never values', async () => {
        const rows = await AuditLog.find({ action: 'fhir.search', 'details.resource': 'Observation' }).lean();
        expect(rows.length).toBeGreaterThan(0);
        // What each row says (times and hashes could contain any digits).
        const text = JSON.stringify(rows.map((r) => [r.details, r.entityId, r.actor]));
        expect(text).not.toContain('718-7');
        expect(text).not.toContain('13.6');
        expect(text).not.toContain('LABF-');
    });
});

describe('paging', () => {
    test('a search that skips most documents stops early and goes on from its next link', async () => {
        const { page } = await import('./fhir/common.ts');
        const docs = Array.from({ length: 60 }, () => ({ _id: new mongoose.Types.ObjectId() })).sort((a, b) => String(a._id).localeCompare(String(b._id)));
        const find = async (ids, limit) => {
            const after = ids._id?.$gt ?? ids._id?.$gte;
            const from = after ? docs.filter((d) => (ids._id.$gt ? String(d._id) > String(after) : String(d._id) >= String(after))) : docs;
            return from.slice(0, limit);
        };
        // Only the 55th document gives a resource.
        const expand = async (batch) => new Map(batch.map((d) => [String(d._id), d === docs[54] ? [{ resourceType: 'Basic', id: 'hit' }] : []]));
        let cursor = null;
        const found = [];
        let pages = 0;
        do {
            const result = await page({ params: new Map(), count: 2, cursor }, find, expand);
            found.push(...result.resources.map((r) => r.id));
            cursor = result.next;
            pages += 1;
        } while (cursor && pages < 20);
        expect(found).toEqual(['hit']);
        expect(pages).toBeGreaterThan(1);
    });
});
