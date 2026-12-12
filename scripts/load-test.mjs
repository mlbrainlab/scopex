#!/usr/bin/env node
// Load test for a Scopex install in demo mode, with synthetic data only.
//
//   node scripts/load-test.mjs --url http://localhost:4600 [--orders 200]
//        [--concurrency 10] [--seconds 15] [--only <scenario text>] [--out results.json]
//
// It signs in with the demo accounts (so it only works with DEMO_MODE=true,
// which must never be on with real patient data), places, receives,
// enters and verifies --orders synthetic orders, registers a FHIR client
// with a key made here, then runs each read scenario for --seconds with
// --concurrency requests in flight and prints the latencies. Only local
// addresses unless --allow-remote. Nothing to install: Node 22+ only.
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { argv, exit } from 'node:process';

const args = Object.fromEntries(
    argv.slice(2).reduce((pairs, a, i, all) => (a.startsWith('--') ? [...pairs, [a.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? 'true' : all[i + 1]]] : pairs), []),
);
const base = (args.url ?? 'http://localhost:4600').replace(/\/$/, '');
const ORDERS = Number(args.orders ?? 200);
const CONCURRENCY = Number(args.concurrency ?? 10);
const SECONDS = Number(args.seconds ?? 15);
const run = Date.now().toString(36).toUpperCase();

const host = new URL(base).hostname;
const local = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(host) || host.endsWith('.localhost') || host.endsWith('.test');
if (!local && args['allow-remote'] !== 'true') {
    console.error(`Refusing to load-test ${host}: only local addresses, unless --allow-remote. Never point this at an install with real patient data.`);
    exit(2);
}

// ---------- HTTP with a cookie jar per account ----------

async function call(jar, method, path, body, headers = {}) {
    const res = await fetch(base + path, {
        method,
        headers: { Origin: base, ...(jar?.cookie ? { Cookie: jar.cookie } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
        body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
        redirect: 'manual',
    });
    if (jar) {
        const set = res.headers.getSetCookie?.() ?? [];
        if (set.length) {
            const cookies = new Map((jar.cookie ?? '').split('; ').filter(Boolean).map((c) => c.split(/=(.*)/s).slice(0, 2)));
            for (const c of set) {
                const [pair] = c.split(';');
                const [k, v] = pair.split(/=(.*)/s);
                cookies.set(k, v);
            }
            jar.cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
        }
    }
    const text = await res.text();
    let json = null;
    try {
        json = text ? JSON.parse(text) : null;
    } catch {
        /* not JSON */
    }
    return { status: res.status, body: json };
}
const must = (r, what, ok = [200, 201]) => {
    if (!ok.includes(r.status)) throw new Error(`${what}: ${r.status} ${JSON.stringify(r.body)?.slice(0, 200)}`);
    return r.body;
};

async function pool(items, n, fn) {
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
        while (next < items.length) await fn(items[next++]);
    }));
}

// ---------- Setup ----------

const demo = await call(null, 'GET', '/api/v1/demo/accounts');
if (demo.status !== 200) {
    console.error(`${base} isn't in demo mode (GET /api/v1/demo/accounts: ${demo.status}). Load-test a throwaway install with DEMO_MODE=true, never one with real patient data.`);
    exit(2);
}
const jars = {};
const passwords = {};
for (const a of demo.body.accounts) {
    jars[a.role] = {};
    passwords[a.role] = a.password;
    // Sign-in is rate limited: a run right after another waits its turn.
    for (let attempt = 1; ; attempt++) {
        const r = await call(jars[a.role], 'POST', '/api/auth/sign-in/email', { email: a.email, password: a.password });
        if (r.status !== 429 || attempt === 12) {
            must(r, `sign in ${a.role}`);
            break;
        }
        if (attempt === 1) console.log('Sign-in is rate limited; waiting…');
        await new Promise((resolve) => setTimeout(resolve, 5000));
    }
}

