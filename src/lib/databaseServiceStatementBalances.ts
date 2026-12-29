// Statement balances (schema v12): what a bank statement says an account
// held on a day. The user enters them on the Accounts page, an import
// captures the closing balance of its file, and the newest one anchors the
// account's current balance (accountBalances.ts). SQL in
// sqlQueriesStatementBalances.ts; the check of one statement against the
// one before it is the pure statementReconciliation.ts.
//
// Rows that go away are removed by the cleanup helpers (import undo, account
// delete): ON DELETE is never relied on, because reopened databases run with
// foreign keys off.

import type { DatabaseWorkerTransport } from './databaseService';
import { isDateOnly, todayLocalISO } from './dateOnly';
import { logger } from './logging';
import type { AccountMonthActivity, AccountReconciliationData } from './reconciliationOverview';
import { STATEMENT_BALANCE_QUERIES } from './sqlQueriesStatementBalances';
import {
  reconcileStatementBalances,
  statementPeriod,
  withRunningBalance,
  type ReconciliationAccountRow,
  type StatementBalanceRow,
} from './statementReconciliation';
import type {
  ImportedStatementBalance,
  StatementBalanceEntry,
  StatementBalanceInput,
  StatementPeriodTransaction,
} from '../types/database';

type StatementBalancesTransport = Pick<DatabaseWorkerTransport, 'query'>;

const log = logger.child({ component: 'StatementBalancesService' });

/** Error codes; the component shows `accounts:statements.errors.<code>`. */
export const STATEMENT_BALANCE_ERRORS = {
  accountRequired: 'STATEMENT_BALANCE_ACCOUNT_REQUIRED',
  dateInvalid: 'STATEMENT_BALANCE_DATE_INVALID',
  dateInFuture: 'STATEMENT_BALANCE_DATE_IN_FUTURE',
  amountInvalid: 'STATEMENT_BALANCE_AMOUNT_INVALID',
  dateTaken: 'STATEMENT_BALANCE_DATE_TAKEN',
  notFound: 'STATEMENT_BALANCE_NOT_FOUND',
} as const;

export type StatementBalanceErrorCode = (typeof STATEMENT_BALANCE_ERRORS)[keyof typeof STATEMENT_BALANCE_ERRORS];

const ERROR_CODES: ReadonlySet<string> = new Set(Object.values(STATEMENT_BALANCE_ERRORS));

export function isStatementBalanceError(value: unknown): value is StatementBalanceErrorCode {
  return typeof value === 'string' && ERROR_CODES.has(value);
}

/** A period longer than this shows its first rows only; the dialog says so. */
export const STATEMENT_PERIOD_ROW_LIMIT = 2000;

const NOTE_MAX_LENGTH = 200;

