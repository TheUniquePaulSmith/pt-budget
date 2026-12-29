// @vitest-environment jsdom

import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { STATEMENT_BALANCE_ERRORS } from '@/lib/databaseServiceStatementBalances';
import type { AccountReconciliationData } from '@/lib/reconciliationOverview';
import type { Account, StatementBalanceCheck, StatementBalanceEntry } from '@/types/database';

const addStatementBalance = vi.fn(async (_input: unknown) => 1);
const getStatementPeriodTransactions = vi.fn(async () => ({ rows: [], truncated: false }));
let data: AccountReconciliationData[] | null = null;

vi.mock('@/lib/dateOnly', async (original) => ({ ...(await original<typeof import('@/lib/dateOnly')>()), todayLocalISO: () => '2026-06-20' }));
vi.mock('@/contexts/useDatabaseSlices', () => ({
  useReconciliationData: () => ({ data, failed: false, addStatementBalance, getStatementPeriodTransactions }),
}));

import AccountReconciliation from './AccountReconciliation';

const base = { owner_user_id: 1, currency: 'USD', created_at: '', updated_at: '' };
const accounts: Account[] = [
  { ...base, id: 1, name: 'Everyday', type: 'checking' },
  { ...base, id: 2, name: 'Rewards Visa', type: 'credit' },
  { ...base, id: 3, name: '401k', type: 'retirement' },
];

function statement(id: number, account_id: number, as_of_date: string, balance: number, check: Partial<StatementBalanceCheck>): StatementBalanceEntry {
  return {
    id, account_id, as_of_date, balance, created_at: '', source: 'manual', import_batch_id: null,
    check: { status: 'baseline', expected: null, difference: null, from: null, transactionCount: 0, ...check },
  };
}

const activity = (...months: string[]) => months.map((month) => ({ month, count: 4, first_date: `${month}-05`, last_date: `${month}-25` }));

beforeEach(() => {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({ matches: false, media: query, addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  addStatementBalance.mockClear();
  data = [
    {
      account_id: 1, opening_balance_date: null, hasOpening: false, is_active: true,
      activity: activity('2026-02', '2026-03', '2026-04', '2026-05'),
      entries: [
        statement(10, 1, '2026-01-31', 500, {}),
        statement(11, 1, '2026-02-28', 600, { status: 'reconciled', expected: 600, difference: 0, from: { kind: 'statement', date: '2026-01-31', balance: 500 } }),
        statement(12, 1, '2026-03-31', 663, { status: 'difference', expected: 700, difference: -37, from: { kind: 'statement', date: '2026-02-28', balance: 600 } }),
      ],
    },
    { account_id: 2, opening_balance_date: null, hasOpening: false, is_active: true, activity: activity('2026-04', '2026-05'), entries: [] },
  ];
});
afterEach(cleanup);

const onOpenAccount = vi.fn();
const show = () => render(<AccountReconciliation accounts={accounts} users={[]} onOpenAccount={onOpenAccount} />);
const cell = (accountId: number, month: string) => screen.getByTestId(`reconciliation-cell-${accountId}-${month}`);

describe('AccountReconciliation', () => {
  it('shows each transacted account by month with the counts of the year', () => {
    show();
    expect(screen.queryByTestId('reconciliation-row-3')).toBeNull();
    expect(cell(1, '2026-01').dataset.status).toBe('baseline');
    expect(cell(1, '2026-02').dataset.status).toBe('reconciled');
    expect(cell(1, '2026-03').textContent).toContain('$37.00');
    expect(cell(1, '2026-04').dataset.status).toBe('missing');
    expect(cell(1, '2026-06').dataset.status).toBe('open');
    expect(cell(1, '2026-07').dataset.status).toBe('future');
    expect(screen.getByTestId('reconciliation-count-reconciled').textContent).toBe('1 month reconciled');
    expect(screen.getByTestId('reconciliation-count-difference').textContent).toBe('1 month off');
    expect(screen.getByTestId('reconciliation-count-missing').textContent).toBe('4 months without a statement');
  });

  it('opens the transactions of a month that does not add up', async () => {
    show();
    fireEvent.click(cell(1, '2026-03'));
    expect((await screen.findByTestId('statement-period-result')).textContent).toContain('$37.00 less');
  });

  it('enters a balance and goes on to the next month without a statement', async () => {
    show();
    fireEvent.click(cell(1, '2026-04'));
    expect((screen.getByTestId('statement-entry-date') as HTMLInputElement).value).toBe('2026-04-30');
    fireEvent.change(screen.getByTestId('statement-entry-balance'), { target: { value: '710.5' } });
    fireEvent.click(screen.getByTestId('statement-entry-next'));
    await waitFor(() => expect((screen.getByTestId('statement-entry-date') as HTMLInputElement).value).toBe('2026-05-31'));
    expect(addStatementBalance).toHaveBeenCalledWith({ account_id: 1, as_of_date: '2026-04-30', balance: 710.5, note: null });
    expect((screen.getByTestId('statement-entry-balance') as HTMLInputElement).value).toBe('');
    expect(document.activeElement).toBe(screen.getByTestId('statement-entry-balance'));
    // May is the last one missing: nothing to go on to.
    expect(screen.queryByTestId('statement-entry-next')).toBeNull();
  });

  it('stores what a card owes as a negative balance', async () => {
    show();
    fireEvent.click(cell(2, '2026-05'));
    fireEvent.change(screen.getByRole('textbox', { name: /Amount owed/ }), { target: { value: '250' } });
    fireEvent.click(screen.getByTestId('statement-entry-save'));
    await waitFor(() => expect(screen.queryByTestId('statement-entry-dialog')).toBeNull());
    expect(addStatementBalance).toHaveBeenCalledWith({ account_id: 2, as_of_date: '2026-05-31', balance: -250, note: null });
  });

  it('offers a starting balance dated before the first transaction, only where there is none', () => {
    show();
    expect(screen.queryByTestId('reconciliation-start-1')).toBeNull();
    fireEvent.click(screen.getByTestId('reconciliation-start-2'));
    expect((screen.getByTestId('statement-entry-date') as HTMLInputElement).value).toBe('2026-03-31');
    expect(screen.getByTestId('statement-entry-dialog').textContent).toContain('not as income');
  });

  it('keeps the entry open and says why when it cannot be saved', async () => {
    show();
    fireEvent.click(cell(1, '2026-04'));
    fireEvent.click(screen.getByTestId('statement-entry-save'));
    expect(screen.getByTestId('statement-entry-error').textContent).toBe('Enter the balance as a number.');
    addStatementBalance.mockRejectedValueOnce(new Error(STATEMENT_BALANCE_ERRORS.dateTaken));
    fireEvent.change(screen.getByTestId('statement-entry-balance'), { target: { value: '1' } });
    fireEvent.click(screen.getByTestId('statement-entry-save'));
    await waitFor(() => expect(screen.getByTestId('statement-entry-error').textContent).toContain('already has a balance for that date'));
  });

  it('opens the account and changes the year', () => {
    data![0].activity.unshift({ month: '2025-11', count: 1, first_date: '2025-11-03', last_date: '2025-11-03' });
    show();
    fireEvent.click(within(screen.getByTestId('reconciliation-row-1')).getByRole('button', { name: 'Open Everyday' }));
    expect(onOpenAccount).toHaveBeenCalledWith(1);
    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Year' }));
    fireEvent.click(screen.getByRole('option', { name: '2025' }));
    expect(cell(1, '2025-11').dataset.status).toBe('missing');
    expect(cell(1, '2025-10').dataset.status).toBe('none');
  });
});
