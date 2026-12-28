/**
 * Expected pay the imported data cannot show (pure: no database).
 *
 * Income totals are what arrived, plus an estimate for the pay the app has
 * no way to see: a payday outside the dates an account's data covers, or the
 * part of a paycheck that goes to an account not in this app. Inside the
 * covered dates only real deposits count, so a missing or short paycheck
 * shows as less income instead of being filled in from the expected amount.
 *
 * A payday is covered in an account once the account's data starts on or
 * before it and runs PAYDAY_WINDOW_DAYS past it (a deposit can post that much
 * later, as in buildPaychecks). Near either end of the data the deposit
 * itself decides: when at least half the expected share came in within the
 * window, the pay is already in the actual income.
 */
import { addDaysISO } from './dateOnly';
import {
  daysBetween,
  expectedShares,
  fitSchedule,
  PAYDAY_WINDOW_DAYS,
  paydaysAround,
  roundCents,
  scheduledPaydays,
} from './incomeMatching';
import type { Account, IncomeSource, TransactionScopeFilters } from '../types/database';

/** The dates an account's data covers; null when it has none. */
export interface IncomeAccountCoverage {
  account_id: number;
  account_type: Account['type'];
  first_date: string | null;
  data_through: string | null;
}

/** An income row of any account, in the default currency where its rate is known. */
export interface IncomeArrival {
  account_id: number;
  date: string;
  amount: number;
}

/** A deposit linked to a source; the regular ones say when and where its pay arrives. */
export interface LinkedPayDeposit {
  income_source_id: number;
  pay_date: string;
  account_id: number;
  amount: number;
}

export interface EstimateIncomeInput {
  sources: ReadonlyArray<IncomeSource>;
  startDate: string;
  endDate: string;
  coverage: ReadonlyArray<IncomeAccountCoverage>;
  /** Income rows from PAYDAY_WINDOW_DAYS before the range to as many after it. */
  arrivals: ReadonlyArray<IncomeArrival>;
  /** Regular deposits linked to the sources. */
  deposits: ReadonlyArray<LinkedPayDeposit>;
  filters?: TransactionScopeFilters;
}

export interface EstimatedIncome {
  source: IncomeSource;
  date: string;
  /** Null: an account not in this app, or not known. */
  account_id: number | null;
  amount: number;
}

/** Accounts a paycheck can land in when nothing says which one. */
const DEPOSIT_ACCOUNT_TYPES: ReadonlySet<Account['type']> = new Set(['checking', 'savings']);
/** A deposit of at least this part of the expected share is that share. */
const ARRIVED_RATIO = 0.5;

function paydaysInRange(source: IncomeSource, payDates: ReadonlyArray<string>, startDate: string, endDate: string): string[] {
  if (payDates.length === 0) return scheduledPaydays(source, startDate, endDate);
  // The start date is often not a real payday: the deposits show the schedule.
  const from = source.start_date && source.start_date > startDate ? source.start_date : startDate;
  const to = source.end_date && source.end_date < endDate ? source.end_date : endDate;
  if (from > to) return [];
  return paydaysAround(fitSchedule(source, payDates), from, to) ?? scheduledPaydays(source, startDate, endDate);
}

/** Where one paycheck goes: amounts per account, and what goes somewhere the app cannot name. */
function destinations(source: IncomeSource, deposits: ReadonlyArray<LinkedPayDeposit>): {
  known: Map<number, number>;
  untracked: number;
  unknown: number;
} {
  const amount = Number(source.amount ?? 0);
  if (source.kind === 'linked_account') {
    return source.account_id == null
      ? { known: new Map(), untracked: 0, unknown: amount }
      : { known: new Map([[source.account_id, amount]]), untracked: 0, unknown: 0 };
  }
  if ((source.splits ?? []).length > 0) {
    const shares = expectedShares(amount, source.splits ?? []);
    return { known: shares.tracked, untracked: shares.untracked, unknown: 0 };
  }
  // No split: divided the way the newest paycheck was.
  const newest = deposits.reduce<string | null>((latest, deposit) => (latest && latest >= deposit.pay_date ? latest : deposit.pay_date), null);
  const paycheck = deposits.filter((deposit) => deposit.pay_date === newest);
  const total = paycheck.reduce((sum, deposit) => sum + deposit.amount, 0);
  if (total <= 0) return { known: new Map(), untracked: 0, unknown: amount };
  const known = new Map<number, number>();
  for (const deposit of paycheck) {
    known.set(deposit.account_id, (known.get(deposit.account_id) ?? 0) + (amount * deposit.amount) / total);
  }
  return { known, untracked: 0, unknown: 0 };
}

/** The expected pay of the range that the imported data does not cover, one entry per payday and destination. */
export function estimateUncoveredIncome({
  sources,
  startDate,
  endDate,
  coverage,
  arrivals,
  deposits,
  filters,
}: EstimateIncomeInput): EstimatedIncome[] {
  const accountFilter = filters?.accountIds?.length ? new Set(filters.accountIds) : null;
  const userFilter = filters?.userIds?.length ? new Set(filters.userIds) : null;
  const coverageById = new Map(coverage.map((account) => [account.account_id, account]));
  const depositAccountIds = coverage.filter((account) => DEPOSIT_ACCOUNT_TYPES.has(account.account_type)).map((account) => account.account_id);

  const isCovered = (accountId: number, payday: string, share: number): boolean => {
    const account = coverageById.get(accountId);
    if (
      account?.first_date && account.data_through &&
      account.first_date <= payday && account.data_through >= addDaysISO(payday, PAYDAY_WINDOW_DAYS)
    ) return true;
    const arrived = arrivals.reduce((sum, row) => (
      row.account_id === accountId && Math.abs(daysBetween(payday, row.date)) <= PAYDAY_WINDOW_DAYS ? sum + row.amount : sum
    ), 0);
    return arrived > 0 && arrived >= share * ARRIVED_RATIO;
  };

  const estimates: EstimatedIncome[] = [];
  for (const source of sources) {
    if (source.is_active !== 1 || !(Number(source.amount) > 0)) continue;
    if (userFilter && (source.user_id == null || !userFilter.has(source.user_id))) continue;
    const linked = deposits.filter((deposit) => deposit.income_source_id === source.id);
    const pay = destinations(source, linked);
    const add = (date: string, account_id: number | null, amount: number) => {
      if (roundCents(amount) > 0) estimates.push({ source, date, account_id, amount: roundCents(amount) });
    };
    for (const payday of paydaysInRange(source, linked.map((deposit) => deposit.pay_date), startDate, endDate)) {
      for (const [accountId, share] of pay.known) {
        if (accountFilter && !accountFilter.has(accountId)) continue;
        if (!isCovered(accountId, payday, share)) add(payday, accountId, share);
      }
      // Pay that belongs to no account of the app is in no account's view.
      if (accountFilter) continue;
      add(payday, null, pay.untracked);
      // Not known where it lands: any bank account that covers the payday would have shown it.
      if (!depositAccountIds.some((accountId) => isCovered(accountId, payday, pay.unknown))) add(payday, null, pay.unknown);
    }
  }
  return estimates;
}

export function sumEstimates(estimates: ReadonlyArray<EstimatedIncome>): number {
  return roundCents(estimates.reduce((sum, entry) => sum + entry.amount, 0));
}
