// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChartData } from '@/types/database';
import ChartsSection from './ChartsSection';

vi.mock('@mui/x-charts/PieChart', () => ({ PieChart: () => null }));
vi.mock('@mui/x-charts/LineChart', () => ({ LineChart: () => null }));
vi.mock('@mui/x-charts/BarChart', () => ({ BarChart: () => null }));

const groceries = { id: 1, label: 'Groceries', value: 200, color: '#111111' };
const uncategorized = { id: 'uncategorized', label: 'Uncategorized', value: 800, color: '#222222' };

const chartData = (spendingByCategory: ChartData['spendingByCategory']): ChartData => ({
  spendingByCategory,
  spendingByCompany: [],
  spendingByRecurring: [],
  incomeBySource: [],
  trends: { months: [], income: [], expenses: [] },
  accountAnalysis: { accountNames: [], income: [], expenses: [] },
  categoryTrends: { months: [], series: [] },
  committedSplit: { months: [], committed: [], discretionary: [] },
  upcomingCommitments: { months: [], amounts: [] },
  categoryDeltas: [],
  comparisonPeriodLabel: '',
  comparisonPeriodDays: 30,
});

const renderCharts = (rows: ChartData['spendingByCategory'], hide: boolean, onChange = vi.fn()) => {
  render(
    <ChartsSection
      chartData={chartData(rows)}
      accounts={[]}
      users={[]}
      timeRangeLabel="This month"
      budgetStatus={null}
      hideUncategorized={hide}
      onHideUncategorizedChange={onChange}
    />
  );
  return onChange;
};

describe('ChartsSection: hide uncategorized', () => {
  afterEach(cleanup);

  it('leaves uncategorized out, works percentages out of the rest and says what is hidden', () => {
    renderCharts([uncategorized, groceries], true);
    expect(screen.queryByText(/^Uncategorized:/)).toBeNull();
    expect(screen.getByText('Groceries: $200 (100.0%)')).toBeTruthy();
    expect(screen.getByTestId('dashboard-uncategorized-hidden').textContent).toContain('$800 (80% of spending)');
  });

  it('shows everything while off, and the switch reports a change', () => {
    const onChange = renderCharts([uncategorized, groceries], false);
    expect(screen.getByText('Groceries: $200 (20.0%)')).toBeTruthy();
    expect(screen.queryByTestId('dashboard-uncategorized-hidden')).toBeNull();
    fireEvent.click(screen.getByLabelText('Hide uncategorized'));
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it('explains an empty pie when nothing has a category yet', () => {
    renderCharts([uncategorized], true);
    expect(screen.getByText('All spending in this period is uncategorized')).toBeTruthy();
  });
});
