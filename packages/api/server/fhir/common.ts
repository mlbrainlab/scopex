import type { Request, Response } from 'express';
import type { Bundle, OperationOutcome, Resource } from '@medplum/fhirtypes';
import mongoose, { type Types } from 'mongoose';
import { config } from '../config.js';

// What every FHIR resource route shares: the base URL, errors as
// OperationOutcome, strict search parameters, paging and Bundles.

export const FHIR_JSON = 'application/fhir+json; charset=utf-8';
export const fhirBase = () => `${config.auth.baseURL.replace(/\/+$/, '')}/fhir/r4`;
export const tokenUrl = () => `${fhirBase()}/auth/token`;
// Patients' MRNs, as Scopex numbers them.
export const MRN_SYSTEM = 'urn:scopex:mrn';

export class FhirError extends Error {
    status: number;
    code: OperationOutcome['issue'][number]['code'];
    constructor(status: number, code: OperationOutcome['issue'][number]['code'], message: string) {
        super(message);
        this.status = status;
        this.code = code;
    }
}

export function outcome(code: OperationOutcome['issue'][number]['code'], text: string): OperationOutcome {
    return { resourceType: 'OperationOutcome', issue: [{ severity: 'error', code, diagnostics: text }] };
}

export function send(res: Response, status: number, body: Resource) {
    res.status(status).type(FHIR_JSON).set('Cache-Control', 'no-store').send(JSON.stringify(body));
}

// Parameters every search takes, besides its own.
const COMMON = ['_count', '_cursor', '_format'];
export const MAX_COUNT = 200;
const DEFAULT_COUNT = 50;

export interface Search {
    params: Map<string, string>;
    count: number;
    cursor: string | null;
}

