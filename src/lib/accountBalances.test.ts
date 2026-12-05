import { describe, expect, it } from 'vitest';

import { resolveAccountBalance, type AccountBalanceRow } from './accountBalances';

function row(overrides: Partial<AccountBalanceRow> = {}): AccountBalanceRow {
  return {
    account_id: 1,
    account_type: 'checking',
    opening_balance: 0,
    opening_balance_date: null,
    snapshot_date: null,
    snapshot_balance: null,
    total_since_opening: 0,
    count_since_opening: 0,
    total_after_snapshot: 0,
    count_after_snapshot: 0,
    latest_transaction_date: null,
    ...overrides,
  };
}

describe('resolveAccountBalance', () => {
  it('adds every transaction since the opening date to the opening balance, in cents', () => {
    expect(
      resolveAccountBalance(
        row({
          opening_balance: 1000.1,
          opening_balance_date: '2026-01-01',
          total_since_opening: -250.2 + 0.1,
          count_since_opening: 3,
          latest_transaction_date: '2026-03-04',
        })
      )
    ).toEqual({
      accountId: 1,
      balance: 750,
      asOf: '2026-03-04',
      source: 'transactions',
      transactionCount: 3,
      anchorDate: '2026-01-01',
      startingBalanceMissing: false,
    });
  });

  it('says when there is no opening balance and the figure is only a sum of transactions', () => {
    const result = resolveAccountBalance(row({ total_since_opening: -42.5, count_since_opening: 2, latest_transaction_date: '2026-02-01' }));
    expect(result).toMatchObject({ balance: -42.5, source: 'transactions', startingBalanceMissing: true, anchorDate: null });
  });

  it('knows nothing about an account with no opening balance, statement or transactions', () => {
    expect(resolveAccountBalance(row())).toMatchObject({ balance: null, source: 'none', asOf: null });
  });

  it('keeps an opening balance with no transactions yet', () => {
    expect(resolveAccountBalance(row({ opening_balance: 310, opening_balance_date: '2026-01-01' }))).toMatchObject({
      balance: 310,
      asOf: '2026-01-01',
      transactionCount: 0,
    });
  });

  it('starts a transacted account from a statement newer than its opening date, plus later rows', () => {
    const result = resolveAccountBalance(
      row({
        account_type: 'credit',
        opening_balance: -842.17,
        opening_balance_date: '2026-01-01',
        total_since_opening: -5000,
        count_since_opening: 40,
        snapshot_date: '2026-03-31',
        snapshot_balance: -1200,
        total_after_snapshot: -80.25,
        count_after_snapshot: 2,
        latest_transaction_date: '2026-04-03',
      })
    );
    expect(result).toMatchObject({
      balance: -1280.25,
      source: 'statementAndTransactions',
      anchorDate: '2026-03-31',
      asOf: '2026-04-03',
      transactionCount: 2,
    });
  });

  it('ignores a statement older than the opening date on a transacted account', () => {
    const result = resolveAccountBalance(
      row({
        opening_balance: 100,
        opening_balance_date: '2026-02-01',
        total_since_opening: 50,
        count_since_opening: 1,
        snapshot_date: '2026-01-15',
        snapshot_balance: 9999,
        latest_transaction_date: '2026-02-02',
      })
    );
    expect(result).toMatchObject({ balance: 150, source: 'transactions' });
  });

  it('takes a valued account at its newest statement and leaves later rows to the next one', () => {
    const result = resolveAccountBalance(
      row({
        account_type: 'retirement',
        snapshot_date: '2026-03-31',
        snapshot_balance: 48250.4,
        total_after_snapshot: 500,
        count_after_snapshot: 1,
        latest_transaction_date: '2026-04-15',
      })
    );
    expect(result).toMatchObject({ balance: 48250.4, source: 'statement', asOf: '2026-03-31', transactionCount: 0 });
  });

  it('falls back to transactions for a valued account without a statement', () => {
    const result = resolveAccountBalance(
      row({ account_type: 'loan', opening_balance: -20000, opening_balance_date: '2026-01-01', total_since_opening: 1500, count_since_opening: 3 })
    );
    expect(result).toMatchObject({ balance: -18500, source: 'transactions' });
  });
});
