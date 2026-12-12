# Scopex roadmap and design decisions

This file records where Scopex is going and the decisions that later work must respect. Each phase gets its own detailed plan before work starts; this page is the summary those plans build on.

## Goal

A general-purpose, open-source laboratory information system (AGPL-3.0) that any lab can install. It:

- imports reports (CSV/Excel, HL7 files, PDF attachments);
- reads results from analyzers (ASTM and HL7, serial and TCP);
- prints its own specimen barcode labels;
- exchanges HL7 with EMRs (ORU^R01 out, ORM/OML orders in, file/SFTP export) and offers FHIR R4.

Scopex is not a certified medical device. Each lab validates its own installation (see the README).

## Architecture

```
Browser (React) ──HTTPS session──┐
EMR FHIR client ──HTTPS (OAuth)──┼──► Scopex API: one Express app  /api/v1/*, /fhir/r4/*
                                 │      runs as: Docker container (reference) | Vercel function (optional)
                                 │      MongoDB (replica set) · file storage adapter (disk | S3 | Vercel Blob)
                                 │      ▲ outbound HTTPS only, signed requests
Lab bridge (Node service) ──────────────┘   push: inbound messages/results · pull: jobs, config, order cache
  local durable queue (node:sqlite) · drivers: ASTM E1381/E1394 (serial|TCP), HL7 v2/MLLP
  EMR side: MLLP in (ORM^O01, OML^O21) / out (ORU^R01 + ACK), file drop, SFTP, LAN FHIR push
  label printers: ZPL to Zebra-type printers
```

