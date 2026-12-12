# Operations: backup, restore and monitoring

This page is for whoever runs a Scopex install. Install guides: [Docker](install-docker.md), [Vercel](install-vercel.md), [lab bridge](install-bridge.md).

## Backup and restore

### What to back up

| What | Where | Why it matters |
|---|---|---|
| The database | Docker: the `mongo-data` volume. Vercel: your MongoDB Atlas cluster | Patients, orders, results, the audit log, users |
| Attachments | Docker: the `uploads` volume. Vercel: the Blob store | PDFs attached to orders |
| `BETTER_AUTH_SECRET` | Docker: `.env`. Vercel: the project's environment variables | Two-factor sign-in secrets and backup codes are stored encrypted with it. Restored with a different secret, everyone with two-factor sign-in has to have it reset. Keep it apart from the database backups, in a password manager or a secrets vault. |
| Each lab bridge's data folder | `bridge-data` volume, or `SCOPEX_BRIDGE_DIR` | `bridge.json` (the bridge's private key), `ssh_key` (its SSH key for SFTP servers) and `queue.db` (messages not yet sent). Without it the bridge can be paired again, but SFTP servers then need its new SSH key, and anything still queued is lost. |

Never put backups where the people they protect against can change them: copy them off the machine, and keep some copies that can't be overwritten (an object store with versioning or object lock, or offline media). Backups hold patient data: encrypt them and limit who can read them, as you do for the database itself.

### Docker

First write down the audit log's latest row, somewhere apart from the backups (a ticket, an email to yourself, the backup log):

```bash
docker compose run --rm app npm run audit:verify
```

It prints `Latest row: <seq> <hash>`. Do this **before** the dump, so that row is certainly in it. Checking against that row later, with `npm run audit:verify -- --expect <seq>:<hash>`, shows whether rows up to that point were changed or removed since, even by someone able to rewrite the whole chain.

Then dump the database. `--oplog` makes the dump consistent even while Scopex is writing:

```bash
docker compose exec -T mongo mongodump --archive --oplog > scopex-$(date +%F).archive
```

And the attachments:

```bash
docker compose run --rm --no-deps -v "$PWD":/backup app tar czf /backup/uploads-$(date +%F).tgz -C /data uploads
```

### Restoring with Docker

Restore into a stack whose database is empty or may be replaced, from the folder holding the backup files:

```bash
docker compose stop app
docker compose up -d mongo
docker compose exec -T mongo mongorestore --archive --oplogReplay --drop < scopex-2026-12-12.archive
docker compose run --rm --no-deps -v "$PWD":/backup app tar xzf /backup/uploads-2026-12-12.tgz -C /data
docker compose up -d
```

`--drop` replaces each collection with the backup's. The attachments are added to the `uploads` volume, replacing files of the same name; on a new machine that volume starts empty. The container runs as user 1000, so the folder must be readable (and, for the backup command above, writable) by it. Use the same `BETTER_AUTH_SECRET` as when the backup was made. Then check the audit log against the row you wrote down:

```bash
docker compose run --rm app npm run audit:verify -- --expect <seq>:<hash>
```

and sign in, open a recent order and its patient report.

### Vercel and MongoDB Atlas

- **Database.** Atlas dedicated clusters (M10 and up) have Cloud Backup with snapshots and point-in-time restore: turn it on and set the retention to your lab's policy. The free and flex tiers have no point-in-time restore. On any tier you can also dump with the MongoDB Database Tools from a trusted computer: `mongodump --uri "$MONGO_URI" --archive > scopex.archive` and restore with `mongorestore --uri … --archive --drop`.
- **Attachments.** Vercel Blob stores files but doesn't back them up for you. Copy the store's files regularly (the Blob SDK can list and download them) to storage you control.
- **Secrets.** Keep a copy of the environment variables, `BETTER_AUTH_SECRET` above all, outside Vercel.
- Run `npm run audit:verify` against the production database from a trusted computer, with `MONGO_URI` set, to record the latest audit row before each dump and to check it after a restore, as above. Atlas snapshots are taken on a schedule: record a row shortly before each one, or use one recorded before the snapshot you restore.

### Practise

A backup is only known to work once it has been restored. At least once a quarter, and after upgrading MongoDB, restore the latest backup into a separate stack (another Compose project name, or a separate Atlas cluster), run `audit:verify` with the row you recorded, and open a few reports. Record the date and the result: it is evidence for your quality system.

### How much can be lost

- **Database:** everything since the last dump or snapshot. A nightly dump means up to a day of work to re-enter from paper or the analyzers. Atlas point-in-time restore narrows that to minutes.
- **Analyzer and EMR messages** that Scopex took after the backup are lost with it: the bridge doesn't send a message twice. Have the analyzer or EMR send them again (most analyzers can resend results for a time range), or enter them by hand. Messages still waiting in a bridge's queue arrive as usual once Scopex is back.

