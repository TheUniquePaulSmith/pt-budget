// @vitest-environment jsdom

import React from 'react';
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { computeSumCheck } from '@/lib/transactionDetails';
import type { TransactionDetail, TransactionDetailLink } from '@/types/transactionDetails';

import TransactionDetailsCard, { checkState } from './TransactionDetailsCard';

const link = (transactionId: number, amount: number, overrides: Partial<TransactionDetailLink> = {}): TransactionDetailLink => ({
  transactionId,
  role: null,
  date: '2026-03-09',
  description: `CHARGE ${transactionId}`,
  amount,
  currency: 'USD',
  accountId: 1,
  ...overrides,
});

function detail(overrides: Partial<TransactionDetail> = {}): TransactionDetail {
  const base = {
    id: 7,
    kind: 'purchase_receipt' as const,
    title: 'CityRide to the airport',
    documentName: 'ride-receipt.pdf',
    amount: 34.12 as number | null,
    currency: 'USD' as string | null,
    fields: [
      { key: 'pickup', value: '500 Howard St' },
      { key: 'pickup_time', value: '2026-03-09T18:42', type: 'datetime' as const },
      { key: 'date', value: '2026-03-09', type: 'date' as const },
      { key: 'fare', value: 28.12, type: 'money' as const },
      { key: 'distance', value: 14.3, type: 'number' as const },
      { key: 'promo', label: 'Promo code', value: 'SPRING' },
      { key: 'loyalty_points_earned', value: 120, type: 'number' as const },
    ],
    source: 'ai' as const,
    createdAt: '2026-11-30 10:00:00',
    updatedAt: '2026-11-30 10:00:00',
    links: [
      link(1, -28.12, { role: 'Fare', description: 'CITYRIDE TRIP' }),
      link(2, -6, { role: 'Tip', date: '2026-03-10', description: 'CITYRIDE TIP' }),
    ],
    ...overrides,
  };
  return { ...base, check: computeSumCheck(base.amount, base.currency, base.links) };
}

