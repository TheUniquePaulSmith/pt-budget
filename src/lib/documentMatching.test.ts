import { describe, expect, it } from 'vitest';

import {
  DocumentMatchingError,
  GROUP_POOL_LIMIT,
  MAX_ALTERNATIVES,
  MAX_DOCUMENT_LINES,
  MAX_MATCH_CANDIDATES,
  matchDocumentLines,
  type DocumentLineInput,
  type MatchCandidate,
  type MatchedCharge,
} from './documentMatching';

const CARD = 'Travel Card';
const TRIP = 'CITYRIDE TRIP';
const TIP = 'CITYRIDE TIP';

/** A card charge as the database has it: `spend` 34.12 is stored as -34.12. */
function charge(id: number, date: string, spend: number, description: string, extra: Partial<MatchCandidate> = {}): MatchCandidate {
  return { id, date, amount: -spend, description, currency: 'USD', accountId: 2, accountName: CARD, ...extra };
}

/** The same charge as the result reports it. */
function used(id: number, date: string, amount: number, description: string, role?: string): MatchedCharge {
  const matched: MatchedCharge = { transactionId: id, date, amount, description, accountName: CARD };
  if (role) matched.role = role;
  return matched;
}

function line(ref: string, amount: number, extra: Partial<DocumentLineInput> = {}): DocumentLineInput {
  return { ref, amount, ...extra };
}

function lineOf(result: ReturnType<typeof matchDocumentLines>, ref: string) {
  const found = result.lines.find((entry) => entry.ref === ref);
  if (!found) throw new Error(`no line ${ref}`);
  return found;
}

function ids(charges: MatchedCharge[]): number[] {
  return charges.map((entry) => entry.transactionId);
}

describe('matchDocumentLines: a work-trip expense report', () => {
  const REPORT: DocumentLineInput[] = [
    { ref: 'L1', date: '2026-03-02', amount: 412.6, label: 'Skyways Air - round trip SEA-DEN', kind: 'item' },
    { ref: 'L2', date: '2026-03-13', amount: 780, label: 'Harborview Hotel, 4 nights', kind: 'item' },
    { ref: 'L3', amount: 1192.6, label: 'Lodging & air subtotal', kind: 'subtotal' },
    {
      ref: 'L4',
      date: '2026-03-09',
      amount: 34.12,
      label: 'CityRide: Airport to hotel',
      parts: [{ label: 'Fare', amount: 28.12 }, { label: 'Tip', amount: 6 }],
    },
    { ref: 'L5', date: '2026-03-13', amount: 41.5, label: 'CityRide: Hotel to airport' },
    { ref: 'L6', date: '2026-03-11', amount: 96.4, label: 'Client dinner' },
    // No kind on the last two: the label says what they are.
    { ref: 'L7', amount: 172.02, label: 'Ground & meals subtotal' },
    { ref: 'L8', amount: 1364.62, label: 'Report total' },
  ];

  const CHARGES: MatchCandidate[] = [
    charge(101, '2026-03-03', 412.6, 'SKYWAYS AIR 0167234518843'),
    charge(102, '2026-03-13', 780, 'HARBORVIEW HOTEL DENVER CO'),
    charge(103, '2026-03-09', 28.12, TRIP),
    charge(104, '2026-03-10', 6, TIP),
    charge(105, '2026-03-13', 35.5, TRIP),
    charge(106, '2026-03-14', 6, TIP),
    charge(107, '2026-03-11', 96.4, 'TST* LARIMER CHOPHOUSE'),
    // Personal spending during the trip: neither is on the report.
    charge(108, '2026-03-12', 23.75, 'GREEN LEAF PHARMACY #204'),
    charge(109, '2026-03-11', 18.4, TRIP),
  ];

  it('matches items, verifies the rollups and leaves the personal charges over', () => {
    const result = matchDocumentLines(REPORT, CHARGES);

    expect(result).toEqual({
      lines: [
        {
          ref: 'L1',
          label: 'Skyways Air - round trip SEA-DEN',
          date: '2026-03-02',
          amount: 412.6,
          status: 'matched',
          charges: [used(101, '2026-03-03', 412.6, 'SKYWAYS AIR 0167234518843')],
          chargesTotal: 412.6,
          notes: [],
        },
        {
          ref: 'L2',
          label: 'Harborview Hotel, 4 nights',
          date: '2026-03-13',
          amount: 780,
          status: 'matched',
          charges: [used(102, '2026-03-13', 780, 'HARBORVIEW HOTEL DENVER CO')],
          chargesTotal: 780,
          notes: [],
        },
        {
          ref: 'L3',
          label: 'Lodging & air subtotal',
          date: null,
          amount: 1192.6,
          status: 'rollup',
          charges: [],
          rollup: { of: ['L1', 'L2'], itemsSum: 1192.6, difference: 0, matchesSum: true, basis: 'declared+sum', scope: 'run' },
          notes: ['equals the sum of L1 and L2'],
        },
        {
          ref: 'L4',
          label: 'CityRide: Airport to hotel',
          date: '2026-03-09',
          amount: 34.12,
          status: 'matched_parts',
          charges: [used(103, '2026-03-09', 28.12, TRIP, 'Fare'), used(104, '2026-03-10', 6, TIP, 'Tip')],
          chargesTotal: 34.12,
          notes: [],
        },
        {
          ref: 'L5',
          label: 'CityRide: Hotel to airport',
          date: '2026-03-13',
          amount: 41.5,
          status: 'matched_group',
          charges: [used(105, '2026-03-13', 35.5, TRIP), used(106, '2026-03-14', 6, TIP)],
          chargesTotal: 41.5,
          notes: [],
        },
        {
          ref: 'L6',
          label: 'Client dinner',
          date: '2026-03-11',
          amount: 96.4,
          status: 'matched',
          charges: [used(107, '2026-03-11', 96.4, 'TST* LARIMER CHOPHOUSE')],
          chargesTotal: 96.4,
          notes: ['matched on amount and date only; no word of the line label appears in the charge description'],
        },
        {
          ref: 'L7',
          label: 'Ground & meals subtotal',
          date: null,
          amount: 172.02,
          status: 'rollup',
          charges: [],
          rollup: { of: ['L4', 'L5', 'L6'], itemsSum: 172.02, difference: 0, matchesSum: true, basis: 'declared+sum', scope: 'run' },
          notes: ['equals the sum of L4–L6'],
        },
        {
          ref: 'L8',
          label: 'Report total',
          date: null,
          amount: 1364.62,
          status: 'rollup',
          charges: [],
          rollup: {
            of: ['L1', 'L2', 'L4', 'L5', 'L6'],
            itemsSum: 1364.62,
            difference: 0,
            matchesSum: true,
            basis: 'declared+sum',
            scope: 'all',
          },
          notes: ['equals the sum of all 5 item lines so far'],
        },
      ],
      leftoverCharges: [used(109, '2026-03-11', 18.4, TRIP), used(108, '2026-03-12', 23.75, 'GREEN LEAF PHARMACY #204')],
      currencyMismatches: [],
      summary: {
        itemCount: 5,
        rollupCount: 3,
        matched: 5,
        ambiguous: 0,
        unmatched: 0,
        itemsTotal: 1364.62,
        matchedChargesTotal: 1364.62,
        leftoverCount: 2,
      },
      warnings: [],
    });
  });

  it('never gives a rollup a charge, even one of exactly its amount', () => {
    const result = matchDocumentLines(REPORT, [...CHARGES, charge(110, '2026-03-13', 172.02, 'SUMMIT OUTFITTERS')]);

    expect(lineOf(result, 'L7').status).toBe('rollup');
    expect(lineOf(result, 'L7').charges).toEqual([]);
    expect(ids(result.leftoverCharges)).toEqual([109, 108, 110]);
  });

  it('is deterministic and leaves its input alone', () => {
    const linesBefore = JSON.stringify(REPORT);
    const chargesBefore = JSON.stringify(CHARGES);
    const first = matchDocumentLines(REPORT, CHARGES);
    const second = matchDocumentLines(REPORT, [...CHARGES].reverse());

    expect(second).toEqual(first);
    expect(JSON.stringify(REPORT)).toBe(linesBefore);
    expect(JSON.stringify(CHARGES)).toBe(chargesBefore);
  });
});

