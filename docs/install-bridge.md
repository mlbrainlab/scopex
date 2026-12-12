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

An analyzer that reads a tube's barcode can ask which tests to run: ASTM analyzers with a request (Q) record, HL7 analyzers with **QBP^Q11** (IHE LAW, query `WOS`, the specimen ID in QPD-3). Tick **Answer host queries** on the instrument and map the tests it should run. An HL7 analyzer gets **RSP^K11** at once (QAK-2 `OK`, or `NF` when the tube has no open order), then for an order an **OML^O33** with the patient, the specimen and one OBR per test in its codes; its ORL^O34 answer is only logged. Queries are never recorded as results. HL7 host query needs a bridge from Phase 5c or later; an older bridge records the queries as messages instead.

```bash
npm run simulate -- --query --connect 127.0.0.1:5100 --sample 261211-0001
```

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

## EMR interfaces (orders from a hospital system)

A hospital system (EMR, HIS) can send orders to Scopex as HL7 v2 **ORM^O01** or **OML^O21** messages over MLLP. The EMR connects to the bridge, as an analyzer does; the bridge stores each message, then answers the EMR with an acknowledgement (`AA`), and Scopex places the orders. This needs a bridge from Phase 5a or later; **Instruments → EMR interfaces** says when a bridge needs updating.

1. In Scopex, open **Instruments → EMR interfaces → Add EMR interface** (admins): the bridge, the port the bridge listens on (6661 in the Compose file), and **the EMR's IP addresses**. The bridge closes connections from any other address. Leave the addresses empty only on a network nobody else can reach: anyone who can connect can create patients and orders.
   With the Compose bridge, a connection from another computer keeps its own address, so enter the EMR's address as usual. A test from the Docker host itself to `127.0.0.1` arrives from the Docker network's gateway instead (such as `172.17.0.1`); the bridge's log names the address it closed (`closed a connection from an address not allowed`).
2. Optionally give the EMR's application and facility (MSH-3, MSH-4). A message naming another sender is then recorded as an error and nothing is ordered.
3. Under **EMR test codes**, give the EMR's code (OBR-4) for each catalogue test. A code not listed is looked up among the catalogue's own codes.
4. Point the EMR at the bridge computer's address and that port.

How Scopex reads an order message:

- **One Scopex order per message**, for its patient (PID-3, the identifier marked `MR`, else the first), with the new tests in it (ORC-1 `NW`). Urgent if any test is `S` or `A` (TQ1-9, OBR-27 or ORC-7); the clinician from ORC-12 or OBR-16.
- **Each test is known by its placer order number** (OBR-2, else ORC-2). A test the EMR sends again is never ordered twice, and the same message sent again is recorded as a repeat.
- **The patient** is found by MRN; if the name or date of birth on file differ, nothing is ordered and the message waits for someone. A new MRN makes a new patient.
- **Cancels** (ORC-1 `CA`, `OC` or `DC`) cancel an order only when they name every test on it, and only before any result was released. Scopex can't cancel part of an order, so a cancel for some tests waits for someone.
- **A placer number already used** for another patient or another test is never trusted: nothing is ordered or cancelled, and the message waits for someone. A cancel is applied only when its patient (PID-3) matches the order's.
- **Messages that aren't orders** (an EMR often sends ADT on the same connection) are recorded in the message log as errors, but don't wait for anyone.
- **A message that can't be used** (an unknown test code, a patient mismatch, a partial cancel) was already acknowledged, so the EMR won't send it again. It is counted beside **Instruments** in the menu and listed under **Instruments → EMR interfaces → Orders that need attention**. Fix the cause (add the code, correct the patient), then an admin chooses **Process again**: only what is still to do is done. Only messages that still wait can be processed again. Or set it aside with a note, for example once the order was placed by hand. If the EMR sends the same message again, Scopex processes the first copy again too.

The simulator can act as an EMR:

```bash
npm run simulate -- --emr --connect 127.0.0.1:6661 --mrn SIM-1 --test CBC --test BIOCHEM
npm run simulate -- --emr --connect 127.0.0.1:6661 --mrn SIM-1 --test CBC --test BIOCHEM --cancel
```

### Results back to the EMR

An EMR interface can also get the results: when a test's results are released, the bridge sends them as an HL7 v2.5.1 **ORU^R01** with the EMR's placer number, and a released correction is sent again marked `C`. This needs a bridge from Phase 5b or later.

1. Edit the interface and tick **Send released results to this EMR**. Choose how:
   - **MLLP**: the EMR's address and port. The bridge connects to the EMR for each message and waits up to 30 seconds for its acknowledgement. `AA` means delivered; `AE` or `AR` means the EMR refused them, and they are listed for someone to look at.
   - **Files on an SFTP server**: see below.
   - **Files in a folder**: a folder name inside the bridge's export folder (`SCOPEX_EXPORT_DIR`, by default `export` in the data folder). Each message is written as `<control ID>.hl7`, first under a temporary name, so a program watching the folder never reads half a message. Files are readable by the bridge's user and its group (0640), so run the program that collects them in the same group.
