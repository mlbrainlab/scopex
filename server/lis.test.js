// @vitest-environment node
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { startTestApp } from './test-helpers.js';

// Patients, orders, specimens and the catalogue. All data is synthetic.
let ctx, agents, AuditLog, Patient, Order, Specimen, Counter, getSettings, labDay, barcodeFor;

beforeAll(async () => {
    ctx = await startTestApp();
    agents = ctx.agents;
    ({ default: AuditLog } = await import('./models/AuditLog.js'));
    ({ default: Patient } = await import('./models/Patient.js'));
    ({ default: Order } = await import('./models/Order.js'));
    ({ default: Specimen } = await import('./models/Specimen.js'));
    ({ default: Counter } = await import('./models/Counter.js'));
    ({ getSettings } = await import('./models/Settings.js'));
    ({ labDay, barcodeFor } = await import('./orders/numbers.js'));
    const loaded = await agents.admin.post('/api/v1/panels/examples');
    expect(loaded.status).toBe(200);
}, 120_000);

afterAll(async () => {
    await ctx?.stop();
});

const newPatient = { familyName: 'Testperson', givenName: 'Alex', dob: '1980-04-02', sex: 'F' };
let seq = 0;
const placeOrder = (agent, body) =>
    agent.post('/api/v1/orders').send({ patient: { ...newPatient, mrn: `T-${++seq}` }, panels: ['CBC'], ...body });

describe('access control', () => {
    const cases = [
        ['get', '/api/v1/orders', null, { anonymous: 401, technician: 200, verifier: 200, admin: 200 }],
        ['get', '/api/v1/patients', null, { anonymous: 401, technician: 200, verifier: 200, admin: 200 }],
        ['get', '/api/v1/panels', null, { anonymous: 401, technician: 200, verifier: 200, admin: 200 }],
        ['get', '/api/v1/settings', null, { anonymous: 401, technician: 200, verifier: 200, admin: 200 }],
        ['put', '/api/v1/settings', { labName: 'Test Lab' }, { anonymous: 401, technician: 403, verifier: 403, admin: 200 }],
        ['post', '/api/v1/panels/examples', null, { anonymous: 401, technician: 403, verifier: 403, admin: 200 }],
        ['patch', '/api/v1/panels/CBC', null, { anonymous: 401, technician: 403, verifier: 403, admin: 400 }],
        ['post', '/api/v1/patients', { familyName: 'Roleperson' }, { anonymous: 401, technician: 201, verifier: 201, admin: 201 }],
        ['post', '/api/v1/specimens/receive', { barcode: '000000000000' }, { anonymous: 401, technician: 404, verifier: 404, admin: 404 }],
    ];
    for (const [method, url, body, expected] of cases) {
        for (const [role, status] of Object.entries(expected)) {
            test(`${role} ${method.toUpperCase()} ${url} → ${status}`, async () => {
                let req = agents[role][method](url);
                if (body) req = req.send(body);
                expect((await req).status).toBe(status);
            });
        }
    }

    test('signed-out order creation is rejected', async () => {
        expect((await placeOrder(agents.anonymous)).status).toBe(401);
    });
});

