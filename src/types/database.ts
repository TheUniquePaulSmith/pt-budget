// Database type definitions for the budget tracker app

/**
 * What a money movement means. `amount` stays signed (negative = out):
 * expense (out), income (in, earnings), refund (in, nets against spending),
 * transfer (either direction, between the household's own accounts; counts
 * toward neither income nor spending).
 */
export type TransactionType = 'income' | 'expense' | 'refund' | 'transfer';

/**
 * How a transaction's type was decided (schema v4). `manual` goes with
 * type_locked = 1 and is never changed by automatic classification; the other
 * automatic sources carry a type_confidence and can be confirmed or corrected.
 */
export type TransactionTypeSource = 'sign' | 'rule' | 'pair' | 'inferred' | 'manual';

export type AccountType = 'checking' | 'savings' | 'credit' | 'loan' | 'investment' | 'retirement';
export type AccountOwnership = 'individual' | 'joint';

export interface Transaction {
  id: number;
  date: string;
  amount: number;
  description: string;
  comment?: string | null;
  account_id: number;
  card_id: number | null;
  category_id: number | null;
  company_id: number | null;
  project_id: number | null;
  trip_id: number | null;
  type: TransactionType;
  transaction_hash?: string; // For duplicate detection
  hash_variation_seed?: number; // Variation seed for handling legitimate duplicates
  external_id?: string | null; // Bank reference number, a second dedup key
  transfer_group_id?: string | null; // Shared by both legs of a paired transfer
  type_locked?: number; // SQLite boolean: user set the type; automatic re-typing must not touch it
  type_source?: TransactionTypeSource; // How `type` was decided (schema v4)
  type_confidence?: number | null; // 0..1 for automatic sources, null for sign/manual
  is_excluded?: number; // SQLite boolean: leave out of every report and total
  is_flagged?: number; // SQLite boolean: marked for review
  import_batch_id?: number | null;
  created_at: string;
  updated_at: string;
  // Joined fields from SQL queries
  category_name?: string;
  category_color?: string;
  category_type?: string;
  company_name?: string;
  account_name?: string;
  account_type?: string;
  account_currency?: string; // The account's ISO 4217 currency (amounts are stored in it)
  card_last_four?: string;
  card_nickname?: string | null;
  effective_user_id?: number | null;
  effective_user_name?: string;
  account_owner_name?: string;
  series_id?: number | null;
  series_name?: string;
  service_name?: string;
  project_name?: string;
  trip_name?: string;
  /** The other leg of a paired transfer, when both accounts are tracked. */
  transfer_counterpart_id?: number | null;
  transfer_counterpart_account_name?: string;
  /** Document items (from receipts and expense reports) that cover this transaction; schema v11. */
  detail_count?: number;
}

/** Fields a user may change on an existing transaction. Omitted fields keep their value. */
export interface TransactionUpdateInput {
  date?: string;
  amount?: number;
  description?: string;
  comment?: string | null;
  account_id?: number;
  card_id?: number | null;
  category_id?: number | null;
  company_id?: number | null;
  project_id?: number | null;
  trip_id?: number | null;
  type?: TransactionType;
}

export interface ImportBatchInput {
  source: ImportBatch['source'];
  file_name?: string | null;
  account_ids?: number[];
  total_rows: number;
}

export interface ImportBatchTotals {
  inserted_count: number;
  duplicate_count: number;
  skipped_count: number;
  rejected_count: number;
}

export interface Category {
  id: number;
  name: string;
  type: 'income' | 'expense';
  color: string;
  created_at: string;
  updated_at: string;
}

export interface Company {
  id: number;
  name: string;
  created_at: string;
  updated_at: string;
}

export interface User {
  id: number;
  display_name: string;
  is_primary: number;
  created_at: string;
  updated_at: string;
}

export interface Account {
  id: number;
  name: string; // User-friendly name for the account
  type: AccountType;
  ownership?: AccountOwnership; // Always present on rows read from the database; optional for inputs
  owner_user_id: number;
  institution?: string | null;
  opening_balance?: number;
  opening_balance_date?: string | null;
  credit_limit?: number | null;
  is_active?: number; // SQLite boolean
  include_in_net_worth?: number; // SQLite boolean
  import_sign_inverted?: number; // SQLite boolean: this bank exports charges as positive numbers
  currency?: string; // ISO 4217; always present on rows read from the database (schema v6), optional for inputs
  created_at: string;
  updated_at: string;
  // Joined fields from SQL queries
  owner_display_name?: string; // Owner's display name
  /**
   * The account's cards as `getAccounts()` returns them: a display summary
   * (last four, nickname, cardholder) without `full_number`. Editing a card
   * reads it through `getAccountCards(accountId)`.
   */
  cards?: AccountCard[];
}

