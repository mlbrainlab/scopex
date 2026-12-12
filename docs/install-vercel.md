# Deploying Scopex on Vercel

Vercel is an optional way to host the web app and API. The database runs on MongoDB Atlas (or any MongoDB reachable from Vercel) and attachments go to a private Vercel Blob store. The [Docker install](install-docker.md) is the reference setup; use Vercel if you prefer a managed host.

Limits to know about:

- Uploads pass through a Vercel function, so attachments are limited to about **4.5 MB** each, whatever `MAX_UPLOAD_MB` says. Results and order imports are not affected: the browser reads the file and sends its rows in small parts. Historical record files are the exception: the file itself is uploaded and kept, so split one over the limit into several files.
- Patient data leaves your premises. Pick Vercel and Atlas regions that meet your data-protection rules.

## 1. Database

Create a MongoDB Atlas cluster and a database user, and allow connections from Vercel (Atlas **Network Access**). Copy the connection string.

## 2. Blob store

In the Vercel project, open **Storage**, create a **Blob** store with **private** access, and connect it to the project. This adds `BLOB_READ_WRITE_TOKEN` to the project's environment variables.

## 3. Environment variables

In **Project Settings → Environment Variables**, set:

| Variable | Value |
|---|---|
| `MONGO_URI` | The Atlas connection string |
| `BETTER_AUTH_SECRET` | A long random value (`openssl rand -base64 32`) |
| `BETTER_AUTH_URL` | The production address, for example `https://scopex.example.org` |
| `STORAGE_DRIVER` | `vercel-blob` |
| `LAB_TIMEZONE` | Recommended. The lab's timezone (IANA name, for example `Africa/Cairo` or `Asia/Riyadh`). Accession numbers (`YYMMDD-NNNN`) use the date in this zone. It only sets the starting value: after that, admins change it in **Admin → Lab settings**. Without it, Vercel uses UTC. |
| `MONITORING_TOKEN` | Optional: 32 characters or more, to turn on `/api/v1/metrics` (see [operations](operations.md#monitoring)) |
| `DEMO_MODE` | Optional: `true` lists three test accounts on the sign-in screen (see [demo mode](#trying-it-out-demo-mode)) |

Preview deployments use their own URL automatically; you don't need to set `BETTER_AUTH_URL` for them.

Also set **Project Settings → General → Node.js Version** to 24.x (Scopex needs 22.22 or newer).

## 4. Deploy

Import the repository in Vercel, or push to the connected branch. `vercel.json` builds the web app into `build/` and sends every `/api/*` request to the single function in `api/index.js`.

## 5. Create the first admin

Run the script from your own computer against the same database:

```bash
MONGO_URI="<atlas connection string>" BETTER_AUTH_SECRET="<same secret>" npm run create-admin
```

Then sign in at your Vercel URL and add the rest of your staff from the **Users** page.

Verifiers and admins set up two-factor sign-in (an authenticator app plus backup codes) the first time they sign in. If the only admin loses their phone and backup codes, reset it from your computer:

```bash
MONGO_URI="<atlas connection string>" BETTER_AUTH_SECRET="<same secret>" npm run reset-2fa -- admin@lab.example
```

**Admin → Audit log → Check integrity** checks that no stored audit record was changed; `npm run audit:verify` with the same two variables does it from your computer. See [audit-log.md](audit-log.md).

## Trying it out: demo mode

Set `DEMO_MODE=true` to skip creating an admin. Scopex then creates three test accounts, **Demo Admin**, **Demo Technician** and **Demo Verifier** (so you can try two-person verification), loads the example test catalogue, and lists the accounts on the sign-in screen: one click signs you in, without two-factor sign-in while demo mode is on. Once signed in, **Demo mode** in the top bar switches to another test account in one click, to try entering results as the technician and verifying them as the verifier. Anyone who can open the site can do the same, as admin too, so use demo mode only with test data, never on an install that holds real patient data. Set it back to `false` (or remove it) to hide the accounts; they stay in the database until an admin deactivates them on the **Users** page.
