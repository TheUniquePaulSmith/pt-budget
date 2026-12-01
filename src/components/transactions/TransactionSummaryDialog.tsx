'use client';

import React, { useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Link,
  Stack,
  Typography,
} from '@mui/material';
import { useTranslation } from 'react-i18next';

import { useAccountLabels } from '@/components/accounts/useAccountLabels';
import { useTransactionSummarySlice } from '@/contexts/useDatabaseSlices';
import { useFormatters } from '@/contexts/useFormatters';
import { accountLabelText } from '@/lib/accountLabels';
import type { Transaction } from '@/types/database';

import TransactionRowActionsMenu from './TransactionRowActionsMenu';
import { describeTypeDecision } from './typeSourcePresentation';

export interface TransactionSummaryDialogProps {
  open: boolean;
  /** The transaction to show; it is read again whenever transactions change. */
  transactionId: number | null;
  onClose: () => void;
  /** Makes the transaction's trip a link (the AI chat opens the trip's summary). */
  onOpenTrip?: (tripId: number) => void;
}

const noop = () => undefined;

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

/**
 * One transaction with everything known about it and, beside it, every action
 * the row menu offers (category, company, trip, comment, type, flag, delete
 * …). Opened where a transaction is named rather than listed: a `#id` in the
 * AI chat. The actions are the row menu itself, shown in place.
 */
export default function TransactionSummaryDialog({ open, transactionId, onClose, onOpenTrip }: TransactionSummaryDialogProps) {
  const { t } = useTranslation(['transactions', 'common']);
  const { money, date } = useFormatters();
  const { transactionVersion, accounts, users, getTransactionById } = useTransactionSummarySlice();
  const accountLabels = useAccountLabels(accounts, users);
  // undefined: not read yet. null: there is no such transaction (any more).
  const [transaction, setTransaction] = useState<Transaction | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || transactionId === null) {
      return undefined;
    }
    let cancelled = false;
    getTransactionById(transactionId)
      .then((loaded) => {
        if (!cancelled) {
          setTransaction(loaded);
          setError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setTransaction(null);
          setError(err instanceof Error ? err.message : t('summary.loadFailed'));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, transactionId, transactionVersion, getTransactionById, t]);

  useEffect(() => {
    if (!open) {
      setTransaction(undefined);
      setError(null);
    }
  }, [open]);

  const none = t('common:fields.none');
  const subscription = transaction?.service_name || transaction?.series_name;
  const detailCount = Number(transaction?.detail_count ?? 0);

  return (
    <Dialog open={open} onClose={onClose} maxWidth="md" fullWidth data-testid="transaction-summary-dialog">
      <DialogTitle>
        {t('summary.title')}
        {transactionId !== null && (
          <Typography component="span" variant="body2" color="text.secondary" sx={{ ml: 1 }}>
            #{transactionId}
          </Typography>
        )}
      </DialogTitle>
      <DialogContent>
        {error && <Alert severity="error" sx={{ mb: 1.5 }}>{error}</Alert>}
        {transaction === undefined && !error && (
          <Box sx={{ display: 'flex', justifyContent: 'center', py: 3 }}>
            <CircularProgress size={24} aria-label={t('common:status.loading')} />
          </Box>
        )}
        {transaction === null && !error && (
          <Alert severity="info" data-testid="transaction-summary-missing">{t('summary.notFound')}</Alert>
        )}
        {transaction && (
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={3} alignItems="flex-start">
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography variant="subtitle1" component="p" sx={{ overflowWrap: 'anywhere' }} data-testid="transaction-summary-description">
                {transaction.description}
              </Typography>
              <Typography variant="h6" component="p" sx={{ fontVariantNumeric: 'tabular-nums' }} data-testid="transaction-summary-amount">
                {money(transaction.amount, transaction.account_currency)}
              </Typography>
              {(Boolean(transaction.is_flagged) || Boolean(transaction.is_excluded) || detailCount > 0) && (
                <Stack direction="row" spacing={0.5} flexWrap="wrap" useFlexGap sx={{ mt: 0.5 }}>
                  {Boolean(transaction.is_flagged) && <Chip size="small" color="warning" label={t('report.indicators.flagged')} />}
                  {Boolean(transaction.is_excluded) && <Chip size="small" label={t('report.indicators.excluded')} />}
                  {detailCount > 0 && (
                    <Chip size="small" color="primary" variant="outlined" label={t('documentDetails.indicator', { count: detailCount })} />
                  )}
                </Stack>
              )}

              <Box
                component="dl"
                sx={{ m: 0, mt: 1.5, display: 'grid', gridTemplateColumns: 'minmax(96px, auto) minmax(0, 1fr)', columnGap: 2, rowGap: 0.75 }}
              >
                <Row term={t('common:fields.date')}>{date(transaction.date)}</Row>
                <Row term={t('common:fields.account')} testId="transaction-summary-account">
                  {accountLabelText(accountLabels, transaction.account_id, transaction.account_name) || none}
                </Row>
                {transaction.card_last_four && <Row term={t('common:fields.card')}>{`••${transaction.card_last_four}`}</Row>}
                <Row term={t('common:fields.type')} testId="transaction-summary-type">{describeTypeDecision(transaction)}</Row>
                <Row term={t('common:fields.category')} testId="transaction-summary-category">{transaction.category_name || none}</Row>
                <Row term={t('common:fields.company')} testId="transaction-summary-company">{transaction.company_name || none}</Row>
                <Row term={t('common:fields.trip')} testId="transaction-summary-trip">
                  {transaction.trip_id != null && transaction.trip_name && onOpenTrip ? (
                    <Link
                      component="button"
                      type="button"
                      underline="hover"
                      onClick={() => onOpenTrip(Number(transaction.trip_id))}
                      aria-label={t('summary.openTrip', { name: transaction.trip_name })}
                      sx={{ verticalAlign: 'baseline', textAlign: 'left' }}
                    >
                      {transaction.trip_name}
                    </Link>
                  ) : (
                    transaction.trip_name || none
                  )}
                </Row>
                <Row term={t('common:fields.project')}>{transaction.project_name || none}</Row>
                {subscription && <Row term={t('summary.subscription')}>{subscription}</Row>}
                <Row term={t('common:fields.comment')} testId="transaction-summary-comment">{transaction.comment?.trim() || none}</Row>
              </Box>
            </Box>

            <Box sx={{ width: { xs: '100%', sm: 250 }, flexShrink: 0 }} data-testid="transaction-summary-actions">
              <Typography variant="overline" color="text.secondary" component="p" sx={{ lineHeight: 1.6, mb: 0.5 }}>
                {t('common:fields.actions')}
              </Typography>
              <Box sx={{ border: 1, borderColor: 'divider', borderRadius: 1, overflow: 'hidden' }}>
                <TransactionRowActionsMenu variant="inline" transaction={transaction} onClose={noop} />
              </Box>
            </Box>
          </Stack>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} data-testid="transaction-summary-close">{t('common:actions.close')}</Button>
      </DialogActions>
    </Dialog>
  );
}
