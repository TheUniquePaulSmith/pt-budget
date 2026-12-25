/**
 * Labels for how a transaction's type was decided (schema v4).
 *
 * The text lives in the `transactions` namespace. Callers inside React pass
 * `useTranslation('transactions').t`; non-hook callers (column factories) can
 * omit it and get the global instance's current language.
 */

import type { TFunction } from 'i18next';

import { i18n } from '@/lib/i18n';
import { isAwaitingTransfer } from '@/lib/pendingTransfers';
import type { Transaction } from '@/types/database';

/** `useTranslation(['transactions', 'common']).t` (the type labels come from `common`). */
export type TransactionsTranslate = TFunction<['transactions', 'common']>;

function defaultTranslate(): TransactionsTranslate {
  return i18n.getFixedT(null, ['transactions', 'common']);
}

/**
 * True when the type is a guess the user has not confirmed: decided by pairing
 * or by inference, at less than full confidence. A type set by one of the
 * user's rules is their own decision, and a match shown as 100% is not a
 * question, so neither is asked about. The list filter and the banner count
 * use the same rule in SQL (`needsTypeReviewCondition`): keep the two in step.
 */
export function needsTypeReview(
  transaction: Pick<Transaction, 'type_locked' | 'type_source' | 'type_confidence'>
): boolean {
  if (transaction.type_locked) return false;
  const source = transaction.type_source ?? 'sign';
  if (source !== 'pair' && source !== 'inferred') return false;
  return (transaction.type_confidence ?? 0) < 1;
}

export function formatConfidence(
  confidence: number | null | undefined,
  t: TransactionsTranslate = defaultTranslate()
): string {
  if (confidence == null) return '';
  return t('typeDecision.confidence', { percent: Math.round(confidence * 100) });
}

/** Where a pending transfer's other side is expected, ready to show. */
export interface AwaitingTransferText {
  state: 'waiting' | 'unmatched';
  /** The account's label. */
  account: string;
  /** How far that account is imported, formatted. */
  date: string;
}

/**
 * Chip and tooltip of a transfer the app assumed without having seen its other
 * side: "Pending transfer" while the other account is not imported that far,
 * and the usual "Transfer?" question once it is and has no matching row.
 * Null for every other row.
 */
export function presentAwaitingTransfer(
  transaction: Transaction,
  details?: AwaitingTransferText,
  t: TransactionsTranslate = defaultTranslate()
): { label: string; tooltip: string } | null {
  if (!isAwaitingTransfer(transaction)) return null;
  return {
    label: t(details?.state === 'unmatched' ? 'report.indicators.transferUnconfirmed' : 'report.indicators.transferPending'),
    tooltip: details
      ? t(`typeDecision.awaiting.${details.state}`, { account: details.account, date: details.date })
      : describeTypeDecision(transaction, t),
  };
}

/** "Transfer — decided by matching the other leg (87% confidence); confirm from the row menu" */
export function describeTypeDecision(transaction: Transaction, t: TransactionsTranslate = defaultTranslate()): string {
  const source = transaction.type_source ?? 'sign';
  const type = t(`common:transactionType.${transaction.type}`);
  const decidedBy = t(`typeDecision.source.${source}`);
  const confidence = formatConfidence(transaction.type_confidence, t);
  const parts = [
    confidence
      ? t('typeDecision.decidedWithConfidence', { type, source: decidedBy, confidence })
      : t('typeDecision.decided', { type, source: decidedBy }),
  ];
  if (transaction.type === 'transfer' && transaction.transfer_counterpart_account_name) {
    parts.push(t('typeDecision.otherLeg', { account: transaction.transfer_counterpart_account_name }));
  }
  if (isAwaitingTransfer(transaction)) parts.push(t('typeDecision.awaiting.general'));
  if (needsTypeReview(transaction)) parts.push(t('typeDecision.reviewHint'));
  return parts.join('; ');
}