// The search's parameters, from the query string and (for POST _search) a
// form body. Anything not supported is refused rather than ignored: a
// misspelt patient= must not return everyone. A parameter given twice is
// refused too (AND of two values isn't supported).
export function readSearch(req: Request, supported: readonly string[]): Search {
    const query = new URLSearchParams(req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?') + 1) : '');
    const body = typeof req.body === 'string' ? new URLSearchParams(req.body) : new URLSearchParams();
    const params = new Map<string, string>();
    for (const [name, value] of [...query, ...body]) {
        if (!supported.includes(name) && !COMMON.includes(name)) throw new FhirError(400, 'not-supported', `Search parameter not supported: ${name.slice(0, 60)}`);
        if (params.has(name)) throw new FhirError(400, 'not-supported', `Give ${name} once (use commas for any of several values)`);
        params.set(name, value);
    }
    const format = params.get('_format');
    if (format && !['json', 'application/json', 'application/fhir+json'].includes(format)) throw new FhirError(406, 'not-supported', 'Only JSON is offered');
    const countText = params.get('_count');
    const count = countText === undefined ? DEFAULT_COUNT : Number(countText);
    if (!Number.isInteger(count) || count < 1) throw new FhirError(400, 'invalid', '_count must be a whole number from 1');
    const cursor = params.get('_cursor') ?? null;
    if (cursor !== null && !/^[0-9a-f]{24}\.\d{1,4}$/.test(cursor)) throw new FhirError(400, 'invalid', 'Not a page this server made');
    params.delete('_count');
    params.delete('_cursor');
    params.delete('_format');
    return { params, count: Math.min(count, MAX_COUNT), cursor };
}

// A searchset Bundle, with a next link when there may be more.
export function searchset(type: string, search: Search, resources: Resource[], next: string | null): Bundle {
    const link = (cursor: string | null) => {
        const q = new URLSearchParams([...search.params, ['_count', String(search.count)], ...(cursor ? [['_cursor', cursor] as [string, string]] : [])]);
        return `${fhirBase()}/${type}?${q}`;
    };
    return {
        resourceType: 'Bundle',
        type: 'searchset',
        link: [{ relation: 'self', url: link(search.cursor) }, ...(next ? [{ relation: 'next', url: link(next) }] : [])],
        entry: resources.map((resource) => ({ fullUrl: `${fhirBase()}/${resource.resourceType}/${resource.id}`, resource, search: { mode: 'match' as const } })),
    };
}

export const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A token parameter (system|code, |code or code) as [system or undefined, code].
export function token(value: string): [string | undefined, string] {
    const bar = value.indexOf('|');
    return bar < 0 ? [undefined, value] : [value.slice(0, bar), value.slice(bar + 1)];
}

// Date search on a calendar date (YYYY-MM-DD strings compare as dates):
// eq (or none), ne, lt, le, gt, ge, with a full date, a year or a month.
export function dateFilter(value: string): Record<string, string> | { $regex: string } {
    const m = /^(eq|ne|lt|le|gt|ge)?(\d{4}(?:-\d{2}(?:-\d{2})?)?)$/.exec(value);
    if (!m) throw new FhirError(400, 'invalid', 'A date such as 1980-04-12, 1980-04 or 1980, with an optional prefix such as ge');
    const [, prefix = 'eq', date] = m as unknown as [string, string | undefined, string];
    if (prefix === 'eq') return date.length === 10 ? { $eq: date } : { $regex: `^${date}` };
    if (date.length !== 10) throw new FhirError(400, 'not-supported', 'Use a full date with lt, le, gt, ge or ne');
    return { [`$${prefix === 'le' ? 'lte' : prefix === 'ge' ? 'gte' : prefix}`]: date };
}

// Date search on an instant field: the day (or month, or year) given, in UTC.
export function instantFilter(value: string): Record<string, Date> {
    const m = /^(eq|lt|le|gt|ge)?(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?(T[0-9:.]+(?:Z|[+-]\d{2}:\d{2}))?$/.exec(value);
    if (!m) throw new FhirError(400, 'invalid', 'A date such as 2026-12-12 or 2026-12-12T08:00:00Z, with an optional prefix such as ge');
    const [, prefix = 'eq', y, mo, d, time] = m as unknown as [string, string | undefined, string, string | undefined, string | undefined, string | undefined];
    const start = time ? new Date(`${y}-${mo}-${d}${time}`) : new Date(Date.UTC(Number(y), mo ? Number(mo) - 1 : 0, d ? Number(d) : 1));
    if (Number.isNaN(start.getTime())) throw new FhirError(400, 'invalid', 'Not a date');
    const end = time ? new Date(start.getTime() + 1000) : new Date(Date.UTC(Number(y) + (mo ? 0 : 1), mo ? Number(mo) - 1 + (d ? 0 : 1) : 0, d ? Number(d) + 1 : 1));
    if (prefix === 'eq') return { $gte: start, $lt: end };
    if (prefix === 'lt') return { $lt: start };
    if (prefix === 'le') return { $lt: end };
    if (prefix === 'gt') return { $gte: end };
    return { $gte: start };
}

// One page of resources made from documents read in id order. Each
// document gives none (not to be shown), one or several resources (an
// order's tests, a report's results). The cursor is "<document id>.<index>":
// the next page starts at that resource of that document.
const MAX_BATCHES = 10;
export async function page<D extends { _id: Types.ObjectId }>(
    search: Search,
    find: (idFilter: Record<string, unknown>, limit: number) => Promise<D[]>,
    expand: (docs: D[]) => Promise<Map<string, Resource[]>>,
): Promise<{ resources: Resource[]; next: string | null }> {
    const out: Resource[] = [];
    const [startId, startIndex] = search.cursor ? search.cursor.split('.') : [null, '0'];
    let idFilter: Record<string, unknown> = startId ? { _id: { $gte: new mongoose.Types.ObjectId(startId) } } : {};
    let batches = 0;
    for (;;) {
        const limit = search.count + 1;
        const docs = await find(idFilter, limit);
        const made = await expand(docs);
        for (const doc of docs) {
            const list = made.get(String(doc._id)) ?? [];
            const from = String(doc._id) === startId ? Number(startIndex) : 0;
            for (let i = from; i < list.length; i++) {
                if (out.length === search.count) return { resources: out, next: `${String(doc._id)}.${i}` };
                out.push(list[i]!);
            }
        }
        if (docs.length < limit) return { resources: out, next: null };
        const last = docs.at(-1)!;
        // A search that skips most documents (a rare code, a date) stops
        // after so many and returns a short page: the next one goes on.
        if (++batches === MAX_BATCHES) return { resources: out, next: `${String(last._id)}.${(made.get(String(last._id)) ?? []).length}` };
        idFilter = { _id: { $gt: last._id } };
    }
}
