// @vitest-environment jsdom

import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { buildClassificationSuggestions } from '@/lib/aiClassificationSuggestions';
import type { Category, Company } from '@/types/database';
import AiClassificationReview from './AiClassificationReview';

const stamp = { created_at: '2026-01-01', updated_at: '2026-01-01' };
const categories: Category[] = [
  { id: 1, name: 'Groceries', type: 'expense', color: '#000', ...stamp },
  { id: 2, name: 'Dining', type: 'expense', color: '#000', ...stamp },
];
const companies: Company[] = [{ id: 10, name: 'Kroger', ...stamp }];

function row(id: number, description: string) {
  return {
    id,
    date: '2026-11-01',
    amount: -20,
    description,
    type: 'expense' as const,
    category_id: null,
    company_id: null,
    account_currency: 'USD',
  };
}

const suggestions = buildClassificationSuggestions(
  [row(1, 'KROGER #847 SL'), row(2, 'KROGER #512 SL'), row(3, 'TST* CAMPFIRE BREWING')],
  [],
  { categories, companies }
);

function renderReview() {
  const onApply = vi.fn().mockResolvedValue(undefined);
  const onRemove = vi.fn();
  render(
    <AiClassificationReview
      suggestions={suggestions}
      categories={categories}
      companies={companies}
      onApply={onApply}
      onClear={vi.fn()}
      onRemove={onRemove}
    />
  );
  return { onApply, onRemove };
}

describe('AiClassificationReview with classifications the assistant sent by id', () => {
  // What apply_transaction_classifications stages in review mode: a trip for two charges of one ride.
  const staged = [
    {
      transactionId: 3296,
      tripId: 1,
      reason: 'Ride home from the airport',
      source: 'model' as const,
      categoryType: 'expense' as const,
      merchantKey: 'UBER TRIP',
      transaction: { id: 3296, date: '2026-11-24', amount: -51.98, description: 'UBER *TRIP HELP.UBER.COM', type: 'expense' as const, account_currency: 'USD' },
    },
    {
      transactionId: 4627,
      tripId: 1,
      reason: 'Tip for that ride',
      source: 'model' as const,
      categoryType: 'expense' as const,
      merchantKey: 'UBER TRIP',
      transaction: { id: 4627, date: '2026-11-28', amount: -15, description: 'UBER *TRIP HELP.UBER.COM', type: 'expense' as const, account_currency: 'USD' },
    },
  ];

  const renderStaged = (trips: Array<{ id: number; name: string }>) => {
    const onApply = vi.fn().mockResolvedValue(undefined);
    render(
      <AiClassificationReview
        suggestions={staged}
        categories={categories}
        companies={companies}
        trips={trips}
        onApply={onApply}
        onClear={vi.fn()}
        onRemove={vi.fn()}
      />
    );
    return onApply;
  };

  it('names the trip, says why, and lists each transaction with its date, description and amount', async () => {
    const user = userEvent.setup();
    const onApply = renderStaged([{ id: 1, name: 'San Francisco 2026' }]);

    const ready = screen.getByTestId('ai-classification-ready');
    expect(within(ready).getByText('UBER TRIP')).toBeTruthy();
    expect(within(ready).getByText(/^2 transactions · -\$66\.98$/)).toBeTruthy();
    expect(within(ready).getByTestId('ai-classification-trip')).toHaveTextContent('Trip: San Francisco 2026');
    expect(within(ready).getByText('Suggested by AI: Ride home from the airport')).toBeTruthy();

    await user.click(within(ready).getByRole('button', { name: 'Show transactions' }));
    const rows = within(ready).getAllByRole('checkbox', { name: 'UBER *TRIP HELP.UBER.COM' });
    expect(rows).toHaveLength(2);
    expect(within(ready).getByText('-$51.98')).toBeTruthy();
    expect(within(ready).getByText('-$15.00')).toBeTruthy();
    expect(within(ready).getAllByText('UBER *TRIP HELP.UBER.COM')).toHaveLength(2);

    await user.click(screen.getByRole('button', { name: 'Apply 2 transactions' }));
    await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
    expect(onApply.mock.calls[0][0]).toEqual([
      expect.objectContaining({ transactionId: 3296, tripId: 1 }),
      expect.objectContaining({ transactionId: 4627, tripId: 1 }),
    ]);
  });

  it('falls back to the trip\'s number when the trip is not known', () => {
    renderStaged([]);
    expect(screen.getByTestId('ai-classification-trip')).toHaveTextContent('Trip #1');
  });
});

describe('AiClassificationReview', () => {
  it('groups matches and leaves unmatched merchants unselected until the user picks', async () => {
    const user = userEvent.setup();
    const { onApply, onRemove } = renderReview();

    const ready = screen.getByTestId('ai-classification-ready');
    const needsChoice = screen.getByTestId('ai-classification-needs-choice');
    expect(within(ready).getByText('Kroger')).toBeTruthy();
    expect(within(ready).getByText(/^2 transactions · -\$40\.00$/)).toBeTruthy();
    expect(within(needsChoice).getByText('CAMPFIRE BREWING')).toBeTruthy();
    expect(within(needsChoice).getByText(/No match found/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Apply 2 transactions' })).toBeTruthy();

    await user.click(within(needsChoice).getByLabelText('Category'));
    await user.click(await screen.findByRole('option', { name: 'Dining' }));
    await user.type(within(needsChoice).getByLabelText('Company'), 'Campfire Brewing');

    await user.click(screen.getByRole('button', { name: 'Apply 3 transactions' }));

    await waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
    expect(onApply.mock.calls[0][0]).toEqual([
      expect.objectContaining({ transactionId: 1, companyId: 10 }),
      expect.objectContaining({ transactionId: 2, companyId: 10 }),
      expect.objectContaining({ transactionId: 3, categoryId: 2, companyName: 'Campfire Brewing' }),
    ]);
    expect(onRemove).toHaveBeenCalledWith([1, 2, 3]);
  });

  it('applies only the selected groups', async () => {
    const user = userEvent.setup();
    const { onApply, onRemove } = renderReview();

    await user.click(screen.getByLabelText('Select Kroger'));
    const apply = screen.getByRole('button', { name: 'Apply 0 transactions' }) as HTMLButtonElement;
    expect(apply.disabled).toBe(true);

    await user.click(screen.getByLabelText('Select Kroger'));
    await user.click(screen.getByRole('button', { name: 'Apply 2 transactions' }));

    await waitFor(() => expect(onRemove).toHaveBeenCalledWith([1, 2]));
    expect(onApply.mock.calls[0][0]).toHaveLength(2);
  });
});
