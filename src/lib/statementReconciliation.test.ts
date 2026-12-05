import { describe, expect, it } from 'vitest';

import {
  printedStatementBalance,
  reconcileStatementBalances,
  statementPeriod,
  summarizeReconciliation,
  withRunningBalance,
  type ReconciliationAccountRow,
  type StatementBalanceRow,
} from './statementReconciliation';

const NO_OPENING: ReconciliationAccountRow = {
  account_type: 'checking',
  opening_balance: 0,
  opening_balance_date: null,
  total_before_opening: 0,
  count_before_opening: 0,
};

let nextId = 1;
function statement(
  date: string,
  balance: number,
  totalThrough: number,
  countThrough: number,
  overrides: Partial<StatementBalanceRow> = {}
): StatementBalanceRow {
  return {
    id: nextId++,
    account_id: 1,
    as_of_date: date,
    balance,
    note: null,
    created_at: '2026-01-01 00:00:00',
    source: 'manual',
    import_batch_id: null,
    import_file_name: null,
    total_through: totalThrough,
    count_through: countThrough,
    ...overrides,
  };
}

describe('reconcileStatementBalances', () => {
  it('treats the first statement of an account without an opening balance as a starting point', () => {
    const [entry] = reconcileStatementBalances(NO_OPENING, [statement('2026-09-30', 4210.55, 912.4, 31)]);
    expect(entry.check).toEqual({ status: 'baseline', expected: null, difference: null, from: null, transactionCount: 0 });
  });

  it('reconciles a statement when the earlier one plus the transactions between them add up', () => {
    const entries = reconcileStatementBalances(NO_OPENING, [
      statement('2026-09-30', 4210.55, 1000, 40),
      // 1000 -> 1310.25 through October: +310.25 over 22 rows.
      statement('2026-10-31', 4520.8, 1310.25, 62),
    ]);

    expect(entries.map((entry) => entry.as_of_date)).toEqual(['2026-10-31', '2026-09-30']);
    expect(entries[0].check).toEqual({
      status: 'reconciled',
      expected: 4520.8,
      difference: 0,
      from: { kind: 'statement', date: '2026-09-30', balance: 4210.55 },
      transactionCount: 22,
    });
    expect(entries[1].check.status).toBe('baseline');
  });

  it('reports by how much a period is off, signed from the statement’s side', () => {
    const entries = reconcileStatementBalances(NO_OPENING, [
      statement('2026-09-30', 4210.55, 1000, 40),
      statement('2026-10-31', 4558, 1310.25, 62),
      statement('2026-11-30', 4000, 1310.25 - 600, 80),
    ]);
    const byDate = new Map(entries.map((entry) => [entry.as_of_date, entry.check]));

    // The statement holds 37.20 more than the rows explain.
    expect(byDate.get('2026-10-31')).toMatchObject({ status: 'difference', expected: 4520.8, difference: 37.2 });
    // Each period stands on the statement before it, so the error does not carry over.
    expect(byDate.get('2026-11-30')).toMatchObject({ status: 'difference', expected: 3958, difference: 42 });
    expect(byDate.get('2026-11-30')?.from).toEqual({ kind: 'statement', date: '2026-10-31', balance: 4558 });
  });

  it('absorbs floating point noise in the sums', () => {
    const entries = reconcileStatementBalances(NO_OPENING, [
      statement('2026-01-31', 0.1, 0.1, 1),
      statement('2026-02-28', 0.3, 0.1 + 0.2, 2),
    ]);
    expect(entries[0].check).toMatchObject({ status: 'reconciled', expected: 0.3, difference: 0 });
  });

  it('checks the first statement against a dated opening balance, counting from that day on', () => {
    const account: ReconciliationAccountRow = {
      account_type: 'checking',
      opening_balance: 1000,
      opening_balance_date: '2026-01-01',
      // One row before the opening date is not part of the balance.
      total_before_opening: -999,
      count_before_opening: 1,
    };
    const [entry] = reconcileStatementBalances(account, [statement('2026-01-31', 3079.45, -999 + 2079.45, 4)]);
    expect(entry.check).toEqual({
      status: 'reconciled',
      expected: 3079.45,
      difference: 0,
      from: { kind: 'opening', date: '2026-01-01', balance: 1000 },
      transactionCount: 3,
    });
  });

  it('checks against an undated opening balance with every earlier transaction', () => {
    const account: ReconciliationAccountRow = { ...NO_OPENING, opening_balance: 250, total_before_opening: 77, count_before_opening: 9 };
    const [entry] = reconcileStatementBalances(account, [statement('2026-03-31', 400, 100, 5)]);
    // The before-opening figures mean nothing without a date.
    expect(entry.check).toMatchObject({
      status: 'difference',
      expected: 350,
      difference: 50,
      from: { kind: 'opening', date: null, balance: 250 },
      transactionCount: 5,
    });
  });

  it('counts an opening balance of zero as a starting point once it has a date', () => {
    const account: ReconciliationAccountRow = { ...NO_OPENING, opening_balance_date: '2026-02-01' };
    const [entry] = reconcileStatementBalances(account, [statement('2026-02-28', 120, 120, 3)]);
    expect(entry.check).toMatchObject({ status: 'reconciled', from: { kind: 'opening', date: '2026-02-01', balance: 0 } });
  });

  it('uses whichever starting point is nearer: the opening balance or the earlier statement', () => {
    const account: ReconciliationAccountRow = {
      account_type: 'savings',
      opening_balance: 5000,
      opening_balance_date: '2026-06-01',
      total_before_opening: 300,
      count_before_opening: 6,
    };
    const entries = reconcileStatementBalances(account, [
      // Before the opening date: nothing earlier to stand on.
      statement('2026-04-30', 4700, 250, 5),
      // After it: the opening balance is nearer than the April statement.
      statement('2026-06-30', 5100, 400, 8),
      // Then statement to statement.
      statement('2026-07-31', 5150, 450, 10),
    ]);
    const byDate = new Map(entries.map((entry) => [entry.as_of_date, entry.check]));

    expect(byDate.get('2026-04-30')?.status).toBe('baseline');
    expect(byDate.get('2026-06-30')).toMatchObject({
      status: 'reconciled',
      from: { kind: 'opening', date: '2026-06-01', balance: 5000 },
      transactionCount: 2,
    });
    expect(byDate.get('2026-07-31')).toMatchObject({
      status: 'reconciled',
      from: { kind: 'statement', date: '2026-06-30', balance: 5100 },
      transactionCount: 2,
    });
  });

  it('prefers a statement on the opening day itself: it closes the day the opening balance starts', () => {
    const account: ReconciliationAccountRow = {
      account_type: 'checking',
      opening_balance: 100,
      opening_balance_date: '2026-05-31',
      total_before_opening: 0,
      count_before_opening: 0,
    };
    const entries = reconcileStatementBalances(account, [
      statement('2026-05-31', 130, 30, 1),
      statement('2026-06-30', 180, 80, 3),
    ]);
    expect(entries[1].check).toMatchObject({ status: 'reconciled', from: { kind: 'opening', date: '2026-05-31' } });
    expect(entries[0].check).toMatchObject({ status: 'reconciled', from: { kind: 'statement', date: '2026-05-31' }, transactionCount: 2 });
  });

  it('leaves balances the loan ledger computed out of the chain', () => {
    const account: ReconciliationAccountRow = { ...NO_OPENING, account_type: 'credit' };
    const entries = reconcileStatementBalances(account, [
      statement('2026-08-31', -500, -500, 10),
      statement('2026-09-15', -9999, -700, 14, { source: 'loan' }),
      statement('2026-09-30', -900, -900, 20),
    ]);
    const byDate = new Map(entries.map((entry) => [entry.as_of_date, entry.check]));

    expect(byDate.get('2026-09-15')?.status).toBe('notChecked');
    expect(byDate.get('2026-09-30')).toMatchObject({
      status: 'reconciled',
      from: { kind: 'statement', date: '2026-08-31', balance: -500 },
      transactionCount: 10,
    });
  });

  it.each(['loan', 'investment', 'retirement'] as const)('does not check a %s account: it is valued by its statement', (type) => {
    const entries = reconcileStatementBalances({ ...NO_OPENING, account_type: type }, [
      statement('2026-01-31', 15000, 0, 0),
      statement('2026-02-28', 15400, 200, 1),
    ]);
    expect(entries.map((entry) => entry.check.status)).toEqual(['notChecked', 'notChecked']);
  });

  it('maps rows defensively: unknown sources read as manual, missing values as null', () => {
    const [entry] = reconcileStatementBalances(NO_OPENING, [
      statement('2026-01-31', 10, 10, 1, { source: 'bank' as never, note: undefined as never, import_batch_id: 7, import_file_name: 'jan.qfx' }),
    ]);
    expect(entry).toMatchObject({ source: 'manual', note: null, import_batch_id: 7, import_file_name: 'jan.qfx' });
  });
});

