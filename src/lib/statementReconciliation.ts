/**
 * Reconciliation of an account against its statement balances (pure: no
 * database).
 *
 * A statement balance is what the bank says the account held at the end of a
 * day. Two of them fence in a period: the earlier balance plus every
 * transaction after its day, up to and including the later day, must add up
 * to the later balance. When it does not, a transaction of that period is
 * missing, in twice or has a wrong amount, and the difference says by how
 * much. The first statement of an account is checked against the opening
 * balance when there is one (the start of its day, or before every
 * transaction when it has no date); without one it is only a starting point.
 *
 * Only transacted accounts are checked: an investment, retirement or loan
 * account is worth what its statement says, whatever rows the app holds.
 * Balances the loan ledger computed for a linked account are not statements
 * and take no part.
 *
 * One limit: a statement balance counts what had posted by the end of its
 * day. A file that dates rows by purchase day can show a charge before the
 * closing date that the bank only posted after it, which reads as a
 * difference in one period and the opposite one in the next.
 */
import type {
  Account,
  StatementBalanceCheck,
  StatementBalanceEntry,
  StatementBalanceSource,
  StatementPeriodTransaction,
} from '@/types/database';
import { OWED_ACCOUNT_TYPES, VALUED_ACCOUNT_TYPES } from './accountBalances';

/** One row of `STATEMENT_BALANCE_QUERIES.LIST_FOR_ACCOUNT`. */
export interface StatementBalanceRow {
  id: number;
  account_id: number;
  as_of_date: string;
  balance: number;
  note: string | null;
  created_at: string;
  source: StatementBalanceSource;
  import_batch_id: number | null;
  import_file_name: string | null;
  /** Sum and number of the account's transactions dated on or before `as_of_date`. */
  total_through: number | null;
  count_through: number | null;
}

/** The row of `STATEMENT_BALANCE_QUERIES.ACCOUNT_BASIS`. */
export interface ReconciliationAccountRow {
  account_type: Account['type'];
  opening_balance: number | null;
  opening_balance_date: string | null;
  /** Sum and number of the transactions dated before `opening_balance_date` (0 when it has none). */
  total_before_opening: number | null;
  count_before_opening: number | null;
}

const NOT_CHECKED: StatementBalanceCheck = {
  status: 'notChecked',
  expected: null,
  difference: null,
  from: null,
  transactionCount: 0,
};

const BASELINE: StatementBalanceCheck = { ...NOT_CHECKED, status: 'baseline' };

