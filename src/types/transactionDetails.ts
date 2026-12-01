/**
 * Document details (schema v11): what a receipt, an expense report line or
 * another document says about one or more transactions. One item is linked to
 * every transaction it covers (a ride's fare and its tip are two charges and
 * one item), and the app, not the model, checks the item's amount against the
 * sum of those charges. Rules in `src/lib/transactionDetails.ts`, storage in
 * `databaseServiceTransactionDetails.ts`.
 *
 * "Receipt" alone already means money received back in the trips code, hence
 * the longer names here.
 */

export const TRANSACTION_DETAIL_KINDS = ['purchase_receipt', 'expense_report_line', 'other'] as const;
export type TransactionDetailKind = (typeof TRANSACTION_DETAIL_KINDS)[number];

export const TRANSACTION_DETAIL_FIELD_TYPES = ['text', 'money', 'date', 'datetime', 'number'] as const;
export type TransactionDetailFieldType = (typeof TRANSACTION_DETAIL_FIELD_TYPES)[number];

/** `ai`: saved by the assistant from a document. `manual`: typed by the user. */
export type TransactionDetailSource = 'ai' | 'manual';

/** Hard limits of one item and of one save. They keep a row small and a batch reviewable. */
export const TRANSACTION_DETAIL_LIMITS = {
  maxRecords: 50,
  maxFields: 40,
  maxJsonBytes: 8192,
  maxTransactions: 20,
  maxTitle: 160,
  maxDocumentName: 200,
  maxKey: 60,
  maxLabel: 80,
  maxValue: 500,
  maxRole: 40,
  maxComment: 200,
} as const;

/**
 * One fact from the document. `key` is a snake_case name (well-known keys get
 * a translated label, see WELL_KNOWN_DETAIL_FIELD_KEYS); `label` is shown
 * instead when given. `value` is a number for `money` and `number`, an ISO
 * date for `date` (YYYY-MM-DD) and `datetime` (YYYY-MM-DDTHH:MM), text otherwise.
 */
export interface TransactionDetailField {
  key: string;
  label?: string;
  value: string | number;
  type?: TransactionDetailFieldType;
}

/** What `transaction_details.details_json` holds. */
export interface TransactionDetailsDocument {
  version: 1;
  fields: TransactionDetailField[];
}

/** A transaction an item covers, with what is needed to show it. */
export interface TransactionDetailLink {
  transactionId: number;
  /** What part of the item this charge is ("Fare", "Tip"). */
  role: string | null;
  date: string | null;
  description: string | null;
  /** Signed as stored: negative is money out. */
  amount: number | null;
  /** The account's currency. */
  currency: string | null;
  accountId: number | null;
}

/**
 * The item's amount against its charges. Amounts on a document are positive
 * for money spent, so the linked total is the charges' amounts with the sign
 * turned. `sumMatches` is null when there is nothing to compare: the document
 * gave no amount, or the currencies differ.
 */
export interface TransactionDetailSumCheck {
  documentAmount: number | null;
  documentCurrency: string | null;
  linkedTotal: number | null;
  linkedCurrency: string | null;
  /** Document amount minus linked total. */
  difference: number | null;
  sumMatches: boolean | null;
}

export interface TransactionDetail {
  id: number;
  kind: TransactionDetailKind;
  title: string;
  /** The file the item was read from; the file itself is never stored. */
  documentName: string | null;
  amount: number | null;
  currency: string | null;
  fields: TransactionDetailField[];
  source: TransactionDetailSource;
  createdAt: string;
  updatedAt: string;
  links: TransactionDetailLink[];
  check: TransactionDetailSumCheck;
}

export interface TransactionDetailLinkInput {
  transactionId: number;
  role?: string | null;
}

export interface TransactionDetailInput {
  kind: TransactionDetailKind;
  title: string;
  documentName?: string | null;
  /** The document's amount for the item, positive for money spent. */
  amount?: number | null;
  /** ISO 4217 code of that amount. */
  currency?: string | null;
  fields: TransactionDetailField[];
  transactions: TransactionDetailLinkInput[];
  /** One line for the transactions' comment; written only where a comment is empty. */
  comment?: string | null;
}

/**
 * What a save would do, worked out without writing: shown on the consent card.
 * `replacesId` is the item this one updates (the same item saved before);
 * `commentTargets` are the transactions whose empty comment would be filled.
 */
export interface TransactionDetailPreview extends TransactionDetail {
  replacesId: number | null;
  comment: string | null;
  commentTargets: number[];
}

export interface TransactionDetailSaveResult {
  id: number;
  /** False when an item saved before was updated. */
  created: boolean;
  kind: TransactionDetailKind;
  title: string;
  transactionIds: number[];
  check: TransactionDetailSumCheck;
  /** Transactions whose comment was written. */
  commentsWritten: number[];
}