describe('matchDocumentLines: rollups', () => {
  it('keeps a subtotal that does not add up as a rollup and warns', () => {
    const result = matchDocumentLines(
      [line('A', 10, { label: 'Taxi' }), line('B', 20, { label: 'Lunch' }), line('S', 35, { label: 'Meals', kind: 'subtotal' })],
      []
    );

    expect(lineOf(result, 'S')).toEqual({
      ref: 'S',
      label: 'Meals',
      date: null,
      amount: 35,
      status: 'rollup',
      charges: [],
      rollup: { of: ['A', 'B'], itemsSum: 30, difference: 5, matchesSum: false, basis: 'declared', scope: 'run' },
      notes: ['said to be a subtotal but does not equal the sum of A and B (30.00); the difference is 5.00'],
    });
    expect(result.warnings).toEqual(['the subtotal (S) does not equal the sum of its items (difference 5.00)']);
    expect(result.summary).toMatchObject({ itemCount: 2, rollupCount: 1, unmatched: 2, itemsTotal: 30 });
  });

  it('measures a total that does not add up against every item', () => {
    const result = matchDocumentLines(
      [line('A', 10), line('B', 20), line('S', 30, { kind: 'subtotal' }), line('C', 5), line('T', 47, { kind: 'total' })],
      []
    );

    expect(lineOf(result, 'T').rollup).toEqual({
      of: ['A', 'B', 'C'],
      itemsSum: 35,
      difference: 12,
      matchesSum: false,
      basis: 'declared',
      scope: 'all',
    });
    expect(result.warnings).toEqual(['the report total (T) does not equal the sum of its items (difference 12.00)']);
  });

  it('lets a total cover all items across two subtotals', () => {
    const result = matchDocumentLines(
      [
        line('A', 10),
        line('B', 20),
        line('S1', 30, { kind: 'subtotal' }),
        line('C', 5),
        line('D', 7),
        line('S2', 12, { kind: 'subtotal' }),
        line('T', 42, { kind: 'total' }),
      ],
      []
    );

    expect(lineOf(result, 'S1').rollup).toMatchObject({ of: ['A', 'B'], scope: 'run', basis: 'declared+sum' });
    expect(lineOf(result, 'S2').rollup).toMatchObject({ of: ['C', 'D'], scope: 'run', basis: 'declared+sum' });
    expect(lineOf(result, 'T').rollup).toEqual({
      of: ['A', 'B', 'C', 'D'],
      itemsSum: 42,
      difference: 0,
      matchesSum: true,
      basis: 'declared+sum',
      scope: 'all',
    });
    expect(result.warnings).toEqual([]);
    expect(result.summary).toMatchObject({ itemCount: 4, rollupCount: 3, itemsTotal: 42 });
  });

  it('falls back to the run when a total only covers the lines since the last rollup', () => {
    // Two receipts in one call, each with its own total.
    const result = matchDocumentLines(
      [line('A', 10), line('B', 20), line('T1', 30, { kind: 'total' }), line('C', 5), line('D', 7), line('T2', 12, { kind: 'total' })],
      []
    );

    expect(lineOf(result, 'T1').rollup).toMatchObject({ of: ['A', 'B'], scope: 'all', basis: 'declared+sum' });
    expect(lineOf(result, 'T2').rollup).toMatchObject({ of: ['C', 'D'], scope: 'run', basis: 'declared+sum', matchesSum: true });
    expect(result.warnings).toEqual([]);
  });

  it.each([
    ['Subtotal', 'run'],
    ['Sub-total', 'run'],
    ['Sub total:', 'run'],
    ['TOTAL', 'all'],
    ['Grand Total', 'all'],
    ['Amount due', 'all'],
    ['Balance Due', 'all'],
    ['Report total (USD)', 'all'],
    ['Sum', 'all'],
  ])('reads the label "%s" as a rollup when no kind is given', (label, scope) => {
    // 10 + 20, a subtotal, then 5 + 7: the run adds up to 12, everything to 42.
    const amount = scope === 'run' ? 12 : 42;
    const result = matchDocumentLines(
      [line('A', 10), line('B', 20), line('S', 30, { kind: 'subtotal' }), line('C', 5), line('D', 7), line('R', amount, { label })],
      [charge(1, '2026-03-10', amount, 'ANY SHOP')]
    );

    expect(lineOf(result, 'R').status).toBe('rollup');
    expect(lineOf(result, 'R').rollup).toMatchObject({ basis: 'declared+sum', scope });
    expect(ids(result.leftoverCharges)).toEqual([1]);
  });

  it.each(['Totals by category', 'Summary', 'Subtotaling fee'])('does not read the label "%s" as a rollup', (label) => {
    const result = matchDocumentLines([line('A', 12, { label })], []);

    expect(lineOf(result, 'A').status).toBe('unmatched');
  });

  describe('a line that equals the sum of the lines before it but is not called a rollup', () => {
    const lines = [line('A', 10, { date: '2026-03-10' }), line('B', 20, { date: '2026-03-10' }), line('C', 30, { date: '2026-03-10' })];
    const small = [charge(1, '2026-03-10', 10, 'CORNER BAKERY'), charge(2, '2026-03-10', 20, 'CITY BOOKSHOP')];

    it('stays an item when a charge matches it', () => {
      const result = matchDocumentLines(lines, [...small, charge(3, '2026-03-11', 30, 'RIVERFRONT GRILL')]);

      expect(lineOf(result, 'C')).toMatchObject({
        status: 'matched',
        charges: [used(3, '2026-03-11', 30, 'RIVERFRONT GRILL')],
        notes: ['also equals the sum of A and B; kept as an item because a charge matches it'],
      });
      expect(lineOf(result, 'C').rollup).toBeUndefined();
      expect(result.summary).toMatchObject({ itemCount: 3, rollupCount: 0, matched: 3, itemsTotal: 60 });
      expect(result.warnings).toEqual([]);
    });

    it('becomes a rollup when no charge matches it', () => {
      const result = matchDocumentLines(lines, small);

      expect(lineOf(result, 'C')).toEqual({
        ref: 'C',
        label: null,
        date: '2026-03-10',
        amount: 30,
        status: 'rollup',
        charges: [],
        rollup: { of: ['A', 'B'], itemsSum: 30, difference: 0, matchesSum: true, basis: 'sum', scope: 'run' },
        notes: ['equals the sum of A and B but no label says subtotal, and no charge matches it'],
      });
      expect(result.warnings).toEqual([
        'C is not labelled as a rollup but equals the sum of A and B and no charge matches it; it was treated as a subtotal',
      ]);
      expect(result.summary).toMatchObject({ itemCount: 2, rollupCount: 1, matched: 2, unmatched: 0, itemsTotal: 30 });
    });

    it('does so even when the model called it an item', () => {
      const result = matchDocumentLines([lines[0], lines[1], { ...lines[2], kind: 'item' }], small);

      expect(lineOf(result, 'C').rollup).toMatchObject({ basis: 'sum', scope: 'run' });
    });

    it('needs at least two lines before it', () => {
      const result = matchDocumentLines([line('A', 30), line('B', 30)], []);

      expect(result.lines.map((entry) => entry.status)).toEqual(['unmatched', 'unmatched']);
    });

    it('ends the run for the rollups after it', () => {
      const result = matchDocumentLines([...lines, line('D', 5), line('T', 35, { label: 'Total' })], small);

      expect(lineOf(result, 'C').status).toBe('rollup');
      // 10 + 20 + 5: the undeclared subtotal is not counted as an item.
      expect(lineOf(result, 'T').rollup).toEqual({
        of: ['A', 'B', 'D'],
        itemsSum: 35,
        difference: 0,
        matchesSum: true,
        basis: 'declared+sum',
        scope: 'all',
      });
    });

    it('recognises an undeclared grand total after a subtotal', () => {
      const result = matchDocumentLines(
        [line('A', 10), line('B', 20), line('S', 30, { kind: 'subtotal' }), line('C', 5), line('G', 35)],
        []
      );

      expect(lineOf(result, 'G').rollup).toEqual({
        of: ['A', 'B', 'C'],
        itemsSum: 35,
        difference: 0,
        matchesSum: true,
        basis: 'sum',
        scope: 'all',
      });
      expect(lineOf(result, 'G').notes).toEqual([
        'equals the sum of all 3 item lines so far but no label says total, and no charge matches it',
      ]);
    });
  });

  describe('"Total Wine & More"', () => {
    const wine = charge(1, '2026-03-10', 54.31, 'TOTAL WINE & MORE #1042');

    it('stays an item when the model says so', () => {
      const result = matchDocumentLines([line('W', 54.31, { label: 'Total Wine & More', kind: 'item', date: '2026-03-10' })], [wine]);

      expect(lineOf(result, 'W')).toMatchObject({ status: 'matched', chargesTotal: 54.31, notes: [] });
      expect(ids(lineOf(result, 'W').charges)).toEqual([1]);
      expect(result.warnings).toEqual([]);
    });

    it('is taken for a total that does not add up when no kind is given', () => {
      const result = matchDocumentLines([line('W', 54.31, { label: 'Total Wine & More', date: '2026-03-10' })], [wine]);

      expect(lineOf(result, 'W')).toMatchObject({
        status: 'rollup',
        charges: [],
        rollup: { of: [], itemsSum: 0, difference: 54.31, matchesSum: false, basis: 'declared', scope: 'all' },
        notes: ['said to be a total but no item lines come before it'],
      });
      expect(result.warnings).toEqual(['the report total (W) does not equal the sum of its items (difference 54.31)']);
      expect(ids(result.leftoverCharges)).toEqual([1]);
    });
  });
});

