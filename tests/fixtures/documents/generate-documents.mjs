#!/usr/bin/env node
// Synthetic documents for the AI document features: two ride receipts, an
// expense report and the card statement their charges are on. Everything in
// them is invented (see README.md); nothing here may come from a real receipt,
// report or statement.
//
//   node tests/fixtures/documents/generate-documents.mjs
//
// writes the files beside this script. They are committed, and
// src/lib/documentFixtures.test.ts fails when they differ from what this
// script produces, so change the definitions below and run it again rather
// than editing a file by hand. The output is deterministic: no dates, no ids.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** The card statement: what the documents have to be matched against. Negative = money out. */
export const STATEMENT_ROWS = [
  { id: 1, date: '2026-03-09', description: 'CITYRIDE TRIP 8842', amount: -28.12 },
  { id: 2, date: '2026-03-10', description: 'CITYRIDE TIP 8842', amount: -6.0 },
  { id: 3, date: '2026-03-10', description: 'HARBORLIGHT TRATTORIA', amount: -96.4 },
  { id: 4, date: '2026-03-11', description: 'UNION SQUARE COFFEE', amount: -7.85 },
  { id: 5, date: '2026-03-12', description: 'CITYRIDE TRIP 9017', amount: -31.4 },
  { id: 6, date: '2026-03-13', description: 'CITYRIDE TIP 9017', amount: -5.0 },
];

const money = (value) => value.toFixed(2);
const row = (left, right, width = 62) => `${left}${' '.repeat(Math.max(1, width - left.length - right.length))}${right}`;

function rideReceipt({ number, when, pickup, dropoff, distance, duration, driver, vehicle, fare, tip }) {
  return {
    title: `CityRide receipt ${number}`,
    lines: [
      'CityRide',
      `Receipt ${number}`,
      '',
      `Trip date: ${when}`,
      `Pickup: ${pickup}`,
      `Drop-off: ${dropoff}`,
      `Distance: ${distance} mi`,
      `Duration: ${duration} min`,
      `Driver: ${driver}`,
      `Vehicle: ${vehicle}`,
      '',
      row('Trip fare', money(fare)),
      row('Tip (charged separately, the day after the trip)', money(tip)),
      row('Total', money(fare + tip)),
      '',
      'Paid with Visa ending 4821.',
      'The fare and the tip appear as two separate charges on your card.',
    ],
  };
}

/** The documents, as the lines printed on each page. */
export const DOCUMENTS = {
  'ride-receipt-outbound.pdf': rideReceipt({
    number: 'CR-8842',
    when: 'March 9, 2026 at 6:42 PM',
    pickup: '500 Howard St, San Francisco',
    dropoff: 'SFO Terminal 2',
    distance: '14.3',
    duration: '27',
    driver: 'Sam',
    vehicle: 'Gray Toyota Prius',
    fare: 28.12,
    tip: 6,
  }),
  'ride-receipt-return.pdf': rideReceipt({
    number: 'CR-9017',
    when: 'March 12, 2026 at 9:15 PM',
    pickup: 'SFO Terminal 2',
    dropoff: '88 Alder Ln, San Francisco',
    distance: '15.1',
    duration: '31',
    driver: 'Priya',
    vehicle: 'White Honda Insight',
    fare: 31.4,
    tip: 5,
  }),
  'expense-report.pdf': {
    title: 'Expense report ER-2291',
    lines: [
      'Expense report ER-2291',
      'Employee: Avery Parker',
      'Purpose: Client Summit, San Francisco',
      'Period: March 9 to March 13, 2026',
      '',
      row('Line  Date        Description', 'Amount'),
      '--------------------------------------------------------------',
      'Ground transport',
      row('1     2026-03-09  CityRide, office to airport', '34.12'),
      row('2     2026-03-12  CityRide, airport to home', '36.40'),
      row('      Subtotal ground transport', '70.52'),
      '',
      'Meals',
      row('3     2026-03-10  Harborlight Trattoria, client dinner', '96.40'),
      row('      Subtotal meals', '96.40'),
      '',
      '--------------------------------------------------------------',
      row('Report total', '166.92'),
      '',
      'Lines 1 and 2 are the ride totals, fare and tip together.',
    ],
  },
};

