# Scopex

**An open-source laboratory information system (LIS)** for small and mid-sized labs: enter and review test results, connect analyzers, print specimen labels, and exchange results with EMRs over HL7 and FHIR.

> [!WARNING]
> **Scopex is not a certified medical device.** It is early-stage software under active development. Any lab that uses it for patient care is responsible for validating its own installation against the regulations that apply to it (for example ISO 15189, CLIA/CAP, or local health-authority rules) before clinical use.

## Status

Scopex is being built in phases. What works today:

- Lab orders worklist and result entry for configurable report templates (six demo templates included)
- File attachments on reports
- Dashboard with reports by test, reports over time, and a searchable report list
- Light and dark themes, responsive down to phone width

### Roadmap

| Phase | What it adds |
|---|---|
| 1 Foundation | Login and roles, audit log, durable file storage, Docker install |
| 2 Core LIS | Configurable test catalogue (units, reference ranges, LOINC), patients, orders, specimen barcodes and label printing, review → verify → release workflow, corrections |
| 3 Imports | CSV/Excel import with column mapping, HL7 file import, PDF attachments |
| 4 Lab bridge | On-site service connecting analyzers over ASTM (E1381/E1394) and HL7 v2/MLLP, serial or TCP; analyzer simulator; Zebra (ZPL) label printing |
| 5 EMR interface | Orders in (ORM^O01, OML^O21), results out (ORU^R01) with acknowledgements and retries, file and SFTP export |
| 6 FHIR R4 | Patient, ServiceRequest, DiagnosticReport and Observation APIs |
| 7 Release readiness | Backup and restore, monitoring, validation toolkit, v1.0 |

## Architecture

```
Browser ──HTTPS──► Scopex API (Express) ──► MongoDB, file storage
                        ▲
                        │ outbound HTTPS only
Lab bridge (on site) ───┘ ◄── analyzers (ASTM / HL7), EMR (HL7 MLLP, files), label printers
```

The web app and API run in Docker (the reference install) or on Vercel. Anything that needs a cable or a local network socket, such as analyzers, EMR interfaces and label printers, goes through a small bridge service on the lab network. The bridge only makes outbound connections and keeps a local queue, so it keeps working through internet outages.

## Development

Requires Node.js 22.22 or newer and a MongoDB instance.

```bash
npm install
cp .env.example .env.local   # then edit MONGO_URI if needed
npm run server               # API on port 4600
npm run dev                  # web app on http://localhost:3000, proxies /api to the API
```

Other scripts: `npm run build` (outputs to `build/`), `npm test` (Vitest).

**Tech stack:** React 19, React Router, Chart.js and Vite on the front end; Node.js, Express 5 and Mongoose on the back end.

## Contributing

Contributions are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Please report security problems privately as described in [SECURITY.md](SECURITY.md), not in public issues.

## License

Scopex is licensed under the [GNU Affero General Public License v3.0](LICENSE). If you run a modified version of Scopex as a service for others, you must make your changes available to them under the same license.
