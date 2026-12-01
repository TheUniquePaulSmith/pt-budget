// @vitest-environment jsdom

import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Transaction } from '@/types/database';

import TransactionSummaryDialog from './TransactionSummaryDialog';

const mockSlice = vi.fn();

vi.mock('@/contexts/useDatabaseSlices', () => ({
  useTransactionSummarySlice: () => mockSlice(),
}));

vi.mock('@/components/accounts/useAccountLabels', () => ({
  useAccountLabels: () => new Map([[1, { text: 'Everyday Checking' }]]),
}));

// The row menu is tested on its own; here it only has to be given the transaction, in place.
vi.mock('./TransactionRowActionsMenu', () => ({
  default: ({ transaction, variant }: { transaction: Transaction | null; variant?: string }) => (
    <div data-testid="row-actions-stub" data-variant={variant} data-transaction={transaction?.id} />
  ),
}));

function transaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: 3296,
    account_id: 1,
    account_name: 'Checking',
    account_currency: 'USD',
    date: '2026-03-09',
    description: 'CITYRIDE TRIP',
    amount: -28.12,
    type: 'expense',
    type_source: 'sign',
    category_name: 'Transport',
    company_name: 'CityRide',
    trip_id: 3,
    trip_name: 'Chicago conference',
    comment: 'To the airport',
    is_flagged: 1,
    detail_count: 2,
    ...overrides,
  } as Transaction;
}

function slice(getTransactionById: (id: number) => Promise<Transaction | null>, transactionVersion = 1) {
  return { transactionVersion, accounts: [], users: [], trips: [], getTransactionById, getTransactionsByIds: vi.fn() };
}

describe('TransactionSummaryDialog', () => {
  beforeEach(() => {
    mockSlice.mockReset();
  });

  it('shows the transaction with what is known about it and the row actions in place', async () => {
    const getTransactionById = vi.fn(async () => transaction());
    mockSlice.mockReturnValue(slice(getTransactionById));

    render(<TransactionSummaryDialog open transactionId={3296} onClose={vi.fn()} />);

    expect(await screen.findByTestId('transaction-summary-description')).toHaveTextContent('CITYRIDE TRIP');
    expect(getTransactionById).toHaveBeenCalledWith(3296);
    expect(screen.getByRole('dialog')).toHaveTextContent('#3296');
    expect(screen.getByTestId('transaction-summary-amount')).toHaveTextContent('28.12');
    expect(screen.getByTestId('transaction-summary-account')).toHaveTextContent('Everyday Checking');
    expect(screen.getByTestId('transaction-summary-category')).toHaveTextContent('Transport');
    expect(screen.getByTestId('transaction-summary-company')).toHaveTextContent('CityRide');
    expect(screen.getByTestId('transaction-summary-trip')).toHaveTextContent('Chicago conference');
    expect(screen.getByTestId('transaction-summary-comment')).toHaveTextContent('To the airport');
    expect(screen.getByTestId('transaction-summary-type')).toHaveTextContent('Expense');
    expect(screen.getByText('Flagged')).toBeInTheDocument();

    const actions = screen.getByTestId('row-actions-stub');
    expect(actions).toHaveAttribute('data-variant', 'inline');
    expect(actions).toHaveAttribute('data-transaction', '3296');
  });

  it('says None for what a transaction does not have', async () => {
    mockSlice.mockReturnValue(slice(async () => transaction({
      category_name: undefined,
      company_name: undefined,
      trip_id: undefined,
      trip_name: undefined,
      comment: undefined,
      is_flagged: 0,
      detail_count: 0,
    })));

    render(<TransactionSummaryDialog open transactionId={3296} onClose={vi.fn()} />);

    expect(await screen.findByTestId('transaction-summary-category')).toHaveTextContent('None');
    expect(screen.getByTestId('transaction-summary-trip')).toHaveTextContent('None');
    expect(screen.getByTestId('transaction-summary-comment')).toHaveTextContent('None');
    expect(screen.queryByText('Flagged')).not.toBeInTheDocument();
  });

  it('reads the transaction again when transactions change, so an action taken here shows', async () => {
    const getTransactionById = vi.fn(async () => transaction());
    mockSlice.mockReturnValue(slice(getTransactionById, 1));
    const { rerender } = render(<TransactionSummaryDialog open transactionId={3296} onClose={vi.fn()} />);
    expect(await screen.findByTestId('transaction-summary-category')).toHaveTextContent('Transport');

    getTransactionById.mockResolvedValue(transaction({ category_name: 'Travel' }));
    mockSlice.mockReturnValue(slice(getTransactionById, 2));
    rerender(<TransactionSummaryDialog open transactionId={3296} onClose={vi.fn()} />);

    await waitFor(() => expect(screen.getByTestId('transaction-summary-category')).toHaveTextContent('Travel'));
    expect(getTransactionById).toHaveBeenCalledTimes(2);
  });

  it('says so when the transaction is gone, and offers no actions', async () => {
    mockSlice.mockReturnValue(slice(async () => null));

    render(<TransactionSummaryDialog open transactionId={9} onClose={vi.fn()} />);

    expect(await screen.findByTestId('transaction-summary-missing')).toHaveTextContent('This transaction no longer exists.');
    expect(screen.queryByTestId('row-actions-stub')).not.toBeInTheDocument();
  });

  it('makes the trip a link where the host can open trips', async () => {
    const user = userEvent.setup();
    const onOpenTrip = vi.fn();
    mockSlice.mockReturnValue(slice(async () => transaction()));

    render(<TransactionSummaryDialog open transactionId={3296} onClose={vi.fn()} onOpenTrip={onOpenTrip} />);

    await user.click(await screen.findByRole('button', { name: 'Open trip Chicago conference' }));
    expect(onOpenTrip).toHaveBeenCalledWith(3);
  });

  it('reads nothing while it is closed', () => {
    const getTransactionById = vi.fn(async () => transaction());
    mockSlice.mockReturnValue(slice(getTransactionById));

    render(<TransactionSummaryDialog open={false} transactionId={3296} onClose={vi.fn()} />);

    expect(getTransactionById).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
