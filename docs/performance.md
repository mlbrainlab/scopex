# Performance and load testing

## Running the load test

`scripts/load-test.mjs` measures a Scopex install with synthetic data. It needs only Node.js 22 or later.

```bash
npm run load-test -- --url http://localhost:4600 --orders 1000 --concurrency 20 --seconds 30
```

1. It signs in with the demo accounts, so it only works on an install with `DEMO_MODE=true`. **Never run it against an install with real patient data:** it adds orders, results and a FHIR client, and demo mode itself must never be on there. It refuses addresses other than `localhost`, `*.localhost` and `*.test` unless given `--allow-remote`.
2. It places `--orders` orders (CBC), collects, receives, enters and verifies each, and reports how many per second went through.
3. It registers a FHIR client with a key made at run time.
4. It runs each read scenario for `--seconds` with `--concurrency` requests in flight, and prints a table of request rate and latency (p50, p95, p99, max). `--only <text>` runs the scenarios whose name contains the text; `--out results.json` saves the numbers.

It exits with 1 when any request failed. Afterwards, run `npm run audit:verify` to check the audit log stayed intact under load.

## Results

One run on a developer laptop, Docker Compose (Scopex and MongoDB 8 on the same machine), with about 5,400 orders and released reports, 20 requests in flight, 30 s per scenario:

| Scenario | Req/s | p50 ms | p95 ms | p99 ms |
|---|---:|---:|---:|---:|
| Baseline: FHIR metadata (no database, no audit) | 9,038 | 2 | 4 | 5 |
| Baseline: readiness (database ping, no audit) | 9,697 | 2 | 4 | 5 |
| Worklist (completed orders) | 101 | 192 | 214 | 334 |
| Order page | 148 | 134 | 157 | 203 |
| Patient search by name | 113 | 136 | 179 | 1,019 |
| FHIR Patient by MRN | 104 | 194 | 219 | 274 |
| FHIR Observations of a patient | 80 | 194 | 795 | 1,402 |
| FHIR reports issued today (page of 50) | 97 | 204 | 228 | 353 |
| FHIR results dated today (page of 50) | 106 | 184 | 210 | 222 |
| FHIR LOINC 718-7 (page of 50) | 82 | 187 | 686 | 1,544 |
| FHIR results with a date nothing matches | 31 | 649 | 741 | 793 |

No request failed, and the audit log verified afterwards (82,622 rows). Seeding ran at about 16 orders a second through order, collection, receipt, entry and verification.

### What limits it: the audit log

Every read and write of patient data writes an audit row, and the request waits for it. The rows form a hash chain ([design](audit-log.md)), so one server writes them one at a time, each waiting for MongoDB to make it durable (about 6.5 ms on this machine). That caps one server at roughly 100–150 audited requests a second, whatever the request is: with 1 request in flight latency is about 10 ms, with 20 it is about 140 ms, at the same rate. Requests that don't touch patient data (the baselines) are not limited by it.

For a lab this is a lot: a busy lab with 50 people working at once makes a few requests a second. It matters for bulk exports: a data warehouse should page with `_count=200` rather than make many small requests.

With two servers on one database (as on Vercel, or behind a load balancer), they take turns at the chain: in a test they together reached about 177 requests a second with higher latency, with no audit row lost and the chain intact. Audit rows are never skipped to go faster.

### FHIR searches

- **Incremental pulls** (`DiagnosticReport?issued=ge…`, `ServiceRequest?authored=ge…`) use indexes, so asking for what's new is cheap however long the history: with nothing new, MongoDB reads no report at all.
- **`Observation?date=…`** can only be checked on the results themselves. A date that matches little makes each request read up to ten batches and return a short page with a `next` link (about 650 ms per page here); following `next` finishes the search. Prefer `DiagnosticReport?issued=…` and then the reports' results, or add `patient`.
- A search that skips most records never reads the whole database in one request: see [paging](fhir.md#patient).
