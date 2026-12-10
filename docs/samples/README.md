# Sample import files

Synthetic files for trying the Import screen. Every name, number and date
in them is made up. They match the example catalogue (Test catalogue → Load
example catalogue).

| File | Import as | Shows |
|---|---|---|
| `bulk-orders.csv` | New patients and orders | Patients matched by MRN; an MRN with leading zeros kept; two rows for one new patient making one patient; a date that doesn't exist and an unknown test refused. Importing it again skips every order (by Order ID). |
| `results-wide.csv` | Results, one row per order | Columns named after the catalogue's results; a critically low haemoglobin; `<20` stored as a bound. |
| `results-long.csv` | Results, one row per result | Results matched by LOINC code; units checked against the catalogue. |

The result files need orders that exist in your Scopex: replace
`ACCESSION-1` and `ACCESSION-2` with the accession numbers (or a specimen
barcode) of two blood test orders whose specimens have been received, for
example two of the orders `bulk-orders.csv` created.

`results-wide.csv` has no test column. If an order has two tests with a
result of the same name (the example Blood Test and Stool Examination both
have "Red blood cells"), choose **Blood Test** under *Test* when mapping the
columns.

Dates are written YYYY-MM-DD; choose that format when mapping the columns.
