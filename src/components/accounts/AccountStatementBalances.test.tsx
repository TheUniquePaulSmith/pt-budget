// @vitest-environment jsdom

import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { STATEMENT_BALANCE_ERRORS } from '@/lib/databaseServiceStatementBalances';
import type { Account, StatementBalanceCheck, StatementBalanceEntry } from '@/types/database';

import AccountStatementBalances, { type AccountStatementBalancesController } from './AccountStatementBalances';

const checking: Account = {
  id: 1,
  name: 'Household Checking',
  type: 'checking',
  owner_user_id: 1,
  currency: 'USD',
  created_at: '',
  updated_at: '',
};
const card: Account = { ...checking, id: 2, name: 'Rewards Visa', type: 'credit' };
const retirement: Account = { ...checking, id: 3, name: '401k', type: 'retirement' };

const NOT_COMPARED: StatementBalanceCheck = { status: 'baseline', expected: null, difference: null, from: null, transactionCount: 0 };

function entry(id: number, date: string, balance: number, check: StatementBalanceCheck, overrides: Partial<StatementBalanceEntry> = {}): StatementBalanceEntry {
  return {
    id,
    account_id: 1,
    as_of_date: date,
    balance,
    note: null,
    created_at: '',
    source: 'manual',
    import_batch_id: null,
    import_file_name: null,
    check,
    ...overrides,
  };
}

const september = entry(1, '2026-09-30', 4210.55, NOT_COMPARED);
const october = entry(
  2,
  '2026-10-31',
  5401.1,
  { status: 'reconciled', expected: 5401.1, difference: 0, from: { kind: 'statement', date: '2026-09-30', balance: 4210.55 }, transactionCount: 4 },
  { source: 'import', import_batch_id: 7, import_file_name: 'october.qfx' }
);
const november = entry(3, '2026-11-30', 5300, {
  status: 'difference',
  expected: 5337,
  difference: -37,
  from: { kind: 'statement', date: '2026-10-31', balance: 5401.1 },
  transactionCount: 1,
});

function controller(entries: StatementBalanceEntry[] | null, overrides: Partial<AccountStatementBalancesController> = {}) {
  return {
    entries,
    addStatementBalance: vi.fn(async () => 99),
    updateStatementBalance: vi.fn(async () => undefined),
    removeStatementBalance: vi.fn(async () => undefined),
    getStatementPeriodTransactions: vi.fn(async () => ({
      rows: [{ id: 70, date: '2026-11-03', description: 'Pharmacy', amount: -64.1, runningBalance: 5337 }],
      truncated: false,
    })),
    ...overrides,
  } satisfies AccountStatementBalancesController;
}

const change = (testId: string, value: string) => fireEvent.change(screen.getByTestId(testId), { target: { value } });

beforeEach(() => {
  window.localStorage.clear();
});