function cents(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function toEntry(row: StatementBalanceRow, check: StatementBalanceCheck): StatementBalanceEntry {
  return {
    id: Number(row.id),
    account_id: Number(row.account_id),
    as_of_date: String(row.as_of_date),
    balance: Number(row.balance),
    note: row.note ?? null,
    created_at: String(row.created_at ?? ''),
    source: row.source === 'import' || row.source === 'loan' ? row.source : 'manual',
    import_batch_id: row.import_batch_id == null ? null : Number(row.import_batch_id),
    import_file_name: row.import_file_name ?? null,
    check,
  };
}

/**
 * Every statement balance of one account with its check, newest first.
 * `rows` may come in any order.
 */
export function reconcileStatementBalances(
  account: ReconciliationAccountRow,
  rows: readonly StatementBalanceRow[]
): StatementBalanceEntry[] {
  const newestFirst = [...rows].sort(
    (a, b) => String(b.as_of_date).localeCompare(String(a.as_of_date)) || Number(b.id) - Number(a.id)
  );
  if (VALUED_ACCOUNT_TYPES.has(account.account_type)) {
    return newestFirst.map((row) => toEntry(row, NOT_CHECKED));
  }

  const opening = Number(account.opening_balance ?? 0);
  const openingDate = account.opening_balance_date || null;
  const hasOpening = openingDate != null || opening !== 0;
  const totalBeforeOpening = openingDate == null ? 0 : Number(account.total_before_opening ?? 0);
  const countBeforeOpening = openingDate == null ? 0 : Number(account.count_before_opening ?? 0);

  const checks = new Map<number, StatementBalanceCheck>();
  let previous: StatementBalanceRow | null = null;
  for (const row of [...newestFirst].reverse()) {
    if (row.source === 'loan') continue;
    const total = Number(row.total_through ?? 0);
    const count = Number(row.count_through ?? 0);
    // The opening balance stands at the start of its day, a statement at the
    // end of its day: an opening balance dated after the earlier statement
    // (and not after this one) is the nearer starting point.
    const openingApplies = hasOpening && (openingDate == null || openingDate <= row.as_of_date);
    const openingIsNearer = openingApplies && (previous == null || (openingDate != null && openingDate > previous.as_of_date));

    if (openingIsNearer) {
      const expected = cents(opening + total - totalBeforeOpening);
      const difference = cents(Number(row.balance) - expected);
      checks.set(row.id, {
        status: difference === 0 ? 'reconciled' : 'difference',
        expected,
        difference,
        from: { kind: 'opening', date: openingDate, balance: cents(opening) },
        transactionCount: count - countBeforeOpening,
      });
    } else if (previous) {
      const expected = cents(Number(previous.balance) + total - Number(previous.total_through ?? 0));
      const difference = cents(Number(row.balance) - expected);
      checks.set(row.id, {
        status: difference === 0 ? 'reconciled' : 'difference',
        expected,
        difference,
        from: { kind: 'statement', date: previous.as_of_date, balance: cents(Number(previous.balance)) },
        transactionCount: count - Number(previous.count_through ?? 0),
      });
    } else {
      checks.set(row.id, BASELINE);
    }
    previous = row;
  }

  return newestFirst.map((row) => toEntry(row, checks.get(row.id) ?? NOT_CHECKED));
}

/** The dates of the transactions a check counted; null when the entry was not compared with anything. */
export interface StatementPeriod {
  /** Rows dated after this day count (the earlier statement's date); null = no such bound. */
  after: string | null;
  /** Rows dated on or after this day count (the opening balance date); null = no such bound. */
  from: string | null;
  /** Rows dated on or before this day count: the statement's own date. */
  through: string;
}

export function statementPeriod(entry: Pick<StatementBalanceEntry, 'as_of_date' | 'check'>): StatementPeriod | null {
  const start = entry.check.from;
  if (!start) return null;
  return start.kind === 'statement'
    ? { after: start.date, from: null, through: entry.as_of_date }
    : { after: null, from: start.date, through: entry.as_of_date };
}

/** The period's rows, oldest first, each with the balance after it, counted up from `startingBalance`. */
export function withRunningBalance(
  startingBalance: number,
  rows: ReadonlyArray<{ id: number; date: string; description: string | null; amount: number }>
): StatementPeriodTransaction[] {
  let running = startingBalance;
  return rows.map((row) => {
    running = cents(running + Number(row.amount));
    return {
      id: Number(row.id),
      date: String(row.date),
      description: String(row.description ?? ''),
      amount: Number(row.amount),
      runningBalance: running,
    };
  });
}

/** What the account's statements say overall: the state of the newest one that was checked. */
export interface ReconciliationSummary {
  status: 'reconciled' | 'difference' | 'none';
  /** The newest checked statement; null when none was checked. */
  entry: StatementBalanceEntry | null;
  /** How many checked statements do not add up, the newest included. */
  differences: number;
}

export function summarizeReconciliation(entries: readonly StatementBalanceEntry[]): ReconciliationSummary {
  const checked = entries.filter((entry) => entry.check.status === 'reconciled' || entry.check.status === 'difference');
  const newest = checked.reduce<StatementBalanceEntry | null>(
    (latest, entry) => (latest && latest.as_of_date >= entry.as_of_date ? latest : entry),
    null
  );
  return {
    status: newest ? (newest.check.status === 'reconciled' ? 'reconciled' : 'difference') : 'none',
    entry: newest,
    differences: checked.filter((entry) => entry.check.status === 'difference').length,
  };
}

/**
 * A balance the way a statement prints it: on a card or loan the amount owed
 * is printed as a positive number, while the app stores it negative. The
 * conversion is its own inverse, so it also turns what the user typed into
 * the stored sign.
 */
export function printedStatementBalance(accountType: Account['type'] | null | undefined, balance: number): number {
  if (!accountType || !OWED_ACCOUNT_TYPES.has(accountType)) return balance;
  return balance === 0 ? 0 : -balance;
}
