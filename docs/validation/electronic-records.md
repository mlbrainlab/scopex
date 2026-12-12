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
- a wrong password is refused and recorded (`signature.failed`, with the attempts left). Five wrong passwords within 15 minutes end all that person's sessions (`auth.signed_out_after_failed_signatures`), and signing stays refused until the 15 minutes pass;
- checks that would refuse the release anyway (role, two-person verification, results changed meanwhile) come first and cost no attempt.

Turning signing off asks for confirmation and is recorded in the audit log, as is turning it back on. Releases made while it is off record `signed: false`.

Not signed this way: records imported from an earlier system (released there; marked as imported wherever shown) and results an analyzer sends (they still need a verifier's release).

### What Scopex does not do

- **The meaning is fixed.** Every signature means review and approval for release; there are no other meanings (such as authorship or responsibility) to choose from.
- **The password only.** The signature uses the password, not an authenticator code (sign-in already needs both for verifiers and admins).
- **No cryptographic signature on each record.** Integrity rests on access control and the tamper-evident audit log ([design](../audit-log.md)), not on per-record signatures.

## What Scopex keeps, and deleting old records

Released results are never changed; a correction adds a new version. Nothing is deleted on its own: by default every patient, order, specimen, result version, report, document and message is kept for ever.

A lab whose rules set a **maximum** keeping time (data protection law, for example) sets **Keep records for (years)** in Lab settings (2 or more; CLIA's minimum is 2 years, 10 for pathology reports, 42 CFR 493.1105) and has an admin delete what is past it on the **Records retention** page, or with `npm run purge -- --yes` on a Docker install. Both first count what would go; deleting needs the admin's password (the same check, attempt limit and audit as [signing a release](#signing-a-release)).

**What goes:** an order whose work ended before the cutoff (the latest of its last release, its cancellation or rejection, a document added to it and results sent to an EMR), with its results and all their versions, specimens, documents and their files, EMR deliveries, the messages that named it, unmatched results and import rows. Then, by their own age: messages for no order left (unmatched, QC, duplicates), resolved or discarded unmatched results, finished label print jobs, imports with no order left and their kept files, documents attached to nothing, legacy reports, and patients with no orders left whose record is itself older than the cutoff.

**What stays, however old:**

- orders still in progress, orders with results not yet released (an open correction, for example), and orders whose results are still being sent to an EMR. On a cancelled order, results that were never going to be released don't keep it;
- a message or import file that also names an order that stays: it goes with the last of its orders;
- the **audit log**, always. Its rows name records by identifier (an order's accession number, a patient's internal record id; never a name, MRN or result), so the chain stays whole; after a purge those identifiers point at nothing in Scopex, only at backups made before it. Each purge is recorded: who started it, the cutoff, and what was deleted in counts only.

**What a purge doesn't reach:** backups made before it (restoring one brings the records back: keep backups no longer than your rules allow), and copies other systems hold (EMRs, FHIR clients, the lab bridge's own 7-day queue). Once an order is deleted, an EMR could send the same placer number again and Scopex would take it as a new order.

A purge works in steps and can be run again: if one stops part way (a timeout, a restart), the next run carries on.

## What expires on its own

None of these are patient records:

| What | Kept for |
|---|---|
| Sign-in sessions | 12 hours, renewed while in use |
| Bridge pairing codes | 15 minutes, used once |
| Bridge request nonces (replay protection) | 15 minutes |
| FHIR access tokens | 5 minutes |
| FHIR client assertion IDs (replay protection) | 15 minutes |
| Failed signing passwords (the attempt limit) | 15 minutes; cleared by a correct one |
| On the lab bridge's computer: the text of messages already delivered to Scopex | 7 days (`RETENTION_DAYS`); Scopex keeps its own copy |

Admins can delete saved column mappings for imports (templates, not data). Two-factor sign-in data is removed when an admin resets a person's two-factor sign-in.

## The audit log

Sign-ins (failed ones too), admin actions, and every read and write of patient data are recorded with who, when and what: record identifiers and counts, never names, values or comments. The rows form a hash chain that shows any change, removal or insertion; `npm run audit:verify` checks it, and with a row recorded earlier (`--expect`) it also catches a rewrite of the whole chain. See [the design](../audit-log.md) and [operations](../operations.md).
