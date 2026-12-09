# Tamper-evident audit log: design

Scopex records who did what in the `auditLog` collection: sign-ins, every read
and write of patient data, results, releases and corrections. Since Phase 1 the
application only ever inserts into it. Phase 2c makes changes to stored rows
**detectable**: each row carries a hash of itself and of the row before it, so
editing, removing or reordering a row breaks the chain from that point on.

This is *tamper-evident*, not *tamper-proof*. See [What it does not
protect against](#what-it-does-not-protect-against).

## The chain

Each new row gets three fields:

| Field | Meaning |
|---|---|
| `seq` | 1, 2, 3, … with no gaps. Unique. |
| `prevHash` | `hash` of row `seq - 1`; 64 zeros for row 1. |
| `hash` | SHA-256 (hex) of `prevHash` followed by the row's canonical form. |

The **canonical form** is the row as JSON with its keys sorted at every level,
covering `seq`, `at` (ISO 8601, milliseconds), `actor`, `action`, `entity`,
`entityId`, `ip` and `details`. Values that MongoDB doesn't keep the same way are
normalised before the row is stored *and* before it is hashed, so the hash
computed when writing equals the one recomputed when checking:

- `details` goes through a JSON round trip (ids and dates become strings).
- `undefined` values and empty objects are left out (Mongoose drops empty
  objects when it saves).
- `at` is set by the writer, never by a database default.

## Writing a row

Several copies of Scopex can write at once: Vercel runs several function
instances, and a Docker install may run more than one container. An in-process
queue alone can't keep one chain across processes, and a transaction around
every audit write would conflict on a shared "head" document under load. So the
chain relies on the database:

1. A **unique index on `seq`** (partial: only rows that have one) means only one
   row can ever take a given number.
2. The writer takes the latest row (highest `seq`), builds row `seq + 1` with its
   `prevHash`, and inserts it.
3. If another writer took that number first, the insert fails with a duplicate
   key error. The writer reads the latest row again and retries, with a short
   random wait, up to 100 times.

A row exists only if its insert won, so there are never gaps, and every row's
`prevHash` points at a row that can no longer change.

Within one process, audit writes also go through a queue, so they don't compete
with each other; the retry is only for other processes. The process remembers
the last row it wrote, which saves a read when nobody else has written since.

**When a write fails** (database down, retries used up), the error is logged
loudly and the action that was being recorded is not undone, as before. A failed
write leaves no trace in the chain, so it is not detected by checking the chain:
the server log is where it shows. The writer never falls back to storing a row
without a chain.

## Rows from before the chain

Installs that ran Phase 1 or 2a/2b already have rows without `seq`. The first
chained row (`seq` 1) is `audit.chain_start`. Its details record how many earlier
rows there were and a SHA-256 over all of them in `_id` order, so editing or
deleting an earlier row is detected too. Two processes racing to write it settle
on `seq` 1 like any other row.

## Checking the chain

`npm run audit:verify` (also `docker compose run --rm app npm run audit:verify`)
and **Admin → Audit log → Check integrity** read every chained row in `seq`
order with a cursor and report:

- a row whose `hash` doesn't match its contents (edited);
- a row whose `prevHash` doesn't match the row before it (inserted, removed or
  swapped);
- a missing or repeated `seq`;
- earlier rows whose count or hash no longer match `audit.chain_start`;
- rows without `seq` written after the chain started. Normally there are none;
  a few can appear while an upgrade is rolling out and an older copy of Scopex is
  still running. They are listed rather than ignored, because a forged row would
  look the same.

It also shows the **latest `seq` and hash**. A lab can write these down
(or keep them anywhere outside the database) and later run
`npm run audit:verify -- --expect <seq>:<hash>` to confirm that row is still
there, unchanged.

Each check is itself recorded (`audit.verify`), with the outcome.

## What it does not protect against

- **Someone with write access to the database** can change a row and recompute
  every hash after it. The chain then checks out. A `seq` and hash recorded
  outside the database catch this for every row up to the recorded one: that
  row's hash depends on all of them, so it would no longer match. Rows written
  after the last recorded one are not protected this way, so record the latest
  `seq` and hash regularly (for example weekly).
- **Deleting the newest rows** leaves a shorter chain that still checks out. A
  recorded `seq` and hash catch this only if a deleted row is at or before the
  recorded one.
- **Rows that were never written** (a failed write) are not in the chain at all.

Keys that only the application holds (an HMAC instead of a plain hash, or signed
checkpoints) would raise the bar against the first two. They need key
management and a plan for rotating keys, so they are left for a later phase.

## Cost

Each audit write is one insert, plus one read when another process wrote last.
Writes from one process happen one at a time. At the volume of a lab (a few
writes per second at peak) this adds a few milliseconds per request; it would
need revisiting for hundreds of writes per second.