describe('TransactionDetailsCard', () => {
  it('shows the item as labelled values, formatted by their type', () => {
    render(<TransactionDetailsCard detail={detail()} />);
    const card = screen.getByTestId('transaction-details-card');

    expect(within(card).getByText('CityRide to the airport')).toBeInTheDocument();
    expect(within(card).getByText('Receipt')).toBeInTheDocument();
    expect(within(card).getByText('From ride-receipt.pdf')).toBeInTheDocument();
    expect(screen.getByTestId('transaction-details-amount')).toHaveTextContent('$34.12');

    // A well-known key has its own label, a given label wins, any other key is made readable.
    expect(within(card).getByText('Pickup')).toBeInTheDocument();
    expect(within(card).getByText('Pickup time')).toBeInTheDocument();
    expect(within(card).getByText('Promo code')).toBeInTheDocument();
    expect(within(card).getByText('Loyalty points earned')).toBeInTheDocument();

    expect(screen.getByTestId('transaction-details-field-pickup')).toHaveTextContent('500 Howard St');
    expect(screen.getByTestId('transaction-details-field-fare')).toHaveTextContent('$28.12');
    expect(screen.getByTestId('transaction-details-field-distance')).toHaveTextContent('14.3');
    expect(screen.getByTestId('transaction-details-field-date')).toHaveTextContent(/Mar 9, 2026|3\/9\/2026/);
    expect(screen.getByTestId('transaction-details-field-pickup_time')).toHaveTextContent(/6:42/);
    expect(screen.getByTestId('transaction-details-field-pickup_time')).not.toHaveTextContent('2026-03-09T18:42');
  });

  it('lists every transaction the item covers, with its role, and marks the one it is shown for', () => {
    render(<TransactionDetailsCard detail={detail()} currentTransactionId={2} />);

    expect(screen.getByText('Covers 2 transactions')).toBeInTheDocument();
    const fare = screen.getByTestId('transaction-details-link-1');
    expect(fare).toHaveTextContent('CITYRIDE TRIP · Fare');
    expect(fare).toHaveTextContent('-$28.12');
    expect(fare).not.toHaveTextContent('this transaction');
    const tip = screen.getByTestId('transaction-details-link-2');
    expect(tip).toHaveTextContent('CITYRIDE TIP · Tip · this transaction');
    expect(tip).toHaveTextContent('-$6.00');
  });

  it('says that the transactions add up to the document', () => {
    render(<TransactionDetailsCard detail={detail()} />);
    const check = screen.getByTestId('transaction-details-check');
    expect(check).toHaveAttribute('data-check', 'matches');
    expect(check).toHaveTextContent('The transactions add up to the amount on the document.');
  });

  it('says by how much they fall short or go over', () => {
    const { unmount } = render(<TransactionDetailsCard detail={detail({ links: [link(1, -28.12)] })} />);
    expect(screen.getByText('Covers 1 transaction')).toBeInTheDocument();
    expect(screen.getByTestId('transaction-details-check')).toHaveAttribute('data-check', 'short');
    expect(screen.getByTestId('transaction-details-check')).toHaveTextContent(
      'The transactions add up to $28.12: $6.00 less than the amount on the document.'
    );
    unmount();

    render(<TransactionDetailsCard detail={detail({ amount: 30 })} />);
    expect(screen.getByTestId('transaction-details-check')).toHaveAttribute('data-check', 'over');
    expect(screen.getByTestId('transaction-details-check')).toHaveTextContent(
      'The transactions add up to $34.12: $4.12 more than the amount on the document.'
    );
  });

  it('does not pretend to have compared what it could not', () => {
    // No amount on the document: the total of several transactions is still stated.
    const { unmount } = render(<TransactionDetailsCard detail={detail({ amount: null })} />);
    expect(screen.queryByTestId('transaction-details-amount')).not.toBeInTheDocument();
    expect(screen.getByTestId('transaction-details-check')).toHaveAttribute('data-check', 'none');
    expect(screen.getByTestId('transaction-details-check')).toHaveTextContent('The transactions add up to $34.12.');
    unmount();

    // One transaction and no amount: nothing to say.
    const single = render(<TransactionDetailsCard detail={detail({ amount: null, links: [link(1, -28.12)] })} />);
    expect(screen.queryByTestId('transaction-details-check')).not.toBeInTheDocument();
    single.unmount();

    const otherCurrency = render(<TransactionDetailsCard detail={detail({ currency: 'EUR', links: [link(1, -34.12)] })} />);
    expect(screen.getByTestId('transaction-details-check')).toHaveTextContent(
      'Not compared: the document is in EUR, the transactions are in USD.'
    );
    otherCurrency.unmount();

    render(<TransactionDetailsCard detail={detail({ links: [link(1, -28.12), link(2, -6, { currency: 'EUR' })] })} />);
    expect(screen.getByTestId('transaction-details-check')).toHaveTextContent('Not compared: the transactions are in different currencies.');
  });

  it('takes controls for the item and extra lines under it', () => {
    render(
      <TransactionDetailsCard detail={detail({ fields: [], documentName: null })} actions={<button type="button">Remove</button>}>
        <p>Replaces what was saved before.</p>
      </TransactionDetailsCard>
    );
    expect(screen.getByRole('button', { name: 'Remove' })).toBeInTheDocument();
    expect(screen.getByText('Replaces what was saved before.')).toBeInTheDocument();
    expect(screen.queryByText(/^From /)).not.toBeInTheDocument();
  });
});

describe('checkState', () => {
  it('names the outcome of the comparison', () => {
    expect(checkState(computeSumCheck(10, 'USD', [{ amount: -10, currency: 'USD' }]))).toBe('matches');
    expect(checkState(computeSumCheck(10, 'USD', [{ amount: -4, currency: 'USD' }]))).toBe('short');
    expect(checkState(computeSumCheck(10, 'USD', [{ amount: -14, currency: 'USD' }]))).toBe('over');
    expect(checkState(computeSumCheck(null, null, [{ amount: -14, currency: 'USD' }]))).toBe('none');
  });
});