describe('matchDocumentLines: one charge', () => {
  it('pairs two identical lines with two identical charges in a fixed order', () => {
    const coffee = { label: 'Blue Bottle Coffee', date: '2026-03-10' };
    const result = matchDocumentLines(
      [line('C1', 12, coffee), line('C2', 12, coffee)],
      [charge(7, '2026-03-10', 12, 'SQ *BLUE BOTTLE COFFEE'), charge(5, '2026-03-10', 12, 'SQ *BLUE BOTTLE COFFEE')]
    );

    expect(lineOf(result, 'C1')).toMatchObject({
      status: 'matched',
      notes: ['2 identical charges (same merchant and amount) fit; the earliest was taken'],
    });
    expect(ids(lineOf(result, 'C1').charges)).toEqual([5]);
    expect(lineOf(result, 'C2')).toMatchObject({ status: 'matched', notes: [] });
    expect(ids(lineOf(result, 'C2').charges)).toEqual([7]);
    expect(result.leftoverCharges).toEqual([]);
  });

  it('takes the earlier of two identical charges on different days when both are as far away', () => {
    const result = matchDocumentLines(
      [line('C1', 12, { date: '2026-03-10' })],
      [charge(5, '2026-03-11', 12, 'SQ *BLUE BOTTLE COFFEE'), charge(7, '2026-03-09', 12, 'SQ *BLUE BOTTLE COFFEE')]
    );

    expect(ids(lineOf(result, 'C1').charges)).toEqual([7]);
    expect(ids(result.leftoverCharges)).toEqual([5]);
  });

  it('is ambiguous between two same-amount charges at different merchants when there is no label', () => {
    const result = matchDocumentLines(
      [line('X', 12, { date: '2026-03-10' })],
      [charge(5, '2026-03-10', 12, 'SQ *BLUE BOTTLE COFFEE'), charge(7, '2026-03-10', 12, 'CITY BOOKSHOP')]
    );

    expect(lineOf(result, 'X')).toEqual({
      ref: 'X',
      label: null,
      date: '2026-03-10',
      amount: 12,
      status: 'ambiguous',
      charges: [],
      alternatives: [[used(5, '2026-03-10', 12, 'SQ *BLUE BOTTLE COFFEE')], [used(7, '2026-03-10', 12, 'CITY BOOKSHOP')]],
      notes: ['2 charges of 12.00 fit equally well'],
    });
    expect(ids(result.leftoverCharges)).toEqual([5, 7]);
    expect(result.summary).toMatchObject({ matched: 0, ambiguous: 1, unmatched: 0, matchedChargesTotal: 0, leftoverCount: 2 });
  });

  it('lists at most five alternatives', () => {
    const shops = ['ALDER', 'BIRCH', 'CEDAR', 'DOGWOOD', 'ELM', 'FIR'];
    const result = matchDocumentLines(
      [line('X', 9.99)],
      shops.map((shop, index) => charge(index + 1, '2026-03-10', 9.99, `${shop} MARKET`))
    );

    expect(lineOf(result, 'X').status).toBe('ambiguous');
    expect(lineOf(result, 'X').alternatives).toHaveLength(MAX_ALTERNATIVES);
    expect(lineOf(result, 'X').notes).toEqual(['6 charges of 9.99 fit equally well']);
  });

  it('lets the label choose, ahead of the closer date', () => {
    const result = matchDocumentLines(
      [line('X', 12, { date: '2026-03-10', label: 'City Bookshop' })],
      [charge(5, '2026-03-10', 12, 'SQ *BLUE BOTTLE COFFEE'), charge(7, '2026-03-12', 12, 'CITY BOOKSHOP #12')]
    );

    expect(lineOf(result, 'X')).toMatchObject({ status: 'matched', notes: [] });
    expect(ids(lineOf(result, 'X').charges)).toEqual([7]);
  });

  it('uses the company name as well as the description', () => {
    const result = matchDocumentLines(
      [line('X', 54, { date: '2026-03-10', label: 'Riverfront Grill' })],
      [
        charge(5, '2026-03-10', 54, 'POS 8841 MARKET STREET'),
        charge(7, '2026-03-10', 54, 'TST* RG HOSPITALITY 0042', { companyId: 9, companyName: 'Riverfront Grill' }),
      ]
    );

    expect(ids(lineOf(result, 'X').charges)).toEqual([7]);
  });

  it('lets the closer date choose when the label does not', () => {
    const result = matchDocumentLines(
      [line('X', 12, { date: '2026-03-10' })],
      [charge(5, '2026-03-13', 12, 'SQ *BLUE BOTTLE COFFEE'), charge(7, '2026-03-11', 12, 'CITY BOOKSHOP')]
    );

    expect(ids(lineOf(result, 'X').charges)).toEqual([7]);
  });

  it('settles a line with a clear answer first, which clears up the other line', () => {
    const result = matchDocumentLines(
      [line('B', 12, { date: '2026-03-10' }), line('A', 12, { date: '2026-03-10', label: 'City Bookshop' })],
      [charge(5, '2026-03-10', 12, 'SQ *BLUE BOTTLE COFFEE'), charge(7, '2026-03-10', 12, 'CITY BOOKSHOP')]
    );

    expect(ids(lineOf(result, 'A').charges)).toEqual([7]);
    expect(lineOf(result, 'B').status).toBe('matched');
    expect(ids(lineOf(result, 'B').charges)).toEqual([5]);
  });

  it('settles a line with one possible charge before a line with several', () => {
    // A would rather have charge 5 (a day away), but it is all B can have; A still has 7.
    const result = matchDocumentLines(
      [line('A', 12, { date: '2026-03-10' }), line('B', 12, { date: '2026-03-06' })],
      [charge(5, '2026-03-09', 12, 'SQ *BLUE BOTTLE COFFEE'), charge(7, '2026-03-12', 12, 'CITY BOOKSHOP')]
    );

    expect(ids(lineOf(result, 'B').charges)).toEqual([5]);
    expect(ids(lineOf(result, 'A').charges)).toEqual([7]);
    expect(result.summary).toMatchObject({ matched: 2, unmatched: 0 });
  });

  it('gives the only charge to the first of two lines that want it', () => {
    const result = matchDocumentLines(
      [line('A', 12, { date: '2026-03-10' }), line('B', 12, { date: '2026-03-10' })],
      [charge(5, '2026-03-10', 12, 'CITY BOOKSHOP')]
    );

    expect(result.lines.map((entry) => entry.status)).toEqual(['matched', 'unmatched']);
    expect(result.summary).toMatchObject({ matched: 1, unmatched: 1, itemsTotal: 24, matchedChargesTotal: 12 });
  });

  it('respects the day window', () => {
    const lines = [line('X', 20, { date: '2026-03-10' })];

    const onTheEdge = matchDocumentLines(lines, [charge(1, '2026-03-14', 20, 'CITY BOOKSHOP')]);
    expect(onTheEdge.lines[0].status).toBe('matched');

    const before = matchDocumentLines(lines, [charge(1, '2026-03-06', 20, 'CITY BOOKSHOP')]);
    expect(before.lines[0].status).toBe('matched');

    const tooLate = matchDocumentLines(lines, [charge(1, '2026-03-15', 20, 'CITY BOOKSHOP')]);
    expect(tooLate.lines[0]).toMatchObject({ status: 'unmatched', charges: [], notes: [] });
    expect(tooLate.lines[0].chargesTotal).toBeUndefined();
    expect(ids(tooLate.leftoverCharges)).toEqual([1]);

    const widened = matchDocumentLines(lines, [charge(1, '2026-03-15', 20, 'CITY BOOKSHOP')], { dayWindow: 5 });
    expect(widened.lines[0].status).toBe('matched');

    const sameDayOnly = matchDocumentLines(lines, [charge(1, '2026-03-11', 20, 'CITY BOOKSHOP')], { dayWindow: 0 });
    expect(sameDayOnly.lines[0].status).toBe('unmatched');
  });

  it('counts days across a month end', () => {
    const result = matchDocumentLines([line('X', 20, { date: '2026-02-27' })], [charge(1, '2026-03-03', 20, 'CITY BOOKSHOP')]);

    expect(result.lines[0].status).toBe('matched');
  });

  it('matches a line without a date to a charge of any date', () => {
    const result = matchDocumentLines(
      [line('X', 20, { label: 'Bookshop' }), line('Y', 21, { label: 'Stationery', date: '' })],
      [charge(1, '2025-11-02', 20, 'CITY BOOKSHOP'), charge(2, '2026-07-19', 21, 'PAPER & INK')]
    );

    expect(lineOf(result, 'X')).toMatchObject({ status: 'matched', date: null, notes: [] });
    expect(lineOf(result, 'Y')).toMatchObject({
      status: 'matched',
      date: null,
      notes: ['matched on amount only; no word of the line label appears in the charge description'],
    });
  });

  it('matches a refund line to a refund row, not to a purchase of the same size', () => {
    const result = matchDocumentLines(
      [line('R', -45, { date: '2026-03-12', label: 'Summit Outfitters return' })],
      [
        charge(1, '2026-03-12', 45, 'SUMMIT OUTFITTERS'),
        { id: 2, date: '2026-03-13', amount: 45, description: 'SUMMIT OUTFITTERS RETURN', currency: 'USD', accountId: 2 },
      ]
    );

    expect(lineOf(result, 'R')).toEqual({
      ref: 'R',
      label: 'Summit Outfitters return',
      date: '2026-03-12',
      amount: -45,
      status: 'matched',
      charges: [{ transactionId: 2, date: '2026-03-13', amount: -45, description: 'SUMMIT OUTFITTERS RETURN', accountName: null }],
      chargesTotal: -45,
      notes: [],
    });
    expect(result.leftoverCharges).toEqual([used(1, '2026-03-12', 45, 'SUMMIT OUTFITTERS')]);
    expect(result.summary).toMatchObject({ itemsTotal: -45, matchedChargesTotal: -45 });
  });

  it('does not match a line of 0.00', () => {
    const result = matchDocumentLines([line('Z', 0, { label: 'Breakfast (included)' })], [charge(1, '2026-03-10', 0, 'HARBORVIEW HOTEL')]);

    expect(lineOf(result, 'Z')).toMatchObject({ status: 'unmatched', amount: 0, notes: ['a line of 0.00 is not matched against charges'] });
    expect(result.leftoverCharges).toEqual([used(1, '2026-03-10', 0, 'HARBORVIEW HOTEL')]);
  });
});

