import { describe, expect, it } from 'vitest';

import { estimateUncoveredIncome, sumEstimates, type EstimateIncomeInput, type IncomeAccountCoverage } from './incomeEstimates';
import type { IncomeSource, IncomeSourceSplit } from '../types/database';

const CHECKING = 1;
const SAVINGS = 2;

const source = (overrides: Partial<IncomeSource> = {}): IncomeSource => ({
  id: 1,
  name: 'ACME payroll',
  kind: 'recurring_salary',
  user_id: 1,
  account_id: null,
  amount: 2000,
  frequency: 'semi_monthly',
  start_date: '2026-01-01',
  end_date: null,
  is_active: 1,
  splits: [],
  match_rules: [],
  ...overrides,
} as IncomeSource);

const split = (account_id: number | null, allocation: IncomeSourceSplit['allocation'], value: number | null, sort_order: number) =>
  ({ id: sort_order + 1, income_source_id: 1, account_id, allocation, value, sort_order }) as IncomeSourceSplit;

const account = (account_id: number, first_date: string | null, data_through: string | null, account_type: IncomeAccountCoverage['account_type'] = 'checking') =>
  ({ account_id, account_type, first_date, data_through });

/** Paydays of July 2026: the 1st and the 16th. */
const estimate = (overrides: Partial<EstimateIncomeInput> = {}) =>
  estimateUncoveredIncome({
    sources: [source({ splits: [split(CHECKING, 'remainder', null, 0)] })],
    startDate: '2026-07-01',
    endDate: '2026-07-31',
    coverage: [],
    arrivals: [],
    deposits: [],
    ...overrides,
  });
const dates = (entries: ReturnType<typeof estimate>) => entries.map((entry) => entry.date);

describe('estimateUncoveredIncome', () => {
  it('estimates every payday while nothing is imported', () => {
    expect(dates(estimate())).toEqual(['2026-07-01', '2026-07-16']);
    expect(sumEstimates(estimate())).toBe(4000);
  });

  it('never fills in a paycheck that is missing from covered dates', () => {
    expect(estimate({ coverage: [account(CHECKING, '2026-01-01', '2026-08-15')] })).toEqual([]);
  });

  it('estimates only the paydays after the data ends and before it starts', () => {
    expect(dates(estimate({ coverage: [account(CHECKING, '2026-01-01', '2026-07-10')] }))).toEqual(['2026-07-16']);
    expect(dates(estimate({ coverage: [account(CHECKING, '2026-07-10', '2026-08-15')] }))).toEqual(['2026-07-01']);
  });

  it('counts a deposit near the end of the data once, whichever day it posted', () => {
    const coverage = [account(CHECKING, '2026-01-01', '2026-07-15')];
    expect(estimate({ coverage, arrivals: [{ account_id: CHECKING, date: '2026-07-15', amount: 1950 }] })).toEqual([]);
    // A few cents of interest is not the paycheck, nor is money in another account.
    expect(dates(estimate({ coverage, arrivals: [{ account_id: CHECKING, date: '2026-07-15', amount: 0.42 }] }))).toEqual(['2026-07-16']);
    expect(dates(estimate({ coverage, arrivals: [{ account_id: SAVINGS, date: '2026-07-15', amount: 1950 }] }))).toEqual(['2026-07-16']);
  });

  it('waits for the posting window before a payday counts as covered', () => {
    expect(dates(estimate({ coverage: [account(CHECKING, '2026-01-01', '2026-07-18')] }))).toEqual(['2026-07-16']);
    expect(estimate({ coverage: [account(CHECKING, '2026-01-01', '2026-07-19')] })).toEqual([]);
  });

  it('judges each account of a split on its own, and always estimates an account not in the app', () => {
    const splits = [split(SAVINGS, 'fixed', 300, 0), split(null, 'percent', 10, 1), split(CHECKING, 'remainder', null, 2)];
    const entries = estimate({
      sources: [source({ splits })],
      coverage: [account(CHECKING, '2026-01-01', '2026-08-15'), account(SAVINGS, '2026-01-01', '2026-07-05', 'savings')],
    });
    expect(entries.map((entry) => [entry.date, entry.account_id, entry.amount])).toEqual([
      ['2026-07-01', null, 200],
      ['2026-07-16', SAVINGS, 300],
      ['2026-07-16', null, 200],
    ]);
  });

  it('without a split, looks where the newest paycheck landed', () => {
    const deposits = [
      { income_source_id: 1, pay_date: '2026-05-16', account_id: SAVINGS, amount: 1990 },
      { income_source_id: 1, pay_date: '2026-06-16', account_id: CHECKING, amount: 1990 },
    ];
    const coverage = [account(CHECKING, '2026-01-01', '2026-06-30'), account(SAVINGS, '2026-01-01', '2026-08-15', 'savings')];
    const entries = estimate({ sources: [source()], coverage, deposits });
    expect(entries.map((entry) => [entry.date, entry.account_id])).toEqual([['2026-07-01', CHECKING], ['2026-07-16', CHECKING]]);
  });

  it('without a split or deposits, any covered bank account counts, a card does not', () => {
    const sources = [source()];
    expect(estimate({ sources, coverage: [account(CHECKING, '2026-01-01', '2026-08-15')] })).toEqual([]);
    expect(estimate({ sources, coverage: [account(3, '2026-01-01', '2026-08-15', 'credit')] })).toHaveLength(2);
  });

  it('takes the paydays from the deposits when the start date is not one', () => {
    const entries = estimate({
      sources: [source({ frequency: 'biweekly', start_date: '2026-01-09', splits: [split(CHECKING, 'remainder', null, 0)] })],
      coverage: [account(CHECKING, '2026-01-01', '2026-07-06')],
      deposits: ['2026-06-05', '2026-06-19', '2026-07-03'].map((pay_date) => ({ income_source_id: 1, pay_date, account_id: CHECKING, amount: 2000 })),
    });
    expect(dates(entries)).toEqual(['2026-07-17', '2026-07-31']);
  });

  it('follows the account and user filters', () => {
    const sources = [
      source({ splits: [split(CHECKING, 'remainder', null, 0)] }),
      source({ id: 2, user_id: 2, kind: 'linked_account', account_id: SAVINGS, amount: 50, frequency: 'monthly' }),
      source({ id: 3, user_id: null }),
    ];
    expect(sumEstimates(estimate({ sources }))).toBe(8050);
    expect(sumEstimates(estimate({ sources, filters: { accountIds: [SAVINGS] } }))).toBe(50);
    expect(sumEstimates(estimate({ sources, filters: { userIds: [1] } }))).toBe(4000);
  });

  it('ignores sources that are off, have no amount or have ended', () => {
    const sources = [source({ is_active: 0 }), source({ amount: null }), source({ end_date: '2026-06-30' })];
    expect(estimate({ sources })).toEqual([]);
  });
});
