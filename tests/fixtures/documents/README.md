# Document fixtures

Synthetic documents for the AI document features: attaching files to the chat, matching a document's lines to card
charges (`match_document_lines`) and saving what a document says onto transactions (`save_document_details`).

| File | What it is |
|---|---|
| `ride-receipt-outbound.pdf` | A ride receipt: fare 28.12 and a tip of 6.00 charged separately the next day, with pickup, drop-off, distance and duration. |
| `ride-receipt-return.pdf` | The ride back: fare 31.40, tip 5.00. |
| `expense-report.pdf` | An expense report with three lines (the two rides as one amount each, a client dinner), a subtotal per section and a report total. |
| `card-statement.csv` | The card statement those documents are about: both fares, both tips, the dinner, and a coffee that is on no document. |

They model the two things that go wrong when a model does this by itself: a subtotal or total read as one more
expense, and one report line that is two charges on the card (a ride and its tip).

## Rules

- **Synthetic data only.** Never commit a real receipt, a real expense report, a real statement, a real card number or
  a real person's name.
- The files are written by `generate-documents.mjs`; change the definitions there and run it again:

  ```bash
  node tests/fixtures/documents/generate-documents.mjs
  ```

  `src/lib/documentFixtures.test.ts` fails when a committed file differs from what the script writes. The output is
  deterministic (no dates or ids in the PDFs), and git stores the files byte for byte (`.gitattributes`).
- The PDFs are one page of plain, uncompressed text, so their content can be read in a diff and searched in a test.

## What must come out

`EXPECTED_MATCH` in the script holds the report's lines as the assistant is told to pass them (rollups included, the
receipts' fare and tip as `parts`) and the result the matcher must give against `card-statement.csv`:

| Report line | Result |
|---|---|
| 1. CityRide, office to airport, 34.12 | Two charges: fare 28.12 (Mar 9) and tip 6.00 (Mar 10) |
| 2. CityRide, airport to home, 36.40 | Two charges: fare 31.40 (Mar 12) and tip 5.00 (Mar 13) |
| Subtotal ground transport, 70.52 | A rollup of lines 1 and 2; matched to no charge |
| 3. Harborlight Trattoria, 96.40 | One charge (Mar 10) |
| Subtotal meals, 96.40 | A rollup of line 3, although it equals the dinner charge |
| Report total, 166.92 | A rollup of lines 1 to 3 |

The coffee (7.85, Mar 11) is left over: on the statement, on no document.

## Using them by hand

Import `card-statement.csv` into any account on the Import page, attach the three PDFs to one message in the AI chat
and ask the assistant to check the report against the card. The e2e specs do not need these files: they mock the
provider and attach a few bytes with a PDF header.