describe('matchDocumentLines: parts', () => {
  const ride = (extra: Partial<DocumentLineInput> = {}): DocumentLineInput =>
    line('R', 34.12, {
      date: '2026-03-09',
      label: 'CityRide',
      parts: [{ label: 'Fare', amount: 28.12 }, { label: 'Tip', amount: 6 }],
      ...extra,
    });

  it('ignores parts that do not add up to the line, and says so', () => {
    const result = matchDocumentLines(
      [ride({ parts: [{ label: 'Fare', amount: 28.12 }, { label: 'Tip', amount: 5 }] })],
      [charge(1, '2026-03-09', 28.12, TRIP), charge(2, '2026-03-10', 6, TIP)]
    );

    // The two charges still add up to the line, so the group pass finds them: no roles.
    expect(lineOf(result, 'R')).toEqual({
      ref: 'R',
      label: 'CityRide',
      date: '2026-03-09',
      amount: 34.12,
      status: 'matched_group',
      charges: [used(1, '2026-03-09', 28.12, TRIP), used(2, '2026-03-10', 6, TIP)],
      chargesTotal: 34.12,
      notes: ['the parts add up to 33.12, not the line amount 34.12; the breakdown was not used'],
    });
  });

  it('leaves the line unmatched when one part has no charge', () => {
    const result = matchDocumentLines([ride()], [charge(1, '2026-03-09', 28.12, TRIP)]);

    expect(lineOf(result, 'R')).toMatchObject({ status: 'unmatched', charges: [], notes: [] });
    expect(ids(result.leftoverCharges)).toEqual([1]);
  });

  it('falls through to the group sum when the charges are split differently from the parts', () => {
    const result = matchDocumentLines([ride()], [charge(1, '2026-03-09', 30, TRIP), charge(2, '2026-03-09', 4.12, TRIP)]);

    expect(lineOf(result, 'R').status).toBe('matched_group');
    expect(lineOf(result, 'R').charges).toEqual([used(1, '2026-03-09', 30, TRIP), used(2, '2026-03-09', 4.12, TRIP)]);
  });

  it('prefers one charge of the whole amount over the parts', () => {
    const result = matchDocumentLines(
      [ride()],
      [charge(1, '2026-03-09', 34.12, TRIP), charge(2, '2026-03-09', 28.12, TRIP), charge(3, '2026-03-10', 6, TIP)]
    );

    expect(lineOf(result, 'R').status).toBe('matched');
    expect(ids(lineOf(result, 'R').charges)).toEqual([1]);
    expect(ids(result.leftoverCharges)).toEqual([2, 3]);
  });

  it('takes the charges closest to the line when several of one merchant fit a part', () => {
    const result = matchDocumentLines(
      [ride({ date: '2026-03-12' })],
      [charge(1, '2026-03-09', 6, TIP), charge(2, '2026-03-12', 28.12, TRIP), charge(3, '2026-03-13', 6, TIP)]
    );

    expect(lineOf(result, 'R').status).toBe('matched_parts');
    expect(lineOf(result, 'R').charges).toEqual([used(2, '2026-03-12', 28.12, TRIP, 'Fare'), used(3, '2026-03-13', 6, TIP, 'Tip')]);
  });

  it('wants the charges of the parts within the day window of each other', () => {
    const undated = ride({ date: null });
    const farApart = [charge(1, '2026-03-01', 28.12, TRIP), charge(2, '2026-03-06', 6, TIP)];

    expect(matchDocumentLines([undated], farApart).lines[0].status).toBe('unmatched');
    expect(matchDocumentLines([undated], farApart, { dayWindow: 5 }).lines[0].status).toBe('matched_parts');
  });

  it('never takes the parts from two merchants', () => {
    const result = matchDocumentLines([ride()], [charge(1, '2026-03-09', 28.12, TRIP), charge(2, '2026-03-09', 6, 'METRO CAB TIP')]);

    expect(lineOf(result, 'R').status).toBe('unmatched');
  });

  it('is ambiguous when two merchants each have a charge for every part', () => {
    const result = matchDocumentLines(
      [ride({ label: null })],
      [
        charge(1, '2026-03-09', 28.12, TRIP),
        charge(2, '2026-03-09', 6, TIP),
        charge(3, '2026-03-09', 28.12, 'METRO CAB'),
        charge(4, '2026-03-09', 6, 'METRO CAB'),
      ]
    );

    expect(lineOf(result, 'R')).toMatchObject({
      status: 'ambiguous',
      charges: [],
      alternatives: [
        [used(1, '2026-03-09', 28.12, TRIP, 'Fare'), used(2, '2026-03-09', 6, TIP, 'Tip')],
        [used(3, '2026-03-09', 28.12, 'METRO CAB', 'Fare'), used(4, '2026-03-09', 6, 'METRO CAB', 'Tip')],
      ],
      notes: ['the parts fit the charges of 2 different merchants'],
    });
    expect(result.leftoverCharges).toHaveLength(4);
  });

  it('gives two equal parts two different charges', () => {
    const result = matchDocumentLines(
      [line('P', 24, { date: '2026-03-09', parts: [{ label: 'Day 1', amount: 12 }, { label: 'Day 2', amount: 12 }] })],
      [charge(2, '2026-03-10', 12, 'AIRPORT PARKING LOT B'), charge(1, '2026-03-09', 12, 'AIRPORT PARKING LOT B')]
    );

    expect(lineOf(result, 'P').charges).toEqual([
      used(1, '2026-03-09', 12, 'AIRPORT PARKING LOT B', 'Day 1'),
      used(2, '2026-03-10', 12, 'AIRPORT PARKING LOT B', 'Day 2'),
    ]);
  });
});