export interface AccountCard {
  id: number;
  account_id: number;
  last_four: string; // Last 4 digits of card number
  full_number?: string | null; // Optional full number, used only to disambiguate cards sharing a last_four; never displayed
  nickname?: string | null; // Optional nickname for the card (e.g., "My Card", "Spouse Card")
  user_id?: number | null; // Optional: which user has this specific card
  created_at: string;
  // Joined fields from SQL queries
  user_display_name?: string;
  account_name?: string;
}

// AccountUser removed; ownership is represented by Account.owner_user_id

/** The account fields a user edits in the account form. */
export type AccountEditableFields = Partial<
  Pick<
    Account,
    'name' | 'type' | 'ownership' | 'institution' | 'opening_balance' | 'opening_balance_date' | 'credit_limit' | 'is_active' | 'currency'
  >
>;

/**
 * A manual exchange rate (schema v6): `rate` = units of the default currency
 * per 1 unit of `currency`; null = unknown, and rows in that currency drop out
 * of every cross-account total until a rate is entered. The default currency
 * itself never has a row.
 */
export interface ExchangeRate {
  currency: string;
  rate: number | null;
  updated_at: string;
}

/** The household's currency preferences, cached by the database provider. */
export interface CurrencyPreferences {
  /** app_metadata `preferences.defaultCurrency`; 'USD' when unset. */
  defaultCurrency: string;
  exchangeRates: ExchangeRate[];
}

/** One import run; lets the app say how fresh its data is and undo an import. */
export interface ImportBatch {
  id: number;
  imported_at: string;
  source: 'csv' | 'manual' | 'sample';
  file_name: string | null;
  account_ids_json: string | null;
  total_rows: number;
  inserted_count: number;
  duplicate_count: number;
  skipped_count: number;
  rejected_count: number;
  min_date: string | null;
  max_date: string | null;
  /** Schema v7: the saved layout the file was read with. */
  profile_id: number | null;
  /** Schema v7: 'delimited' | 'ofx'; null on rows written before v7. */
  file_format: string | null;
  /** Schema v7: `ImportIssuesSummary` (src/lib/statementImport/types.ts) as JSON. */
  issues_json: string | null;
  // Joined fields from the import history query
  profile_name?: string | null;
}

/** How an account's "data through" date was decided (schema v8, `account_data_checkpoints.through_source`). */
export type DataThroughSource = 'statement_end' | 'import_date' | 'user' | 'backfill';

/** One account's record of one import (schema v8): the data is complete through `dataThrough`. */
export interface AccountCheckpointInput {
  accountId: number;
  /** `yyyy-MM-dd`, never in the future. */
  dataThrough: string;
  throughSource: DataThroughSource;
  /** Newest date for the account in the file (rows already stored included). */
  latestTransactionDate: string | null;
}

/**
 * What the app can say about an account's current balance from the data it
 * holds (`src/lib/accountBalances.ts`). `balance` is in the account's own
 * currency, signed like transactions: negative on a credit card or loan is
 * what is owed. Null when the app knows nothing to base it on.
 *
 * - `transactions`: the starting balance plus every transaction since its date
 * - `statement`: the newest statement balance (`account_balance_snapshots`)
 * - `statementAndTransactions`: that statement balance plus later transactions
 */
export type AccountBalanceSource = 'transactions' | 'statement' | 'statementAndTransactions' | 'none';

export interface AccountBalance {
  accountId: number;
  balance: number | null;
  /** The newest date the balance reflects (a transaction or the statement date). */
  asOf: string | null;
  source: AccountBalanceSource;
  /** Transactions added on top of the starting or statement balance. */
  transactionCount: number;
  /** The date of the starting or statement balance it starts from. */
  anchorDate: string | null;
  /** No starting balance or statement: the figure is only the sum of the transactions the app has. */
  startingBalanceMissing: boolean;
}

/**
 * How recent an account's data is (schema v8). `dataThrough` decides whether a
 * missing payment is confirmed overdue; `firstTransactionDate` and
 * `latestTransactionDate` (manual entries included) are shown for information
 * only: the history the account has.
 */
export interface AccountFreshness {
  accountId: number;
  /** When the account was last imported (`checked_at`, UTC timestamp); null when never. */
  lastImportAt: string | null;
  dataThrough: string | null;
  throughSource: DataThroughSource | null;
  /** The account's oldest and newest transactions; null when it has none. */
  firstTransactionDate: string | null;
  latestTransactionDate: string | null;
}

