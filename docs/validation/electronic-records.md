# Signatures and records

What Scopex records when people work, what it keeps and for how long, and what it doesn't do. Read this when your regulations or accreditor ask about electronic records and signatures, for example the US FDA's 21 CFR Part 11 where it applies to your lab (it applies to records an FDA regulation requires, so many clinical labs working only under CLIA are outside it; blood establishments and labs working for clinical-trial sponsors often are not).

## Verifying results

When a verifier (or admin) verifies results, Scopex records on that version of the results:

- **who**: the person's account (each person has their own; accounts are never shared and public sign-up is off);
- **when**: the time, to the millisecond;
- **what**: the exact values verified, as a version that can no longer change;
- **who entered them**, and every person who saved that version, so two-person verification can refuse anyone of them;
- an **audit row** (`report.verify`) in the tamper-evident audit log, naming the person, the order and the test.

The patient report prints "Entered by … · Verified by … · time" for each test.

How the person proved who they were: a password and, for verifiers and admins always, a code from an authenticator app (or a single-use backup code) at sign-in. Sessions last a working shift (12 hours, renewed hourly while used); devices are never remembered.

### What Scopex does not do

- **No signature step at verification.** Scopex doesn't ask for the password or a code again at the moment of verifying. The signing person is the one signed in, as shown on every screen. If your rules need a separate signing action (Part 11's "both components" at the first signing of a session, for example), say so: it is not in this version.
- **No stated meaning beyond "verified".** The meaning of a verification is your procedure's. Write it into your SOP (for example: "Verifying in Scopex means I reviewed and approve the results for release").
- **No cryptographic signature on each record.** Integrity rests on access control and the tamper-evident audit log ([design](../audit-log.md)), not on per-record signatures.

## What Scopex keeps

Scopex deletes no patient, order, specimen, result version, report, attachment, message or audit row. There is no retention setting and no automatic purge: records stay until the lab removes them from the database itself. Released results are never changed; a correction adds a new version.

This meets the minimum periods in CLIA (42 CFR 493.1105: at least 2 years for requests, records and reports, 10 for pathology reports) as long as the database and its backups are kept that long. If your rules also set a **maximum** (data protection law, for example), Scopex has no way to delete old records yet: plan for it with your database administrator, and keep the audit log's integrity in mind (deleting audit rows breaks the chain by design).

## What expires on its own

None of these are patient records:

| What | Kept for |
|---|---|
| Sign-in sessions | 12 hours, renewed while in use |
| Bridge pairing codes | 15 minutes, used once |
| Bridge request nonces (replay protection) | 15 minutes |
| FHIR access tokens | 5 minutes |
| FHIR client assertion IDs (replay protection) | 15 minutes |
| On the lab bridge's computer: the text of messages already delivered to Scopex | 7 days (`RETENTION_DAYS`); Scopex keeps its own copy |

Admins can delete saved column mappings for imports (templates, not data). Two-factor sign-in data is removed when an admin resets a person's two-factor sign-in.

## The audit log

Sign-ins (failed ones too), admin actions, and every read and write of patient data are recorded with who, when and what: record identifiers and counts, never names, values or comments. The rows form a hash chain that shows any change, removal or insertion; `npm run audit:verify` checks it, and with a row recorded earlier (`--expect`) it also catches a rewrite of the whole chain. See [the design](../audit-log.md) and [operations](../operations.md).
