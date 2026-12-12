# Instrument profiles

Each analyzer model talks to a LIS a little differently: which protocol, who connects to whom, which codes it sends. A profile records what worked for one model, so the next lab doesn't have to work it out again.

Scopex ships one profile: the bundled **simulator**. Profiles for real analyzers come from the labs that connect them. To add one, copy the template below into `docs/instruments/<maker>-<model>.md` and open a pull request. Only describe settings and codes; never include patient data, and use synthetic sample IDs in examples.

## Simulator (bundled)

The simulator acts as an HL7 v2 analyzer, or with `--astm` as an ASTM analyzer, and sends synthetic blood-count results.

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

Scopex settings: protocol HL7, "Analyzer connects to the bridge" on the port given, no analyzer codes needed when the catalogue has the LOINC codes.

### ASTM mode

| | |
|---|---|
| Protocol | ASTM E1381 (link) and E1394 (records), LIS2-A2 style, over TCP |
| Records | H, P, O, R…, L; one O record per sample |
| Sample ID | O.3 (specimen ID) |
| Test and result codes | `^^^CBC` in O.5; LOINC in R.3 (`^^^718-7`); units in ASCII (`10*9/L`) |
| QC samples | `--qc`: action code `Q` in O.12 |
| Host query | `--query`: a Q record for the samples (`^<sample ID>` in Q.3), or with HL7 a QBP^Q11 per sample; prints the tests in the answer |

```bash
npm run simulate -- --astm --connect 127.0.0.1:5101 --sample 261211-0001
npm run simulate -- --astm --query --connect 127.0.0.1:5101 --sample 261211-0001
```

Scopex settings: protocol ASTM, "Analyzer connects to the bridge". For host query, tick **Answer host queries** and map the tests the simulator should run, for example code `CBC` to the whole Blood Test. `docs/samples/astm-results.txt` is an ASTM message as an analyzer sends it; its codes (`HGB`, `WBC`) need analyzer codes mapping them to Hemoglobin and White blood cells.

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
- Host query: does it ask (ASTM Q records, HL7 QBP^Q11 or another query)? Which codes does it expect in the answer? Over HL7, does it take the work as OML^O33 after RSP^K11, as IHE LAW describes, or inside the response?
- Result codes the analyzer sends, and the catalogue analyte each maps to:

| Analyzer code | Meaning | Catalogue test · result |
|---|---|---|
| … | … | … |

- QC sample IDs: …
- Result status values used (final, preliminary, …): …

## Notes
Anything surprising: retransmits, time format, units, flags.