console.log(`Seeding ${ORDERS} synthetic orders (CBC), received, entered and verified, ${CONCURRENCY} at a time…`);
const CBC = { Hemoglobin: '13.1', 'Red blood cells': '4.5', Hematocrit: '40', MCV: '90', MCH: '30', MCHC: '34' };
const seeded = [];
const seedStart = performance.now();
await pool(
    Array.from({ length: ORDERS }, (_, i) => i),
    CONCURRENCY,
    async (i) => {
        const tech = jars.technician;
        const made = must(await call(tech, 'POST', '/api/v1/orders', { patient: { familyName: `Loadtest${run}`, givenName: `P${i}`, dob: '1980-01-01', sex: i % 2 ? 'M' : 'F', mrn: `LOAD-${run}-${i}` }, panels: ['CBC'] }), 'order');
        const acc = made.order.accession;
        const detail = must(await call(tech, 'GET', `/api/v1/orders/${acc}`), 'order detail');
        for (const s of detail.specimens) {
            if (s.status === 'awaiting_collection') must(await call(tech, 'POST', `/api/v1/specimens/${s._id}/collect`, {}), 'collect');
            must(await call(tech, 'POST', `/api/v1/specimens/${s._id}/receive`), 'receive');
        }
        must(await call(tech, 'POST', `/api/v1/reports/${acc}/CBC/submit`, { values: { ...CBC, Hemoglobin: (11 + (i % 60) / 10).toFixed(1) } }), 'submit');
        // Signed with the demo verifier's password, as the lab's setting may ask.
        must(await call(jars.verifier, 'POST', `/api/v1/reports/${acc}/CBC/verify`, { password: passwords.verifier }), 'verify');
        seeded.push({ accession: acc, patient: made.order.patient?._id ?? made.order.patient, mrn: `LOAD-${run}-${i}` });
    },
);
const seedSeconds = (performance.now() - seedStart) / 1000;
console.log(`Seeded in ${seedSeconds.toFixed(1)} s: ${(ORDERS / seedSeconds).toFixed(1)} orders/s through order, receive, entry and verification.`);

// A FHIR client with a key made here.
const pair = generateKeyPairSync('ec', { namedCurve: 'P-384' });
const jwk = { ...pair.publicKey.export({ format: 'jwk' }), alg: 'ES384', kid: randomUUID() };
const client = must(await call(jars.admin, 'POST', '/api/v1/fhir-clients', { name: `Load test ${run}`, jwks: JSON.stringify({ keys: [jwk] }), resources: ['Patient', 'ServiceRequest', 'DiagnosticReport', 'Observation'] }), 'FHIR client');
const tokenUrl = (await call(null, 'GET', '/fhir/r4/.well-known/smart-configuration')).body.token_endpoint;
let token = null;
let tokenAt = 0;
async function fhirToken() {
    if (token && Date.now() - tokenAt < 240_000) return token;
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const head = `${b64({ alg: 'ES384', typ: 'JWT', kid: jwk.kid })}.${b64({ iss: client.clientId, sub: client.clientId, aud: tokenUrl, exp: Math.floor(Date.now() / 1000) + 240, jti: randomUUID() })}`;
    const assertion = `${head}.${sign('sha384', Buffer.from(head), { key: pair.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
    const form = new URLSearchParams({ grant_type: 'client_credentials', scope: 'system/*.rs', client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: assertion });
    const res = await fetch(`${base}/fhir/r4/auth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form });
    token = must({ status: res.status, body: await res.json() }, 'FHIR token').access_token;
    tokenAt = Date.now();
    return token;
}
await fhirToken();
const fhir = async (path) => call(null, 'GET', `/fhir/r4${path}`, undefined, { Authorization: `Bearer ${await fhirToken()}` });

// ---------- Scenarios ----------