describe('matchDocumentLines: several charges of one merchant', () => {
  const PARKING = 'AIRPORT PARKING LOT B';

  it('adds up three charges', () => {
    const lines = [line('P', 60, { date: '2026-03-10', label: 'Airport parking' })];
    const charges = [charge(3, '2026-03-11', 15, PARKING), charge(1, '2026-03-09', 25, PARKING), charge(2, '2026-03-10', 20, PARKING)];

    const result = matchDocumentLines(lines, charges);
    expect(lineOf(result, 'P')).toEqual({
      ref: 'P',
      label: 'Airport parking',
      date: '2026-03-10',
      amount: 60,
      status: 'matched_group',
      charges: [used(1, '2026-03-09', 25, PARKING), used(2, '2026-03-10', 20, PARKING), used(3, '2026-03-11', 15, PARKING)],
      chargesTotal: 60,
      notes: [],
    });

    expect(matchDocumentLines(lines, charges, { maxGroupSize: 2 }).lines[0].status).toBe('unmatched');
    expect(matchDocumentLines(lines, charges, { maxGroupSize: 1 }).lines[0].status).toBe('unmatched');
  });

  it('combines four charges only when asked to, and never more', () => {
    const four = [10, 15, 20, 25].map((spend, index) => charge(index + 1, '2026-03-10', spend, PARKING));
    const five = [...four, charge(5, '2026-03-10', 30, PARKING)];

    expect(matchDocumentLines([line('P', 70)], four).lines[0].status).toBe('unmatched');
    expect(matchDocumentLines([line('P', 70)], four, { maxGroupSize: 4 }).lines[0].status).toBe('matched_group');
    expect(matchDocumentLines([line('P', 100)], five, { maxGroupSize: 9 }).lines[0].status).toBe('unmatched');
  });

  it('is ambiguous when two different sets add up', () => {
    const result = matchDocumentLines(
      [line('P', 50, { date: '2026-03-10' })],
      [
        charge(1, '2026-03-10', 30, PARKING),
        charge(2, '2026-03-10', 20, PARKING),
        charge(3, '2026-03-11', 40, PARKING),
        charge(4, '2026-03-11', 10, PARKING),
      ]
    );

    expect(lineOf(result, 'P')).toMatchObject({
      status: 'ambiguous',
      charges: [],
      alternatives: [
        [used(1, '2026-03-10', 30, PARKING), used(2, '2026-03-10', 20, PARKING)],
        [used(3, '2026-03-11', 40, PARKING), used(4, '2026-03-11', 10, PARKING)],
      ],
      notes: ['2 different sets of charges add up to 50.00'],
    });
    expect(result.summary).toMatchObject({ ambiguous: 1, leftoverCount: 4 });
  });

  it('is ambiguous when two merchants each add up', () => {
    const result = matchDocumentLines(
      [line('P', 50)],
      [
        charge(1, '2026-03-10', 30, PARKING),
        charge(2, '2026-03-10', 20, PARKING),
        charge(3, '2026-03-10', 25, 'METRO CAB'),
        charge(4, '2026-03-11', 25, 'METRO CAB'),
      ]
    );

    expect(lineOf(result, 'P').status).toBe('ambiguous');
    expect(lineOf(result, 'P').alternatives?.map(ids)).toEqual([[1, 2], [3, 4]]);
  });

  it('lets the label pick the merchant when two merchants add up', () => {
    const result = matchDocumentLines(
      [line('P', 50, { label: 'Metro Cab' })],
      [
        charge(1, '2026-03-10', 30, PARKING),
        charge(2, '2026-03-10', 20, PARKING),
        charge(3, '2026-03-10', 25, 'METRO CAB'),
        charge(4, '2026-03-11', 25, 'METRO CAB'),
      ]
    );

    expect(lineOf(result, 'P').status).toBe('matched_group');
    expect(ids(lineOf(result, 'P').charges)).toEqual([3, 4]);
  });

  it('does not look at other merchants while the one the label names is among the charges', () => {
    const result = matchDocumentLines(
      [line('P', 50, { label: 'Metro Cab' })],
      [charge(1, '2026-03-10', 30, PARKING), charge(2, '2026-03-10', 20, PARKING), charge(3, '2026-03-10', 25, 'METRO CAB')]
    );

    expect(lineOf(result, 'P').status).toBe('unmatched');
  });

  it('is not ambiguous between sets that differ only in an identical charge', () => {
    const result = matchDocumentLines(
      [line('R', 41.5, { date: '2026-03-13' })],
      [charge(1, '2026-03-13', 35.5, TRIP), charge(2, '2026-03-14', 6, TIP), charge(3, '2026-03-14', 6, TIP)]
    );

    expect(lineOf(result, 'R').status).toBe('matched_group');
    expect(ids(lineOf(result, 'R').charges)).toEqual([1, 2]);
    expect(ids(result.leftoverCharges)).toEqual([3]);
  });

  it('gives each of two rides the tip closest to its own date', () => {
    // The later ride comes first on the report; the earlier tip is not the one it gets.
    const result = matchDocumentLines(
      [line('R2', 41.5, { date: '2026-03-12', label: 'CityRide' }), line('R1', 34.12, { date: '2026-03-10', label: 'CityRide' })],
      [
        charge(1, '2026-03-10', 28.12, TRIP),
        charge(2, '2026-03-10', 6, TIP),
        charge(3, '2026-03-12', 35.5, TRIP),
        charge(4, '2026-03-13', 6, TIP),
      ]
    );

    expect(ids(lineOf(result, 'R2').charges)).toEqual([3, 4]);
    expect(ids(lineOf(result, 'R1').charges)).toEqual([1, 2]);
    expect(result.leftoverCharges).toEqual([]);
  });

  it('rejects group members that are too many days apart', () => {
    const farApart = [charge(1, '2026-03-01', 35.5, TRIP), charge(2, '2026-03-06', 6, TIP)];

    expect(matchDocumentLines([line('R', 41.5)], farApart).lines[0].status).toBe('unmatched');
    expect(matchDocumentLines([line('R', 41.5)], farApart, { dayWindow: 5 }).lines[0].status).toBe('matched_group');
  });

  it('keeps every member inside the day window of the line', () => {
    const result = matchDocumentLines(
      [line('R', 41.5, { date: '2026-03-01' })],
      [charge(1, '2026-03-05', 35.5, TRIP), charge(2, '2026-03-06', 6, TIP)]
    );

    expect(lineOf(result, 'R').status).toBe('unmatched');
  });

  it('never combines charges of different merchants', () => {
    const result = matchDocumentLines(
      [line('R', 41.5, { date: '2026-03-13' })],
      [charge(1, '2026-03-13', 35.5, TRIP), charge(2, '2026-03-13', 6, 'METRO CAB TIP')]
    );

    expect(lineOf(result, 'R').status).toBe('unmatched');
    expect(ids(result.leftoverCharges)).toEqual([1, 2]);
  });

  it('adds up a refund line from refund rows', () => {
    const refund = (id: number, date: string, amount: number): MatchCandidate => ({
      id,
      date,
      amount,
      description: 'SUMMIT OUTFITTERS RETURN',
      currency: 'USD',
      accountId: 2,
      accountName: CARD,
    });
    const result = matchDocumentLines([line('R', -50, { date: '2026-03-12' })], [refund(1, '2026-03-12', 30), refund(2, '2026-03-13', 20)]);

    expect(lineOf(result, 'R')).toMatchObject({ status: 'matched_group', chargesTotal: -50 });
    expect(lineOf(result, 'R').charges.map((entry) => entry.amount)).toEqual([-30, -20]);
  });

  it('tries only the closest charges when very many are in range, and says so', () => {
    const letters = (index: number): string => String.fromCharCode(65 + (index % 26)) + String.fromCharCode(65 + Math.floor(index / 26));
    const fillers = (count: number): MatchCandidate[] =>
      Array.from({ length: count }, (_, index) => charge(index + 1, '2026-03-10', 100 + index, `SHOP${letters(index)} STORE`));
    const rideCharges = [charge(901, '2026-03-12', 35.5, TRIP), charge(902, '2026-03-12', 6, TIP)];
    const lines = [line('R', 41.5, { date: '2026-03-10' })];

    const crowded = matchDocumentLines(lines, [...fillers(GROUP_POOL_LIMIT), ...rideCharges]);
    expect(crowded.lines[0]).toMatchObject({
      status: 'unmatched',
      notes: ['more than 40 charges are in range; only the 40 closest by date were tried as a sum'],
    });

    const roomy = matchDocumentLines(lines, [...fillers(GROUP_POOL_LIMIT - 2), ...rideCharges]);
    expect(roomy.lines[0]).toMatchObject({ status: 'matched_group', notes: [] });
  });
});