describe('catalogue', () => {
    test('the example catalogue loads once', async () => {
        const list = await agents.technician.get('/api/v1/panels');
        expect(list.body.map((p) => p.code).sort()).toEqual(['BIOCHEM', 'BMA', 'CBC', 'CULT', 'SEMEN', 'STOOL']);
        const again = await agents.admin.post('/api/v1/panels/examples');
        expect(again.body.added).toEqual([]);
    });

    test('analytes can be deactivated but not removed', async () => {
        const cbc = (await agents.admin.get('/api/v1/panels')).body.find((p) => p.code === 'CBC');
        const { _id, code, createdAt, updatedAt, example, ...body } = cbc;
        const removed = await agents.admin.patch('/api/v1/panels/CBC').send({ ...body, analytes: body.analytes.slice(1) });
        expect(removed.status).toBe(400);
        expect(removed.body.removed).toEqual(['Hemoglobin']);

        const analytes = body.analytes.map((a) => (a.key === 'Basophiles' ? { ...a, active: false } : a));
        const ok = await agents.admin.patch('/api/v1/panels/CBC').send({ ...body, analytes });
        expect(ok.status).toBe(200);
        expect(ok.body.analytes.find((a) => a.key === 'Basophiles').active).toBe(false);
    });

    test('a new panel is validated', async () => {
        const bad = await agents.admin.post('/api/v1/panels').send({
            code: 'glu',
            name: 'Glucose',
            containerType: 'Serum tube (gold)',
            analytes: [{ key: 'Glucose', label: 'Glucose', type: 'numeric', refRanges: [{ low: 6, high: 4 }] }],
        });
        expect(bad.status).toBe(400);
        const good = await agents.admin.post('/api/v1/panels').send({
            code: 'glu',
            name: 'Glucose',
            containerType: 'Serum tube (gold)',
            analytes: [{ key: 'Glucose', label: 'Glucose', type: 'numeric', unit: 'mmol/L', refRanges: [{ low: 3.9, high: 5.5 }] }],
        });
        expect(good.status).toBe(201);
        expect(good.body.code).toBe('GLU');
        expect((await agents.admin.post('/api/v1/panels').send({ ...good.body, _id: undefined, createdAt: undefined, updatedAt: undefined })).status).toBe(409);
    });
});

describe('orders', () => {
    test('creates the patient, an accession number and one specimen per container', async () => {
        const res = await placeOrder(agents.technician, { panels: ['CBC', 'SEMEN', 'BIOCHEM', 'STOOL'], priority: 'urgent' });
        expect(res.status).toBe(201);
        const { order, patient, specimens } = res.body;
        expect(order.accession).toMatch(/^\d{6}-\d{4}$/);
        expect(order.priority).toBe('urgent');
        expect(order.createdBy.name).toBe('Test technician');
        expect(patient.familyName).toBe('Testperson');
        expect(patient.search).toBeUndefined();
        // SEMEN and BIOCHEM share a semen container.
        expect(specimens.map((s) => [s.index, s.containerType, s.panelCodes])).toEqual([
            [1, 'EDTA tube (lavender)', ['CBC']],
            [2, 'Semen container', ['SEMEN', 'BIOCHEM']],
            [3, 'Stool container', ['STOOL']],
        ]);
        expect(specimens[1].barcode).toBe(`${order.accession.replace('-', '')}02`);
        expect(specimens.every((s) => /^\d{12}$/.test(s.barcode))).toBe(true);
    });

    test('a patient without an MRN gets one', async () => {
        const res = await agents.technician.post('/api/v1/orders').send({ patient: { familyName: 'Nonumber' }, panels: ['STOOL'] });
        expect(res.status).toBe(201);
        expect(res.body.patient.mrn).toMatch(/^P-\d{6}$/);
    });

    test('50 orders placed at once get 50 different accession numbers', async () => {
        const patient = (await agents.technician.post('/api/v1/patients').send({ familyName: 'Parallel' })).body;
        const results = await Promise.all(
            Array.from({ length: 50 }, () => agents.technician.post('/api/v1/orders').send({ patientId: patient._id, panels: ['CBC'] })),
        );
        expect(results.map((r) => r.status)).toEqual(Array(50).fill(201));
        expect(new Set(results.map((r) => r.body.order.accession)).size).toBe(50);
    }, 60_000);

    test('a failed order leaves no patient, order or specimen behind', async () => {
        const settings = await getSettings();
        const day = labDay(new Date(), settings.timezone);
        const counter = await Counter.findById(`accession:${day}`).lean();
        const next = `${day}-${String((counter?.seq ?? 0) + 1).padStart(4, '0')}`;
        // Occupy the barcode the next order's first specimen will need.
        const blocker = await Order.create({ accession: 'blocker', patient: (await Patient.findOne())._id });
        await Specimen.create({ barcode: barcodeFor(next, 1), order: blocker._id, accession: 'blocker', index: 1, containerType: 'x' });

        const before = { patients: await Patient.countDocuments(), orders: await Order.countDocuments() };
        const res = await agents.technician.post('/api/v1/orders').send({ patient: { familyName: 'Rolledback', mrn: 'RB-1' }, panels: ['CBC'] });
        expect(res.status).toBe(409);
        expect(await Patient.exists({ mrn: 'RB-1' })).toBeNull();
        expect(await Order.exists({ accession: next })).toBeNull();
        expect({ patients: await Patient.countDocuments(), orders: await Order.countDocuments() }).toEqual(before);
    });

    test('unknown panels and missing patients are refused', async () => {
        expect((await placeOrder(agents.technician, { panels: ['NOPE'] })).status).toBe(400);
        expect((await agents.technician.post('/api/v1/orders').send({ panels: ['CBC'] })).status).toBe(400);
    });

    test('worklist search finds orders by patient name and accession', async () => {
        const created = (await placeOrder(agents.technician, { patient: { familyName: 'Findable', mrn: 'F-1' } })).body;
        const byName = await agents.verifier.get('/api/v1/orders').query({ q: 'findab' });
        expect(byName.body.map((o) => o.accession)).toEqual([created.order.accession]);
        expect(byName.body[0].patient.familyName).toBe('Findable');
        expect(byName.body[0].specimens).toEqual({ total: 1, received: 0, rejected: 0 });
        const byAccession = await agents.verifier.get('/api/v1/orders').query({ q: created.order.accession });
        expect(byAccession.body).toHaveLength(1);
        const ordered = await agents.verifier.get('/api/v1/orders').query({ status: 'ordered' });
        expect(ordered.body.every((o) => o.status === 'ordered')).toBe(true);
        expect((await agents.verifier.get('/api/v1/orders').query({ status: 'bogus' })).status).toBe(400);
    });
});

