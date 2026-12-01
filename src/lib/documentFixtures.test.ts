/**
 * The synthetic documents in tests/fixtures/documents: the committed files are
 * what their generator writes, they are accepted as attachments, and the
 * matcher pairs the expense report with the card statement the way the
 * fixture says it should (a ride's fare and tip are one report line, a
 * subtotal is never an expense).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  DOCUMENTS,
  EXPECTED_MATCH,
  STATEMENT_ROWS,
  generateDocuments,
} from '../../tests/fixtures/documents/generate-documents.mjs';
import { sniffAttachmentType } from './aiAttachments/attachmentRules';
import { sumAmounts } from './aiTools/decimalMath';
import { matchDocumentLines, type DocumentLineInput, type MatchCandidate } from './documentMatching';

const FIXTURE_DIRECTORY = join(process.cwd(), 'tests', 'fixtures', 'documents');

const candidates: MatchCandidate[] = STATEMENT_ROWS.map((row) => ({
  id: row.id,
  date: row.date,
  amount: row.amount,
  description: row.description,
  currency: 'USD',
  accountId: 1,
  accountName: 'Rewards Visa',
}));

describe('synthetic document fixtures', () => {
  const generated = generateDocuments();

  it.each([...generated.keys()])('%s is what the generator writes', (name) => {
    const committed = readFileSync(join(FIXTURE_DIRECTORY, name));
    expect(committed.equals(generated.get(name) as Buffer), `${name} differs: run node tests/fixtures/documents/generate-documents.mjs`).toBe(true);
  });

  it.each(Object.keys(DOCUMENTS))('%s is a PDF the chat accepts, with its text in plain sight', (name) => {
    const bytes = generated.get(name) as Buffer;
    expect(sniffAttachmentType(new Uint8Array(bytes))).toMatchObject({ kind: 'pdf', mediaType: 'application/pdf' });

    const text = bytes.toString('latin1');
    for (const line of DOCUMENTS[name as keyof typeof DOCUMENTS].lines.filter(Boolean)) {
      // Parentheses are escaped inside a PDF string.
      expect(text).toContain(line.replace(/[()\\]/g, '\\$&'));
    }
    // The cross-reference table points at the objects.
    const xref = Number(/startxref\n(\d+)\n%%EOF/.exec(text)?.[1]);
    expect(text.slice(xref, xref + 4)).toBe('xref');
    const firstObject = Number(/\n(\d{10}) 00000 n /.exec(text)?.[1]);
    expect(text.slice(firstObject, firstObject + 7)).toBe('1 0 obj');
  });

  it('the report adds up the way it prints', () => {
    const amount = (ref: string) => EXPECTED_MATCH.lines.find((line) => line.ref === ref)!.amount;
    expect(sumAmounts([amount('L1'), amount('L2')], amount('S1'))).toMatchObject({ matches: true });
    expect(sumAmounts([amount('L1'), amount('L2'), amount('L3')], amount('T'))).toMatchObject({ matches: true });
  });

  it('the matcher pairs the report with the statement: fare and tip on one line, subtotals as rollups', () => {
    const result = matchDocumentLines(EXPECTED_MATCH.lines as DocumentLineInput[], candidates, { documentCurrency: EXPECTED_MATCH.currency });
    const byRef = Object.fromEntries(result.lines.map((line) => [line.ref, line]));

    for (const [ref, expected] of Object.entries(EXPECTED_MATCH.result)) {
      const line = byRef[ref];
      expect(line.status, ref).toBe(expected.status);
      if ('of' in expected) {
        expect(line.rollup, ref).toMatchObject({ of: expected.of, matchesSum: true, difference: 0 });
        expect(line.charges, ref).toEqual([]);
      } else if (Array.isArray(expected.transactions)) {
        expect(line.charges.map((charge) => charge.transactionId), ref).toEqual(expected.transactions);
      } else {
        expect(Object.fromEntries(line.charges.map((charge) => [charge.role, charge.transactionId])), ref).toEqual(expected.transactions);
      }
    }

    expect(result.leftoverCharges.map((charge) => charge.transactionId)).toEqual(EXPECTED_MATCH.leftover);
    expect(result.summary).toMatchObject({ itemCount: 3, rollupCount: 3, matched: 3, ambiguous: 0, unmatched: 0, itemsTotal: 166.92, matchedChargesTotal: 166.92 });
  });

  it('still finds a ride paid as two charges when the report line comes without its breakdown', () => {
    const withoutParts = (EXPECTED_MATCH.lines as DocumentLineInput[]).map((line) => ({ ...line, parts: undefined }));
    const result = matchDocumentLines(withoutParts, candidates, { documentCurrency: 'USD' });
    const byRef = Object.fromEntries(result.lines.map((line) => [line.ref, line]));

    // No single charge is 34.12 or 36.40: nothing is matched to the wrong charge, whatever else is decided.
    for (const ref of ['L1', 'L2']) {
      const ids = byRef[ref].charges.map((charge) => charge.transactionId).sort();
      expect(byRef[ref].status === 'matched', ref).toBe(false);
      if (byRef[ref].status === 'matched_group') {
        expect(ids, ref).toEqual(ref === 'L1' ? [1, 2] : [5, 6]);
      }
    }
    expect(byRef.L3.charges.map((charge) => charge.transactionId)).toEqual([3]);
    expect(byRef.S2.status).toBe('rollup');
  });
});
