# Scopex

**An open-source laboratory information system (LIS)** for small and mid-sized labs: enter and review test results, connect analyzers, print specimen labels, and exchange results with EMRs over HL7 and FHIR.

> [!WARNING]
> **Scopex is not a certified medical device.** It is early-stage software under active development. Any lab that uses it for patient care is responsible for validating its own installation against the regulations that apply to it (for example ISO 15189, CLIA/CAP, or local health-authority rules) before clinical use.

## Status

What works today:

- Sign-in with roles (technician, verifier, admin) and an admin page for managing users; no public sign-up
- Test catalogue: tests with units, reference ranges by sex and age, critical limits and LOINC codes (an example catalogue is included; its values must be replaced with the lab's own validated ones)
- Patients, orders with accession numbers, specimens with Code 128 barcode labels printed from the browser, and scan-to-receive
- Result entry with L/H/LL/HH/A flags, review by a second person before release, and corrections as new versions that never overwrite a released one
- Printable patient report, marked when it was corrected
- Import from CSV or Excel: results for existing orders (matched by accession or barcode, merged into drafts) and new patients with orders in bulk, with a preview of every row before anything changes and a history of past imports ([sample files](docs/samples/))
- Import HL7 v2 result files (ORU^R01): each message is matched to its order and patient, and a message already imported is never imported twice
- Import historical records from an earlier system (admins): released as they were, marked "Imported record" on screen and in print, kept out of the dashboard, and not sent to other systems unless the lab turns that on
- Analyzers connected through a lab bridge, a small service on the lab network ([install](docs/install-bridge.md)): HL7 v2 over TCP (MLLP), results matched to their orders as drafts or straight to review, a message log, and unmatched results to retry, assign or discard; an analyzer simulator for testing ([instrument profiles](docs/instruments/README.md))
- EMR interfaces through the lab bridge: orders in from a hospital system (HL7 ORM^O01, OML^O21 over MLLP), each test kept by the EMR's placer number, and released results sent back (ORU^R01 over MLLP with acknowledgements, or files in a folder or on an SFTP server), corrections included, with retries and a list of what didn't arrive to send again
- FHIR R4 for other systems ([guide](docs/fhir.md)): read and search patients, ordered tests and released results (Patient, ServiceRequest, DiagnosticReport, Observation with LOINC codes), with SMART Backend Services sign-in (each system's own key pair, managed under Admin → FHIR clients)
- PDF attachments on orders, such as referrals or an outside lab's report, listed on the patient report
- Dashboard of tests ordered, results released and turnaround; old free-text reports stay read-only under "Legacy reports"
- Two-factor sign-in (authenticator app plus backup codes), required for verifiers and admins
- Tamper-evident audit log of sign-ins and of every read and write of patient data, with an integrity check ([design](docs/audit-log.md))
- Light and dark themes, responsive down to phone width

### Roadmap

| Phase | What it adds |
|---|---|
| 1 Foundation ✓ | Login and roles, audit log, durable file storage, Docker install |
| 2 Core LIS ✓ | Configurable test catalogue (units, reference ranges, LOINC), patients, orders, specimen barcodes and label printing, review → verify → release workflow, corrections, printable patient report, two-factor sign-in, tamper-evident audit log |
| 3 Imports | CSV/Excel import with column mapping, HL7 file import, PDF attachments |
| 4 Lab bridge ✓ | On-site service connecting analyzers over ASTM (E1381/E1394) and HL7 v2/MLLP, serial or TCP; analyzer simulator; Zebra (ZPL) label printing |
| 5 EMR interface ✓ | Orders in (ORM^O01, OML^O21), results out (ORU^R01) with acknowledgements and retries, file and SFTP export, HL7 analyzer host query |
| 6 FHIR R4 | Patient, ServiceRequest, DiagnosticReport and Observation read and search; SMART Backend Services |
| 7 Release readiness | Backup and restore, monitoring, validation toolkit, v1.0 |

The full roadmap and the design decisions behind it are in [docs/roadmap.md](docs/roadmap.md).

## Architecture

```
Browser ──HTTPS──► Scopex API (Express) ──► MongoDB, file storage
                        ▲
                        │ outbound HTTPS only
Lab bridge (on site) ───┘ ◄── analyzers (ASTM / HL7), EMR (HL7 MLLP, files), label printers
```

The web app and API run in Docker (the reference install) or on Vercel. Anything that needs a cable or a local network socket, such as analyzers, EMR interfaces and label printers, goes through a small bridge service on the lab network. The bridge only makes outbound connections and keeps a local queue, so it keeps working through internet outages.

## Install

- **[Docker](docs/install-docker.md)** (recommended): Scopex and MongoDB on one machine, in the lab or in the cloud.
- **[Vercel](docs/install-vercel.md)**: managed hosting with MongoDB Atlas and Vercel Blob.
- **[Lab bridge](docs/install-bridge.md)**: for analyzers, on Linux (Docker or systemd) or Windows.

Then see **[Operations](docs/operations.md)**: backups, restoring, health checks and monitoring, and **[Validating Scopex](docs/validation/README.md)**: requirements traced to tests, an evidence report (`npm run validate`), and how Scopex maps to CLIA, ISO 15189 and CAP. What changed between versions is in the **[changelog](CHANGELOG.md)**; before upgrading, read the **[1.0 release notes](docs/release-notes-1.0.md)**.

## Development

Requires Node.js 22.22 or newer and a MongoDB instance (for example `docker run -d -p 27017:27017 mongo:8`).

```bash
npm install
cp .env.example .env.local   # set BETTER_AUTH_SECRET; MONGO_URI defaults to localhost
npm run create-admin         # first account
npm run server               # API on port 4600
npm run dev                  # web app on http://localhost:3000, proxies /api to the API
```

Other scripts: `npm run build` (compiles `packages/shared` and `packages/api` to their `dist/` folders and outputs the web app to `build/`), `npm start` (serves the API and, with `SERVE_STATIC=true`, the built app; run `npm run build` first), `npm test` (Vitest; the API tests start a temporary MongoDB, which downloads a `mongod` binary on first run), `npm run typecheck` (TypeScript).

The repository is an npm workspace. Run every command from the repository root:

| Package | What it is |
|---|---|
| `packages/api` | The Express API (`server/`) and its command-line scripts (`scripts/`). Docker and Vercel run the compiled copy in `dist/`. |
| `packages/web` | The React app (`src/`), built with Vite. |
| `packages/shared` | TypeScript shared by the API, the web app and the bridge, such as result flagging, HL7 and the bridge contract. Development and tests read its source; `npm run build` compiles it to `dist/` for Docker and Vercel. |
| `packages/bridge` | The lab bridge (`npm run bridge -- …`) and the analyzer simulator (`npm run simulate -- …`). |

New code is written in strict TypeScript; existing JavaScript is converted when a change touches it.

**Tech stack:** React 19, React Router, Chart.js and Vite on the front end; Node.js, Express 5, Mongoose and [better-auth](https://www.better-auth.com) on the back end.

## Contributing

Contributions are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Please report security problems privately as described in [SECURITY.md](SECURITY.md), not in public issues.

## License

Scopex is licensed under the [GNU Affero General Public License v3.0](LICENSE). If you run a modified version of Scopex as a service for others, you must make your changes available to them under the same license.
