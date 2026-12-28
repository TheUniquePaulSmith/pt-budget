'use client';

import React from 'react';
import { Box } from '@mui/material';
import {
  TrendingUp,
  TrendingDown,
  AccountBalanceWallet,
  DateRange,
  Savings,
  Speed,
} from '@mui/icons-material';
import { useTranslation } from 'react-i18next';
import StatCard from '@/components/common/Charts/StatCard';
import { useFormatters } from '@/contexts/useFormatters';
import { UNCATEGORIZED_KEY } from '@/lib/uncategorized';
import type { ChartData, DashboardSummary } from '@/types/database';

interface SummaryStatsProps {
  summary: DashboardSummary | null;
  chartData: ChartData | null;
  timeRangeLabel: string;
  dayCount: number;
  /** The Top Expense Category follows the charts' switch; every total stays complete. */
  hideUncategorized?: boolean;
}

const SummaryStats: React.FC<SummaryStatsProps> = ({ summary, chartData, timeRangeLabel, dayCount, hideUncategorized = false }) => {
  const { t } = useTranslation('dashboard');
  const { money, number, percent } = useFormatters();

  // Dashboard totals are already converted into the default currency.
  const formatCurrency = (amount: number) => money(amount);
  const formatPercent = (value: number) =>
    percent(value, { fromPercent: true, minimumFractionDigits: 1, maximumFractionDigits: 1 });

  const totalIncome = summary?.totalIncome ?? 0;
  const estimatedIncome = summary?.estimatedIncome ?? 0;
  const estimatedNote = estimatedIncome > 0 ? t('summary.estimatedIncome', { amount: formatCurrency(estimatedIncome) }) : undefined;
  const totalExpenses = summary?.totalExpenses ?? 0;
  const netIncome = summary?.netIncome ?? 0;
  const transactionCount = summary?.transactionCount ?? 0;
  const savingsRate = totalIncome > 0 ? (netIncome / totalIncome) * 100 : 0;
  const spendingRate = totalIncome > 0 ? (totalExpenses / totalIncome) * 100 : 0;
  const averageDailySpend = dayCount > 0 ? totalExpenses / dayCount : 0;
  const spendingByCategory = chartData?.spendingByCategory ?? [];
  const topSpendingCategory = hideUncategorized
    ? spendingByCategory.find((category) => category.id !== UNCATEGORIZED_KEY)
    : spendingByCategory[0];
  const noTopCategory = spendingByCategory.length > 0 ? t('summary.allUncategorized') : t('summary.noSpendingData');

  // Sparkline history comes from the same 6-month trend window the Trends tab charts use.
  const incomeTrend = chartData?.trends?.income ?? [];
  const expensesTrend = chartData?.trends?.expenses ?? [];
  const netTrend = incomeTrend.map((income, index) => income - (expensesTrend[index] ?? 0));
  const savingsRateTrend = incomeTrend.map((income, index) =>
    income > 0 ? ((income - (expensesTrend[index] ?? 0)) / income) * 100 : 0
  );

  const formatTrendCurrency = (value: number | null) => (value == null ? '' : formatCurrency(value));
  const formatTrendPercent = (value: number | null) => (value == null ? '' : formatPercent(value));

  return (
    <Box display="flex" flexWrap="wrap" gap={3} mb={4}>
      <Box flex="1 1 300px">
        <StatCard
          title={t('summary.totalIncome')}
          value={formatCurrency(totalIncome)}
          icon={<TrendingUp />}
          color="success"
          subtitle={timeRangeLabel}
          note={estimatedNote}
          trend={incomeTrend}
          trendValueFormatter={formatTrendCurrency}
        />
      </Box>
      <Box flex="1 1 300px">
        <StatCard
          title={t('summary.totalExpenses')}
          value={formatCurrency(totalExpenses)}
          icon={<TrendingDown />}
          color="error"
          subtitle={timeRangeLabel}
          trend={expensesTrend}
          trendValueFormatter={formatTrendCurrency}
        />
      </Box>
      <Box flex="1 1 300px">
        <StatCard
          title={t('summary.netIncome')}
          value={formatCurrency(netIncome)}
          icon={<AccountBalanceWallet />}
          color={netIncome >= 0 ? 'success' : 'error'}
          subtitle={timeRangeLabel}
          note={estimatedNote}
          trend={netTrend}
          trendValueFormatter={formatTrendCurrency}
        />
      </Box>
      <Box flex="1 1 300px">
        <StatCard
          title={t('summary.transactions')}
          value={number(transactionCount)}
          icon={<DateRange />}
          color="primary"
          subtitle={timeRangeLabel}
        />
      </Box>
      <Box flex="1 1 300px">
        <StatCard
          title={t('summary.savingsRate')}
          value={formatPercent(savingsRate)}
          icon={<Savings />}
          color={savingsRate >= 20 ? 'success' : savingsRate >= 0 ? 'warning' : 'error'}
          subtitle={timeRangeLabel}
          trend={savingsRateTrend}
          trendValueFormatter={formatTrendPercent}
        />
      </Box>
      <Box flex="1 1 300px">
        <StatCard
          title={t('summary.spendVsIncome')}
          value={formatPercent(spendingRate)}
          icon={<Speed />}
          color={spendingRate <= 80 ? 'success' : spendingRate <= 100 ? 'warning' : 'error'}
          subtitle={timeRangeLabel}
        />
      </Box>
      <Box flex="1 1 300px">
        <StatCard
          title={t('summary.avgDailySpend')}
          value={formatCurrency(averageDailySpend)}
          icon={<TrendingDown />}
          color="warning"
          subtitle={t('summary.daysElapsed', { count: dayCount })}
        />
      </Box>
      <Box flex="1 1 300px">
        <StatCard
          title={t('summary.topExpenseCategory')}
          value={topSpendingCategory ? formatCurrency(topSpendingCategory.value) : money(0)}
          icon={<DateRange />}
          color="primary"
          subtitle={topSpendingCategory ? topSpendingCategory.label : noTopCategory}
        />
      </Box>
    </Box>
  );
};

export default SummaryStats;