describe('matchDocumentLines: which charges are one merchant', () => {
  it('reads a ride and its tip as one merchant, whatever the processor star and web host', () => {
    const result = matchDocumentLines(
      [line('R', 41.5, { date: '2026-03-13' })],
      [charge(1, '2026-03-13', 35.5, 'UBER *TRIP HELP.UBER.COM'), charge(2, '2026-03-14', 6, 'UBER TIP')]
    );

    expect(lineOf(result, 'R').status).toBe('matched_group');
    expect(ids(lineOf(result, 'R').charges)).toEqual([1, 2]);
  });

  it('ignores store numbers', () => {
    const result = matchDocumentLines(
      [line('G', 80, { date: '2026-03-10' })],
      [charge(1, '2026-03-10', 50, 'FRESH MARKET #214'), charge(2, '2026-03-11', 30, 'FRESH MARKET #88')]
    );

    expect(lineOf(result, 'G').status).toBe('matched_group');
  });

  it('keeps merchants apart that only share their first words', () => {
    const cinema = charge(1, '2026-03-10', 30, 'RIVER CITY CINEMA');

    const sum = matchDocumentLines([line('X', 50)], [cinema, charge(2, '2026-03-10', 20, 'RIVER CITY AUTO SERVICE')]);
    expect(sum.lines[0].status).toBe('unmatched');

    // Same amount, same day: not interchangeable, so nothing is picked.
    const single = matchDocumentLines([line('X', 30)], [cinema, charge(2, '2026-03-10', 30, 'RIVER CITY AUTO SERVICE')]);
    expect(single.lines[0].status).toBe('ambiguous');
  });

  it('does not take a kind-of-charge word in the label for the merchant', () => {
    const result = matchDocumentLines(
      [line('T', 50, { label: 'Round trip to the client site' })],
      [
        charge(1, '2026-03-10', 44, TRIP),
        charge(2, '2026-03-10', 6, TIP),
        charge(3, '2026-03-10', 30, 'NORTHLINE RAIL'),
        charge(4, '2026-03-10', 20, 'NORTHLINE RAIL'),
      ]
    );

    // "trip" does not name CityRide, so both merchants are still possible.
    expect(lineOf(result, 'T').status).toBe('ambiguous');
    expect(lineOf(result, 'T').alternatives?.map(ids)).toEqual([[1, 2], [3, 4]]);
  });

  it('treats a charge without a description as a merchant of its own', () => {
    const result = matchDocumentLines([line('X', 50)], [charge(1, '2026-03-10', 30, ''), charge(2, '2026-03-10', 20, '')]);

    expect(lineOf(result, 'X').status).toBe('unmatched');
  });

  it('reads charges the user filed under one company as one merchant, whatever their statement texts say', () => {
    const ride = (extra: Partial<MatchCandidate> = {}) => charge(1, '2026-03-13', 35.5, 'LYFT *RIDE SUN 10PM', extra);
    const tip = (extra: Partial<MatchCandidate> = {}) => charge(2, '2026-03-14', 6, 'LYFT *TIP', extra);

    // The descriptions alone do not say these two belong together.
    const apart = matchDocumentLines([line('R', 41.5, { date: '2026-03-13' })], [ride(), tip()]);
    expect(lineOf(apart, 'R').status).toBe('unmatched');

    const together = matchDocumentLines(
      [line('R', 41.5, { date: '2026-03-13' })],
      [ride({ companyId: 7, companyName: 'Lyft' }), tip({ companyId: 7, companyName: 'Lyft' })]
    );
    expect(lineOf(together, 'R').status).toBe('matched_group');
    expect(ids(lineOf(together, 'R').charges)).toEqual([1, 2]);
  });

  it('lets a company tie in a charge that has no company of its own but the same statement text', () => {
    const result = matchDocumentLines(
      [line('R', 47.5, { date: '2026-03-13' })],
      [
        charge(1, '2026-03-13', 35.5, 'LYFT *RIDE SUN 10PM', { companyId: 7 }),
        charge(2, '2026-03-14', 6, 'LYFT *TIP', { companyId: 7 }),
        // Not filed under the company yet, but the same description as charge 2.
        charge(3, '2026-03-14', 6, 'LYFT *TIP'),
      ]
    );

    expect(lineOf(result, 'R').status).toBe('matched_group');
    expect(ids(lineOf(result, 'R').charges)).toEqual([1, 2, 3]);
  });

  it('still keeps two companies apart', () => {
    const result = matchDocumentLines(
      [line('X', 50)],
      [charge(1, '2026-03-10', 30, 'RIVER CITY CINEMA', { companyId: 1 }), charge(2, '2026-03-10', 20, 'RIVER CITY AUTO SERVICE', { companyId: 2 })]
    );
    expect(lineOf(result, 'X').status).toBe('unmatched');
  });
});