describe('AccountStatementBalances', () => {
  it('lists each statement with its balance, its check and where it came from', () => {
    render(<AccountStatementBalances account={checking} statements={controller([november, october, september])} />);

    const off = screen.getByTestId('statement-row-3');
    expect(off).toHaveTextContent('$5,300.00');
    expect(within(off).getByTestId('statement-check-3')).toHaveTextContent('Off by $37.00');
    const reconciled = screen.getByTestId('statement-row-2');
    expect(within(reconciled).getByTestId('statement-check-2')).toHaveTextContent('Reconciled');
    expect(reconciled).toHaveTextContent('Imported from october.qfx');
    expect(screen.getByTestId('statement-check-1')).toHaveTextContent('Starting point');
  });

  it('says so while the list is read and when the account has none', () => {
    const { rerender } = render(<AccountStatementBalances account={checking} statements={controller(null)} />);
    expect(screen.getByTestId('account-statement-balances')).toHaveTextContent('Loading…');

    rerender(<AccountStatementBalances account={checking} statements={controller([])} />);
    expect(screen.getByTestId('account-statement-balances')).toHaveTextContent('No statement balances yet.');
  });

  it('adds the ending balance of a statement', async () => {
    const statements = controller([]);
    render(<AccountStatementBalances account={checking} statements={statements} />);

    fireEvent.click(screen.getByTestId('add-statement-button'));
    change('statement-add-date', '2026-10-31');
    change('statement-add-balance', '5401.10');
    change('statement-add-note', ' October ');
    fireEvent.click(screen.getByRole('button', { name: 'Save new statement balance' }));

    await waitFor(() =>
      expect(statements.addStatementBalance).toHaveBeenCalledWith({ account_id: 1, as_of_date: '2026-10-31', balance: 5401.1, note: 'October' })
    );
    await waitFor(() => expect(screen.queryByTestId('statement-add-row')).not.toBeInTheDocument());
  });

  it('takes what a card owes as a positive number and stores it as owed', async () => {
    const statements = controller([entry(5, '2026-10-31', -250.75, NOT_COMPARED, { account_id: 2 })]);
    render(<AccountStatementBalances account={card} statements={statements} />);
    expect(screen.getByTestId('statement-row-5')).toHaveTextContent('$250.75 owed');

    fireEvent.click(screen.getByTestId('add-statement-button'));
    expect(screen.getByLabelText(/Amount owed/)).toBeInTheDocument();
    change('statement-add-date', '2026-11-30');
    change('statement-add-balance', '1234.56');
    fireEvent.click(screen.getByRole('button', { name: 'Save new statement balance' }));
    await waitFor(() =>
      expect(statements.addStatementBalance).toHaveBeenCalledWith({ account_id: 2, as_of_date: '2026-11-30', balance: -1234.56, note: null })
    );

    // Editing shows it the way it was typed.
    fireEvent.click(within(screen.getByTestId('statement-row-5')).getByRole('button', { name: 'Edit statement balance' }));
    expect(screen.getByTestId('statement-edit-balance')).toHaveValue('250.75');
    change('statement-edit-balance', '300');
    fireEvent.click(screen.getByRole('button', { name: 'Save statement balance' }));
    await waitFor(() =>
      expect(statements.updateStatementBalance).toHaveBeenCalledWith(5, { as_of_date: '2026-10-31', balance: -300, note: null })
    );
  });

  it('asks for a date and a number before it saves, and explains a refusal of the database', async () => {
    const statements = controller([], {
      addStatementBalance: vi.fn(async () => {
        throw new Error(STATEMENT_BALANCE_ERRORS.dateTaken);
      }),
    });
    render(<AccountStatementBalances account={checking} statements={statements} />);
    fireEvent.click(screen.getByTestId('add-statement-button'));

    fireEvent.click(screen.getByRole('button', { name: 'Save new statement balance' }));
    expect(screen.getByTestId('statement-error')).toHaveTextContent('Enter the statement date.');
    change('statement-add-date', '2026-10-31');
    fireEvent.click(screen.getByRole('button', { name: 'Save new statement balance' }));
    expect(screen.getByTestId('statement-error')).toHaveTextContent('Enter the balance as a number.');
    expect(statements.addStatementBalance).not.toHaveBeenCalled();

    change('statement-add-balance', '10');
    fireEvent.click(screen.getByRole('button', { name: 'Save new statement balance' }));
    await waitFor(() =>
      expect(screen.getByTestId('statement-error')).toHaveTextContent('This account already has a balance for that date. Edit that one instead.')
    );
    // The row stays open so the date can be corrected.
    expect(screen.getByTestId('statement-add-row')).toBeInTheDocument();
  });

  it('opens the transactions of a period from its check', async () => {
    const statements = controller([november, october, september]);
    render(<AccountStatementBalances account={checking} statements={statements} />);

    fireEvent.click(screen.getByTestId('statement-check-3'));
    const dialog = await screen.findByTestId('statement-period-dialog');
    expect(statements.getStatementPeriodTransactions).toHaveBeenCalledWith(november);
    expect(within(dialog).getByTestId('statement-period-start')).toHaveTextContent('$5,401.10');
    expect(within(dialog).getByTestId('statement-period-expected')).toHaveTextContent('$5,337.00');
    expect(within(dialog).getByTestId('statement-period-statement')).toHaveTextContent('$5,300.00');
    expect(within(dialog).getByTestId('statement-period-result')).toHaveTextContent(
      'The statement shows $37.00 less than these transactions add up to.'
    );
    const row = await within(dialog).findByTestId('statement-period-row-70');
    expect(row).toHaveTextContent('Pharmacy');
    expect(row).toHaveTextContent('-$64.10');
    expect(row).toHaveTextContent('$5,337.00');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByTestId('statement-period-dialog')).not.toBeInTheDocument());
  });

  it('deletes a balance only after the question is answered', async () => {
    const statements = controller([october, september]);
    render(<AccountStatementBalances account={checking} statements={statements} />);

    fireEvent.click(within(screen.getByTestId('statement-row-2')).getByRole('button', { name: 'Delete statement balance' }));
    expect(statements.removeStatementBalance).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByTestId('statement-delete-confirm'));
    await waitFor(() => expect(statements.removeStatementBalance).toHaveBeenCalledWith(2));
  });

  it('shows no check on a valued account, and no edit on a balance the loan keeps', () => {
    const kept = entry(8, '2026-10-20', 87400, { ...NOT_COMPARED, status: 'notChecked' }, { account_id: 3, source: 'loan', note: 'Loan: Mortgage' });
    render(<AccountStatementBalances account={retirement} statements={controller([kept])} />);

    expect(screen.queryByRole('columnheader', { name: 'Check' })).not.toBeInTheDocument();
    const row = screen.getByTestId('statement-row-8');
    expect(row).toHaveTextContent('Kept by the loan');
    expect(within(row).queryByRole('button', { name: 'Edit statement balance' })).not.toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Delete statement balance' })).toBeInTheDocument();
  });

  it('folds a long history away until asked', () => {
    const many = Array.from({ length: 8 }, (_, index) => entry(20 + index, `2026-0${index + 1}-28`, 100 + index, NOT_COMPARED)).reverse();
    render(<AccountStatementBalances account={checking} statements={controller(many)} />);

    expect(screen.getAllByTestId(/^statement-row-/)).toHaveLength(6);
    fireEvent.click(screen.getByTestId('statement-show-all'));
    expect(screen.getAllByTestId(/^statement-row-/)).toHaveLength(8);
    expect(screen.getByTestId('statement-show-all')).toHaveTextContent('Show fewer');
  });
});