function cents(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** The values a write needs, or the reason it is refused. `today` is the device's date. */
function normalize(
  input: Pick<StatementBalanceInput, 'as_of_date' | 'balance' | 'note'>,
  today: string
): { date: string; balance: number; note: string | null } {
  const date = String(input.as_of_date ?? '');
  if (!isDateOnly(date)) throw new Error(STATEMENT_BALANCE_ERRORS.dateInvalid);
  // A statement says what the account held; tomorrow's balance is not known yet.
  if (date > today) throw new Error(STATEMENT_BALANCE_ERRORS.dateInFuture);
  const balance = typeof input.balance === 'number' ? input.balance : NaN;
  if (!Number.isFinite(balance)) throw new Error(STATEMENT_BALANCE_ERRORS.amountInvalid);
  const note = input.note?.trim().slice(0, NOTE_MAX_LENGTH) || null;
  return { date, balance: cents(balance), note };
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Error && /UNIQUE|constraint/i.test(error.message);
}

/**
 * UPSERT_FROM_IMPORT parameter sets for the closing balances an import
 * captured: one per account, entries that are not a real balance on a real
 * day left out. The imports service runs them inside its own transaction
 * (`batchId` null: the file brought no new rows and wrote no batch).
 */
export function importedStatementBalanceParams(
  balances: readonly ImportedStatementBalance[],
  batchId: number | null,
  today: string = todayLocalISO()
): unknown[][] {
  const seen = new Set<number>();
  const params: unknown[][] = [];
  for (const entry of balances) {
    if (!Number.isInteger(entry.accountId) || seen.has(entry.accountId)) continue;
    if (!isDateOnly(String(entry.asOfDate)) || entry.asOfDate > today) continue;
    if (typeof entry.balance !== 'number' || !Number.isFinite(entry.balance)) continue;
    seen.add(entry.accountId);
    params.push([entry.accountId, entry.asOfDate, cents(entry.balance), batchId]);
  }
  return params;
}

interface DailyTotalRow {
  account_id: number;
  date: string;
  total: number;
  count: number;
}

/** Sum and number of an account's transactions dated before `date` (or on it too). */
function totalsUpTo(days: readonly DailyTotalRow[], date: string, inclusive: boolean): { total: number; count: number } {
  let total = 0;
  let count = 0;
  for (const day of days) {
    if (inclusive ? day.date > date : day.date >= date) break;
    total += Number(day.total);
    count += Number(day.count);
  }
  return { total, count };
}

function monthActivity(days: readonly DailyTotalRow[]): AccountMonthActivity[] {
  const months = new Map<string, AccountMonthActivity>();
  for (const day of days) {
    const key = day.date.slice(0, 7);
    const month = months.get(key);
    if (month) {
      month.count += Number(day.count);
      month.last_date = day.date;
    } else {
      months.set(key, { month: key, count: Number(day.count), first_date: day.date, last_date: day.date });
    }
  }
  return [...months.values()];
}

function groupByAccount<T extends { account_id: number }>(rows: readonly T[]): Map<number, T[]> {
  const groups = new Map<number, T[]>();
  for (const row of rows) {
    const list = groups.get(Number(row.account_id));
    if (list) list.push(row);
    else groups.set(Number(row.account_id), [row]);
  }
  return groups;
}

export class StatementBalancesService {
  constructor(private readonly worker: StatementBalancesTransport) {}

  /**
   * One account's statement balances, newest first, each with how it compares
   * with the balance before it and the transactions between them. Empty for
   * an account that does not exist.
   */
  async listForAccount(accountId: number): Promise<StatementBalanceEntry[]> {
    if (!Number.isInteger(accountId)) return [];
    const basis = (await this.worker.query(STATEMENT_BALANCE_QUERIES.ACCOUNT_BASIS, [accountId]))[0] as
      | ReconciliationAccountRow
      | undefined;
    if (!basis) return [];
    const rows = (await this.worker.query(STATEMENT_BALANCE_QUERIES.LIST_FOR_ACCOUNT, [accountId])) as StatementBalanceRow[];
    return reconcileStatementBalances(basis, rows);
  }

  /**
   * Every checking, savings and credit account with its checked statements
   * and its transactions per month, for the reconciliation overview
   * (reconciliationOverview.ts). The checks are those of `listForAccount`.
   */
  async getReconciliationData(): Promise<AccountReconciliationData[]> {
    const [accounts, statementRows, dayRows] = await Promise.all([
      this.worker.query(STATEMENT_BALANCE_QUERIES.ACCOUNTS_BASIS),
      this.worker.query(STATEMENT_BALANCE_QUERIES.LIST_ALL),
      this.worker.query(STATEMENT_BALANCE_QUERIES.DAILY_TOTALS),
    ]);
    const statements = groupByAccount(statementRows as Omit<StatementBalanceRow, 'total_through' | 'count_through'>[]);
    const daily = groupByAccount(dayRows as DailyTotalRow[]);
    return (accounts as any[]).map((account) => {
      const accountId = Number(account.account_id);
      const days = daily.get(accountId) ?? [];
      const openingDate: string | null = account.opening_balance_date || null;
      const beforeOpening = openingDate ? totalsUpTo(days, openingDate, false) : { total: 0, count: 0 };
      const basis: ReconciliationAccountRow = {
        account_type: account.account_type,
        opening_balance: account.opening_balance,
        opening_balance_date: openingDate,
        total_before_opening: beforeOpening.total,
        count_before_opening: beforeOpening.count,
      };
      const rows = (statements.get(accountId) ?? []).map((row) => {
        const through = totalsUpTo(days, row.as_of_date, true);
        return { ...row, total_through: through.total, count_through: through.count };
      });
      return {
        account_id: accountId,
        opening_balance_date: openingDate,
        hasOpening: openingDate != null || Number(account.opening_balance ?? 0) !== 0,
        is_active: Number(account.is_active ?? 1) === 1,
        entries: reconcileStatementBalances(basis, rows),
        activity: monthActivity(days),
      };
    });
  }

  /** Adds a balance the user entered. One per account and day. */
  async add(input: StatementBalanceInput, today: string = todayLocalISO()): Promise<number> {
    if (!Number.isInteger(input.account_id)) throw new Error(STATEMENT_BALANCE_ERRORS.accountRequired);
    const { date, balance, note } = normalize(input, today);
    try {
      const rows = await this.worker.query(STATEMENT_BALANCE_QUERIES.CREATE, [input.account_id, date, balance, note]);
      const id = Number(rows[0].id);
      log.withOperation('addStatementBalance').info('Added statement balance', { id, accountId: input.account_id, date });
      return id;
    } catch (error) {
      if (isUniqueViolation(error)) throw new Error(STATEMENT_BALANCE_ERRORS.dateTaken);
      log.error('Failed to add statement balance', { operation: 'addStatementBalance', error });
      throw error;
    }
  }

  /** Changes a balance; it becomes the user's own, whatever wrote it first. */
  async update(
    id: number,
    input: Pick<StatementBalanceInput, 'as_of_date' | 'balance' | 'note'>,
    today: string = todayLocalISO()
  ): Promise<void> {
    const { date, balance, note } = normalize(input, today);
    if ((await this.worker.query(STATEMENT_BALANCE_QUERIES.GET_BY_ID, [id])).length === 0) {
      throw new Error(STATEMENT_BALANCE_ERRORS.notFound);
    }
    try {
      await this.worker.query(STATEMENT_BALANCE_QUERIES.UPDATE, [date, balance, note, id]);
    } catch (error) {
      if (isUniqueViolation(error)) throw new Error(STATEMENT_BALANCE_ERRORS.dateTaken);
      log.error('Failed to update statement balance', { operation: 'updateStatementBalance', error });
      throw error;
    }
  }

  async remove(id: number): Promise<void> {
    await this.worker.query(STATEMENT_BALANCE_QUERIES.DELETE, [id]);
  }

  /**
   * The transactions one check counted, oldest first, each with the balance
   * after it. `truncated` when the period has more than
   * `STATEMENT_PERIOD_ROW_LIMIT` rows. Empty for a balance that was not
   * compared with anything.
   */
  async getPeriodTransactions(
    entry: Pick<StatementBalanceEntry, 'account_id' | 'as_of_date' | 'check'>
  ): Promise<{ rows: StatementPeriodTransaction[]; truncated: boolean }> {
    const period = statementPeriod(entry);
    if (!period || !entry.check.from) return { rows: [], truncated: false };
    const rows = await this.worker.query(STATEMENT_BALANCE_QUERIES.PERIOD_TRANSACTIONS, [
      entry.account_id,
      period.after,
      period.after,
      period.from,
      period.from,
      period.through,
      STATEMENT_PERIOD_ROW_LIMIT + 1,
    ]);
    const truncated = rows.length > STATEMENT_PERIOD_ROW_LIMIT;
    return {
      rows: withRunningBalance(entry.check.from.balance, rows.slice(0, STATEMENT_PERIOD_ROW_LIMIT) as any[]),
      truncated,
    };
  }

  /** Before an import batch is deleted (undo): the balances it captured go with it. */
  async cleanupForImportBatch(batchId: number): Promise<void> {
    await this.worker.query(STATEMENT_BALANCE_QUERIES.DELETE_FOR_BATCH, [batchId]);
  }

  /** Before an account is deleted. */
  async cleanupForAccount(accountId: number): Promise<void> {
    await this.worker.query(STATEMENT_BALANCE_QUERIES.DELETE_FOR_ACCOUNT, [accountId]);
  }
}