describe('specimens', () => {
    test('scan to receive accepts the printed form and moves the order along', async () => {
        const { order, specimens } = (await placeOrder(agents.technician)).body;
        const printed = `${order.accession} · 01`;
        expect((await agents.technician.get(`/api/v1/specimens/by-barcode/${encodeURIComponent(printed)}`)).body._id).toBe(specimens[0]._id);

        const first = await agents.technician.post('/api/v1/specimens/receive').send({ barcode: printed });
        expect(first.status).toBe(200);
        expect(first.body.specimen.status).toBe('received');
        expect(first.body.specimen.collectedAt).toBeTruthy();
        expect(first.body.patient.familyName).toBe('Testperson');

        const again = await agents.technician.post('/api/v1/specimens/receive').send({ barcode: specimens[0].barcode });
        expect(again.status).toBe(409);
        expect(again.body.code).toBe('already_received');

        const detail = await agents.technician.get(`/api/v1/orders/${order.accession}`);
        expect(detail.body.order.status).toBe('in_progress');
    });

    test('collect, reject and receive rules', async () => {
        const { specimens } = (await placeOrder(agents.technician)).body;
        const id = specimens[0]._id;
        const collected = await agents.technician.post(`/api/v1/specimens/${id}/collect`).send({ collectedAt: '2026-01-05T08:30:00Z' });
        expect(collected.body.status).toBe('collected');
        expect((await agents.technician.post(`/api/v1/specimens/${id}/collect`).send({})).status).toBe(409);
        expect((await agents.technician.post(`/api/v1/specimens/${id}/reject`).send({ reason: '' })).status).toBe(400);
        expect((await agents.technician.post(`/api/v1/specimens/${id}/reject`).send({ reason: 'Hemolysed' })).body.status).toBe('rejected');
        const receive = await agents.technician.post(`/api/v1/specimens/${id}/receive`);
        expect(receive.status).toBe(409);
        expect(receive.body.code).toBe('rejected');
    });

    test('specimens of a cancelled order cannot be received', async () => {
        const { order, specimens } = (await placeOrder(agents.technician)).body;
        expect((await agents.technician.post(`/api/v1/orders/${order.accession}/cancel`).send({ reason: 'Ordered twice' })).body.order.status).toBe(
            'cancelled',
        );
        const res = await agents.technician.post(`/api/v1/specimens/${specimens[0]._id}/receive`);
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('cancelled');
        expect((await agents.technician.post(`/api/v1/orders/${order.accession}/cancel`).send({ reason: 'Again' })).status).toBe(409);
    });

    test('label prints are counted', async () => {
        const { specimens } = (await placeOrder(agents.technician, { panels: ['CBC', 'STOOL'] })).body;
        const res = await agents.technician.post('/api/v1/specimens/labels-printed').send({ ids: specimens.map((s) => s._id) });
        expect(res.body.updated).toBe(2);
        expect((await Specimen.findById(specimens[0]._id)).labelsPrinted).toBe(1);
    });
});