describe('statementPeriod', () => {
  it('starts the day after the earlier statement, or on the opening balance date', () => {
    const base = { status: 'reconciled' as const, expected: 1, difference: 0, transactionCount: 1 };
    expect(
      statementPeriod({ as_of_date: '2026-10-31', check: { ...base, from: { kind: 'statement', date: '2026-09-30', balance: 1 } } })
    ).toEqual({ after: '2026-09-30', from: null, through: '2026-10-31' });
    expect(
      statementPeriod({ as_of_date: '2026-10-31', check: { ...base, from: { kind: 'opening', date: '2026-10-01', balance: 1 } } })
    ).toEqual({ after: null, from: '2026-10-01', through: '2026-10-31' });
    expect(
      statementPeriod({ as_of_date: '2026-10-31', check: { ...base, from: { kind: 'opening', date: null, balance: 1 } } })
    ).toEqual({ after: null, from: null, through: '2026-10-31' });
  });

  it('has no period for a balance that was not compared', () => {
    expect(
      statementPeriod({
        as_of_date: '2026-10-31',
        check: { status: 'baseline', expected: null, difference: null, from: null, transactionCount: 0 },
      })
    ).toBeNull();
  });
});

describe('withRunningBalance', () => {
  it('counts up from the starting balance, to the cent', () => {
    const rows = withRunningBalance(100.1, [
      { id: 1, date: '2026-10-01', description: 'Coffee', amount: -0.2 },
      { id: 2, date: '2026-10-02', description: null, amount: 0.1 },
    ]);
    expect(rows.map((row) => row.runningBalance)).toEqual([99.9, 100]);
    expect(rows[1].description).toBe('');
  });
});

