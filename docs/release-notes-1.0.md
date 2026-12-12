# Scopex 1.0: release notes

What to do when installing 1.0 or upgrading to it. The full list of changes is in the [changelog](../CHANGELOG.md).

## Before you upgrade

- **Back up** the database and attachments and record the latest audit row: [operations](operations.md#backup-and-restore).
- **Node.js 24** on Vercel (Project settings → Node.js version) and for every lab bridge. The Docker images already use it; the server itself runs on Node.js 22.22 or later.
- **Update lab bridges** before adding analyzers, EMR interfaces or SFTP servers: older bridges don't know those settings.

## What changes on first start

- The message log's old unique index is replaced (once, automatically).
- New indexes are built on reports (`versions.verifiedAt`) and orders (`createdAt`). On a large database the first start takes longer while they build.

## Behaviour that changes

- **Releasing results needs the verifier's password.** "Sign releases with a password" is on by default, also on upgraded installs. Scripts or integrations that call `POST /api/v1/reports/:accession/:code/verify` without `password` now get `400 signature_required`: send the password, or turn signing off in Lab settings (the change is audited). Five wrong passwords in 15 minutes sign the person out.
- **Records retention is off.** Nothing is deleted unless an admin sets a period and runs the purge.

## Settings to check

| Setting | Where | Note |
|---|---|---|
| `DEMO_MODE` | environment | Must be off (unset or `false`) on any install with real patients: demo mode publishes test accounts, an admin among them. |
| `MONITORING_TOKEN` | environment, optional | 32 characters or more turns on `/api/v1/metrics`. |
| `BETTER_AUTH_SECRET` | environment | Keep the one you have: two-factor secrets are encrypted with it. |
| Sign releases with a password | Lab settings | On by default. |
| Keep records for (years) | Lab settings | Empty by default (keep everything). |

## After the upgrade

- `GET /api/v1/health` and `GET /api/v1/health/ready` both answer 200.
- `npm run audit:verify` (with the row you recorded) says OK.
- Run `npm run validate -- --url https://your-install --by "Name, role"` from a checkout of 1.0 and file the report: see [validating Scopex](validation/README.md).