const pick = () => seeded[Math.floor(Math.random() * seeded.length)];
const today = new Date().toISOString().slice(0, 10);
const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
const scenarios = [
    ['Baseline: FHIR metadata (no database, no audit)', () => call(null, 'GET', '/fhir/r4/metadata')],
    ['Baseline: readiness (database ping, no audit)', () => call(null, 'GET', '/api/v1/health/ready')],
    ['Worklist (completed orders)', () => call(jars.technician, 'GET', '/api/v1/orders?status=completed')],
    ['Order page', () => call(jars.technician, 'GET', `/api/v1/orders/${pick().accession}`)],
    ['Patient search by name', () => call(jars.technician, 'GET', `/api/v1/patients?q=${encodeURIComponent(`loadtest${run.toLowerCase()} p${Math.floor(Math.random() * ORDERS)}`)}`)],
    ['FHIR Patient by MRN', () => fhir(`/Patient?identifier=${pick().mrn}`)],
    ['FHIR Observations of a patient', () => fhir(`/Observation?patient=${pick().patient}`)],
    ['FHIR reports issued today (page of 50)', () => fhir(`/DiagnosticReport?issued=ge${today}&_count=50`)],
    ['FHIR results dated today (page of 50)', () => fhir(`/Observation?date=ge${today}&_count=50`)],
    ['FHIR LOINC 718-7 (page of 50)', () => fhir('/Observation?code=http://loinc.org|718-7&_count=50')],
    ['FHIR incremental pull with nothing new (issued since tomorrow)', () => fhir(`/DiagnosticReport?issued=ge${tomorrow}&_count=50`)],
    ['FHIR results with a date nothing matches', () => fhir('/Observation?date=lt2001-01-01&_count=50')],
];

const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? 0;
const results = [];
const chosen = args.only ? scenarios.filter(([name]) => name.toLowerCase().includes(String(args.only).toLowerCase())) : scenarios;
for (const [name, fn] of chosen) {
    const times = [];
    let errors = 0;
    const firstError = [];
    const end = performance.now() + SECONDS * 1000;
    await Promise.all(
        Array.from({ length: CONCURRENCY }, async () => {
            while (performance.now() < end) {
                const t = performance.now();
                try {
                    const r = await fn();
                    if (r.status !== 200) {
                        errors += 1;
                        if (!firstError.length) firstError.push(`${r.status} ${JSON.stringify(r.body)?.slice(0, 120)}`);
                    }
                } catch (err) {
                    errors += 1;
                    if (!firstError.length) firstError.push(err.message);
                }
                times.push(performance.now() - t);
            }
        }),
    );
    times.sort((a, b) => a - b);
    const row = { scenario: name, requests: times.length, errors, perSecond: times.length / SECONDS, p50: pct(times, 50), p95: pct(times, 95), p99: pct(times, 99), max: times.at(-1) ?? 0, firstError: firstError[0] };
    results.push(row);
    console.log(`${name}: ${row.requests} requests, ${row.errors} errors, p95 ${row.p95.toFixed(0)} ms${row.firstError ? ` (first error: ${row.firstError})` : ''}`);
}

const ms = (v) => v.toFixed(0);
console.log(`\nScopex load test, ${new Date().toISOString()}: ${base}, ${ORDERS} orders seeded, ${CONCURRENCY} in flight, ${SECONDS} s per scenario\n`);
console.log('| Scenario | Requests | Errors | Req/s | p50 ms | p95 ms | p99 ms | Max ms |');
console.log('|---|---:|---:|---:|---:|---:|---:|---:|');
for (const r of results) console.log(`| ${r.scenario} | ${r.requests} | ${r.errors} | ${r.perSecond.toFixed(1)} | ${ms(r.p50)} | ${ms(r.p95)} | ${ms(r.p99)} | ${ms(r.max)} |`);
if (args.out) writeFileSync(args.out, JSON.stringify({ at: new Date().toISOString(), base, orders: ORDERS, concurrency: CONCURRENCY, seconds: SECONDS, seedSeconds, results }, null, 2));
exit(results.some((r) => r.errors) ? 1 : 0);