describe('matchDocumentLines: across the passes', () => {
  it('looks at an ambiguous line again when a later pass takes one of its charges', () => {
    const result = matchDocumentLines(
      [
        line('X', 6, { date: '2026-03-09' }),
        line('R', 34.12, {
          date: '2026-03-09',
          label: 'CityRide',
          parts: [{ label: 'Fare', amount: 28.12 }, { label: 'Tip', amount: 6 }],
        }),
      ],
      [charge(1, '2026-03-09', 28.12, TRIP), charge(2, '2026-03-09', 6, TIP), charge(3, '2026-03-09', 6, 'BEANS CAFE')]
    );

    expect(lineOf(result, 'R').status).toBe('matched_parts');
    expect(ids(lineOf(result, 'R').charges)).toEqual([1, 2]);
    expect(lineOf(result, 'X')).toMatchObject({ status: 'matched', notes: [] });
    expect(ids(lineOf(result, 'X').charges)).toEqual([3]);
    expect(lineOf(result, 'X').alternatives).toBeUndefined();
    expect(result.leftoverCharges).toEqual([]);
  });

  it('uses a charge once across the whole document', () => {
    const result = matchDocumentLines(
      [line('A', 41.5, { date: '2026-03-13' }), line('B', 41.5, { date: '2026-03-13' }), line('C', 6, { date: '2026-03-13' })],
      [charge(1, '2026-03-13', 35.5, TRIP), charge(2, '2026-03-13', 6, TIP)]
    );

    // The single-charge pass runs first, so the 6.00 line has the tip before any sum is tried.
    expect(result.lines.map((entry) => entry.status)).toEqual(['unmatched', 'unmatched', 'matched']);
    const usedIds = result.lines.flatMap((entry) => ids(entry.charges));
    expect(new Set(usedIds).size).toBe(usedIds.length);
    expect(ids(result.leftoverCharges)).toEqual([1]);
  });
});