- **Docker Compose is the reference install** (a lab server or any cloud). Vercel with MongoDB Atlas is also supported.
- **The API never holds a socket to lab devices.** Anything outbound to the lab or an EMR is an **outbox job** that the bridge leases and acknowledges. This works the same whether the API runs on Vercel, in the cloud, or in the lab, where the bridge can be another container in the same Compose file.
- **The bridge acknowledges analyzers and EMRs only after writing to its local queue**, so it works through internet outages.
- **Idempotency keys come from message content.** For HL7 that is the sender (MSH-3 and MSH-4), the control ID (MSH-10) and the send time (MSH-7); for ASTM, which has no control ID, it is the instrument and a hash of the records other than the header and terminator (analyzers renew the header time when they resend), within 10 minutes of the first copy; the same records later are processed again (an operator's resend, or QC with the same values on another day). Replays never duplicate results. Each pushed message also carries the bridge's own queue ID, so a push retried after a lost response returns the stored outcome.
- **No reliance on platform cron.** Expired outbox leases are reclaimed when the bridge pulls.

## Standing decisions

- **License AGPL-3.0.** CI checks that every production dependency's license is compatible (`scripts/check-licenses.mjs`).
- **Auth: better-auth**, self-hosted, no third-party identity service.
  - Email and password, admin-created users only.
  - Roles technician, verifier and admin.
  - Built-in rate limiting.
  - TOTP two-factor sign-in for verifiers and admins, with backup codes; devices are never remembered.
- **One Express app** serves Docker, local development and Vercel.
- **Storage adapter** chosen by environment variable: local disk (default), private Vercel Blob, S3-compatible later.
- **Our own HL7 v2, MLLP and ASTM codecs.** They are small, give exact control over framing and ACK timing, and are tested with fixtures.
- **Libraries:**
  - `serialport` for RS-232.
  - `papaparse` and `read-excel-file` for imports; npm `xlsx` is stale and has CVEs.
  - `@medplum/fhirtypes` for FHIR types.
  - `pino` with redaction: no patient data in logs.
  - `zod` for every API and bridge contract.
- **Configurable test catalogue.** Each lab defines its own panels, analytes, units, reference ranges, critical limits and LOINC codes. The six original report templates ship as an example catalogue.
- **Legacy records are never exported.** The free-text `FormSubmission` reports from before Phase 2 stay read-only under "Legacy reports" and are excluded from every HL7, FHIR and file output.
- **Released results are never edited in place.** A correction is a new version that goes through review again; the history is kept.
- **Two-person verification** by default: whoever entered a result cannot verify it. Admins can switch this off for one-person labs, and the switch is audited.
- **Monorepo and TypeScript (Phase 3).** npm workspaces: `packages/shared`, `packages/api`, `packages/web`, and `packages/bridge` from Phase 4.
  - Every new file is strict TypeScript; existing JavaScript is converted when a change touches it.
  - Development and tests run TypeScript directly (Node type stripping, the `source` export condition).
  - `npm run build` compiles `packages/shared` and `packages/api` to `dist/`, which Docker and Vercel run, because Vercel's function bundler doesn't carry `.ts` files.
- **Synthetic data only** in fixtures, screenshots and tests.
- **UI text lives in one place** (`packages/web/src/i18n/`), so the community can add languages.
- **Imports (Phase 3)** bring in three kinds of data:
  - **Results for existing orders.** Each row or message is matched by accession or specimen barcode. If the file names a patient, that patient must match the order's patient. Units must match the catalogue, with no conversion. Results land as a draft or awaiting review, never released, and the importing user counts as the person who entered them.
  - **Patients and orders in bulk.**
  - **Historical records** from an old system. These are admin-only and released directly, marked "Imported record" with the original verifier. The source file is kept with a hash the server worked out, dates are the collection day at noon in the lab's timezone, and a flag the file didn't give is worked out and marked as such. They are left out of the dashboard and hidden from the worklist unless asked for.
- **Historical records are not exported** by the HL7, FHIR or file interfaces unless an admin turns that on in lab settings (`exportHistorical`, off by default). The switch is audited. Every Phase 5 and 6 output must check it: an order with `source: 'historical'` goes out only when it is on.
- **HL7 messages are recorded once.** A `Message` is keyed by sender (MSH-3 and MSH-4), control ID (MSH-10) and send time (MSH-7). A replay is skipped; the same key with a different body is refused for someone to look at. Phase 5's MLLP listener uses the same model.
- **Lab bridge (Phase 4).**
  - **Pairing:** an admin adds a bridge and gets a one-time code (hashed, 15 minutes). The bridge makes an Ed25519 key pair and sends the public key with the code; Scopex stores only public keys.
  - **Every bridge request is signed** over method, path, timestamp, nonce and the body's SHA-256, checked against the raw bytes before parsing, with ±5 minutes of clock skew and nonces never reused. `/api/v1/bridge` is mounted before the app's JSON parser.
  - **The bridge's queue** is `node:sqlite` (WAL, `synchronous=FULL`). An analyzer gets its ACK only after the queue write; if that fails it gets AR, and the analyzer resends. Delivered messages lose their text after `RETENTION_DAYS` (7).
  - **The bridge polls** every 10 seconds (heartbeat, configuration), about 8,600 small calls a day. Configuration is cached, so the bridge starts and runs without Scopex.
  - **Messages from instruments are recorded on arrival**, because the analyzer has already been answered, then matched. Results that can't go to an order (no order, specimen not received, report already submitted, unknown code, unit mismatch, wrong patient) become **unmatched results**, which anyone can retry, send to an order by hand (the patient check still applies) or discard with a reason.
  - **Results land per instrument**, as a draft (default) or straight to review. Preliminary or incomplete results always stay drafts. The analyzer counts as the person who entered them, so any verifier can verify them. Units must match the catalogue. A rerun into a draft overwrites that result; after submission it goes to unmatched.
  - **QC samples** (by sample-ID prefix) are stored and never matched to a patient.
  - **The raw message text is admin only**, and opening it is audited. One audit row per push, with counts, never values.
  - **ASTM (Phase 4b).** The E1381 link layer is in the bridge: the frame that completes a message is acknowledged only after the message is stored, and a NAK makes the analyzer send it again. E1394 records are read by the API. A repeat is recognised by the instrument and its records, without the header time, which analyzers renew when they resend, within 10 minutes. QC samples are also recognised by action code `Q`. Serial ports use `serialport`, loaded only when an instrument needs it.
  - **ASTM host query (Phase 4b).** Answered by the bridge: Scopex is asked live (5 seconds), else the bridge's copy of open orders. A bridge gets only orders for tests in its host-query instruments' code maps, with the fields an analyzer needs. The poll carries a stamp, so the copy is fetched only when orders changed, at most once a minute. The codes asked for come from the code map, by one rule (whole-test codes, else result codes), so an order always asks for the same codes.
  - **ZPL label printing (Phase 4c).** Labels go to Zebra-compatible printers as ZPL over the printer's raw port (9100), through the bridge, as **outbox jobs**:
    - The bridge leases jobs when it polls. Jobs it holds but hasn't answered for are sent again at each poll (the answer may have been lost), and the bridge remembers which it already printed, so a lost answer doesn't print twice.
    - A lease not answered within 2 minutes goes back to pending. A printer failure is tried again after 30 seconds times the attempts so far. After 5 attempts the job fails and waits on the printers page for a retry. A job not printed within 15 minutes of being queued fails instead of printing late.
    - **The job stores the printer and specimen ids only.** The ZPL, with the patient's name, is built when the job is handed to the bridge and never stored (the plan said the payload would be cleared after printing; not storing it at all is stricter). The specimens actually sent are saved on the job, and `labelsPrinted` counts those, once, when the bridge says they printed.
    - Success means every byte reached the printer's socket and it closed without an error; Zebra printers send no acknowledgement, so paper and ribbon problems aren't seen.
    - **Text is escaped** with `^FH`: `^`, `~`, `_` and `\` become hex, so a name can't start a ZPL command. The barcode is Code 128 set C (`>;`), with bars at least 2 dots wide; a label too narrow for that is refused when the job is created.
    - Label content never goes to an outside renderer. The printer's built-in font prints Latin text; names in other scripts (Arabic, for example) need a downloaded font, which is not in Phase 4. The MRN and barcode digits always print.
    - Print jobs go only to a bridge that says it can print, so an older bridge doesn't hold them.
  - **Version skew.** The bridge reads its instruments one by one; an instrument a bridge doesn't understand is reported as unsupported, and the rest keep running.
  - **HL7 analyzer host query (Phase 5c).** QBP^Q11 is looked up as ASTM queries are (live, else the bridge's copy), answered RSP^K11 (QAK OK or NF), then the work is sent as OML^O33 in the analyzer's codes, as IHE LAW describes. Queries and the analyzer's ORL^O34 answers are never queued as results. Analyzers that expect the work inside the response, or use QRY^Q02, need an instrument profile first.
  - **SFTP export (Phase 5d).** `ssh2` on the bridge only. The bridge makes its own Ed25519 key and shows Scopex only the public key: no SFTP password is stored anywhere. The server's host key fingerprint is required and checked before login (no trust on first use). Write to a hidden temporary name, then rename; an existing target counts as delivered. SFTP results go only to bridges that report `emr-sftp`, so an older bridge never leases what it can't send.
- **Phase 7 standing decisions:**
  - **Health:** `/api/v1/health` is liveness and never touches the database; `/api/v1/health/ready` pings it with a 3 s limit and drives the Docker health check. Both say ok or not, nothing more, without signing in.
  - **Metrics** in the Prometheus text format at `/api/v1/metrics`, only with a `MONITORING_TOKEN` bearer (32+ characters) and absent without one; a session cookie never opens it. Counts, ages and admin-given names only, no new package.
  - **Retention (7e):** no scheduled deletion (there is no cron on Vercel, and deleting can't be undone): an admin runs it. The cutoff comes from the saved setting, never the request. An order's date is when its work ended (last release, cancellation), not `updatedAt`, so imported history counts from its own dates. Work goes in bounded steps, children before the order, so a run cut short is finished by the next. Audit rows stay: they name records by identifier only.
  - **Validation (7c):** requirements live in `docs/validation/requirements.json`, each traced to tests by file and name; `npm run validate` fails when a requirement has a failed or skipped test, no passing test, or a mapping that finds no test, and `validation.test.js` checks in CI that every file and name the requirements cite still exists. Mappings to regulations cite only text that was checked; ISO and CAP by topic.
  - **Capacity (7b):** one server handles about 100–150 audited requests a second, limited by writing the audit chain one row at a time with durable writes ([performance](performance.md)). Audit rows are never made optional or written after the response to go faster.
  - **Backups** are the platform's tools (`mongodump --oplog`, Atlas Cloud Backup), documented with a restore drill that ends with `audit:verify --expect` against a row recorded apart from the backup. `BETTER_AUTH_SECRET` and the bridges' data folders are part of what to keep.
- **Phase 6 standing decisions:**
  - **SMART Backend Services only**, at `/fhir/r4`: client_credentials with a JWT signed by the client (RS384 or ES384), verified with `node:crypto`: no JWT package. Only public keys pasted by an admin; Scopex never fetches a `jwks_uri` (no outbound requests a client controls).
  - **Opaque access tokens**, five minutes, stored as SHA-256 hashes with a TTL. No signing secret to manage; turning a client off, changing its keys or narrowing what it reads ends its tokens at once.
  - **Apart from `/api`.** No session cookie opens `/fhir`; no FHIR token opens `/api`.
  - **Strict search.** An unsupported parameter, modifier or repeated parameter is a 400 OperationOutcome, never ignored. Paging by a cursor on the id; no totals.
  - **What is exposed:** released results only (the last verified version); historical records only with `exportHistorical`; patients known only from historical records hidden likewise; legacy reports never. Patients carry the MRN, name, birth date and sex only.
  - **Audit:** one row per token and per read or search, with counts only.
  - **Resource shapes (6b):** a ServiceRequest is one test of an order (`<order>-<test>`); a DiagnosticReport is that test's released results; an Observation is one result, id `<report>-<hash of the result's key>`, stable through corrections (`corrected`, `meta.versionId`). Units are the catalogue's text and not claimed as UCUM; flags are already v3 interpretation codes.
  - **Bounded searches.** A search reads at most ten batches of records per request and then returns a short page with a `next` link, so a filter that can only be checked on the built resource (a date, a status) never walks the whole database in one request.
- **EMR interface (Phase 5).**
  - **Orders in (5a).** An **EMR interface** (`Endpoint`) belongs to a bridge, which listens for the EMR's ORM^O01 and OML^O21 over MLLP. As with analyzers, the EMR gets AA only after the bridge's queue write, so Scopex can never refuse a message afterwards: every message is recorded, and one that couldn't be used waits for someone (counted in the menu badge beside unmatched results), to be processed again after the cause is fixed, or set aside with a note.
    - One Scopex order per message; each test is keyed by `(interface, placer order number)` (`Order.placerKeys`, unique, built at startup), so a test sent again is never ordered twice and a later message with new tests makes a new order. A placer number already on another patient or test is never trusted, and a cancel must name the order's patient. Messages are deduplicated by the same content key as other HL7.
    - Test codes: the interface's code map, then the catalogue's codes. Patients: by MRN, with the same name and date-of-birth check as imports.
    - Cancels apply to whole orders only, and never once a result was released.
    - Only addresses on the interface's list may connect (the bridge closes others), and an optional MSH-3/MSH-4 check refuses other senders. MLLP has no encryption: hospital network or VPN.
    - EMR work goes only to bridges that report the `emr-orders` feature.
  - **Results out (5b).** When a test's results are released, a `Delivery` per interface that takes them is written **in the same transaction as the release**, so a release is never left unsent. An interface takes the results of its own orders, or of every order (`resultsOut.scope`); historical records only with `exportHistorical`, and legacy records never.
    - One ORU^R01 (v2.5.1, original acknowledgment mode) per test and report version: ORC/OBR carry the EMR's placer number and Scopex's accession, OBR-4 the EMR's code, one OBX per result with unit, range and flag; a correction is sent as `C`. The message is built when the bridge first gets it and kept as an outgoing `Message`, so every attempt sends the same control ID.
    - The bridge sends it over MLLP and waits for an ACK whose MSA-2 names that control ID (`AA`/`CA` done; `AE`/`AR` refused, at once), or writes `<control ID>.hl7` in a folder under its export folder (temporary file, then rename). Results go only to bridges that report `emr-results`, one at a time, apart from printing.
    - Retries happen when the bridge polls (no cron), waiting 30 s doubling to 10 minutes. Attempts are counted from the bridge's answers: no proper answer 10 times fails; an EMR that can't be reached is retried for 72 hours. Failed and refused results are listed under EMR interfaces and can be sent again (one, or all for an interface) with a new control ID; a newer version of the results supersedes what wasn't sent.
    - The EMR's text in a refusal may name the patient: it is kept for admins only and never logged or audited. Results that didn't arrive count in the menu badge.
    - `exportHistorical` is checked when results are queued, when the bridge is given them, and when they are sent again.
    - Moving an interface to another bridge moves what waits for it; turning results out off fails what waits, to be sent again later.
- **Imports never overwrite silently.** Imports merge into a draft and never blank values the file doesn't have. A row is skipped if the report changed since the preview. A row, order or message is recorded as done only when it imported successfully, so a failed one can be retried.

## Phases

| Phase | Goal | Status |
|---|---|---|
| 0 Open-source groundwork | License, docs, environment hygiene, CI | Done |
| 1 Foundation | Login, roles, audit log, storage adapter, single API, Docker Compose | Done |
| 2 Core LIS | 2a: catalogue, patients, orders, specimen barcodes and browser label printing. 2b: result entry, review → verify → release, corrections, printable patient report. 2c: two-factor sign-in, tamper-evident audit log | Done |
| 3 Imports + monorepo | 3a: workspaces and TypeScript with a `shared` package. 3b: CSV/XLSX mapping wizard for results and bulk orders, PDF attachments. 3c: HL7 file import, historical records | Done |
| 4 Bridge + analyzers | 4a: bridge service (also a Compose service), pairing and signed requests, HL7/MLLP analyzers, simulator, instruments, message log and unmatched results. 4b: ASTM over TCP and serial, host query. 4c: ZPL label printing through outbox jobs | Done |
| 5 EMR interface | 5a: ORM/OML orders in through the bridge. 5b: ORU^R01 out with ACK, retry and dead-letter handling; file export; resend. 5c: HL7 analyzer host query (QBP^Q11). 5d: SFTP export | Done |
| 6 FHIR R4 | 6a: SMART Backend Services auth, FHIR clients, CapabilityStatement, Patient. 6b: ServiceRequest, DiagnosticReport and Observation read and search | Done |
| 7 Release readiness | 7a: backup/restore guide and drill, readiness check, metrics. 7b: load test and capacity. 7c: validation toolkit. 7d: signed releases. 7e: records retention. Then the 1.0 release ([changelog](../CHANGELOG.md), [release notes](release-notes-1.0.md)) | In progress |

## Target data model

Built up over Phases 2–5:

- `patients`
- `panels` with their analytes (code, LOINC, units, reference ranges by sex and age, critical limits)
- `orders` (accession number; source manual, HL7, FHIR, import or legacy)
- `specimens` (barcode, container type, label printed at and by)
- `reports` (versioned; draft → awaiting review → released, with corrections; flags N/L/H/LL/HH/A)
- `instruments` and `bridges`
- `printers`
- `endpoints`
- `messages` (raw in and out, ACK status)
- `outbox`
- `unmatchedResults`
- `attachments`
- `auditLog` (append-only, hash-chained from Phase 2c)

## Specimen labels

- **Accession numbers** are `YYMMDD-NNNN`, from an atomic per-day counter in the lab's timezone.
- **One barcode per specimen container.** It is 12 digits: the accession plus a two-digit container index, encoded as Code 128 set C.
- **Phase 2** prints from the browser with label-sized print CSS. This works with any printer the operating system knows, including label printers.
- **Phase 4** adds direct ZPL printing through the bridge (Settings → Label printers), using the same label settings.
- **The label layout is configurable per lab.**

## Open items for later phases

- **Analyzer profiles**: the community adds per-instrument profiles in [`docs/instruments/`](instruments/README.md); the simulator covers development.
- **Validation toolkit (Phase 7c)**: Scopex can't be certified on a lab's behalf; it ships [what labs need to validate their own install](validation/README.md): requirements traced to the automated tests, `npm run validate` (an evidence report with install checks and a sign-off table), a CLIA mapping checked against 42 CFR 493 and ISO 15189 / CAP mapped by topic, and an honest account of [signatures and records](validation/electronic-records.md). Not in 7c: a signature step at verification (added in 7d), a records-retention setting (added in 7e), and a call log for critical results (not planned for v1.0).
- **Signed releases (Phase 7d)**: with the lab setting on (the default), verifying asks for the verifier's password after a statement of what signing means; the version keeps the signature's method, meaning and time, and the report says "Verified and signed by". Five wrong passwords in 15 minutes end the person's sessions. See [signatures and records](validation/electronic-records.md).
- **Records retention (Phase 7e)**: an optional retention period in Lab settings (whole years, 2 or more; empty keeps everything). Nothing is deleted on its own: an admin counts, then deletes with their password on the Records retention page, or runs `npm run purge -- --yes` on Docker. Finished orders whose work ended before the cutoff go with everything that hangs off them, then old messages, imports, documents, legacy reports and patients left with no orders; audit rows never. See [records](validation/electronic-records.md#what-scopex-keeps-and-deleting-old-records).
- **Data residency** is each lab's choice, through where it hosts Scopex.
