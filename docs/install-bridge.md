# Installing the lab bridge

The lab bridge is a small service that runs on a computer in the lab. It talks to the analyzers on the lab network and sends their results to Scopex. It only makes outgoing connections to Scopex, so nothing on the internet needs to reach the lab.

- **Analyzers are answered at once.** The bridge writes each message to a queue on its own disk, then acknowledges it to the analyzer. If Scopex can't be reached, messages wait in the queue and are delivered when it can.
- **One bridge per site is usual.** It can serve several analyzers, each on its own port. A lab with analyzers in separate rooms or networks can run more than one bridge.
- **Its identity is a key pair it makes when paired.** Scopex keeps only the public key, and every request the bridge makes is signed. Keep the bridge's data folder: it holds the private key and the queue.

Phase 4a supports HL7 v2 analyzers over TCP (MLLP). ASTM and serial (RS-232) analyzers follow in Phase 4b.

## 1. Add the bridge in Scopex

1. Sign in as an admin and open **Admin → Lab bridges**.
2. Enter a name, such as "Haematology bench PC", and choose **Add bridge**.
3. Scopex shows a **pairing code**, with the command to run. The code works once and expires after 15 minutes; **Pair again** makes a new one.

## 2. Install and pair

Choose the option that suits the computer.

### On the Scopex server, with Docker Compose

If the analyzers can reach the machine that runs Scopex with Docker ([install guide](install-docker.md)), run the bridge as another service in the same Compose file. In the folder with `docker-compose.yml`:

```bash
docker compose run --rm bridge pair --code XXXX-XXXX-XXXX
```

```bash
docker compose --profile bridge up -d
```

The bridge reaches Scopex at `http://app:4600`, inside Docker. Analyzers connect to the server's address on ports **5100–5109**, which Compose publishes; change the `ports:` line under `bridge` in `docker-compose.yml` for other ports. The key and queue live in the `bridge-data` volume.

### On a Linux computer in the lab

Install [Node.js 24](https://nodejs.org) and copy this repository to the computer, for example to `/opt/scopex`. Then:

```bash
cd /opt/scopex
npm ci --ignore-scripts -w @scopex/shared -w @scopex/bridge --include-workspace-root
npm run build:bridge
```

```bash
SCOPEX_BRIDGE_DIR=/var/lib/scopex-bridge npm run bridge:start -- pair --url https://scopex.mylab.org --code XXXX-XXXX-XXXX
```

To start it with the computer, create `/etc/systemd/system/scopex-bridge.service`:

```ini
[Unit]
Description=Scopex lab bridge
After=network-online.target
Wants=network-online.target

[Service]
User=scopex
Environment=SCOPEX_BRIDGE_DIR=/var/lib/scopex-bridge
WorkingDirectory=/opt/scopex
ExecStart=/usr/bin/node packages/bridge/dist/cli.js run
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

The `scopex` user must own `/var/lib/scopex-bridge` (pair as that user, or `chown` the folder afterwards). Then:

```bash
sudo systemctl enable --now scopex-bridge
```

Logs: `journalctl -u scopex-bridge`.

### On a Windows computer in the lab

These steps have not yet been tried on Windows by the project; please report anything that differs.

1. Install [Node.js 24 LTS](https://nodejs.org) (the Windows installer).
2. Copy this repository to the computer, for example to `C:\Scopex`.
3. In **Command Prompt**:

   ```bat
   cd C:\Scopex
   npm ci --ignore-scripts -w @scopex/shared -w @scopex/bridge --include-workspace-root
   npm run build:bridge
   set SCOPEX_BRIDGE_DIR=C:\ScopexBridge
   npm run bridge:start -- pair --url https://scopex.mylab.org --code XXXX-XXXX-XXXX
   ```

4. To start it with Windows, open **Task Scheduler → Create Task**:
   - **General:** "Run whether user is logged on or not".
   - **Triggers:** "At startup".
   - **Actions:** Start a program `C:\Program Files\nodejs\node.exe`, arguments `packages\bridge\dist\cli.js run`, start in `C:\Scopex`.
   - **Settings:** "If the task fails, restart every 1 minute"; clear "Stop the task if it runs longer than".
   - Set the `SCOPEX_BRIDGE_DIR` environment variable for the account that runs the task (**System → Advanced system settings → Environment Variables**).
5. Allow the analyzers' ports through **Windows Defender Firewall** (Inbound Rules → New Rule → Port → TCP).

## 3. Add the instruments

In Scopex, open **Instruments → Add instrument** and choose the bridge. For each analyzer:

- **Analyzer connects to the bridge** (the usual setup): pick a port, and in the analyzer's LIS or host settings enter the bridge computer's address and that port.
- **Bridge connects to the analyzer**: enter the analyzer's address and port.
- **Results land** as a draft for a technician to check, or straight to review. Preliminary or incomplete results always stay drafts.
- **Quality-control sample IDs** (for example `QC`) are kept in the message log and never matched to a patient.
- **Analyzer codes** map the analyzer's own test and result codes to the catalogue, when they differ from the catalogue's codes and LOINC.

The bridge picks up changes within about 10 seconds. The Instruments page shows each connection as the bridge reports it.

## Checking it works

The repository includes an analyzer simulator, which sends synthetic results:

```bash
npm run simulate -- --connect 127.0.0.1:5100 --sample 261211-0001
```

The message appears under **Instruments → Message log**. A sample ID that matches no order lands in **Unmatched results**, where it can be tried again, sent to an order, or discarded.

On the bridge computer, `npm run bridge:start -- status` (or `docker compose run --rm bridge status`) shows how many messages wait to be delivered.

## Settings

Environment variables for the bridge:

| Variable | Default | What it does |
|---|---|---|
| `SCOPEX_BRIDGE_DIR` | `./bridge-data` (`/data` in Docker) | Folder for the key (`bridge.json`) and the queue (`queue.db`). Keep it private and back it up. |
| `SCOPEX_URL` | | The Scopex address, used by `pair` when `--url` is not given. |
| `SCOPEX_ALLOW_HTTP` | `false` (`true` in Compose) | Lets `pair` use a plain `http://` address. Only on a network you trust. |
| `POLL_SECONDS` | `10` | How often the bridge checks in with Scopex for changes. |
| `RETENTION_DAYS` | `7` | How long delivered messages keep their text on the bridge computer. Records of them are deleted after 90 days. |
| `LOG_LEVEL` | `info` | `debug` shows more. Logs never contain message text or results. |

## Security

- **Use HTTPS.** Messages carry patient details. `pair` refuses a plain `http://` address unless it is this computer. On a trusted lab network where Scopex has no certificate, `--allow-http` (or `SCOPEX_ALLOW_HTTP=true`) overrides that. The Compose service sets it, because its traffic to the app stays inside Docker.
- **The data folder** holds the bridge's private key (`bridge.json`). Anyone with it can send results as this bridge. On Linux the bridge makes the folder and the file readable only by the account that runs it. On Windows it can't: put `SCOPEX_BRIDGE_DIR` in a folder only that account can open (**Properties → Security**), not under a shared folder. If the computer is lost, remove the bridge in **Admin → Lab bridges**, then add and pair a new one.
- **The analyzer ports** accept any connection on the lab network. Keep them off networks that don't need them, with the computer's firewall.
- **Removing a bridge** stops it at once. Its instruments and messages stay in Scopex.