/**
 * A saved layout for one bank's file shape (schema v7), so a repeat import
 * needs no mapping. `config_json` is an `ImportProfileConfig`; the imports
 * service hands out the parsed form (`SavedImportProfile`).
 */
export interface ImportProfile {
  id: number;
  name: string;
  format: 'delimited' | 'ofx';
  /** Header signature (delimited) or institution + account type (ofx); not unique. */
  fingerprint: string;
  institution: string | null;
  /** The account files of this shape were last imported into; null = ask. */
  account_id: number | null;
  config_json: string;
  use_count: number;
  last_used_at: string | null;
  created_at: string;
  updated_at: string;
  // Joined fields from SQL queries
  account_name?: string | null;
}

/**
 * What a statement file calls an account (schema v7), for any account type;
 * cards stay in `account_cards`. `number`: `value` is the digits as exported
 * and `last_four` their last four. `label`: `value` is lower-cased text and
 * `last_four` is null.
 */
export interface AccountIdentifier {
  id: number;
  account_id: number;
  kind: 'number' | 'label';
  value: string;
  last_four: string | null;
  /** 'import': remembered when the user confirmed an account for a file. */
  source: 'import' | 'manual';
  created_at: string;
  // Joined fields from SQL queries
  account_name?: string;
}

export interface AccountIdentifierInput {
  account_id: number;
  kind: AccountIdentifier['kind'];
  /** As printed in the file; the service normalises it. */
  value: string;
  source?: AccountIdentifier['source'];
}

/**
 * Where a statement balance came from (schema v12, `account_balance_snapshots.source`):
 * entered on the Accounts page, captured from an imported statement, or
 * computed by the loan ledger for a linked account.
 */
export type StatementBalanceSource = 'manual' | 'import' | 'loan';

/**
 * A statement balance: what an account held at the end of `as_of_date`,
 * signed like transactions (negative on a card or loan is owed). The newest
 * one anchors the account's current balance; on a transacted account two
 * consecutive ones are checked against the transactions between them.
 */
export interface AccountBalanceSnapshot {
  id: number;
  account_id: number;
  as_of_date: string;
  balance: number;
  note?: string | null;
  created_at: string;
  source: StatementBalanceSource;
  /** The import that captured it; undoing that import removes it. */
  import_batch_id: number | null;
  // Joined fields from SQL queries
  import_file_name?: string | null;
}

/** A statement balance as the user enters it. `balance` is signed like transactions. */
export interface StatementBalanceInput {
  account_id: number;
  /** `yyyy-MM-dd`, never in the future. */
  as_of_date: string;
  balance: number;
  note?: string | null;
}

/** The closing balance an import captured for one account (`balance` signed like transactions). */
export interface ImportedStatementBalance {
  accountId: number;
  asOfDate: string;
  balance: number;
}

/**
 * How a statement balance compares with the app's own data
 * (`src/lib/statementReconciliation.ts`):
 * - `reconciled`: the earlier balance plus the transactions since add up to it
 * - `difference`: they do not; `difference` says by how much
 * - `baseline`: nothing earlier to compare with (the first balance of an
 *   account without an opening balance)
 * - `notChecked`: an account that is valued, not transacted, or a balance the
 *   loan ledger computed
 */
export type StatementCheckStatus = 'reconciled' | 'difference' | 'baseline' | 'notChecked';

/** The balance a statement check starts from. */
export interface StatementCheckStart {
  kind: 'statement' | 'opening';
  /**
   * `statement`: that statement's date (the period starts the day after).
   * `opening`: the opening balance date (the period starts on it); null when
   * the opening balance has no date and every earlier transaction counts.
   */
  date: string | null;
  balance: number;
}

export interface StatementBalanceCheck {
  status: StatementCheckStatus;
  /** The starting balance plus the transactions of the period; null when nothing was compared. */
  expected: number | null;
  /** The statement balance minus `expected`: positive when the statement holds more than the transactions explain. */
  difference: number | null;
  from: StatementCheckStart | null;
  /** Transactions of the period. */
  transactionCount: number;
}

export interface StatementBalanceEntry extends AccountBalanceSnapshot {
  check: StatementBalanceCheck;
}

/** One transaction of a statement period, with the balance after it. */
export interface StatementPeriodTransaction {
  id: number;
  date: string;
  description: string;
  amount: number;
  runningBalance: number;
}

