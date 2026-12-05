// Transaction labels backup: what the user decided about their transactions
// (category, company, project, trip, type, comment, excluded, flagged) and
// the lists those decisions name, written to a file that survives wiping the
// database and importing the same statements again.
//
// Nothing in the file is a database id: categories and companies go by name,
// accounts by what describes them (name, bank, last four digits, a hash of a
// full account number), projects and trips by a reference local to the file,
// and a transaction by the same content the app's duplicate check hashes
// (account, date, signed amount, raw description, duplicate seed) plus the
// bank's own id when the statement had one.

import type {
  AccountType,
  MerchantRuleKind,
  MerchantRuleMatchType,
  Project,
  TransactionType,
  TransactionTypeSource,
  Trip,
  TripExpenseMode,
} from './database';

export const LABELS_FILE_KIND = 'ptbudget-transaction-labels';
export const LABELS_FILE_VERSION = 1;


export interface LabelsFileAccount {
  /** Reference used by the rest of the file ('a1', 'a2', …). */
  ref: string;
  name: string;
  institution: string | null;
  type: AccountType;
  currency: string | null;
  /** Last four digits of the account's cards. */
  card_last_fours: string[];
  /** Last four digits of the account numbers statements carried. */
  number_last_fours: string[];
  /** SHA-256 of each full account number (the numbers themselves are never written). */
  number_hashes: string[];
}

export interface LabelsFileCategory {
  name: string;
  type: 'income' | 'expense';
  color: string | null;
}

export interface LabelsFileCompany {
  name: string;
}

export interface LabelsFileProject {
  ref: string;
  name: string;
  company_name: string | null;
  contact_details: string | null;
  project_category: Project['project_category'];
  status: Project['status'];
  start_date: string | null;
  end_date: string | null;
  estimated_cost: number | null;
  actual_cost: number | null;
  notes: string | null;
  /** Name of the savings-fund category. */
  budget_category: string | null;
  monthly_contribution: number | null;
  contribution_start_month: string | null;
}

export interface LabelsFileTrip {
  ref: string;
  name: string;
  destination: string | null;
  purpose: string | null;
  trip_category: Trip['trip_category'];
  status: Trip['status'];
  start_date: string | null;
  end_date: string | null;
  estimated_cost: number | null;
  actual_cost: number | null;
  notes: string | null;
  budget_category: string | null;
  monthly_contribution: number | null;
  contribution_start_month: string | null;
  expense_mode: TripExpenseMode;
  reimburser: string | null;
}

export interface LabelsFileClassificationRule {
  pattern: string;
  match_type: MerchantRuleMatchType;
  priority: number;
  type: TransactionType;
  /** Account reference, or null for every account. */
  account: string | null;
  counterpart_account: string | null;
  enabled: boolean;
  notes: string | null;
}

export interface LabelsFileMerchantRule {
  rule_key: string;
  pattern: string;
  match_type: MerchantRuleMatchType;
  priority: number;
  merchant_name: string;
  service_name: string | null;
  default_kind: MerchantRuleKind;
  enabled: boolean;
  notes: string | null;
  default_category: string | null;
}

/** One transaction's labels. Only the labels the transaction has are written. */
export interface LabelsFileTransaction {
  account: string;
  date: string;
  amount: number;
  /** Raw description, exactly as stored (the duplicate check hashes it untrimmed). */
  description: string;
  /** Duplicate seed: tells apart identical charges on one day. Omitted when 0. */
  seed?: number;
  /** The bank's own id for the transaction (OFX FITID). */
  bank_id?: string;
  category?: string;
  company?: string;
  /** Project / trip reference. */
  project?: string;
  trip?: string;
  /** Written when the type came from anything other than the amount's sign, or was locked. */
  type?: TransactionType;
  type_source?: TransactionTypeSource;
  type_locked?: boolean;
  type_confidence?: number;
  /** Reference shared by the legs of one transfer. */
  transfer_group?: string;
  comment?: string;
  excluded?: boolean;
  flagged?: boolean;
}

export interface LabelsFile {
  kind: typeof LABELS_FILE_KIND;
  version: number;
  exported_at: string;
  note: string;
  accounts: LabelsFileAccount[];
  categories: LabelsFileCategory[];
  companies: LabelsFileCompany[];
  projects: LabelsFileProject[];
  trips: LabelsFileTrip[];
  classification_rules: LabelsFileClassificationRule[];
  merchant_rules: LabelsFileMerchantRule[];
  transactions: LabelsFileTransaction[];
}

/** Why an account of the file was paired with an account of this database. */
export type LabelsAccountMatchReason = 'accountNumber' | 'lastFour' | 'nameAndBank' | 'name' | 'none';

export interface LabelsAccountProposal {
  ref: string;
  name: string;
  institution: string | null;
  type: AccountType;
  lastFours: string[];
  /** Labelled transactions of this account in the file. */
  transactionCount: number;
  accountId: number | null;
  reason: LabelsAccountMatchReason;
}

/** How a transaction of the file found its row. */
export type LabelsMatchMethod = 'bankId' | 'fingerprint' | 'loose';

export interface LabelsMatchCounts {
  bankId: number;
  fingerprint: number;
  loose: number;
  unmatched: number;
  /** Transactions whose account was not paired with one here. */
  accountSkipped: number;
}

export interface LabelsImportPreview {
  file: LabelsFile;
  accounts: LabelsAccountProposal[];
  counts: {
    transactions: number;
    categories: number;
    companies: number;
    projects: number;
    trips: number;
    classificationRules: number;
    merchantRules: number;
  };
}

/** Account reference of the file → account id here (null: leave its transactions alone). */
export type LabelsAccountMapping = Record<string, number | null>;

export interface LabelsImportResult {
  matches: LabelsMatchCounts;
  /** Rows whose labels changed. */
  updated: number;
  created: { categories: number; companies: number; projects: number; trips: number };
  rules: { classification: number; merchant: number };
  transferGroups: number;
  /** The file's transactions that found no row, for the user to look at. */
  unmatched: LabelsFileTransaction[];
}
