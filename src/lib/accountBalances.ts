/**
 * An account's current balance from what the app holds (pure: no database).
 *
 * - Checking, savings and credit accounts are transacted: the balance is the
 *   starting balance (`opening_balance`, at the start of `opening_balance_date`)
 *   plus every transaction since. A statement balance newer than the starting
 *   date takes over as the anchor, plus the transactions after it.
 * - Loan, investment and retirement accounts are valued: the newest statement
 *   balance is the balance (loans keep theirs current after every change);
 *   without one they fall back to the transacted rule.
 *
 * Amounts keep the transaction sign: negative on a card or loan is owed.
 */
import type { Account, AccountBalance } from '@/types/database';

/** One row of `ACCOUNT_QUERIES.GET_BALANCES`. */
export interface AccountBalanceRow {
  account_id: number;
  account_type: Account['type'];
  opening_balance: number | null;
  opening_balance_date: string | null;
  snapshot_date: string | null;
  snapshot_balance: number | null;
  total_since_opening: number | null;
  count_since_opening: number | null;
  total_after_snapshot: number | null;
  count_after_snapshot: number | null;
  latest_transaction_date: string | null;
}

export const VALUED_ACCOUNT_TYPES: ReadonlySet<Account['type']> = new Set(['loan', 'investment', 'retirement']);

/** Debt accounts, where a negative balance reads as an amount owed. */
export const OWED_ACCOUNT_TYPES: ReadonlySet<Account['type']> = new Set(['credit', 'loan']);

function cents(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function laterDate(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return a >= b ? a : b;
}

export function resolveAccountBalance(row: AccountBalanceRow): AccountBalance {
  const accountId = Number(row.account_id);
  const opening = Number(row.opening_balance ?? 0);
  const openingDate = row.opening_balance_date || null;
  const snapshotDate = row.snapshot_balance == null ? null : row.snapshot_date || null;
  const latest = row.latest_transaction_date || null;

  const statementFirst = VALUED_ACCOUNT_TYPES.has(row.account_type);
  const statementIsNewer = snapshotDate != null && (openingDate == null || snapshotDate >= openingDate);

  if (snapshotDate != null && (statementFirst || statementIsNewer)) {
    const base = Number(row.snapshot_balance);
    // A valued account's balance is its statement; later rows on it (a
    // contribution, a payment leg) are already in the next statement.
    const later = statementFirst ? 0 : Number(row.count_after_snapshot ?? 0);
    const laterTotal = statementFirst ? 0 : Number(row.total_after_snapshot ?? 0);
    return {
      accountId,
      balance: cents(base + laterTotal),
      asOf: later > 0 ? laterDate(snapshotDate, latest) : snapshotDate,
      source: later > 0 ? 'statementAndTransactions' : 'statement',
      transactionCount: later,
      anchorDate: snapshotDate,
      startingBalanceMissing: false,
    };
  }

  const count = Number(row.count_since_opening ?? 0);
  const startingBalanceMissing = openingDate == null && opening === 0;
  if (count === 0 && startingBalanceMissing) {
    return {
      accountId,
      balance: null,
      asOf: null,
      source: 'none',
      transactionCount: 0,
      anchorDate: null,
      startingBalanceMissing: true,
    };
  }

  return {
    accountId,
    balance: cents(opening + Number(row.total_since_opening ?? 0)),
    asOf: count > 0 ? laterDate(openingDate, latest) : openingDate,
    source: 'transactions',
    transactionCount: count,
    anchorDate: openingDate,
    startingBalanceMissing,
  };
}