/**
 * The report's lines as the assistant is told to pass them to
 * match_document_lines (rollups included, the receipts' breakdown as parts),
 * and what the matcher must make of them against STATEMENT_ROWS.
 */
export const EXPECTED_MATCH = {
  currency: 'USD',
  lines: [
    { ref: 'L1', date: '2026-03-09', amount: 34.12, label: 'CityRide, office to airport', kind: 'item', parts: [{ label: 'Fare', amount: 28.12 }, { label: 'Tip', amount: 6 }] },
    { ref: 'L2', date: '2026-03-12', amount: 36.4, label: 'CityRide, airport to home', kind: 'item', parts: [{ label: 'Fare', amount: 31.4 }, { label: 'Tip', amount: 5 }] },
    { ref: 'S1', amount: 70.52, label: 'Subtotal ground transport', kind: 'subtotal' },
    { ref: 'L3', date: '2026-03-10', amount: 96.4, label: 'Harborlight Trattoria, client dinner', kind: 'item' },
    { ref: 'S2', amount: 96.4, label: 'Subtotal meals', kind: 'subtotal' },
    { ref: 'T', amount: 166.92, label: 'Report total', kind: 'total' },
  ],
  result: {
    L1: { status: 'matched_parts', transactions: { Fare: 1, Tip: 2 } },
    L2: { status: 'matched_parts', transactions: { Fare: 5, Tip: 6 } },
    S1: { status: 'rollup', of: ['L1', 'L2'] },
    L3: { status: 'matched', transactions: [3] },
    S2: { status: 'rollup', of: ['L3'] },
    T: { status: 'rollup', of: ['L1', 'L2', 'L3'] },
  },
  /** On the statement and on no document. */
  leftover: [4],
};

const escapePdfText = (text) => text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

/**
 * A one-page PDF with plain, selectable text: the first line as a heading,
 * the rest in a fixed-width font so amounts line up. Uncompressed and ASCII
 * only, so the text can be found in the bytes.
 */
export function buildPdf({ title, lines }) {
  for (const line of lines) {
    if (/[^\x20-\x7e]/.test(line)) {
      throw new Error(`Fixture text must be printable ASCII: ${JSON.stringify(line)}`);
    }
  }
  const [heading, ...body] = lines;
  const content = [
    'BT',
    '/F1 16 Tf',
    '72 720 Td',
    `(${escapePdfText(heading)}) Tj`,
    '/F2 10 Tf',
    '14 TL',
    '0 -10 Td',
    ...body.map((line) => `T* (${escapePdfText(line)}) Tj`),
    'ET',
  ].join('\n');

  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
    `<< /Title (${escapePdfText(title)}) /Producer (ptbudget synthetic fixture) >>`,
  ];

  let pdf = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${objects.length} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

export function buildStatementCsv() {
  const lines = ['Date,Description,Amount', ...STATEMENT_ROWS.map((entry) => `${entry.date},${entry.description},${money(entry.amount)}`)];
  return Buffer.from(`${lines.join('\r\n')}\r\n`, 'utf8');
}

/** Every fixture file, by name. */
export function generateDocuments() {
  const files = new Map();
  for (const [name, definition] of Object.entries(DOCUMENTS)) {
    files.set(name, buildPdf(definition));
  }
  files.set('card-statement.csv', buildStatementCsv());
  return files;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  mkdirSync(HERE, { recursive: true });
  for (const [name, bytes] of generateDocuments()) {
    writeFileSync(join(HERE, name), bytes);
    console.log(`${name}  ${bytes.length} bytes`);
  }
}