export interface BudgetPlan {
  id: number;
  effective_month: string;
  total_amount: number | null;
  notes?: string | null;
  created_at: string;
  updated_at: string;
}

export interface BudgetPlanCategory {
  id: number;
  plan_id: number;
  category_id: number;
  amount: number;
  // Roll-over mode for unused/overspent budget; carry_reset = 1 zeroes the
  // carried balance from this plan's effective_month (schema v3).
  carry_mode: BudgetCarryMode;
  carry_reset: number; // SQLite boolean (0/1)
  created_at: string;
  updated_at: string;
  category_name?: string;
  category_color?: string;
}

export interface BudgetPlanWithCategories extends BudgetPlan {
  categories: BudgetPlanCategory[];
}

export type IncomeFrequency = 'weekly' | 'biweekly' | 'semi_monthly' | 'monthly';

/**
 * One line of an employer's direct-deposit setup (schema v10). Lines apply in
 * sort_order: 'fixed' takes `value` (capped at what is left), 'percent' takes
 * `value` % of the net pay, the one 'remainder' line gets the rest.
 */
export type IncomeSplitAllocation = 'fixed' | 'percent' | 'remainder';

export interface IncomeSourceSplit {
  id?: number;
  income_source_id?: number;
  account_id: number | null; // null = an account the app does not track
  allocation: IncomeSplitAllocation;
  value: number | null; // null for the remainder
  sort_order: number;
}

export type IncomeSourceSplitInput = Pick<IncomeSourceSplit, 'account_id' | 'allocation' | 'value'>;

/** A statement description that identifies the source's deposits (schema v10). */
export interface IncomeSourceMatchRule {
  id?: number;
  income_source_id?: number;
  pattern: string; // normalized (normalizeDescription)
  match_type: MerchantRuleMatchType;
  enabled: number;
}

export type IncomeSourceMatchRuleInput = Pick<IncomeSourceMatchRule, 'pattern' | 'match_type'> & { enabled?: number };

/** What a received deposit was: the scheduled paycheck or extra pay. */
export type IncomeDepositKind = 'regular' | 'bonus' | 'reimbursement' | 'other';

export interface IncomeSource {
  id: number;
  name: string;
  kind: 'linked_account' | 'recurring_salary';
  user_id: number | null;
  account_id: number | null;
  amount: number | null; // recurring_salary: the net (take-home) pay per paycheck
  frequency: IncomeFrequency | null;
  start_date: string | null; // recurring_salary: the first payday (anchors the schedule)
  end_date: string | null;
  is_active: number;
  notes?: string | null;
  employer_name?: string | null;
  /** recurring_salary: the direct-deposit split, in order (empty = not set up). */
  splits?: IncomeSourceSplit[];
  /** recurring_salary: the descriptions its deposits show on statements. */
  match_rules?: IncomeSourceMatchRule[];
  /** @deprecated v2 single deposit account, copied into `splits` by the v10 migration and no longer read. */
  deposit_account_id?: number | null;
  /** @deprecated v2 description, copied into `match_rules` by the v10 migration and no longer read. */
  match_pattern?: string | null;
  created_at: string;
  updated_at: string;
  account_name?: string;
  user_display_name?: string;
  owner_display_name?: string;
}

/** Form W-2 of one employer and year (schema v13); positive amounts in the default currency. */
export interface W2Statement {
  id: number;
  /** Null once the person was deleted. */
  user_id: number | null;
  /** Whose paychecks it is compared with (null: not linked). */
  income_source_id: number | null;
  year: number;
  employer_name: string;
  wages: number; // box 1
  federal_tax: number; // box 2
  social_security_tax: number; // box 4
  medicare_tax: number; // box 6
  state_tax: number; // box 17
  local_tax: number; // box 19
  /** What else left the pay after tax, such as Roth 401(k) contributions. */
  other_deductions: number;
  created_at: string;
  updated_at: string;
  user_display_name?: string;
  income_source_name?: string;
}

export type W2Input = Omit<W2Statement, 'id' | 'created_at' | 'updated_at' | 'user_display_name' | 'income_source_name'>;

export interface BudgetPeriod {
  type: 'month' | 'quarter' | 'year';
  key: string;
}

export interface BudgetCategoryStatus {
  category_id: number;
  category_name?: string;
  category_color?: string;
  budgetedAmount: number;
  actualExpenses: number;
  remaining: number;
  isOverBudget: boolean;
}