describe('summarizeReconciliation', () => {
  it('reports the newest checked statement and how many do not add up', () => {
    const entries = reconcileStatementBalances(NO_OPENING, [
      statement('2026-09-30', 100, 0, 0),
      statement('2026-10-31', 150, 40, 2),
      statement('2026-11-30', 190, 80, 4),
    ]);
    const summary = summarizeReconciliation(entries);
    expect(summary.status).toBe('reconciled');
    expect(summary.entry?.as_of_date).toBe('2026-11-30');
    expect(summary.differences).toBe(1);
  });

  it('says nothing when no statement could be checked', () => {
    expect(summarizeReconciliation([])).toEqual({ status: 'none', entry: null, differences: 0 });
    const onlyBaseline = reconcileStatementBalances(NO_OPENING, [statement('2026-09-30', 100, 0, 0)]);
    expect(summarizeReconciliation(onlyBaseline).status).toBe('none');
  });
});

describe('printedStatementBalance', () => {
  it('shows what a card or loan owes as a positive amount, and is its own inverse', () => {
    expect(printedStatementBalance('credit', -1234.56)).toBe(1234.56);
    expect(printedStatementBalance('loan', 245000)).toBe(-245000);
    expect(printedStatementBalance('credit', printedStatementBalance('credit', -80))).toBe(-80);
    expect(Object.is(printedStatementBalance('credit', 0), 0)).toBe(true);
  });

  it('leaves other accounts as they are', () => {
    expect(printedStatementBalance('checking', -20)).toBe(-20);
    expect(printedStatementBalance(null, 5)).toBe(5);
  });
});
