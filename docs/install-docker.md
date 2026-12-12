# Installing Scopex with Docker

This is the reference way to run Scopex: the web app, API and MongoDB on one machine. It works on a server inside the lab or on any cloud virtual machine.

## What you need

- A Linux, Windows or macOS machine with [Docker](https://docs.docker.com/get-docker/) and Docker Compose v2
- About 2 GB of free memory and 10 GB of disk to start with
- A copy of this repository

## 1. Configure

Create a `.env` file next to `docker-compose.yml`:

```bash
cp .env.example .env
```

Edit `.env` and set at least:

| Variable | What to put there |
|---|---|
| `BETTER_AUTH_SECRET` | A long random value. Generate one with `openssl rand -base64 32`. Keep it secret: anyone with it can forge sessions. |
| `BETTER_AUTH_URL` | The address people type to open Scopex, for example `https://scopex.mylab.org` or `http://192.168.1.20:4600`. |
| `SCOPEX_PORT` | The port Scopex is published on (default `4600`). |
| `LAB_TIMEZONE` | Recommended. The lab's timezone (IANA name, for example `Africa/Cairo` or `Asia/Riyadh`). Accession numbers (`YYMMDD-NNNN`) use the date in this zone. It only sets the starting value: after that, admins change it in **Admin → Lab settings**. Without it, Docker uses UTC. |

Docker Compose sets `MONGO_URI` itself; you don't need to change it.

## 2. Start

```bash
docker compose up -d --build
```

The first start downloads the Node.js and MongoDB images and builds Scopex, which takes a few minutes. Check that both services are healthy:

```bash
docker compose ps
```

## 3. Create the first admin

```bash
docker compose run --rm app node packages/api/scripts/create-admin.js
```

It asks for an email, name and password. Then open `BETTER_AUTH_URL` in a browser and sign in. Add the rest of your staff from the **Users** page; there is no public sign-up.

## Two-factor sign-in

Verifiers and admins must set up two-factor sign-in the first time they sign in: they scan a QR code with an authenticator app on their phone and save ten one-time backup codes. From then on every sign-in asks for a code from the app; devices are never remembered, since lab computers are shared. Technicians sign in with a password alone.

If someone loses their phone and their backup codes, another admin opens them on the **Users** page and chooses **Reset two-factor sign-in**. If that person is the only admin, reset it on the server:

```bash
docker compose run --rm app npm run reset-2fa -- admin@lab.example
```

## Checking the audit log

Every sign-in and every read or change of patient data is recorded, and each record is chained to the one before it ([how](audit-log.md)). To check that nothing stored has been changed, open **Admin → Audit log → Check integrity**, or run:

```bash
docker compose run --rm app npm run audit:verify
```

Both show the latest record's number and fingerprint. Write them down somewhere outside Scopex regularly, for example weekly in a dated logbook. Later, `npm run audit:verify -- --expect <number>:<fingerprint>` confirms that record is still there, unchanged, and with it every record before it: this catches even someone who rewrote the database and recomputed the chain. Records written after the one you noted are covered only once you note a later one, which is why to do it regularly.

## Trying it out: demo mode

Put `DEMO_MODE=true` in `.env` to skip creating an admin. Scopex then creates three test accounts, **Demo Admin**, **Demo Technician** and **Demo Verifier** (so you can try two-person verification), loads the example test catalogue, and lists the accounts on the sign-in screen: one click signs you in, without two-factor sign-in while demo mode is on. Once signed in, **Demo mode** in the top bar switches to another test account in one click, to try entering results as the technician and verifying them as the verifier. Anyone who can open the site can do the same, as admin too, so use demo mode only with test data, never on an install that holds real patient data. Set it back to `false` (or remove it) to hide the accounts; they stay in the database until an admin deactivates them on the **Users** page.

## HTTPS

Scopex itself serves plain HTTP on its port. Put it behind a reverse proxy that provides HTTPS (for example Caddy, nginx or Traefik) whenever it is reachable from anywhere other than one trusted machine, and set `BETTER_AUTH_URL` to the `https://` address.

## Where data lives

| Data | Docker volume |
|---|---|
| Database | `mongo-data` |
| Attachments | `uploads` |

MongoDB is not published on the host; only the Scopex container can reach it.

### Backups

Back up the database, the attachments and `.env` (its `BETTER_AUTH_SECRET` is needed to read two-factor sign-in data), and practise restoring them: see [Backup and restore](operations.md#backup-and-restore). [Operations](operations.md) also covers monitoring.

## Updating

```bash
git pull
docker compose up -d --build
```

## Troubleshooting

- **The app restarts in a loop:** run `docker compose logs app`. A missing `BETTER_AUTH_SECRET` stops it with a clear message.
- **"Invalid origin" when signing in:** the address in the browser doesn't match `BETTER_AUTH_URL`. Fix `BETTER_AUTH_URL`, or add the other address to `TRUSTED_ORIGINS`.
