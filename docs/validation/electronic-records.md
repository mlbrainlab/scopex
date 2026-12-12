# Signatures and records

What Scopex records when people work, what it keeps and for how long, and what it doesn't do. Read this when your regulations or accreditor ask about electronic records and signatures (for example the US FDA's 21 CFR Part 11, if it applies to your lab: check with your quality or regulatory advisor).

## Verifying results

When a verifier (or admin) verifies results, Scopex records on that version of the results:

- **who**: the person's account (public sign-up is off and admins create accounts; your procedures should give each person their own and forbid sharing);
- **when**: the time, to the millisecond;
- **what**: the exact values verified, as a version that can no longer change;
- **who entered them**, and every person who saved that version, so two-person verification can refuse anyone of them;
- the **signature**, when the lab asks for one (below): how it was made (`password`), what it means (`reviewed_and_approved_for_release`) and when;
- an **audit row** (`report.verify`) in the tamper-evident audit log, naming the person, the order and the test, and whether the release was signed.

The patient report prints "Entered by … · Verified and signed by … · time" for each signed test ("Verified by" when unsigned).

How the person proved who they were: a password and, for verifiers and admins always, a code from an authenticator app (or a single-use backup code) at sign-in. Sessions last a working shift (12 hours, renewed hourly while used); devices are never remembered.

### Signing a release

With **Sign releases with a password** on (Lab settings; on by default, also for installs upgraded from earlier versions), verifying opens a signing step:

- it states what signing means: *"By signing, I confirm that I reviewed these results and approve their release"*, and names the person signing;
- the verifier enters their own password, for every release. The server checks it against the signed-in account; it is never stored, logged or written to the audit log;
- a wrong password is refused and recorded (`report.sign_failed`, with the attempts left). Five wrong passwords within 15 minutes end all that person's sessions (`auth.signed_out_after_failed_signatures`), and signing stays refused until the 15 minutes pass;
- checks that would refuse the release anyway (role, two-person verification, results changed meanwhile) come first and cost no attempt.

Turning signing off asks for confirmation and is recorded in the audit log, as is turning it back on. Releases made while it is off record `signed: false`.

Not signed this way: records imported from an earlier system (released there; marked as imported wherever shown) and results an analyzer sends (they still need a verifier's release).

### What Scopex does not do

- **The meaning is fixed.** Every signature means review and approval for release; there are no other meanings (such as authorship or responsibility) to choose from.
- **The password only.** The signature uses the password, not an authenticator code (sign-in already needs both for verifiers and admins).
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
