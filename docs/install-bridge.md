# Installing the lab bridge

The lab bridge is a small service that runs on a computer in the lab. It talks to the analyzers on the lab network and sends their results to Scopex. It only makes outgoing connections to Scopex, so nothing on the internet needs to reach the lab.

- **Analyzers are answered at once.** The bridge writes each message to a queue on its own disk, then acknowledges it to the analyzer. If Scopex can't be reached, messages wait in the queue and are delivered when it can.
- **One bridge per site is usual.** It can serve several analyzers, each on its own port. A lab with analyzers in separate rooms or networks can run more than one bridge.
- **Its identity is a key pair it makes when paired.** Scopex keeps only the public key, and every request the bridge makes is signed. Keep the bridge's data folder: it holds the private key and the queue.

The bridge supports HL7 v2 analyzers over TCP (MLLP) and ASTM analyzers (E1381/E1394) over TCP or a serial (RS-232) cable. ASTM analyzers can also ask which tests to run for a tube (host query).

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
- **Protocol**: HL7 v2 or ASTM, as the analyzer's LIS settings say. ASTM and serial ports need a bridge from Phase 4b or later: update the bridge before adding them, because an older bridge refuses its whole configuration when it finds an instrument it doesn't know.
- **Serial cable** (ASTM): the port (`COM3` on Windows, `/dev/ttyUSB0` or `/dev/ttyS0` on Linux) and the speed, data bits, parity and stop bits from the analyzer's LIS screen. One instrument per port. See [Serial ports](#serial-ports).
- **Answer host queries** (ASTM): the analyzer asks which tests to run when it reads a tube's barcode. The bridge asks Scopex, and if Scopex doesn't answer within 5 seconds, answers from its copy of the open orders. Only the tests in the instrument's **analyzer codes** are asked for, using the code mapped to the whole test, or else the result codes. A tube with no open order for those tests is answered "no order".

The bridge picks up changes within about 10 seconds. The Instruments page shows each connection as the bridge reports it.

## Serial ports

**Windows:** the port is the COM number Device Manager shows for the cable or USB adapter.

**Linux:** the port is usually `/dev/ttyUSB0` (a USB adapter) or `/dev/ttyS0` (a built-in port). `ls -l /dev/serial/by-id/` names adapters by model and serial number, and those names don't change when adapters are plugged in a different order. The user the bridge runs as must be in the group that owns the port (`dialout` on Debian and Ubuntu, `uucp` on Arch):

```bash
sudo usermod -aG dialout scopex
```

**Docker Compose:** pass the device to the bridge, and the group that owns it on the host. In `docker-compose.yml`, under `bridge`:

```yaml
    devices:
      - /dev/ttyUSB0:/dev/ttyUSB0
    group_add:
      - "20"   # the group ID that owns the port on the host: stat -c %g /dev/ttyUSB0
```

Then `docker compose --profile bridge up -d` again. A USB adapter that is unplugged and plugged back in may come back under another name; the `/dev/serial/by-id/` name avoids that.

Run the bridge on **Node.js 24** (the Docker image does). In testing over a virtual serial cable, Node.js 26 delayed reads from the port until the other end closed it, which an analyzer can't work with.

The bridge opens the port again every 5 seconds while it can't. The Instruments page shows the reason, such as a wrong port name or a missing permission.

## Host query and the bridge's copy of orders

For instruments that answer host queries, the bridge keeps a copy of the open orders it may be asked about: orders with a specimen collected or received in the last 7 days, for the tests in those instruments' analyzer codes. For each it keeps the barcode and accession, the tests, the priority, and the patient's MRN, name, date of birth and sex. That is what the analyzer needs, and nothing more. The copy is replaced when the orders change (at most once a minute), nothing in it is older than 7 days, and it is deleted when no instrument on the bridge uses host query. Each fetch is recorded in the audit log, with the number of orders only. Treat the bridge computer as holding patient data: keep it in the lab, with its disk encrypted where you can.

## Label printers

Zebra-compatible label printers on the lab network print specimen labels as ZPL, sent by the bridge to the printer's raw port. Labels need a bridge from Phase 4c or later; **Admin → Label printers** says when a bridge needs updating.

1. Give the printer a fixed IP address, and check that the bridge computer can reach it on port 9100.
2. In Scopex, open **Admin → Label printers → Add printer**: the bridge, the printer's address, and its resolution (203 or 300 dpi, on the printer's label or configuration printout). Tick **Default printer** for the one chosen first.
3. The label size comes from **Lab settings → Labels**. The barcode's bars must be at least 2 dots wide, so at 203 dpi labels narrower than about 31 mm are refused; 300 dpi printers take labels from about 21 mm.
4. On an order's **Print labels** page, **Print on <printer>** sends the labels. The page shows when they printed. Labels count as printed only once the bridge has sent them to the printer.

If the printer can't be reached, the bridge tries again a few times. After 5 tries, or if the bridge hasn't printed the labels within 15 minutes (for example because it is offline), the job fails instead of printing late. Failed jobs are listed on the printers page to try again. Zebra printers don't report paper or ribbon problems back over this connection, so a job counts as printed when the printer has received it.

The printer's built-in font prints Latin letters. Names in other scripts, such as Arabic, don't print correctly with it; the MRN and the barcode do. For those names, print from the browser.

To try it without a printer, the simulator can act as one and save each job's ZPL in a folder:

```bash
npm run simulate -- --printer 9100 --out ./printed
```

Then add a printer at the bridge computer's address, port 9100.

## Checking it works

The repository includes an analyzer simulator, which sends synthetic results:

```bash
npm run simulate -- --connect 127.0.0.1:5100 --sample 261211-0001
```

For an ASTM analyzer, add `--astm`; with `--query` it asks which tests to run instead, and prints the answer:

```bash
npm run simulate -- --astm --connect 127.0.0.1:5101 --sample 261211-0001
npm run simulate -- --astm --query --connect 127.0.0.1:5101 --sample 261211-0001
```

The message appears under **Instruments → Message log**. A sample ID that matches no order lands in **Unmatched results**, where it can be tried again, sent to an order, or discarded.

An analyzer that resends a message because it missed the bridge's acknowledgement is recorded as a repeat, and nothing changes. HL7 messages are compared by their control ID and time. ASTM messages have no control ID, so they are compared by their records, within 10 minutes; results resent from an ASTM analyzer later than that, for example after the specimen was received, are processed again.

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
