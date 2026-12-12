import { createHash } from 'node:crypto';
import mongoose, { type Types } from 'mongoose';
import type { CodeableConcept, DiagnosticReport, Observation, Quantity, Resource, ServiceRequest } from '@medplum/fhirtypes';
import { FLAGS } from '@scopex/shared/flags';
import Order from '../models/Order.js';
import Report, { releasedVersion as releasedOf } from '../models/Report.js';
import Specimen from '../models/Specimen.js';
import Panel from '../models/Panel.js';
import { getSettings } from '../models/Settings.js';
import { FhirError, instantFilter, page, token, type Search } from './common.ts';

// Orders and results. A ServiceRequest is one test (panel) of an order; a
// DiagnosticReport is that test's released results, and each result in it
// an Observation. Only released results are offered: the last verified
// version, so a correction under review still shows what was released
// before. Historical records only while the lab exports them.

export const SYSTEM = {
    accession: 'urn:scopex:accession',
    test: 'urn:scopex:test',
    analyte: 'urn:scopex:analyte',
    loinc: 'http://loinc.org',
};
const LAB: CodeableConcept = { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v2-0074', code: 'LAB', display: 'Laboratory' }] };
const LABORATORY: CodeableConcept = { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/observation-category', code: 'laboratory', display: 'Laboratory' }] };

// FHIR ids allow letters, digits, - and .: a test code's _ becomes . (test
// codes never hold a dot), and a result's key is hashed.
const testId = (orderId: unknown, code: string) => `${String(orderId)}-${code.replace(/_/g, '.')}`;
const keyId = (key: string) => createHash('sha256').update(key).digest('hex').slice(0, 16);
const parseTestId = (id: string) => (/^[0-9a-f]{24}-[A-Z0-9.-]{1,20}$/.test(id) ? { order: id.slice(0, 24), code: id.slice(25).replace(/\./g, '_') } : null);

const ref = (type: string, id: unknown) => ({ reference: `${type}/${String(id)}` });
const testCode = (code: string, name?: string | null): CodeableConcept => ({ coding: [{ system: SYSTEM.test, code, ...(name ? { display: name } : {}) }], ...(name ? { text: name } : {}) });

async function hidingHistorical() {
    return !(await getSettings()).exportHistorical;
}
const findOrders = (filter: Record<string, unknown>, limit = 0) => Order.find(filter).sort({ _id: 1 }).limit(limit).lean();
type OrderDoc = Awaited<ReturnType<typeof findOrders>>[number];
const findReports = (filter: Record<string, unknown>, limit = 0) => Report.find(filter).sort({ _id: 1 }).limit(limit).lean();
type ReportDoc = Awaited<ReturnType<typeof findReports>>[number];
type VersionDoc = ReportDoc['versions'][number];
type ValueDoc = VersionDoc['values'][number];
// The version the patient report shows: the last verified one.
const releasedVersion = (r: ReportDoc) => releasedOf(r) as VersionDoc | null;

// The orders among these that may be shown.
async function visibleOrders(ids: Types.ObjectId[]) {
    const hide = await hidingHistorical();
    const orders = await findOrders({ _id: { $in: ids } });
    return new Map(orders.filter((o) => !hide || o.source !== 'historical').map((o) => [String(o._id), o]));
}

const anyOf = (value: string) => value.split(',').map((v) => v.trim()).filter(Boolean);
// patient=<id>, patient=Patient/<id>, subject=Patient/<id>.
function patientIds(value: string) {
    const ids = anyOf(value).map((v) => v.replace(/^Patient\//, ''));
    if (ids.some((id) => !mongoose.isValidObjectId(id))) throw new FhirError(400, 'invalid', 'patient takes Patient ids');
    return ids.map((id) => new mongoose.Types.ObjectId(id));
}
function needValue(name: string, value: string) {
    if (!value) throw new FhirError(400, 'invalid', `${name} needs a value`);
}

// ---------- ServiceRequest ----------

export const SERVICE_REQUEST_SEARCH = ['_id', 'patient', 'subject', 'requisition', 'identifier', 'code', 'status', 'authored'];

const SR_STATUS: Record<string, ServiceRequest['status']> = { ordered: 'active', in_progress: 'active', completed: 'completed', cancelled: 'revoked' };

function toServiceRequests(o: OrderDoc, released: Set<string>, only?: (code: string) => boolean): ServiceRequest[] {
    return (o.panels ?? [])
        .filter((p) => p.code && (!only || only(p.code)))
        .map((p) => {
            const placer = (o.placerTests ?? []).find((t) => t.panel === p.code)?.placer;
            const status = o.status === 'cancelled' ? 'revoked' : released.has(`${String(o._id)}:${p.code}`) ? 'completed' : (SR_STATUS[o.status ?? 'ordered'] ?? 'active');
            return {
                resourceType: 'ServiceRequest',
                id: testId(o._id, p.code!),
                meta: { lastUpdated: new Date(o.updatedAt ?? o.createdAt ?? Date.now()).toISOString() },
                ...(placer && o.endpoint
                    ? { identifier: [{ type: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v2-0203', code: 'PLAC' }] }, system: `urn:scopex:emr:${String(o.endpoint)}`, value: placer }] }
                    : {}),
                requisition: { system: SYSTEM.accession, value: o.accession },
                status,
                intent: 'order',
                category: [LAB],
                priority: o.priority === 'urgent' ? 'urgent' : 'routine',
                code: testCode(p.code!, p.name),
                subject: ref('Patient', o.patient),
                ...(o.createdAt ? { authoredOn: new Date(o.createdAt).toISOString() } : {}),
                ...(o.clinician ? { requester: { display: o.clinician } } : {}),
            } satisfies ServiceRequest;
        });
}

// Which of these orders' tests have released results: "<order>:<code>".
async function releasedTests(orderIds: Types.ObjectId[]) {
    const reports = await Report.find({ order: { $in: orderIds }, 'versions.verifiedAt': { $exists: true } }, { order: 1, 'panel.code': 1 }).lean();
    return new Set(reports.map((r) => `${String(r.order)}:${r.panel?.code}`));
}

export async function readServiceRequest(id: string): Promise<ServiceRequest> {
    const parsed = parseTestId(id);
    const order = parsed ? (await visibleOrders([new mongoose.Types.ObjectId(parsed.order)])).get(parsed.order) : null;
    const [sr] = order ? toServiceRequests(order, await releasedTests([order._id]), (c) => c === parsed!.code) : [];
    if (!sr) throw new FhirError(404, 'not-found', `ServiceRequest/${id.slice(0, 64)} is not known`);
    return sr;
}

export async function searchServiceRequests(search: Search) {
    // Orders are found in the database; which of their tests match is
    // checked on each test.
    const and: Record<string, unknown>[] = [];
    const keep: ((sr: ServiceRequest) => boolean)[] = [];
    for (const [name, value] of search.params) {
        needValue(name, value);
        if (name === '_id') {
            const ids = anyOf(value);
            const parsed = ids.map(parseTestId).filter((t) => t !== null);
            and.push({ _id: { $in: parsed.map((t) => new mongoose.Types.ObjectId(t.order)) } });
            keep.push((sr) => ids.includes(sr.id!));
        } else if (name === 'patient' || name === 'subject') and.push({ patient: { $in: patientIds(value) } });
        else if (name === 'requisition') and.push({ accession: { $in: anyOf(value).map(token).filter(([s]) => !s || s === SYSTEM.accession).map(([, c]) => c) } });
        else if (name === 'identifier') {
            const placers = anyOf(value).map((v) => token(v)[1]);
            and.push({ 'placerTests.placer': { $in: placers } });
            keep.push((sr) => Boolean(sr.identifier?.some((i) => placers.includes(i.value!))));
        } else if (name === 'code') {
            const codes = anyOf(value).map(token).filter(([s]) => !s || s === SYSTEM.test).map(([, c]) => c);
            and.push({ 'panels.code': { $in: codes } });
            keep.push((sr) => codes.includes(sr.code!.coding![0]!.code!));
        } else if (name === 'status') {
            const statuses = anyOf(value);
            keep.push((sr) => statuses.includes(sr.status));
        } else if (name === 'authored') and.push({ createdAt: instantFilter(value) });
    }
    if (await hidingHistorical()) and.push({ source: { $ne: 'historical' } });
    const filter = and.length ? { $and: and } : {};
    return page(
        search,
        (ids, limit) => findOrders({ ...filter, ...ids }, limit),
        async (orders) => {
            const released = await releasedTests(orders.map((o) => o._id));
            return new Map(orders.map((o) => [String(o._id), toServiceRequests(o, released).filter((sr) => keep.every((k) => k(sr))) as Resource[]]));
        },
    );
}

// ---------- DiagnosticReport and Observation ----------

export const DIAGNOSTIC_REPORT_SEARCH = ['_id', 'patient', 'subject', 'code', 'issued', 'based-on', 'category', 'identifier'];
export const OBSERVATION_SEARCH = ['_id', 'patient', 'subject', 'code', 'category', 'based-on', 'date'];


interface Context {
    // When the specimens for each "<order>:<test>" were collected.
    collected: Map<string, Date>;
    loinc: Map<string, Map<string, string>>;
}

async function contextFor(reports: ReportDoc[]): Promise<Context> {
    const specimens = await Specimen.find({ order: { $in: reports.map((r) => r.order) }, collectedAt: { $exists: true } }, { order: 1, panelCodes: 1, collectedAt: 1 }).lean();
    const collected = new Map<string, Date>();
    for (const s of specimens) {
        for (const code of s.panelCodes ?? []) {
            const key = `${String(s.order)}:${code}`;
            const prev = collected.get(key);
            if (s.collectedAt && (!prev || s.collectedAt < prev)) collected.set(key, s.collectedAt);
        }
    }
    const codes = [...new Set(reports.map((r) => r.panel?.code).filter((c): c is string => Boolean(c)))];
    const panels = await Panel.find({ code: { $in: codes } }, { code: 1, analytes: 1 }).lean();
    const loinc = new Map(panels.map((p) => [p.code as string, new Map((p.analytes ?? []).filter((a) => a.loinc).map((a) => [a.key, a.loinc as string]))]));
    return { collected, loinc };
}

const statusOf = (n: number) => (n > 1 ? 'corrected' : 'final');

function toObservation(r: ReportDoc, v: VersionDoc, value: ValueDoc, ctx: Context): Observation | null {
    if (value.value == null || value.value === '') return null;
    const loinc = ctx.loinc.get(r.panel?.code ?? '')?.get(value.key);
    const collected = ctx.collected.get(`${String(r.order)}:${r.panel?.code}`);
    const quantity = (n: number | null | undefined): Quantity | undefined => (n == null ? undefined : { value: n, ...(value.unit ? { unit: value.unit } : {}) });
    const numeric = value.type === 'numeric' && typeof value.num === 'number';
    const range = value.refRange;
    return {
        resourceType: 'Observation',
        id: `${String(r._id)}-${keyId(value.key)}`,
        meta: { versionId: String(v.n), lastUpdated: new Date(v.verifiedAt!).toISOString() },
        status: statusOf(v.n),
        category: [LABORATORY],
        code: { coding: [...(loinc ? [{ system: SYSTEM.loinc, code: loinc, display: value.label ?? value.key }] : []), { system: SYSTEM.analyte, code: value.key, display: value.label ?? value.key }], text: value.label ?? value.key },
        subject: ref('Patient', r.patient),
        basedOn: [ref('ServiceRequest', testId(r.order, r.panel?.code ?? ''))],
        ...(collected ? { effectiveDateTime: collected.toISOString() } : {}),
        issued: new Date(v.verifiedAt!).toISOString(),
        ...(numeric
            ? { valueQuantity: { ...quantity(value.num)!, ...(value.comparator ? { comparator: value.comparator as Quantity['comparator'] } : {}) } }
            : { valueString: String(value.value) }),
        // Scopex flags are v3 interpretation codes; anything else is text.
        ...(value.flag
            ? { interpretation: [(FLAGS as readonly string[]).includes(value.flag) ? { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation', code: value.flag }] } : { text: value.flag }] }
            : {}),
        ...(range && (range.low != null || range.high != null || range.text)
            ? { referenceRange: [{ ...(range.low != null ? { low: quantity(range.low) } : {}), ...(range.high != null ? { high: quantity(range.high) } : {}), ...(range.text ? { text: range.text } : {}) }] }
            : {}),
    };
}

function toDiagnosticReport(r: ReportDoc, v: VersionDoc, observations: Observation[], ctx: Context): DiagnosticReport {
    const collected = ctx.collected.get(`${String(r.order)}:${r.panel?.code}`);
    return {
        resourceType: 'DiagnosticReport',
        id: String(r._id),
        meta: { versionId: String(v.n), lastUpdated: new Date(v.verifiedAt!).toISOString() },
        identifier: [{ system: SYSTEM.accession, value: `${r.accession}-${r.panel?.code}` }],
        basedOn: [ref('ServiceRequest', testId(r.order, r.panel?.code ?? ''))],
        status: statusOf(v.n),
        category: [LAB],
        code: testCode(r.panel?.code ?? '', r.panel?.name),
        subject: ref('Patient', r.patient),
        ...(collected ? { effectiveDateTime: collected.toISOString() } : {}),
        issued: new Date(v.verifiedAt!).toISOString(),
        result: observations.map((o) => ref('Observation', o.id)),
        ...(v.comment ? { conclusion: v.comment } : {}),
    };
}

// The reports among these that may be shown, with their released version.
async function shown(reports: ReportDoc[]) {
    const orders = await visibleOrders(reports.map((r) => r.order as Types.ObjectId));
    const ctx = await contextFor(reports);
    return reports.flatMap((r) => {
        const v = releasedVersion(r);
        if (!v?.verifiedAt || !orders.has(String(r.order))) return [];
        const observations = v.values.map((value) => toObservation(r, v, value, ctx)).filter((o): o is Observation => Boolean(o));
        return [{ r, v, observations, report: toDiagnosticReport(r, v, observations, ctx) }];
    });
}

const within = (range: Record<string, Date>, at: string | undefined) => {
    if (!at) return false;
    const t = new Date(at);
    return (!range.$gte || t >= range.$gte) && (!range.$lt || t < range.$lt);
};

const RELEASED = { 'versions.verifiedAt': { $exists: true } };

async function loadReport(id: string) {
    return mongoose.isValidObjectId(id) ? ((await findReports({ _id: id, ...RELEASED }, 1))[0] ?? null) : null;
}

export async function readDiagnosticReport(id: string): Promise<DiagnosticReport> {
    const r = await loadReport(id);
    const [one] = r ? await shown([r]) : [];
    if (!one) throw new FhirError(404, 'not-found', `DiagnosticReport/${id.slice(0, 64)} is not known`);
    return one.report;
}

export async function readObservation(id: string): Promise<Observation> {
    const m = /^([0-9a-f]{24})-([0-9a-f]{16})$/.exec(id);
    const r = m ? await loadReport(m[1]!) : null;
    const [one] = r ? await shown([r]) : [];
    const obs = one?.observations.find((o) => o.id === id);
    if (!obs) throw new FhirError(404, 'not-found', `Observation/${id.slice(0, 64)} is not known`);
    return obs;
}

// Filters on reports shared by both searches; what can only be checked on
// the resources themselves is returned as a test.
async function reportFilter(search: Search, kind: 'report' | 'observation') {
    const and: Record<string, unknown>[] = [RELEASED];
    const keep: ((o: Observation | DiagnosticReport) => boolean)[] = [];
    for (const [name, value] of search.params) {
        needValue(name, value);
        if (name === '_id') {
            const ids = anyOf(value);
            if (kind === 'report') and.push({ _id: { $in: ids.filter((id) => mongoose.isValidObjectId(id)) } });
            else {
                and.push({ _id: { $in: ids.map((id) => id.slice(0, 24)).filter((id) => mongoose.isValidObjectId(id)) } });
                keep.push((o) => ids.includes(o.id!));
            }
        } else if (name === 'patient' || name === 'subject') and.push({ patient: { $in: patientIds(value) } });
        else if (name === 'based-on') {
            const tests = anyOf(value).map((v) => parseTestId(v.replace(/^ServiceRequest\//, '')));
            if (tests.some((t) => !t)) throw new FhirError(400, 'invalid', 'based-on takes ServiceRequest ids');
            and.push({ $or: tests.map((t) => ({ order: new mongoose.Types.ObjectId(t!.order), 'panel.code': t!.code })) });
        } else if (name === 'category') {
            const ok = anyOf(value).some((v) => {
                const [, c] = token(v);
                return kind === 'report' ? c === 'LAB' : c === 'laboratory';
            });
            if (!ok) and.push({ _id: { $in: [] } });
        } else if (name === 'identifier' && kind === 'report') {
            // "<accession>-<test>": both may hold dashes, so the database
            // is asked for every accession it could start with, and the
            // whole identifier is compared on the report.
            const values = anyOf(value).map(token).filter(([s]) => !s || s === SYSTEM.accession).map(([, c]) => c);
            const prefixes = values.flatMap((v) => [...v.matchAll(/-/g)].map((m) => v.slice(0, m.index)));
            and.push({ accession: { $in: prefixes } });
            keep.push((o) => Boolean((o as DiagnosticReport).identifier?.some((i) => values.includes(i.value!))));
        } else if (name === 'issued' && kind === 'report') {
            // Any verified version on that day, then the released one's.
            const range = instantFilter(value);
            and.push({ versions: { $elemMatch: { verifiedAt: range } } });
            keep.push((o) => within(range, o.issued));
        } else if (name === 'date' && kind === 'observation') {
            const range = instantFilter(value);
            keep.push((o) => within(range, (o as Observation).effectiveDateTime ?? o.issued));
        } else if (name === 'code') {
            const tokens = anyOf(value).map(token);
            if (kind === 'report') and.push({ 'panel.code': { $in: tokens.filter(([s]) => !s || s === SYSTEM.test).map(([, c]) => c) } });
            else {
                // A LOINC code: the results the catalogue codes so; else a
                // result's own key.
                const loincs = tokens.filter(([s]) => s === SYSTEM.loinc || !s).map(([, c]) => c);
                const keys = tokens.filter(([s]) => s === SYSTEM.analyte || !s).map(([, c]) => c);
                const panels = loincs.length ? await Panel.find({ 'analytes.loinc': { $in: loincs } }, { analytes: 1 }).lean() : [];
                const loincKeys = panels.flatMap((p) => (p.analytes ?? []).filter((a) => a.loinc && loincs.includes(a.loinc)).map((a) => a.key));
                const all = [...new Set([...keys, ...loincKeys])];
                and.push({ 'versions.values.key': { $in: all } });
                keep.push((o) => (o as Observation).code.coding!.some((c) => (c.system === SYSTEM.loinc && loincs.includes(c.code!)) || (c.system === SYSTEM.analyte && keys.includes(c.code!))));
            }
        }
    }
    return { filter: { $and: and }, keep: (o: Observation | DiagnosticReport) => keep.every((k) => k(o)) };
}

export async function searchDiagnosticReports(search: Search) {
    const { filter, keep } = await reportFilter(search, 'report');
    return page(
        search,
        (ids, limit) => findReports({ ...filter, ...ids }, limit),
        async (reports) => new Map((await shown(reports)).filter((s) => keep(s.report)).map((s) => [String(s.r._id), [s.report as Resource]])),
    );
}

export async function searchObservations(search: Search) {
    const { filter, keep } = await reportFilter(search, 'observation');
    return page(
        search,
        (ids, limit) => findReports({ ...filter, ...ids }, limit),
        async (reports) => new Map((await shown(reports)).map((s) => [String(s.r._id), s.observations.filter(keep) as Resource[]])),
    );
}
