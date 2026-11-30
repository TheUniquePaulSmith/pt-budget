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
