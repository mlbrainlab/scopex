# Validating Scopex in your lab

Regulators and accreditors expect a laboratory to validate the computer systems it uses for patient results before use and after each change. Scopex can't be validated or certified on your behalf: it doesn't know your tests, analyzers, interfaces or procedures. What it ships is what you need to do it efficiently and keep the evidence:

| | |
|---|---|
| [Requirements](requirements.json) | What Scopex is meant to do, each traced to the automated tests that check it |
| `npm run validate` | Runs every automated test, traces the results to the requirements, checks a running install, and writes a report to sign |
| [Regulatory mapping](regulatory-mapping.md) | Where Scopex helps with CLIA (42 CFR 493), ISO 15189 and CAP topics, and what remains your lab's to do |
| [Signatures and records](electronic-records.md) | What a verification records, what Scopex keeps and for how long, and what it doesn't do |
| [Operations](../operations.md) | Backups and a restore drill, monitoring |
| [Performance](../performance.md) | Measured capacity and the load test |

None of this is a certification or a claim of compliance. It is evidence for your own validation.

## A validation, step by step

The usual shape is installation, operational and performance qualification (IQ, OQ, PQ). Keep each step's records in your quality system.

### 1. Installation (IQ)

- Record what you installed: the Scopex version (shown by `GET /fhir/r4/metadata` and in `npm run validate`), where (Docker host or Vercel project), MongoDB version, and the settings in your `.env` or Vercel environment (never the secrets themselves).
- Check the install from a computer that can reach it:

  ```bash
  npm run validate -- --url https://lab.example.org --by "Your name, role"
  ```

  It runs the automated tests on that computer (from a checkout of the same version: `git checkout v<version>`) and checks the install: it answers and reaches its database, runs the version you tested, sends security headers, has demo mode off, and refuses patient data without signing in. It never signs in and sends no patient data.
- Confirm backups run and that a restore works: [restore drill](../operations.md#practise).

### 2. Operation (OQ): Scopex does what it says

The report from `npm run validate` is the OQ evidence for the software itself: each [requirement](requirements.json) with the tests that passed for it. Review it, then sign it (it has a sign-off table) and file it. Run it again for every new Scopex version you install.

### 3. Performance (PQ): your configuration, your way of working

This part is yours, on a test install with test data (demo mode is fine here, never on the live install):

- **Catalogue:** each test, its results, units, reference ranges (by sex and age) and critical limits match your verified procedures. Enter results at, just inside and just outside every limit and check the flags.
- **Reports:** print a report for each test type; check it against your requirements (patient identification, lab name and address, dates, units, ranges, flags, corrections, rejected specimens).
- **Labels:** print labels on your printers and scan them on your scanners and analyzers.
- **Analyzers:** for each analyzer, send results for known samples (including QC, out-of-range and flagged results) and compare what Scopex stores with the analyzer's printout. Test a host query if you use them. See [instrument profiles](../instruments/README.md).
- **EMR interfaces and FHIR:** send orders from the EMR and compare; release and correct results and check what the EMR shows, field by field. CLIA requires that results reach their destination accurately (42 CFR 493.1291(a)).
- **People and roles:** each person has their own account with the right role; verifiers and admins have two-factor sign-in; two-person verification and signing releases with a password are set as your procedures require, and your SOP states what signing means (the statement Scopex shows is in [signatures and records](electronic-records.md#signing-a-release)).
- **Retention:** if your rules set a maximum keeping time, the retention period in Lab settings matches it (and is at least what your minimum requires), and your procedure says who runs the purge, how often, and that a backup is taken first. Try it on the test install: count, delete, and check that what should stay stayed.
- **Procedures:** your SOPs say how Scopex is used, including what happens when it is down (paper requests and reports) and how critical results are phoned and recorded (see the [mapping](regulatory-mapping.md)).

### 4. Changes

Before each upgrade: read the release notes, run `npm run validate` on the new version, repeat the PQ checks the changes touch, and record it. After a change to your own setup (a new test, analyzer or interface), repeat the checks for that part.

## The report

`npm run validate` writes two files to `validation-reports/` (or `--out`):

- a Markdown report: the version, source commit (and whether it had local changes), Node.js and operating system, who ran it, each requirement with PASS or FAIL, the install checks, and a sign-off table;
- a JSON file with every test result, for your records.

It exits with 1 when anything failed, and says what: a failed test, or a requirement with no test found. Run it on a computer with Node.js 22 or later, from a checkout of the version you are validating, after `npm ci`. The tests use their own throwaway database and never touch an install.
