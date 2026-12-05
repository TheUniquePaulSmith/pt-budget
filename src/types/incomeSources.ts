// Non-row shapes of the income-source matching (schema v10): candidate
// deposits, paychecks (one or more deposits of one payday) and what payroll
// detection proposes. Rows live in src/types/database.ts.

import type {
  IncomeDepositKind,
  IncomeFrequency,
  IncomeSourceSplitInput,
  MerchantRuleMatchType,
} from './database';

/** An income transaction as the matcher sees it. */
export interface IncomeDepositRow {
  id: number;
  date: string;
  /** In the account's currency. */
  amount: number;
  /** In the default currency, for totals across accounts (null while the rate is unknown; absent = same currency). */
  default_amount?: number | null;
  description: string;
  account_id: number;
  account_name?: string | null;
  account_currency?: string | null;
}

/** A deposit linked to a source. */
export interface IncomePaycheckDeposit extends IncomeDepositRow {
  kind: IncomeDepositKind;
  kind_source: 'auto' | 'manual';
  match_source: 'rule' | 'manual';
  /** How much of the deposit a trip reimbursement says it carried. */
  reimbursement_amount: number;
}

/**
 * How a paycheck compares with the expected net pay:
 *   as_expected  within the tolerance (after any reimbursement it carried)
 *   above / below  a regular paycheck outside the tolerance
 *   extra        a bonus / reimbursement / other deposit (not compared)
 *   missing      a scheduled payday that passed with no regular paycheck
 */
export type IncomePaycheckStatus = 'as_expected' | 'above' | 'below' | 'extra' | 'missing';

/**
 * How far each account's data is known to reach, by account id: its newest
 * transaction, or a later date a statement or the user gave at import. Null
 * when the account has no data at all.
 */
export type AccountDataThrough = ReadonlyMap<number, string | null>;

/** A split account's share of a paycheck that its data does not reach yet. */
export interface IncomePaycheckPendingShare {
  account_id: number;
  /** What the split sends to the account from one expected paycheck. */
  amount: number;
  /** How far the account's data reaches (null: it has none). */
  data_through: string | null;
}

export interface IncomePaycheck {
  /** The group's key: the date of its first deposit (the scheduled payday for a missing one). */
  pay_date: string;
  kind: IncomeDepositKind;
  deposits: IncomePaycheckDeposit[];
  received: number;
  /** The expected net pay (regular and missing paychecks only). */
  expected: number | null;
  /**
   * The part of `expected` the deposits are compared with: without the share
   * of accounts not in this app and without the pending shares.
   */
  expectedCovered: number | null;
  /** The part of `expected` the split sends to accounts not in this app (never seen). */
  untracked: number;
  /** Shares of split accounts whose data does not reach this payday yet. */
  pending: IncomePaycheckPendingShare[];
  /** received − reimbursement − expectedCovered (regular paychecks only). */
  difference: number | null;
  reimbursement: number;
  status: IncomePaycheckStatus;
}

export interface IncomeSourcePaycheckSummary {
  sourceId: number;
  last: IncomePaycheck | null;
  regularCount: number;
  extraCount: number;
  extraTotal: number;
  missingCount: number;
  /** Set when the recent regular paychecks all differ from the expected amount the same way. */
  suggestedAmount: number | null;
}

/** One deposit account of a detected payroll, as a split line to review. */
export interface DetectedPayrollSplit extends IncomeSourceSplitInput {
  /** Average amount the account received per paycheck. */
  averageAmount: number;
}

export interface DetectedPayroll {
  pattern: string;
  match_type: MerchantRuleMatchType;
  /** Raw descriptions seen (up to three). */
  descriptions: string[];
  occurrences: number;
  firstDate: string;
  lastDate: string;
  frequency: IncomeFrequency | null;
  /** Median total of one paycheck across its accounts. */
  typicalNet: number;
  splits: DetectedPayrollSplit[];
  employerMatched: boolean;
  /** Newest deposits, for the user to recognise. */
  examples: IncomeDepositRow[];
  score: number;
}

export interface DetectPayrollOptions {
  employerName?: string | null;
  expectedNet?: number | null;
  frequency?: IncomeFrequency | null;
}

export interface IncomeMatchingSummary {
  linked: number;
  bySource: Record<number, number>;
  /** Links written or removed by the run (0 = nothing changed). */
  changed: number;
}
