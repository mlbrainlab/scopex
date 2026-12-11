# Sample import files

Synthetic files for trying the Import screen. Every name, number and date
in them is made up. They match the example catalogue (Test catalogue → Load
example catalogue).

| File | Import as | Shows |
|---|---|---|
| `bulk-orders.csv` | New patients and orders | Patients matched by MRN; an MRN with leading zeros kept; two rows for one new patient making one patient; a date that doesn't exist and an unknown test refused. Importing it again skips every order (by Order ID). |
| `results-wide.csv` | Results, one row per order | Columns named after the catalogue's results; a critically low haemoglobin; `<20` stored as a bound. |
| `results-long.csv` | Results, one row per result | Results matched by LOINC code; units checked against the catalogue. |
| `results.hl7` | HL7 result messages | Two ORU^R01 messages in a batch file: Ada's complete blood test goes for review when *Submit for review* is ticked; Ben's stays a draft. With the patient checked against the order (PID-3, -5, -7); `<20` sent as a structured number (SN); a preliminary result (OBX-11 `P`) kept as a draft. Importing it again skips both messages. |
| `astm-results.txt` | Not imported: what an ASTM analyzer sends through the lab bridge | One ASTM E1394 message, written from the standard's field positions: a patient sample with two results (`HGB`, `WBC`, with `10*9/L` as the unit) and a comment, then a quality-control sample (action code `Q`). The codec tests read it. |
| `historical-records.csv` | Historical records (admins) | Three old orders. The first has its haemoglobin range and flag from the file, and flags worked out at import for the rest (marked as such); the second has no release date, so it is dated on its collection day; the third is dated in the future and refused. Importing it again adds nothing. |

The result files need orders that exist in your Scopex: replace
`ACCESSION-1` and `ACCESSION-2` with the accession numbers (or a specimen
barcode) of two blood test orders whose specimens have been received, for
example two of the orders `bulk-orders.csv` created.

`results-wide.csv` has no test column. If an order has two tests with a
result of the same name (the example Blood Test and Stool Examination both
have "Red blood cells"), choose **Blood Test** under *Test* when mapping the
columns.

`results.hl7` needs the same: its two messages are for Ada Sampleton and
Ben Testwell from `bulk-orders.csv`, so replace `ACCESSION-1` with Ada's
blood test order and `ACCESSION-2` with Ben's, and receive their specimens
first. The file uses Windows line ends (`\r\n`); Scopex accepts `\r`,
`\n` or both.

`historical-records.csv` needs nothing in Scopex beyond the example
catalogue: it creates its own patients and orders. Only admins see this kind.

Dates are written YYYY-MM-DD; choose that format when mapping the columns.
