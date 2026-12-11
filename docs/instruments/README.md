# Instrument profiles

Each analyzer model talks to a LIS a little differently: which protocol, who connects to whom, which codes it sends. A profile records what worked for one model, so the next lab doesn't have to work it out again.

Scopex ships one profile: the bundled **simulator**. Profiles for real analyzers come from the labs that connect them. To add one, copy the template below into `docs/instruments/<maker>-<model>.md` and open a pull request. Only describe settings and codes; never include patient data, and use synthetic sample IDs in examples.

## Simulator (bundled)

The simulator acts as an HL7 v2 analyzer and sends synthetic blood-count results.

| | |
|---|---|
| Protocol | HL7 v2.5.1 ORU^R01 over MLLP |
| Connection | Either way: `--connect host:port` (the bridge listens) or `--listen port` (the bridge connects) |
| Result codes | LOINC (`718-7` hemoglobin, `6690-2` leukocytes, and so on); test code `CBC` in OBR-4 |
| Sample ID | OBR-3 (filler order number) |
| QC samples | `--qc` adds a sample whose ID starts with `QC-` |

```bash
npm run simulate -- --connect 127.0.0.1:5100 --sample 261211-0001
npm run simulate -- --connect 127.0.0.1:5100 --sample 261211-0001 --repeat   # each message twice
npm run simulate -- --listen 5200 --sample 261211-0002
```

Scopex settings: driver HL7, "Analyzer connects to the bridge" on the port given, no analyzer codes needed when the catalogue has the LOINC codes.

## Template

```markdown
# <Maker> <Model>

Tested with: software version …, Scopex version …, by <lab or person>.

## Connection
- Protocol: HL7 v2.x over MLLP / ASTM E1381+E1394
- Who connects: analyzer → bridge on port … / bridge → analyzer at …
- Serial settings (if serial): baud, data bits, parity, stop bits
- Analyzer menu path for the LIS settings: …

## Messages
- Where the sample ID is: OBR-3 / OBR-2 / SPM-2 / ASTM O-record field 3 …
- Result codes the analyzer sends, and the catalogue analyte each maps to:

| Analyzer code | Meaning | Catalogue test · result |
|---|---|---|
| … | … | … |

- QC sample IDs: …
- Result status values used (final, preliminary, …): …

## Notes
Anything surprising: retransmits, time format, units, flags.