describe('patients and settings', () => {
    test('patients are searchable by name and MRN, and duplicate MRNs are refused', async () => {
        const created = await agents.technician.post('/api/v1/patients').send({ familyName: 'Searchable', givenName: 'Sam', mrn: 'S-77' });
        expect(created.status).toBe(201);
        expect((await agents.technician.post('/api/v1/patients').send({ familyName: 'Other', mrn: 'S-77' })).status).toBe(409);
        expect((await agents.technician.get('/api/v1/patients').query({ q: 'sam' })).body.map((p) => p.mrn)).toContain('S-77');
        expect((await agents.technician.get('/api/v1/patients').query({ q: 'S-77' })).body).toHaveLength(1);
        const detail = await agents.technician.get(`/api/v1/patients/${created.body._id}`);
        expect(detail.body.patient.familyName).toBe('Searchable');
        const updated = await agents.technician.patch(`/api/v1/patients/${created.body._id}`).send({ phone: '555 0100' });
        expect(updated.body.phone).toBe('555 0100');
        expect((await agents.technician.post('/api/v1/patients').send({ familyName: 'Future', dob: '2999-01-01' })).status).toBe(400);
    });

    test('settings are validated and the two-person switch is audited', async () => {
        expect((await agents.admin.put('/api/v1/settings').send({ timezone: 'Mars/Olympus' })).status).toBe(400);
        expect((await agents.admin.put('/api/v1/settings').send({ unknown: true })).status).toBe(400);
        const off = await agents.admin.put('/api/v1/settings').send({ twoPersonVerification: false, label: { widthMm: 60 } });
        expect(off.body.twoPersonVerification).toBe(false);
        expect(off.body.label).toMatchObject({ widthMm: 60, heightMm: 25 });
        const row = await AuditLog.findOne({ action: 'settings.update', 'details.twoPersonVerification': false }).lean();
        expect(row.actor.role).toBe('admin');
        await agents.admin.put('/api/v1/settings').send({ twoPersonVerification: true });
    });

    test('audit rows name records, never patient details', async () => {
        const rows = await AuditLog.find({ entity: { $in: ['order', 'patient', 'specimen'] } }).lean();
        const actions = new Set(rows.map((r) => r.action));
        for (const a of ['order.create', 'order.read', 'order.list', 'order.cancel', 'patient.create', 'patient.read', 'patient.update', 'specimen.receive', 'specimen.reject', 'specimen.collect']) {
            expect(actions, a).toContain(a);
        }
        const text = JSON.stringify(rows);
        for (const secret of ['Testperson', 'Searchable', 'Hemolysed', 'Ordered twice', '555 0100', '1980-04-02']) expect(text).not.toContain(secret);
    });
});
