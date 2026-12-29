import { describe, expect, it } from 'vitest';

import type { StatementBalanceCheck, StatementBalanceEntry } from '../types/database';
import {
  buildReconciliationOverview,
  reconciliationYears,
  suggestStatementDate,
  type AccountReconciliationData,
} from './reconciliationOverview';

const TODAY = '2026-08-20';

let nextId = 1;
function statement(date: string, status: StatementBalanceCheck['status'], from: string | null = null): StatementBalanceEntry {
  const compared = status === 'reconciled' || status === 'difference';
  return {
    id: nextId++,
    account_id: 1,
    as_of_date: date,
    balance: 100,
    created_at: '',
    source: 'manual',
    import_batch_id: null,
    check: {
      status,
      expected: compared ? 100 : null,
      difference: compared ? 0 : null,
      from: compared ? { kind: 'statement', date: from, balance: 50 } : null,
      transactionCount: 0,
    },
  };
}

const activity = (...months: string[]) =>
  months.map((month) => ({ month, count: 3, first_date: `${month}-05`, last_date: `${month}-25` }));

const account = (overrides: Partial<AccountReconciliationData> = {}): AccountReconciliationData => ({
  account_id: 1,
  opening_balance_date: null,
  hasOpening: false,
  is_active: true,
  entries: [],
  activity: [],
  ...overrides,
});

const statuses = (data: AccountReconciliationData, year = 2026) =>
  buildReconciliationOverview([data], year, TODAY).rows[0].cells.map((cell) => cell.status);

describe('buildReconciliationOverview', () => {
  it('shows a month before the history, missing months, the month in progress and the future', () => {
    expect(statuses(account({ activity: activity('2026-03', '2026-04', '2026-08') }))).toEqual([
      'none', 'none', 'missing', 'missing', 'missing', 'missing', 'missing', 'open', 'future', 'future', 'future', 'future',
    ]);
  });

  it('shows what each statement says', () => {
    const entries = [
      statement('2026-03-31', 'difference', '2026-02-28'),
      statement('2026-01-31', 'baseline'),
      statement('2026-02-28', 'reconciled', '2026-01-31'),
    ];
    expect(statuses(account({ entries, activity: activity('2026-02', '2026-03') })).slice(0, 4)).toEqual([
      'baseline', 'reconciled', 'difference', 'missing',
    ]);
  });

  it('counts the months a later statement reconciles across as covered, but not when it is off', () => {
    const reconciled = [statement('2026-01-31', 'baseline'), statement('2026-04-30', 'reconciled', '2026-01-31')];
    expect(statuses(account({ entries: reconciled, activity: activity('2026-01') })).slice(0, 4)).toEqual([
      'baseline', 'covered', 'covered', 'reconciled',
    ]);
    const off = [statement('2026-01-31', 'baseline'), statement('2026-04-30', 'difference', '2026-01-31')];
    expect(statuses(account({ entries: off, activity: activity('2026-01') })).slice(0, 4)).toEqual([
      'baseline', 'missing', 'missing', 'difference',
    ]);
  });

  it('does not vouch for transactions dated before the first statement', () => {
    const entries = [statement('2026-04-30', 'baseline'), statement('2026-05-31', 'reconciled', '2026-04-30')];
    expect(statuses(account({ entries, activity: activity('2026-02') })).slice(0, 5)).toEqual([
      'none', 'missing', 'missing', 'baseline', 'reconciled',
    ]);
  });

  it('lets a difference speak for a month with two statements', () => {
    const entries = [statement('2026-02-02', 'difference', '2026-01-02'), statement('2026-02-28', 'reconciled', '2026-02-02')];
    const [, february] = buildReconciliationOverview([account({ entries })], 2026, TODAY).rows[0].cells;
    expect(february).toMatchObject({ status: 'difference', entry: { as_of_date: '2026-02-02' } });
  });

  it('asks nothing of a closed account after its last transaction', () => {
    const data = account({ is_active: false, activity: activity('2026-01', '2026-03') });
    expect(statuses(data).slice(0, 5)).toEqual(['missing', 'missing', 'missing', 'none', 'none']);
  });

  it('asks for a starting balance only when nothing says what the account held before its first transaction', () => {
    const start = (data: AccountReconciliationData) => buildReconciliationOverview([data], 2026, TODAY).rows[0].startingBalanceDate;
    const rows = activity('2026-03');
    expect(start(account({ activity: rows }))).toBe('2026-02-28');
    expect(start(account({ activity: rows, entries: [statement('2026-03-31', 'baseline')] }))).toBe('2026-02-28');
    expect(start(account({ activity: rows, entries: [statement('2026-02-28', 'baseline')] }))).toBeNull();
    expect(start(account({ activity: rows, hasOpening: true }))).toBeNull();
    expect(start(account())).toBeNull();
  });

  it('counts covered months as reconciled', () => {
    const entries = [statement('2026-01-31', 'baseline'), statement('2026-04-30', 'reconciled', '2026-01-31'), statement('2026-05-31', 'difference', '2026-04-30')];
    expect(buildReconciliationOverview([account({ entries, activity: activity('2026-01') })], 2026, TODAY).counts).toEqual({
      reconciled: 3,
      difference: 1,
      missing: 2,
    });
  });
});

describe('reconciliationYears', () => {
  it('goes back to the first transaction, statement or opening balance', () => {
    expect(reconciliationYears([], TODAY)).toEqual([2026]);
    expect(reconciliationYears([account({ activity: activity('2025-03') }), account({ opening_balance_date: '2024-06-01' })], TODAY)).toEqual([2026, 2025, 2024]);
  });
});

describe('suggestStatementDate', () => {
  it('follows the closing day of the statement before, and keeps a month end a month end', () => {
    expect(suggestStatementDate([], '2026-02', TODAY)).toBe('2026-02-28');
    expect(suggestStatementDate([statement('2026-02-28', 'baseline')], '2026-03', TODAY)).toBe('2026-03-31');
    expect(suggestStatementDate([statement('2026-01-17', 'baseline')], '2026-03', TODAY)).toBe('2026-03-17');
    expect(suggestStatementDate([statement('2026-01-30', 'baseline')], '2026-02', TODAY)).toBe('2026-02-28');
  });

  it('never proposes a day that has not come', () => {
    expect(suggestStatementDate([], '2026-08', TODAY)).toBe(TODAY);
  });
});