export interface BudgetStatus {
  period: BudgetPeriod;
  months: string[];
  budgetedTotal: number | null;
  actualExpenses: number;
  remaining: number | null;
  isOverBudget: boolean;
  categories: BudgetCategoryStatus[];
  unbudgetedSpend: number;
  expectedIncome: number;
  /**
   * Income received from the income sources: deposits matched to a salary
   * source plus income rows on a linked account, each transaction counted once.
   */
  actualLinkedIncome: number;
  /** The part of actualLinkedIncome that is extra pay (bonus, reimbursement, other). */
  extraIncome?: number;
  monthsWithPlan: string[];
}

export interface TransactionScopeFilters {
  accountIds?: number[];
  userIds?: number[];
}

export interface Project {
  id: number;
  name: string;
  company_name: string;
  contact_details: string;
  project_category: 'plumbing' | 'electrical' | 'hvac' | 'roofing' | 'flooring' | 'painting' | 'landscaping' | 'general_contractor' | 'other';
  status: 'planning' | 'in_progress' | 'completed' | 'on_hold';
  start_date?: string | null;
  end_date?: string | null;
  estimated_cost?: number | null;
  actual_cost?: number | null;
  notes?: string | null;
  // Optional savings fund (schema v3): monthly_contribution accrues into the
  // linked budget category from contribution_start_month ('YYYY-MM').
  budget_category_id?: number | null;
  monthly_contribution?: number | null;
  contribution_start_month?: string | null;
  created_at: string;
  updated_at: string;
}

