// @vitest-environment jsdom

import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { TransactionDetail } from '@/types/transactionDetails';

const slice = vi.hoisted(() => ({
  transactionVersion: 0,
  getTransactionDetails: vi.fn(),
  removeTransactionDetail: vi.fn(),
}));

vi.mock('@/contexts/useDatabaseSlices', () => ({
  useTransactionDetailsSlice: () => slice,
}));

import TransactionDetailsDialog from './TransactionDetailsDialog';

const transaction = { id: 2, date: '2026-03-10', description: 'CITYRIDE TIP', amount: -6, account_currency: 'USD' };

const detail = (overrides: Partial<TransactionDetail> = {}): TransactionDetail => ({
  id: 4,
  kind: 'purchase_receipt',
  title: 'CityRide to the airport',
  documentName: 'ride-receipt.pdf',
  amount: 34.12,
  currency: 'USD',
  fields: [{ key: 'pickup', value: '500 Howard St' }],
  source: 'ai',
  createdAt: '2026-11-30 18:05:11',
  updatedAt: '2026-11-30 18:05:11',
  links: [
    { transactionId: 1, role: 'Fare', date: '2026-03-09', description: 'CITYRIDE TRIP', amount: -28.12, currency: 'USD', accountId: 1 },
    { transactionId: 2, role: 'Tip', date: '2026-03-10', description: 'CITYRIDE TIP', amount: -6, currency: 'USD', accountId: 1 },
  ],
  check: { documentAmount: 34.12, documentCurrency: 'USD', linkedTotal: 34.12, linkedCurrency: 'USD', difference: 0, sumMatches: true },
  ...overrides,
});

const reportLine = detail({ id: 5, kind: 'expense_report_line', title: 'Ground transport', documentName: 'expense-report.pdf', fields: [] });

describe('TransactionDetailsDialog', () => {
  beforeEach(() => {
    slice.transactionVersion = 0;
    slice.getTransactionDetails.mockReset().mockResolvedValue([detail(), reportLine]);
    slice.removeTransactionDetail.mockReset().mockResolvedValue(undefined);
  });

  it('shows every document item that covers the transaction, with the transaction itself marked', async () => {
    render(<TransactionDetailsDialog open transaction={transaction} onClose={vi.fn()} />);

    const dialog = await screen.findByTestId('transaction-details-dialog');
    await waitFor(() => expect(within(dialog).getAllByTestId('transaction-details-card')).toHaveLength(2));
    expect(slice.getTransactionDetails).toHaveBeenCalledWith([2]);

    expect(within(dialog).getByRole('heading', { name: 'Document details' })).toBeInTheDocument();
    const subject = within(dialog).getByTestId('transaction-details-subject');
    expect(subject).toHaveTextContent('CITYRIDE TIP');
    expect(subject).toHaveTextContent('-$6.00');
    expect(within(dialog).getByText(/the files themselves are not kept/)).toBeInTheDocument();

    const [receipt] = within(dialog).getAllByTestId('transaction-details-card');
    expect(receipt).toHaveTextContent('CityRide to the airport');
    expect(within(receipt).getByTestId('transaction-details-link-2')).toHaveTextContent('this transaction');
    expect(within(receipt).getByTestId('transaction-details-link-1')).not.toHaveTextContent('this transaction');
    // The UTC timestamp of the database is shown as a local date and time.
    expect(receipt).toHaveTextContent(/Saved .*2026/);
    expect(receipt).not.toHaveTextContent('2026-11-30 18:05:11');
  });

  it('says so when nothing is saved, and shows a failed read as an error', async () => {
    slice.getTransactionDetails.mockResolvedValueOnce([]);
    const { unmount } = render(<TransactionDetailsDialog open transaction={transaction} onClose={vi.fn()} />);
    expect(await screen.findByTestId('transaction-details-empty')).toHaveTextContent('Nothing has been saved for this transaction.');
    unmount();

    slice.getTransactionDetails.mockRejectedValueOnce(new Error('database is locked'));
    render(<TransactionDetailsDialog open transaction={transaction} onClose={vi.fn()} />);
    expect(await screen.findByText('database is locked')).toBeInTheDocument();
  });

  it('removes an item after a confirmation that names it, and reads the list again when the data changes', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<TransactionDetailsDialog open transaction={transaction} onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getAllByTestId('transaction-details-card')).toHaveLength(2));

    await user.click(screen.getByRole('button', { name: 'Remove Ground transport' }));
    expect(screen.getByText('Remove these details?')).toBeInTheDocument();
    expect(screen.getByText(/“Ground transport” is removed from every transaction it covers/)).toBeInTheDocument();
    expect(slice.removeTransactionDetail).not.toHaveBeenCalled();

    slice.getTransactionDetails.mockResolvedValue([detail()]);
    await user.click(screen.getByTestId('transaction-details-remove-confirm'));
    await waitFor(() => expect(slice.removeTransactionDetail).toHaveBeenCalledWith(5));
    await waitFor(() => expect(screen.queryByText('Remove these details?')).not.toBeInTheDocument());

    // The removal bumps the transaction version, as the provider does: the list is read again.
    slice.transactionVersion = 1;
    rerender(<TransactionDetailsDialog open transaction={transaction} onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getAllByTestId('transaction-details-card')).toHaveLength(1));
    expect(slice.getTransactionDetails).toHaveBeenCalledTimes(2);
  });

  it('keeps the item and says why when the removal fails, and can be backed out of', async () => {
    const user = userEvent.setup();
    slice.removeTransactionDetail.mockRejectedValueOnce(new Error('disk full'));
    render(<TransactionDetailsDialog open transaction={transaction} onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getAllByTestId('transaction-details-card')).toHaveLength(2));

    await user.click(screen.getByTestId('transaction-details-remove-4'));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByText('Remove these details?')).not.toBeInTheDocument());
    expect(slice.removeTransactionDetail).not.toHaveBeenCalled();

    await user.click(screen.getByTestId('transaction-details-remove-4'));
    await user.click(screen.getByTestId('transaction-details-remove-confirm'));
    expect(await screen.findByText('disk full')).toBeInTheDocument();
    expect(screen.getAllByTestId('transaction-details-card')).toHaveLength(2);
  });

  it('reads nothing while it is closed, and closes on request', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const { rerender } = render(<TransactionDetailsDialog open={false} transaction={transaction} onClose={onClose} />);
    expect(slice.getTransactionDetails).not.toHaveBeenCalled();
    expect(screen.queryByTestId('transaction-details-dialog')).not.toBeInTheDocument();

    rerender(<TransactionDetailsDialog open transaction={transaction} onClose={onClose} />);
    await user.click(await screen.findByTestId('transaction-details-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
