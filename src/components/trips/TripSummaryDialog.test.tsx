// @vitest-environment jsdom

import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Trip } from '@/types/database';
import type { TripExpenseSummary, TripInsightRow } from '@/types/tripExpenses';

import TripSummaryDialog from './TripSummaryDialog';

const mockSlice = vi.fn();

vi.mock('@/contexts/useDatabaseSlices', () => ({
  useTripDetailSlice: () => mockSlice(),
}));

const trip = {
  id: 3,
  name: 'Chicago conference',
  status: 'completed',
  expense_mode: 'mixed',
  start_date: '2026-03-09',
  end_date: '2026-03-12',
} as Trip;

const summary = {
  trip_id: 3,
  transaction_count: 2,
  gross_spend: 334.12,
  business_share: 300,
  personal_share: 34.12,
  received: 0,
  outstanding: 300,
} as TripExpenseSummary;

function row(overrides: Partial<TripInsightRow>): TripInsightRow {
  return {
    transaction_id: 1,
    trip_id: 3,
    date: '2026-03-09',
    description: 'LAKESHORE HOTEL',
    type: 'expense',
    amount: -300,
    account_currency: 'USD',
    business_amount: 300,
    status: 'pending',
    ...overrides,
  } as TripInsightRow;
}

const rows = [row({}), row({ transaction_id: 2, description: 'CITYRIDE TRIP', amount: -34.12, business_amount: 0, status: null })];

function slice(overrides: Record<string, unknown> = {}) {
  return {
    trips: [trip],
    transactionVersion: 1,
    getTripExpenseDetail: vi.fn(async () => ({ rows, summary })),
    ...overrides,
  };
}

describe('TripSummaryDialog', () => {
  beforeEach(() => {
    mockSlice.mockReset();
  });

  it('shows the trip, its figures and the transactions on it', async () => {
    const value = slice();
    mockSlice.mockReturnValue(value);

    render(<TripSummaryDialog open tripId={3} onClose={vi.fn()} />);

    expect(screen.getByRole('dialog', { name: 'Chicago conference' })).toBeInTheDocument();
    expect(screen.getByText('Completed')).toBeInTheDocument();
    expect(screen.getByText('Business + personal')).toBeInTheDocument();
    expect(await screen.findByTestId('trip-summary-spent')).toHaveTextContent('334.12');
    expect(value.getTripExpenseDetail).toHaveBeenCalledWith(3);
    expect(screen.getByTestId('trip-summary-business')).toHaveTextContent('300.00');
    expect(screen.getByTestId('trip-summary-personal')).toHaveTextContent('34.12');
    expect(screen.getByText('2 transactions')).toBeInTheDocument();
    // The business part is named on the expense that has one, and only there.
    expect(screen.getByTestId('trip-summary-transaction-1')).toHaveTextContent('LAKESHORE HOTEL · business $300.00');
    expect(screen.getByTestId('trip-summary-transaction-2')).not.toHaveTextContent('business');
  });

  it('opens a transaction where the host can show one', async () => {
    const user = userEvent.setup();
    const onOpenTransaction = vi.fn();
    mockSlice.mockReturnValue(slice());

    render(<TripSummaryDialog open tripId={3} onClose={vi.fn()} onOpenTransaction={onOpenTransaction} />);

    await user.click(await screen.findByRole('button', { name: /CITYRIDE TRIP/ }));
    expect(onOpenTransaction).toHaveBeenCalledWith(2);
  });

  it('says a trip without transactions has none', async () => {
    mockSlice.mockReturnValue(slice({
      getTripExpenseDetail: vi.fn(async () => ({ rows: [], summary: { ...summary, transaction_count: 0, gross_spend: 0, business_share: 0, personal_share: 0, outstanding: 0 } })),
    }));

    render(<TripSummaryDialog open tripId={3} onClose={vi.fn()} />);

    expect(await screen.findByText('No transactions on this trip yet.')).toBeInTheDocument();
  });

  it('says so when the trip is gone, without reading anything', () => {
    const value = slice({ trips: [] });
    mockSlice.mockReturnValue(value);

    render(<TripSummaryDialog open tripId={3} onClose={vi.fn()} />);

    expect(screen.getByTestId('trip-summary-missing')).toHaveTextContent('This trip no longer exists.');
    expect(value.getTripExpenseDetail).not.toHaveBeenCalled();
  });
});
