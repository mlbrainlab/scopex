# Changelog

All notable changes to Scopex. Versions follow [semantic versioning](https://semver.org/).

## 1.0.1 (2026-12-12)

### Added

- **Demo mode account switcher:** with `DEMO_MODE=true`, a *Demo mode* menu in the top bar switches between Demo Admin, Demo Technician and Demo Verifier in one click, without going back to the sign-in page.
- **Signing on a demo install:** when a test account signs a release or a purge, its public password is filled in, so visitors can try signing without knowing it.

## 1.0.0 (2026-12-12)

The first release meant for laboratories. Upgrading from a 0.x install: read [the release notes](docs/release-notes-1.0.md) first.

### Added

- **Core LIS:** test catalogue with units, reference ranges by sex and age, critical limits and LOINC codes; patients; orders with accession numbers; one barcode (Code 128) per specimen container; collection, receipt and rejection; result entry with flags; review, verification and release; corrections as new versions; a printable patient report.
- **Security:** roles (technician, verifier, admin); two-factor sign-in, required for verifiers and admins; a tamper-evident audit log of sign-ins, admin actions and reads and writes of patient records, checked with `npm run audit:verify`.
- **Signed releases:** with the lab setting on (the default), verifying asks for the verifier's password after a statement of what signing means; the signature is kept on the version and printed on the report.
- **Records retention:** an optional retention period, and a purge an admin runs (page or `npm run purge`); nothing is deleted on its own and audit rows never are.
- **Imports:** CSV and Excel results and bulk orders with a mapping wizard, HL7 result files, records from an earlier system, PDF attachments.
- **Lab bridge:** a small service on the lab network: analyzers over HL7 (MLLP) and ASTM (TCP and serial) with host query, ZPL label printers, and EMR interfaces (HL7 orders in, results out over MLLP, files or SFTP), reaching Scopex only over outbound HTTPS with signed requests.
- **FHIR R4:** Patient, ServiceRequest, DiagnosticReport and Observation, read and search, for systems that sign in with SMART Backend Services.
- **Operations:** readiness check (`/api/v1/health/ready`), Prometheus metrics (`/api/v1/metrics`, with `MONITORING_TOKEN`), a backup and restore guide with a drill, a load test (`npm run load-test`) and measured capacity.
- **Validation toolkit:** requirements traced to the automated tests, `npm run validate` (an evidence report to sign), and a mapping to CLIA, ISO 15189 and CAP topics.

### Not in 1.0

- Call log for critical results (labs record calls in the report comment or their own log).
- Statistics for quality control (Levey-Jennings charts) and auto-verification rules.
- A packaged Windows installer for the lab bridge.