export interface Trip {
  id: number;
  name: string;
  destination?: string | null;
  purpose?: string | null;
  trip_category: 'business' | 'vacation' | 'family' | 'medical' | 'education' | 'other';
  status: 'planning' | 'in_progress' | 'completed' | 'cancelled';
  start_date?: string | null;
  end_date?: string | null;
  estimated_cost?: number | null;
  actual_cost?: number | null;
  notes?: string | null;
  // Optional savings fund (schema v3), see Project.
  budget_category_id?: number | null;
  monthly_contribution?: number | null;
  contribution_start_month?: string | null;
  // Business expenses (schema v9): how linked expenses split between business
  // and personal by default, and who reimburses the business part.
  expense_mode?: TripExpenseMode;
  reimburser?: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * personal: no business part. business: a newly linked expense is fully
 * business. mixed: a newly linked expense starts personal.
 */
export type TripExpenseMode = 'personal' | 'business' | 'mixed';

export type MerchantRuleMatchType = 'exact' | 'prefix' | 'contains';
export type MerchantRuleKind = 'subscription' | 'bill' | 'purchase' | 'unknown';

export interface MerchantRule {
  id: number;
  rule_key: string; // Stable identity: 'community:<slug>' or 'user:<uuid>'
  source: 'community' | 'user';
  pattern: string; // Matched against the NORMALIZED description
  match_type: MerchantRuleMatchType;
  priority: number; // Lower wins: 50 user default, 1000 service-level, 2000 merchant catch-all
  merchant_name: string;
  service_name?: string | null;
  default_kind: MerchantRuleKind;
  enabled: number; // SQLite boolean (0/1)
  user_modified: number; // SQLite boolean (0/1); guards community reseeds
  notes?: string | null;
  default_category_id?: number | null; // Category to assign to matching rows at import time
  created_at: string;
  updated_at: string;
}

/**
 * Row of `classification_rules` (schema v4): a description pattern that
 * decides a transaction's type. Matched against the normalized description
 * like merchant rules; `account_id` scopes the rule to one account and
 * `counterpart_account_id` names the other side of a transfer when known.
 */
export interface ClassificationRule {
  id: number;
  rule_key: string; // 'user:<uuid>' (community seeds reserved for later)
  source: 'community' | 'user';
  pattern: string; // Matched against the NORMALIZED description
  match_type: MerchantRuleMatchType;
  priority: number; // Lower wins
  type: TransactionType;
  account_id: number | null;
  counterpart_account_id: number | null;
  enabled: number; // SQLite boolean (0/1)
  notes?: string | null;
  created_at: string;
  updated_at: string;
  // Joined fields
  account_name?: string | null;
  counterpart_account_name?: string | null;
}

export type ClassificationRuleInput = Pick<ClassificationRule, 'pattern' | 'match_type' | 'type'> &
  Partial<Pick<ClassificationRule, 'priority' | 'account_id' | 'counterpart_account_id' | 'notes'>> & {
    enabled?: boolean | number;
  };

export type RecurringSeriesKind = 'subscription' | 'bill';
export type RecurringSeriesCadence = 'weekly' | 'biweekly' | 'monthly' | 'quarterly' | 'yearly' | 'irregular';
export type RecurringSeriesStatus = 'candidate' | 'active' | 'inactive' | 'ignored';

export interface RecurringSeries {
  id: number;
  name: string;
  company_id: number | null;
  rule_id: number | null;
  kind: RecurringSeriesKind;
  cadence: RecurringSeriesCadence;
  expected_amount: number | null;
  amount_is_variable: number; // SQLite boolean (0/1)
  status: RecurringSeriesStatus;
  match_key: string; // 'rule:<rule_key>' or 'desc:<normalized description>'
  last_seen_date: string | null;
  next_expected_date: string | null;
  notes?: string | null;
  // Payment reminders (schema v3): non-autopay series surface as notifications;
  // due_day (1-31) overrides next_expected_date for the reminder date when set.
  is_autopay: number; // SQLite boolean (0/1)
  due_day: number | null;
  created_at: string;
  updated_at: string;
  // Joined fields from SQL queries
  company_name?: string;
  card_last_four?: string;
  card_nickname?: string | null;
  /** Account of the most recent linked transaction: its imports confirm whether a payment is overdue. */
  latest_account_id?: number | null;
  transaction_count?: number;
  total_spent?: number;
}

export interface TransactionSeriesLink {
  id: number;
  transaction_id: number;
  series_id: number;
  match_source: 'rule' | 'heuristic' | 'ai' | 'manual';
  created_at: string;
}

// A cluster of unmatched transactions sharing a normalized description,
// surfaced on the Subscriptions page for manual/AI rule creation.
export interface UnmatchedCluster {
  normalized_description: string;
  occurrences: number;
  average_amount: number;
  first_seen: string;
  last_seen: string;
  transaction_ids: number[];
}

export interface SubscriptionScanSummary {
  scannedTransactions: number;
  merchantsMatched: number;
  seriesCreated: number;
  seriesUpdated: number;
  transactionsLinked: number;
}

export interface TransactionQueryParams {
  page: number;
  pageSize: number;
  sortBy: string;
  sortOrder: 'asc' | 'desc';
  search?: string;
  type?: TransactionType;
  categoryIds?: number[];
  companyIds?: number[];
  projectIds?: number[];
  tripIds?: number[];
  /**
   * Only the business or the personal part of trip spending: rows are the
   * trip rows that have that part (a split charge is in both) and the
   * expense total counts only that part. Undefined = the whole charge.
   */
  tripShare?: 'business' | 'personal';
  accountIds?: number[];
  userIds?: number[];
  startDate?: string;
  endDate?: string;
  minAmount?: number;
  maxAmount?: number;
  missingCategory?: boolean;
  missingCompany?: boolean;
  missingProject?: boolean;
  /** Only rows the user flagged for review. */
  flaggedOnly?: boolean;
  /** Rows excluded from reports are hidden unless this is set. */
  includeExcluded?: boolean;
  /** Only rows whose type was decided automatically (rule / pair / inferred) and not yet confirmed. */
  needsTypeReview?: boolean;
}

export interface TransactionsPaginatedResult {
  data: Transaction[];
  total: number;
  totalIncome: number;
  totalExpenses: number;
}

export interface DashboardSummary {
  /** What arrived plus `estimatedIncome`. */
  totalIncome: number;
  /** The part that is expected pay the imported data does not cover (src/lib/incomeEstimates.ts). */
  estimatedIncome: number;
  totalExpenses: number;
  netIncome: number;
  transactionCount: number;
}

export interface ChartCategoryData {
  id: number | string;
  label: string;
  value: number;
  color: string;
  /** Expected income that no imported data covers. */
  estimated?: boolean;
}

export interface ChartTrendsData {
  months: string[];
  income: number[];
  /** The estimated part of `income`, per month. */
  estimatedIncome: number[];
  expenses: number[];
}

export interface ChartAccountData {
  accountNames: string[]; // User labels; kept for compatibility with existing chart consumers.
  income: number[];
  /** The estimated part of `income`, per user. */
  estimatedIncome: number[];
  expenses: number[];
}

// One stacked series in a month-axis chart; `data` is aligned to the shared `months` array.
export interface ChartMonthSeries {
  id: number | string;
  label: string;
  color: string;
  data: number[];
}

export interface ChartCategoryTrends {
  months: string[];
  series: ChartMonthSeries[];
}

export interface ChartCommittedSplit {
  months: string[];
  committed: number[];
  discretionary: number[];
}

export interface ChartUpcomingCommitments {
  months: string[];
  amounts: number[];
}

export interface ChartCategoryDelta {
  id: number | string;
  label: string;
  color: string;
  current: number;
  previous: number;
  delta: number;
}

export interface ChartData {
  spendingByCategory: ChartCategoryData[];
  spendingByCompany: ChartCategoryData[];
  spendingByRecurring: ChartCategoryData[];
  incomeBySource: ChartCategoryData[];
  trends: ChartTrendsData;
  accountAnalysis: ChartAccountData;
  categoryTrends: ChartCategoryTrends;
  committedSplit: ChartCommittedSplit;
  upcomingCommitments: ChartUpcomingCommitments;
  // Current period vs the immediately preceding equal-length period.
  categoryDeltas: ChartCategoryDelta[];
  comparisonPeriodLabel: string;
  /** Length of the comparison window in days (the UI renders "previous N days" in the user's language). */
  comparisonPeriodDays: number;
}

export interface ProjectCosts {
  project_id: number;
  estimated: number;
  actual: number;
  transactions_total: number;
}

export interface TripCosts {
  trip_id: number;
  estimated: number;
  actual: number;
  transactions_total: number;
}
// ---------------------------------------------------------------------------
// Schema v3: budget carry-over, savings funds, notifications, AI tool registry.
// Row shapes only; feature-derived types live in feature-owned type modules.
// ---------------------------------------------------------------------------

/** Roll-over of unused ('surplus') or overspent ('deficit') budget into the next month. */
export type BudgetCarryMode = 'none' | 'surplus' | 'deficit' | 'both';

/** A project or trip linked to a budget category as a savings fund. */
export interface BudgetFundLink {
  entity_type: 'project' | 'trip';
  entity_id: number;
  name: string;
  status: string;
  start_date: string | null;
  end_date: string | null;
  estimated_cost: number | null;
  budget_category_id: number;
  category_name?: string;
  category_color?: string;
  monthly_contribution: number | null;
  contribution_start_month: string | null; // 'YYYY-MM'
}

export type NotificationKind = 'reminder' | 'alert';
export type NotificationRecurrence = 'once' | 'monthly' | 'yearly';
export type NotificationStatus = 'active' | 'snoozed' | 'dismissed' | 'done';
export type NotificationSource = 'user' | 'system';

/**
 * Row of `notifications`. Named AppNotification so it never shadows the DOM
 * `Notification` API, which the notifications feature also uses.
 */
export interface AppNotification {
  id: number;
  kind: NotificationKind;
  /** reminder: birthday | anniversary | seasonal | custom; alert: overdue_payment | budget_overspend */
  type: string;
  title: string;
  body: string | null;
  due_date: string | null; // 'YYYY-MM-DD'
  recurrence: NotificationRecurrence;
  lead_days: number | null; // null = notification_settings default for `type`
  status: NotificationStatus;
  snoozed_until: string | null;
  source: NotificationSource;
  dedupe_key: string | null;
  entity_table: string | null;
  entity_id: number | null;
  payload_json: string | null;
  last_notified_at: string | null;
  created_at: string;
  updated_at: string;
}

export type AppNotificationInput = Pick<AppNotification, 'kind' | 'type' | 'title'> &
  Partial<Omit<AppNotification, 'id' | 'kind' | 'type' | 'title' | 'created_at' | 'updated_at' | 'last_notified_at'>>;

/** Row of `notification_settings`; `type` uses the notifications.type vocabulary. */
export interface NotificationSetting {
  type: string;
  enabled: number; // SQLite boolean (0/1)
  lead_days: number;
  os_notify: number; // SQLite boolean (0/1)
  updated_at?: string;
  /**
   * Schema v8, `overdue_payment` only: days a payment may take to show up in an
   * import after its due date before it counts as missing; null = the default (3).
   */
  grace_days?: number | null;
}

export type AiToolConsent = 'ask' | 'always' | 'deny';
export type AiToolPackSource = 'builtin' | 'user';

/** Row of `ai_tool_packs`; definition_json holds the pack document owned by the AI feature. */
export interface AiToolPack {
  id: number;
  pack_key: string;
  name: string;
  version: string | null;
  source: AiToolPackSource;
  enabled: number; // SQLite boolean (0/1)
  definition_json: string;
  created_at: string;
  updated_at: string;
}

export type AiToolPackInput = Pick<AiToolPack, 'pack_key' | 'name' | 'definition_json'> &
  Partial<Pick<AiToolPack, 'version' | 'source'>> & { enabled?: boolean | number };

/** Row of `ai_tool_settings`; pack_key is null for built-in TypeScript tools. */
export interface AiToolSetting {
  tool_name: string;
  pack_key: string | null;
  enabled: number; // SQLite boolean (0/1)
  consent: AiToolConsent;
  updated_at?: string;
}

// ---------------------------------------------------------------------------
// Schema v5: loans. Computed figures (balance, interest split, projection)
// live in src/types/loans.ts; these are the row shapes.
// ---------------------------------------------------------------------------

/**
 * installment: fixed APR, amortizing. deferred_interest: promotional
 * financing, no interest if paid in full by promo_end_date, otherwise
 * interest from opened_date at deferred_interest_rate is charged back.
 * line_of_credit: revolving. other: tracked by payments only.
 */
export type LoanType = 'installment' | 'deferred_interest' | 'line_of_credit' | 'other';
export type LoanStatus = 'active' | 'paid_off' | 'closed';

/** Row of `loans` plus the names the list joins in. */
export interface Loan {
  id: number;
  name: string;
  loan_type: LoanType;
  status: LoanStatus;
  owner_user_id: number;
  project_id: number | null;
  account_id: number | null;
  /** Who the loan is through (lender / servicer). */
  lender: string | null;
  opened_date: string | null; // 'YYYY-MM-DD'
  original_principal: number;
  /** APR in percent (6.49 = 6.49%); null or 0 = no interest. */
  interest_rate: number | null;
  term_months: number | null;
  /** The scheduled payment the projection assumes. */
  expected_payment: number | null;
  payment_due_day: number | null; // 1-31
  first_payment_date: string | null;
  allows_full_payoff: number; // SQLite boolean (0/1)
  /** Prepayment penalty / restriction wording, when allows_full_payoff = 0. */
  prepayment_terms: string | null;
  /** deferred_interest: the balance must be zero by this date. */
  promo_end_date: string | null;
  /** deferred_interest: APR charged retroactively when the promo is missed. */
  deferred_interest_rate: number | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
  // Joined fields from SQL queries
  owner_display_name?: string;
  project_name?: string;
  project_company_name?: string | null;
  account_name?: string;
  /** The linked account's currency; loan amounts are shown in it (default currency when unlinked). */
  account_currency?: string | null;
  payment_count?: number;
  total_paid?: number;
  last_payment_date?: string | null;
  rule_count?: number;
}

export type LoanInput = Pick<Loan, 'name' | 'owner_user_id'> &
  Partial<Omit<Loan, 'id' | 'name' | 'owner_user_id' | 'created_at' | 'updated_at'
    | 'owner_display_name' | 'project_name' | 'project_company_name' | 'account_name'
    | 'payment_count' | 'total_paid' | 'last_payment_date' | 'rule_count'>>;

/** Row of `loan_match_rules`: a description pattern that marks payments on one loan. */
export interface LoanMatchRule {
  id: number;
  loan_id: number;
  pattern: string;
  match_type: MerchantRuleMatchType;
  /** Source account the payment leaves; null = any account. */
  account_id: number | null;
  enabled: number; // SQLite boolean (0/1)
  notes: string | null;
  created_at: string;
  updated_at: string;
  // Joined fields from SQL queries
  account_name?: string | null;
  loan_name?: string;
}

export type LoanMatchRuleInput = Pick<LoanMatchRule, 'loan_id' | 'pattern' | 'match_type'> &
  Partial<Pick<LoanMatchRule, 'account_id' | 'notes'>> & { enabled?: boolean | number };

export type LoanPaymentSplitSource = 'computed' | 'manual';
export type LoanPaymentMatchSource = 'rule' | 'manual';

/** Row of `loan_payments`, with the linked transaction's details joined when there is one. */
export interface LoanPayment {
  id: number;
  loan_id: number;
  transaction_id: number | null;
  payment_date: string;
  /** Positive: money paid toward the loan. */
  amount: number;
  /** User-entered split (split_source = 'manual'); null while computed. */
  principal_amount: number | null;
  interest_amount: number | null;
  split_source: LoanPaymentSplitSource;
  match_source: LoanPaymentMatchSource;
  notes: string | null;
  created_at: string;
  updated_at: string;
  // Joined fields from SQL queries
  description?: string | null;
  account_id?: number | null;
  account_name?: string | null;
}

/** A payment recorded by hand (no tracked transaction). */
export interface LoanManualPaymentInput {
  loan_id: number;
  payment_date: string;
  amount: number;
  principal_amount?: number | null;
  interest_amount?: number | null;
  notes?: string | null;
}
