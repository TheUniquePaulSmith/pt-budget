import { describe, expect, it } from 'vitest';

import { findLikelyDuplicates, findOtherAccountOverlap, sameWording, type DuplicateCandidate } from './likelyDuplicates';

describe('sameWording', () => {
  it.each([
    ['the text repeated with the date', '417 ACME PAYROLL', '417 ACME PAYROLL 417 ACME PAYROLL 260605'],
    ['the date on one side only', 'ONLINE BILL TO CARD', 'ONLINE BILL TO CARD 060526'],
    ['the date glued to a word', 'SOLAR CO DEBIT', 'SOLAR CO DEBIT SOLAR CO DEBIT062026'],
    ['words run together', 'TOWN GYM AUTOPAY', 'TOWN GYMAUTOPAY 060526'],
    ['the end cut off', 'Outside Transfer from Lakeside Bank', 'Outside Transfer from Lakeside Ban'],
    ['the words in another order, cut off', 'PURCHASE CORNER MARKET #7', 'CORNER MARKET #7 PURCHASE CORNER MAR'],
    ['a longer text around the same reference', 'Person Pay 20260605 K83TR21', 'Ref K83TR21 Money Sent to Alex Person Pay 20260605 K83TR21'],
  ])('recognises %s', (_, a, b) => {
    expect(sameWording(a, b, '2026-06-05')).toBe(true);
    expect(sameWording(b, a, '2026-06-05')).toBe(true);
  });

  it.each([
    ['another merchant', 'CORNER MARKET', 'HARBOR COFFEE'],
    ['another cheque number', 'CHECK 1041', 'CHECK 1042'],
    ['another reference', 'WEB TRANSFER 4481902', 'WEB TRANSFER 7730155'],
    ['no words at all', '4481902', '4481902 7'],
  ])('keeps %s apart', (_, a, b) => {
    expect(sameWording(a, b, '2026-06-05')).toBe(false);
  });
});

const candidate = (patch: Partial<DuplicateCandidate>): DuplicateCandidate => ({
  tempId: 1,
  stagedAccountId: 1,
  stagedDescription: 'VENMO CASHOUT',
  stagedReference: null,
  storedId: 10,
  storedAccountId: 1,
  storedDescription: 'VENMO CASHOUT VENMO CASHOUT 260605',
  storedReference: null,
  date: '2026-06-05',
  exact: false,
  ...patch,
});

describe('findLikelyDuplicates', () => {
  it('lets a stored row answer for one row of the file only', () => {
    // Two cashouts of one amount on one day, one of them stored: the other is new.
    expect(findLikelyDuplicates([candidate({ tempId: 1 }), candidate({ tempId: 2 })]).map((row) => row.tempId)).toEqual([1]);
    const both = [1, 2].flatMap((tempId) => [10, 11].map((storedId) => candidate({ tempId, storedId })));
    expect(findLikelyDuplicates(both)).toHaveLength(2);
  });

  it('leaves a stored row to the exact match that already claims it', () => {
    expect(findLikelyDuplicates([candidate({ tempId: 1, exact: true }), candidate({ tempId: 2 })])).toEqual([]);
  });

  it('ignores other accounts and rows the bank numbered differently', () => {
    expect(findLikelyDuplicates([candidate({ storedAccountId: 2 })])).toEqual([]);
    expect(findLikelyDuplicates([candidate({ stagedReference: 'A1', storedReference: 'A2' })])).toEqual([]);
  });
});

describe('findOtherAccountOverlap', () => {
  const staged = Array.from({ length: 10 }, (_, index) => ({ accountId: 1, date: index < 6 ? '2026-06-05' : '2025-01-01' }));
  const coverage = [{ accountId: 2, firstDate: '2026-06-01', lastDate: '2026-06-30' }];
  const matches = (count: number) =>
    Array.from({ length: count }, (_, index) => candidate({ tempId: index, storedId: index, storedAccountId: 2 }));

  it('counts only the rows whose dates the other account covers', () => {
    expect(findOtherAccountOverlap(matches(4), staged, coverage, 0)).toEqual({ accountId: 2, count: 4, total: 6 });
  });

  it('says nothing about a few coincidences or a file the chosen account has too', () => {
    expect(findOtherAccountOverlap(matches(2), staged, coverage, 0)).toBeNull();
    expect(findOtherAccountOverlap(matches(4), staged, coverage, 4)).toBeNull();
  });
});
