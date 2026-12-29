/**
 * Every checking, savings and credit account against its statements, month by
 * month (pure: no database). The check of one statement is
 * statementReconciliation.ts; this lays the checks out over a year and says
 * which months still need a statement.
 *
 * A statement belongs to the month of its date. A month without one is
 * `covered` when the next statement reconciles across it (a savings account
 * with a statement every quarter), and `missing` when nothing vouches for it.
 */
import type { StatementBalanceEntry } from '../types/database';
import { addDaysISO } from './dateOnly';

/**
 * - `reconciled` / `difference` / `baseline`: the month's statement and its check
 * - `covered`: no statement, but the next one reconciles across the month
 * - `missing`: the account has history here and no statement vouches for it
 * - `open`: the month is not over and has no statement yet
 * - `none`: before the account's history starts, or after a closed account's ends
 * - `future`: the month has not started
 */
export type ReconciliationCellStatus =
  | 'reconciled'
  | 'difference'
  | 'baseline'
  | 'covered'
  | 'missing'
  | 'open'
  | 'none'
  | 'future';

export interface ReconciliationCell {
  /** `yyyy-MM`. */
  month: string;
  status: ReconciliationCellStatus;
  /** The month's statement; for `covered`, the later one that covers it. */
  entry: StatementBalanceEntry | null;
  transactionCount: number;
}

/** Transactions of one account in one month. */
export interface AccountMonthActivity {
  month: string;
  count: number;
  first_date: string;
  last_date: string;
}

/** One transacted account as the database gives it. */
export interface AccountReconciliationData {
  account_id: number;
  /** The opening balance's date; `hasOpening` also covers an undated one. */
  opening_balance_date: string | null;
  hasOpening: boolean;
  is_active: boolean;
  /** Statements with their checks, in any order. */
  entries: StatementBalanceEntry[];
  activity: AccountMonthActivity[];
}

export interface ReconciliationRow {
  accountId: number;
  cells: ReconciliationCell[];
  /**
   * Set when nothing says what the account held before its first transaction:
   * the day (a month end) whose balance would make every later check start
   * from the right amount.
   */
  startingBalanceDate: string | null;
}

export interface ReconciliationOverview {
  year: number;
  rows: ReconciliationRow[];
  counts: { reconciled: number; difference: number; missing: number };
}

export function monthEndISO(month: string): string {
  const [year, monthNumber] = month.split('-').map(Number);
  const day = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return `${month}-${String(day).padStart(2, '0')}`;
}

const byDate = (a: StatementBalanceEntry, b: StatementBalanceEntry) => a.as_of_date.localeCompare(b.as_of_date);
/** Balances the loan ledger computed are not statements. */
const statementsOf = (entries: readonly StatementBalanceEntry[]) => entries.filter((entry) => entry.source !== 'loan').sort(byDate);

function earliest(dates: ReadonlyArray<string | null | undefined>): string | null {
  return dates.reduce<string | null>((min, date) => (date && (!min || date < min) ? date : min), null);
}
function latest(dates: ReadonlyArray<string | null | undefined>): string | null {
  return dates.reduce<string | null>((max, date) => (date && (!max || date > max) ? date : max), null);
}

function buildRow(account: AccountReconciliationData, months: readonly string[], today: string): ReconciliationRow {
  const statements = statementsOf(account.entries);
  const activity = new Map(account.activity.map((entry) => [entry.month, entry]));
  const firstTransaction = earliest(account.activity.map((entry) => entry.first_date));
  const historyStart = earliest([firstTransaction, statements[0]?.as_of_date, account.opening_balance_date]);
  const historyEnd = latest([...account.activity.map((entry) => entry.last_date), statements.at(-1)?.as_of_date]);

  const cells = months.map((month): ReconciliationCell => {
    const start = `${month}-01`;
    const end = monthEndISO(month);
    const transactionCount = activity.get(month)?.count ?? 0;
    const cell = (status: ReconciliationCellStatus, entry: StatementBalanceEntry | null = null) => ({ month, status, entry, transactionCount });
    if (start > today) return cell('future');

    const own = statements.filter((entry) => entry.as_of_date.startsWith(month)).reverse();
    if (own.length > 0) {
      // The newest one speaks for the month, unless an earlier one is off.
      const entry = own.find((candidate) => candidate.check.status === 'difference') ?? own[0];
      const status = entry.check.status;
      return cell(status === 'reconciled' || status === 'difference' ? status : 'baseline', entry);
    }
    if (!historyStart || historyStart > end) return cell('none');
    const next = statements.find((entry) => entry.as_of_date > end);
    const from = next?.check.from;
    if (next && from && next.check.status === 'reconciled' && (!from.date || from.date <= end)) return cell('covered', next);
    if (end >= today) return cell('open');
    if (!account.is_active && historyEnd && historyEnd < start) return cell('none');
    return cell('missing');
  });

  const startKnown = account.hasOpening || (statements.length > 0 && firstTransaction != null && statements[0].as_of_date < firstTransaction);
  return {
    accountId: account.account_id,
    cells,
    startingBalanceDate: firstTransaction && !startKnown ? addDaysISO(`${firstTransaction.slice(0, 7)}-01`, -1) : null,
  };
}

/** One row per account (in the order given) over the twelve months of `year`. */
export function buildReconciliationOverview(
  accounts: readonly AccountReconciliationData[],
  year: number,
  today: string
): ReconciliationOverview {
  const months = Array.from({ length: 12 }, (_, index) => `${year}-${String(index + 1).padStart(2, '0')}`);
  const rows = accounts.map((account) => buildRow(account, months, today));
  const cells = rows.flatMap((row) => row.cells);
  const count = (...statuses: ReconciliationCellStatus[]) => cells.filter((cell) => statuses.includes(cell.status)).length;
  return {
    year,
    rows,
    counts: { reconciled: count('reconciled', 'covered'), difference: count('difference'), missing: count('missing') },
  };
}

/** The years with anything to show, newest first; this year is always one. */
export function reconciliationYears(accounts: readonly AccountReconciliationData[], today: string): number[] {
  const thisYear = Number(today.slice(0, 4));
  const first = earliest(
    accounts.flatMap((account) => [
      account.opening_balance_date,
      ...account.activity.map((entry) => entry.first_date),
      ...account.entries.map((entry) => entry.as_of_date),
    ])
  );
  const firstYear = Math.min(thisYear, first ? Number(first.slice(0, 4)) : thisYear);
  return Array.from({ length: thisYear - firstYear + 1 }, (_, index) => thisYear - index);
}

/**
 * The statement date to propose for a month: the closing day of the account's
 * nearest statement (a month end stays a month end), else the month's last
 * day; never later than today.
 */
export function suggestStatementDate(entries: readonly StatementBalanceEntry[], month: string, today: string): string {
  const end = monthEndISO(month);
  const statements = statementsOf(entries);
  const nearest = statements.filter((entry) => entry.as_of_date < `${month}-01`).at(-1) ?? statements[0];
  let date = end;
  if (nearest && nearest.as_of_date !== monthEndISO(nearest.as_of_date.slice(0, 7))) {
    const sameDay = `${month}-${nearest.as_of_date.slice(8, 10)}`;
    date = sameDay < end ? sameDay : end;
  }
  return date > today ? today : date;
}
