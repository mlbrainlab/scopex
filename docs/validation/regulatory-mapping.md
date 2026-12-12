# Regulatory mapping

Where Scopex helps a laboratory meet common requirements for laboratory information systems, with the [requirements](requirements.json) (IDs such as `RES-4`) that show it, and what remains the laboratory's responsibility. **This is not a claim of compliance or a certification.** Compliance depends on how a laboratory configures and uses Scopex, its own procedures and its own validation. Check the current text of each regulation and standard yourself.

## CLIA: 42 CFR Part 493 (United States)

Section numbers and wording were checked in December 2026 against the Cornell Legal Information Institute's copy of 42 CFR Part 493 (Subparts J and K), as the official eCFR site could not be read then. Verify against the current eCFR before relying on them.

| Section | What it requires (short) | How Scopex helps | Requirements | The lab's part |
|---|---|---|---|---|
| 493.1105 Retention requirements | Keep test requests, test records (with instrument printouts), and test reports (final, preliminary and corrected) or be able to retrieve them, at least 2 years; pathology reports 10 years; immunohematology per 21 CFR 606.160 | Nothing is deleted on its own; every released version stays retrievable; analyzer and EMR messages are kept. An optional retention period (2 years or more) lets an admin delete records past it; audit rows are never deleted | AUD-2, RES-5, INT-1, REC-1 | Set the retention period, if any, to at least what applies (10 years for pathology reports); back up and keep backups for the periods that apply ([operations](../operations.md)); keep paper requisitions; see [records](electronic-records.md) |
| 493.1231 Confidentiality of patient information | Keep patient information confidential through all phases of testing | Roles; sign-in for every patient read; two-factor sign-in for verifiers and admins; every read audited; no patient data in logs or metrics | ACC-1, ACC-3, AUD-1, AUD-3, OPS-1 | Accounts per person, removed when people leave; host security; who may read backups |
| 493.1232 Specimen identification and integrity | Positive identification and optimum integrity of each specimen from collection or receipt through reporting | One barcode per container, tied to the order and patient; scan to receive; rejection with a reason | ORD-1, ORD-2, ORD-3 | Labelling at collection; specimen handling SOPs |
| 493.1241 Test request | Written or electronic request from an authorised person with patient identity, sex, age or date of birth, tests, specimen source, collection date and time; (e) accurate entry into an LIS | Orders hold the patient (name, MRN, date of birth, sex), tests, clinician, priority; EMR orders are taken electronically, once per placer number | ORD-1, INT-2 | Keep requisitions; record the specimen source where your tests need it; written authorisation for oral requests within 30 days |
| 493.1242 Specimen submission, handling and referral | (b) Document the date and time a specimen is received | Receipt (and collection) time recorded per specimen and printed on the report | ORD-2, RES-6 | Written specimen policies |
| 493.1283 Test records | Positive specimen identification; receipt date and time; condition and disposition of unacceptable specimens; records and dates of testing, with who performed it | Specimen barcodes; receipt time; rejection reason; each result version records who entered, submitted and verified it, when, and from which analyzer; the audit log | ORD-2, RES-4, RES-5, AUD-1, INT-1 | Instrument maintenance and QC records outside Scopex |
| 493.1291(a) Test report: transmission | Results accurately and reliably sent from data entry, interfaced or manual, to the final report destination | Analyzer results acknowledged only once stored; delivered exactly once; EMR deliveries tracked until acknowledged, with failures listed | INT-1, INT-2, INT-5 | Verify each interface end to end at validation and after changes (see [PQ](README.md#3-performance-pq-your-configuration-your-way-of-working)) |
| 493.1291(c) Test report: content | Patient identification; lab name and address; report date; test; specimen source when appropriate; result with units or interpretation; condition and disposition of unacceptable specimens | The patient report shows patient name, MRN, date of birth, the lab's name and address (from lab settings), collection, receipt, verification and print times, each test, results with units, ranges and flags, and rejected specimens with the reason | RES-6 | Enter the lab's name and address in settings; check the report against your requirements, specimen source included |
| 493.1291(d) Reference intervals | Pertinent reference intervals available to the requester | Ranges by sex and age, as used for the patient, printed beside each result and sent in ORU and FHIR | RES-2, CAT-1, INT-5 | Verify the ranges (493.1253) |
| 493.1291(g) Critical values | Immediately alert the requester when a result is a panic or alert value | Critical limits per result; critical results flagged LL or HH in entry, review, report, HL7 and FHIR | RES-2 | **Phone or otherwise alert the requester and record it.** Scopex has no notification workflow or call log: record the call in the report comment or your own log |
| 493.1291(j) Retrievability | Reports retrievable | Every released version retrievable; the patient report can be printed again | RES-5, RES-6 | Backups |
| 493.1291(k) Corrected reports | Notify promptly, issue corrected reports, keep the original and the corrected report | A correction is a new version reviewed again; the original stays; the report says it replaces the earlier version, when, and why; corrections go to EMRs | RES-5, INT-2 | Notify the requester |
| 493.1251 Procedure manual | Procedures approved by the director, including how results are reported | | | Your SOPs, including Scopex use and downtime |
| 493.1253 Performance specifications | Verify or establish performance, reference intervals included, before reporting | Stores the ranges and limits you verified | CAT-1 | The verification itself |

## ISO 15189 (medical laboratories)

Mapped by topic, not clause number. Check the edition your accreditor uses (ISO 15189:2022 at the time of writing).

| Topic | How Scopex helps | Requirements | The lab's part |
|---|---|---|---|
| Laboratory information system: authorised access, protection from unauthorised change, data integrity | Roles, two-factor sign-in, audited reads and writes, tamper-evident audit log, optimistic locking on results | ACC-1…4, AUD-1…3, RES-3 | Access policy and reviews |
| LIS validated before use and after changes | Requirements traced to tests; `npm run validate` report | all | Your validation (IQ, OQ, PQ) and its approval |
| Interfaces and data transfer checked | Acknowledgements, exactly-once delivery, delivery tracking | INT-1, INT-2, INT-5 | End-to-end interface checks |
| Backup, recovery and downtime | Backup and restore guide with a drill, health checks and metrics | OPS-1 | Backup schedule, restore drills, downtime procedures |
| Sample identification and traceability | Barcodes per container, receipt and rejection records, analyzer source per result | ORD-1…3, INT-1 | Collection procedures |
| Release and reporting of results; authorised release | Verification by verifiers or admins; two-person verification; each release signed with the verifier's password; report content | RES-4, RES-6, RES-7 | Who is authorised to release |
| Critical results | Critical limits and flags | RES-2 | Communication procedure and records |
| Amended reports | Versions, reasons, original kept, marked on the report | RES-5 | Notification |
| Control of records; confidentiality | Nothing deleted on its own; an optional retention period with an audited, password-confirmed purge; audit log; no patient data in logs | AUD-1…3, REC-1 | Retention periods; backup access and how long backups are kept |

## CAP accreditation checklists

CAP's checklists (the Laboratory General checklist's computer and LIS requirements among them) are available to CAP participants. Topics they cover where Scopex provides evidence: user authentication and access levels; audit trails; system validation and revalidation after changes; interface verification; calculated and transmitted result accuracy; reference ranges and critical results on reports; corrected reports; data retention and retrieval; backup, recovery and downtime. Map your checklist's items to the rows above and to [`requirements.json`](requirements.json).
