'use client';

/**
 * One document item as readable metadata: what a receipt or an expense report
 * line says (its fields as label and value, formatted by type), every
 * transaction it covers, and the app's check of the item's amount against
 * their sum. Read-only; used on the AI consent card (what is about to be
 * saved) and in the details dialog of a transaction.
 */

import React from 'react';
import { Box, Chip, Stack, Typography } from '@mui/material';
import { CheckCircleOutline, ErrorOutline, InfoOutlined } from '@mui/icons-material';
import { useTranslation } from 'react-i18next';

import { useFormatters } from '@/contexts/useFormatters';
import { WELL_KNOWN_DETAIL_FIELD_KEYS, humanizeFieldKey } from '@/lib/transactionDetails';
import type { TransactionDetail, TransactionDetailField, TransactionDetailSumCheck } from '@/types/transactionDetails';

type WellKnownFieldKey = (typeof WELL_KNOWN_DETAIL_FIELD_KEYS)[number];

const WELL_KNOWN_KEYS: ReadonlySet<string> = new Set(WELL_KNOWN_DETAIL_FIELD_KEYS);

export interface TransactionDetailsCardProps {
  detail: TransactionDetail;
  /** The transaction the card is shown for: marked among the item's transactions. */
  currentTransactionId?: number;
  /** Controls for the item (Remove), shown beside its title. */
  actions?: React.ReactNode;
  /** Extra lines under the item, such as what else a save will do. */
  children?: React.ReactNode;
}

/** `matches`, `short` (the transactions are less than the document), `over`, or `none` when nothing was compared. */
export type TransactionDetailCheckState = 'matches' | 'short' | 'over' | 'none';

export function checkState(check: TransactionDetailSumCheck): TransactionDetailCheckState {
  if (check.sumMatches === true) return 'matches';
  if (check.sumMatches === false) return (check.difference ?? 0) > 0 ? 'short' : 'over';
  return 'none';
}

function Row({ term, children, testId }: { term: string; children: React.ReactNode; testId?: string }) {
  return (
    <>
      <Typography component="dt" variant="caption" color="text.secondary" sx={{ pt: '1px' }}>
        {term}
      </Typography>
      <Typography component="dd" variant="body2" sx={{ m: 0, minWidth: 0, overflowWrap: 'anywhere' }} data-testid={testId}>
        {children}
      </Typography>
    </>
  );
}