### After a retention purge

A purge (Admin → Records retention, or `npm run purge`; see [records](validation/electronic-records.md#what-scopex-keeps-and-deleting-old-records)) deletes from the database and the attachment store, never from backups. So:

- take a backup just before a purge, and record the audit row as usual;
- keep older backups no longer than your retention rules allow, or the purged records live on in them;
- restoring a backup made before a purge brings the purged records back: run the purge again afterwards.

On Docker, count first, then delete:

```bash
docker compose run --rm app npm run purge
```

```bash
docker compose run --rm app npm run purge -- --yes
```

## Capacity

One Scopex server handles about 100–150 requests a second that touch patient data, limited by the audit log; see [Performance](performance.md) and the load test to measure your own install.

## Monitoring

### Health checks

| Address | Answers | Use it for |
|---|---|---|
| `GET /api/v1/health` | `{"ok": true}` while the process runs. Never touches the database. | Liveness: restart the process when it fails |
| `GET /api/v1/health/ready` | `{"ok": true}` (200) when the database answers within 3 s, else `{"ok": false}` (503) | Readiness: a load balancer, an uptime check from outside, the Docker health check |

Neither needs signing in, and neither says more than ok or not. The Docker image's health check uses `/api/v1/health/ready`, so `docker compose ps` shows `unhealthy` when Scopex can't reach MongoDB.

### Metrics

Set `MONITORING_TOKEN` to a random value of 32 characters or more (`openssl rand -base64 32`) and `GET /api/v1/metrics` answers with counts in the Prometheus text format, to anyone who sends `Authorization: Bearer <token>`. Without the token set it doesn't exist (404). An admin's session is not enough: the token is for the monitoring system only.

| Metric | Labels | |
|---|---|---|
| `scopex_info` | `version` | Always 1 |
| `scopex_bridge_last_seen_age_seconds` | `bridge`, `name` | Seconds since each paired bridge last polled; -1 if never |
| `scopex_bridge_queue_pending` | `bridge`, `name` | Messages waiting on the bridge, at its last poll |
| `scopex_bridge_queue_oldest_age_seconds` | `bridge`, `name` | Age of the oldest of those; -1 if none |
| `scopex_instrument_connection` | `bridge`, `name`, `instrument`, `instrument_name`, `state` | 1 for each instrument's state at the last poll (`connected`, `listening`, `error`, …), 0 for the others |
| `scopex_deliveries` | `status` | Results for EMRs: `pending`, `failed`, `rejected`, … |
| `scopex_outbox_jobs` | `status` | Jobs for bridges, such as printing labels |
| `scopex_reports` | `status` | `draft`, `awaiting_review`, `released` |
| `scopex_unmatched_results_open` | | Analyzer results nobody has matched yet |
| `scopex_messages_last_24h` | `status` | Messages in the last 24 hours, `error` and `rejected` included |

The metrics hold no patient data: counts, ages, and the names admins gave bridges and instruments.

A Prometheus scrape job:

```yaml
scrape_configs:
  - job_name: scopex
    scheme: https
    metrics_path: /api/v1/metrics
    authorization:
      credentials_file: /etc/prometheus/scopex-token
    static_configs:
      - targets: ['lab.example.org']
```

Alerts worth having, as a start:

| Alert | Rule |
|---|---|
| Scopex down | `/api/v1/health/ready` failing for 2 minutes |
| Metrics not answering | `up{job="scopex"} == 0`: the scrape fails while the database is unreachable, as well as when Scopex is down |
| A bridge silent | `scopex_bridge_last_seen_age_seconds > 120` (it polls every 10 s) |
| Results stuck on a bridge | `scopex_bridge_queue_oldest_age_seconds > 300` |
| An analyzer disconnected | `scopex_instrument_connection{state=~"error\|disconnected"} == 1` for 10 minutes, during opening hours |
| Results not reaching an EMR | `scopex_deliveries{status=~"failed\|rejected"} > 0` |
| Results waiting to be matched | `scopex_unmatched_results_open > 0` for an hour |

### Logs

Scopex logs one JSON line per request to standard output (`docker compose logs app`, or Vercel's runtime logs): method, path without the query string, status and time. Patient names, results and message text are never logged. Ship the logs to your log system the usual way for your platform; `LOG_LEVEL` (`info` by default) sets how much.

### The audit log

`npm run audit:verify` checks that the audit log's hash chain is intact ([design](audit-log.md)). Run it on a schedule, for example nightly after the backup, and alert when it exits with 1.