describe('matchDocumentLines: currency', () => {
  const lines = [line('X', 20, { date: '2026-03-10' })];
  const euro = charge(1, '2026-03-10', 20, 'LIBRAIRIE DU PORT', { currency: 'EUR' });

  it('never matches a charge in another currency and lists it', () => {
    const result = matchDocumentLines(lines, [euro, charge(2, '2026-03-11', 7, 'CITY BOOKSHOP')], { documentCurrency: 'usd' });

    expect(lineOf(result, 'X').status).toBe('unmatched');
    expect(result.currencyMismatches).toEqual([used(1, '2026-03-10', 20, 'LIBRAIRIE DU PORT')]);
    expect(ids(result.leftoverCharges)).toEqual([2]);
    expect(result.summary.leftoverCount).toBe(1);
    expect(result.warnings).toEqual(['1 charge was left out because the account currency (EUR) is not the document currency USD']);
  });

  it('matches it when the document is in that currency, or gives none', () => {
    expect(matchDocumentLines(lines, [euro], { documentCurrency: 'EUR' }).lines[0].status).toBe('matched');
    expect(matchDocumentLines(lines, [euro]).lines[0].status).toBe('matched');
    expect(matchDocumentLines(lines, [euro], { documentCurrency: null }).currencyMismatches).toEqual([]);
  });
});

describe('matchDocumentLines: input it refuses', () => {
  const ok = [line('A', 10)];
  const bad = (lines: unknown, candidates: unknown = [], options?: unknown) => () =>
    matchDocumentLines(lines as DocumentLineInput[], candidates as MatchCandidate[], options as undefined);

  it('throws DocumentMatchingError for lines it cannot work with', () => {
    expect(bad([])).toThrow(DocumentMatchingError);
    expect(bad([])).toThrow('No document lines were given.');
    expect(bad([line('A', 10), line('A', 20)])).toThrow('The ref "A" is used by more than one line.');
    expect(bad([line('', 10)])).toThrow('Line 1 has no ref.');
    expect(bad([line('   ', 10)])).toThrow(DocumentMatchingError);
    expect(bad([line('A', Number.NaN)])).toThrow('Line 1 ("A"): the amount is not a finite number.');
    expect(bad([line('A', Number.POSITIVE_INFINITY)])).toThrow(DocumentMatchingError);
    expect(bad([{ ref: 'A', amount: '10' }])).toThrow(DocumentMatchingError);
    expect(bad([line('A', 10, { date: '03/09/2026' })])).toThrow('Line 1 ("A"): the date "03/09/2026" is not a YYYY-MM-DD date.');
    expect(bad([line('A', 10, { date: '2026-02-30' })])).toThrow(DocumentMatchingError);
    expect(bad([line('A', 10, { date: '2026-3-9' })])).toThrow(DocumentMatchingError);
    expect(bad([line('A', 10, { kind: 'fee' as never })])).toThrow('kind must be item, subtotal or total');
    expect(bad([line('A', 10, { parts: [{ label: 'Fare', amount: Number.NaN }] })])).toThrow(DocumentMatchingError);
  });

  it('throws for candidates it cannot work with', () => {
    expect(bad(ok, [charge(1, '2026-03-10', Number.NaN, 'X')])).toThrow('Candidate 1: the amount is not a finite number.');
    expect(bad(ok, [charge(1, '2026-03-10T08:00:00', 10, 'X')])).toThrow(DocumentMatchingError);
    expect(bad(ok, [charge(1, '2026-03-10', 10, 'X'), charge(1, '2026-03-11', 10, 'X')])).toThrow(
      'The candidate id 1 is given more than once.'
    );
  });

  it('throws for more than 500 lines or 5,000 candidates', () => {
    const lines = (count: number) => Array.from({ length: count }, (_, index) => line(`L${index + 1}`, 1));
    const candidates = (count: number) => Array.from({ length: count }, (_, index) => charge(index + 1, '2026-03-10', 2, 'X'));

    expect(bad(lines(MAX_DOCUMENT_LINES + 1))).toThrow('Too many document lines: 501 (the limit is 500).');
    expect(bad(ok, candidates(MAX_MATCH_CANDIDATES + 1))).toThrow('Too many candidate charges: 5001 (the limit is 5000).');
    expect(() => matchDocumentLines(lines(MAX_DOCUMENT_LINES), candidates(MAX_MATCH_CANDIDATES))).not.toThrow();
  });

  it('throws for options that make no sense', () => {
    expect(bad(ok, [], { dayWindow: -1 })).toThrow(DocumentMatchingError);
    expect(bad(ok, [], { dayWindow: Number.NaN })).toThrow(DocumentMatchingError);
    expect(bad(ok, [], { maxGroupSize: Number.NaN })).toThrow(DocumentMatchingError);
  });

  it('accepts a document with no candidates at all', () => {
    const result = matchDocumentLines(ok, []);

    expect(result).toEqual({
      lines: [{ ref: 'A', label: null, date: null, amount: 10, status: 'unmatched', charges: [], notes: [] }],
      leftoverCharges: [],
      currencyMismatches: [],
      summary: {
        itemCount: 1,
        rollupCount: 0,
        matched: 0,
        ambiguous: 0,
        unmatched: 1,
        itemsTotal: 10,
        matchedChargesTotal: 0,
        leftoverCount: 0,
      },
      warnings: [],
    });
  });
});