export default function TransactionDetailsCard({ detail, currentTransactionId, actions, children }: TransactionDetailsCardProps) {
  const { t } = useTranslation('transactions');
  const { money, number, date, dateTime } = useFormatters();
  const { check } = detail;
  // Money without a currency of its own is in the document's, else in the transactions'.
  const currency = detail.currency ?? check.linkedCurrency;
  const state = checkState(check);

  const fieldLabel = (field: TransactionDetailField) =>
    field.label
      ?? (WELL_KNOWN_KEYS.has(field.key) ? t(`documentDetails.field.${field.key as WellKnownFieldKey}`) : humanizeFieldKey(field.key));

  const fieldValue = (field: TransactionDetailField) => {
    switch (field.type) {
      case 'money':
        return money(Number(field.value), currency);
      case 'number':
        return number(Number(field.value), { maximumFractionDigits: 4 });
      case 'date':
        return date(String(field.value));
      case 'datetime':
        return dateTime(String(field.value));
      default:
        return String(field.value);
    }
  };

  const checkText = () => {
    const linked = check.linkedTotal === null ? '' : money(check.linkedTotal, check.linkedCurrency);
    if (state === 'matches') {
      return t('documentDetails.checkMatches');
    }
    if (state === 'short' || state === 'over') {
      return t(state === 'short' ? 'documentDetails.checkShort' : 'documentDetails.checkOver', {
        linked,
        difference: money(Math.abs(check.difference ?? 0), check.linkedCurrency),
      });
    }
    if (check.linkedTotal === null) {
      return detail.links.length > 1 ? t('documentDetails.checkMixedCurrencies') : null;
    }
    if (check.documentAmount !== null && check.documentCurrency && check.linkedCurrency && check.documentCurrency !== check.linkedCurrency) {
      return t('documentDetails.checkOtherCurrency', {
        documentCurrency: check.documentCurrency,
        linkedCurrency: check.linkedCurrency,
      });
    }
    // No amount on the document: with several transactions their total is still worth a line.
    return detail.links.length > 1 ? t('documentDetails.checkTotalOnly', { linked }) : null;
  };
  const checkLine = checkText();
  const CheckIcon = state === 'matches' ? CheckCircleOutline : state === 'none' ? InfoOutlined : ErrorOutline;
  const checkColor = state === 'matches' ? 'success.main' : state === 'none' ? 'text.secondary' : 'warning.main';

  return (
    <Box
      data-testid="transaction-details-card"
      data-kind={detail.kind}
      sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 1.25, bgcolor: 'background.paper', minWidth: 0 }}
    >
      <Stack direction="row" spacing={1} alignItems="flex-start">
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography variant="subtitle2" component="p" sx={{ overflowWrap: 'anywhere' }}>
            {detail.title}
          </Typography>
          <Stack direction="row" spacing={0.75} alignItems="center" flexWrap="wrap" useFlexGap sx={{ mt: 0.25 }}>
            <Chip size="small" variant="outlined" label={t(`documentDetails.kind.${detail.kind}`)} />
            {detail.documentName && (
              <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere', minWidth: 0 }}>
                {t('documentDetails.fromDocument', { name: detail.documentName })}
              </Typography>
            )}
          </Stack>
        </Box>
        {actions}
      </Stack>

      {(detail.amount !== null || detail.fields.length > 0) && (
        <Box
          component="dl"
          sx={{ m: 0, mt: 1, display: 'grid', gridTemplateColumns: 'minmax(84px, auto) minmax(0, 1fr)', columnGap: 1.5, rowGap: 0.5 }}
        >
          {detail.amount !== null && (
            <Row term={t('documentDetails.amountOnDocument')} testId="transaction-details-amount">
              {money(detail.amount, currency)}
            </Row>
          )}
          {detail.fields.map((field) => (
            <Row key={field.key} term={fieldLabel(field)} testId={`transaction-details-field-${field.key}`}>
              {fieldValue(field)}
            </Row>
          ))}
        </Box>
      )}

      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1.25, mb: 0.25 }}>
        {t('documentDetails.covers', { count: detail.links.length })}
      </Typography>
      <Stack component="ul" spacing={0.25} sx={{ m: 0, p: 0, listStyle: 'none' }}>
        {detail.links.map((link) => (
          <Box
            component="li"
            key={link.transactionId}
            data-testid={`transaction-details-link-${link.transactionId}`}
            sx={{ display: 'flex', alignItems: 'baseline', gap: 1, minWidth: 0 }}
          >
            <Typography variant="body2" color="text.secondary" sx={{ flexShrink: 0 }}>
              {date(link.date)}
            </Typography>
            <Typography variant="body2" sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
              {link.description}
              {link.role && (
                <Box component="span" sx={{ color: 'text.secondary' }}>{` · ${link.role}`}</Box>
              )}
              {link.transactionId === currentTransactionId && (
                <Box component="span" sx={{ color: 'primary.main' }}>{` · ${t('documentDetails.thisTransaction')}`}</Box>
              )}
            </Typography>
            <Typography variant="body2" sx={{ flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>
              {money(link.amount, link.currency)}
            </Typography>
          </Box>
        ))}
      </Stack>

      {checkLine && (
        <Stack
          direction="row"
          spacing={0.75}
          alignItems="flex-start"
          sx={{ mt: 1, color: checkColor }}
          data-testid="transaction-details-check"
          data-check={state}
        >
          <CheckIcon sx={{ fontSize: 16, mt: '2px' }} />
          <Typography variant="caption" sx={{ color: state === 'none' ? 'text.secondary' : 'text.primary' }}>
            {checkLine}
          </Typography>
        </Stack>
      )}

      {children}
    </Box>
  );
}
