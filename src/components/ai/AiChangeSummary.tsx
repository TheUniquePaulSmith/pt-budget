'use client';

import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { useFormatters } from '@/contexts/useFormatters';
import type { AiChangeSet, AiChangeTableSummary } from '@/types/aiChangeLog';

/**
 * Tables with a readable name under `ai:changes.table.*`. Any other table a
 * change touched (a tool pack can write anywhere) is shown by its own name.
 */
const NAMED_TABLES = [
  'transactions',
  'categories',
  'companies',
  'notifications',
  'merchant_rules',
  'recurring_series',
  'transaction_series_links',
  'trip_expense_allocations',
  'transaction_details',
  'transaction_detail_links',
  'income_source_deposits',
  'loan_payments',
  'account_balance_snapshots',
] as const;

type NamedTable = (typeof NAMED_TABLES)[number];

function isNamedTable(table: string): table is NamedTable {
  return (NAMED_TABLES as readonly string[]).includes(table);
}

/** Readable name of a table a change touched. */
export function useChangeTableLabel(): (table: string) => string {
  const { t } = useTranslation('ai');
  return useCallback((table: string) => (isNamedTable(table) ? t(`changes.table.${table}`) : table), [t]);
}

/**
 * One line saying what a change set did: "Transactions: 2 changed, 1 added ·
 * Categories: 1 added". Used in the Changes tab, the undo confirmation and
 * the note the chat gets after an undo.
 */
export function useChangeSummary(): (change: Pick<AiChangeSet, 'summary'>) => string {
  const { t } = useTranslation('ai');
  const { number } = useFormatters();
  const tableLabel = useChangeTableLabel();

  return useCallback(
    (change: Pick<AiChangeSet, 'summary'>) =>
      change.summary
        .map((entry: AiChangeTableSummary) => {
          const parts: string[] = [];
          if (entry.updated > 0) parts.push(t('changes.op.updated', { n: number(entry.updated) }));
          if (entry.inserted > 0) parts.push(t('changes.op.inserted', { n: number(entry.inserted) }));
          if (entry.deleted > 0) parts.push(t('changes.op.deleted', { n: number(entry.deleted) }));
          return t('changes.tableSummary', { table: tableLabel(entry.table), parts: parts.join(', ') });
        })
        .join(' · '),
    [number, t, tableLabel]
  );
}