2. Choose **Which results**: those of the orders this EMR sent, or every order's (orders made in the lab too). Historical records go only when exporting them is turned on in lab settings.
3. Map the test codes as for orders: the EMR's code goes in OBR-4.

When the EMR can't be reached, the results wait and are tried again, waiting longer each time (up to 10 minutes), for three days. When it answers badly, they are tried 10 times. What didn't arrive is listed under **Instruments → EMR interfaces → Results that didn't arrive**: an admin can **Send again** (one, or all for an interface) once the cause is fixed, or **Stop** them. The order page shows where each test's results went, and an admin can send an order's results again from there. Sent messages are in the message log under **Direction: Sent to EMRs**.

With Docker Compose, the export folder is in the `bridge-data` volume (`/data/export`). To have the files on the host, mount a folder instead, and make it writable by the container's user (uid 1000):

```yaml
  bridge:
    environment:
      SCOPEX_EXPORT_DIR: /export
    volumes:
      - ./hl7-out:/export
```

The simulator can act as an EMR that takes results, and prints each one (control ID, placer number, test, count; no patient details):

```bash
npm run simulate -- --emr --listen 6662
npm run simulate -- --emr --listen 6662 --refuse
```

#### Files on an SFTP server

The bridge can write each message as `<control ID>.hl7` straight into a folder on the hospital's SFTP server. This needs a bridge from Phase 5d or later; an older one leaves these results waiting, and the interfaces page says it needs updating.

- **No password in Scopex.** The bridge makes its own SSH key (Ed25519) the first time it starts. The private key stays in its data folder as `ssh_key` (0600) and never leaves the lab PC. Scopex shows the public key in the interface's settings; `scopex-bridge ssh-key` prints it on the lab PC too. Ask the server's administrator to add that line to the SFTP user's `authorized_keys`.
- **Only that server.** Scopex keeps the server's host key fingerprint (`SHA256:…`, from `ssh-keygen -l -f /etc/ssh/ssh_host_ed25519_key.pub` on the server). The bridge checks it before logging in, and sends nothing to a server whose key differs. Get the fingerprint from the server's administrator, not from a first connection.
- **Settings:** the server's address and port (22 if left empty), the user name, the folder (`/inbox/lab`, or `inbox` under the user's login folder) and the host key.
- **Writing.** Each file is written under a hidden temporary name (`.<control ID>.hl7.tmp`), then renamed. A file already there with the same name counts as delivered (it was written before, but the answer never reached Scopex).
- **Errors.** A server that can't be reached is tried again as for MLLP. A host key that differs, a key the server doesn't accept, a missing folder or no permission to write are listed at once under **Results that didn't arrive**, with the reason for admins. Fix it, then **Send again**.

To try it, the simulator runs an SFTP server that keeps the files in a folder and prints its host key:

```bash
npm run bridge -- ssh-key
npm run simulate -- --sftp 2222 --out ./sftp --user lab --key "ssh-ed25519 AAAA… scopex-bridge"
```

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
| `SCOPEX_EXPORT_DIR` | `export` in the data folder | Where EMR interfaces that take files write them (each under its own folder). |
| `RETENTION_DAYS` | `7` | How long delivered messages keep their text on the bridge computer. Records of them are deleted after 90 days. |
| `LOG_LEVEL` | `info` | `debug` shows more. Logs never contain message text or results. |

## Security

- **Use HTTPS.** Messages carry patient details. `pair` refuses a plain `http://` address unless it is this computer. On a trusted lab network where Scopex has no certificate, `--allow-http` (or `SCOPEX_ALLOW_HTTP=true`) overrides that. The Compose service sets it, because its traffic to the app stays inside Docker.
- **The data folder** holds the bridge's private key (`bridge.json`). Anyone with it can send results as this bridge. On Linux the bridge makes the folder and the file readable only by the account that runs it. On Windows it can't: put `SCOPEX_BRIDGE_DIR` in a folder only that account can open (**Properties → Security**), not under a shared folder. If the computer is lost, remove the bridge in **Admin → Lab bridges**, then add and pair a new one.
- **The analyzer ports** accept any connection on the lab network. Keep them off networks that don't need them, with the computer's firewall.
- **The EMR port** creates patients and orders. Give each EMR interface the EMR's addresses, and allow only those through the computer's firewall too. MLLP has no encryption: keep it on the hospital network, or carry it over a VPN.
- **Results out** carry patient details. Over MLLP they travel unencrypted, as orders do: keep them on the hospital network, or carry them over a VPN. Files in the export folder stay until the EMR's program collects them: keep the folder private to the bridge and that program, and have the program delete what it collected.
- **Removing a bridge** stops it at once. Its instruments and messages stay in Scopex.
