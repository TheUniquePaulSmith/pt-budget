'use client';

import React, { useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Stack,
  Tooltip,
  Typography,
} from '@mui/material';
import { DeleteOutline } from '@mui/icons-material';
import { useTranslation } from 'react-i18next';

import { useTransactionDetailsSlice } from '@/contexts/useDatabaseSlices';
import { useFormatters } from '@/contexts/useFormatters';
import type { Transaction } from '@/types/database';
import type { TransactionDetail } from '@/types/transactionDetails';

import TransactionDetailsCard from './TransactionDetailsCard';

export interface TransactionDetailsDialogProps {
  open: boolean;
  /** The transaction whose document details are shown. */
  transaction: Pick<Transaction, 'id' | 'date' | 'description' | 'amount' | 'account_currency'> | null;
  onClose: () => void;
}

/** SQLite's CURRENT_TIMESTAMP is UTC without saying so ("2026-11-30 18:05:11"). */
function savedAt(value: string): string {
  return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? `${value.replace(' ', 'T')}Z` : value;
}

/**
 * What receipts and expense reports say about one transaction: every document
 * item that covers it, as readable metadata, each with all of its
 * transactions. An item can be removed; the transactions stay as they are.
 * Opened from the row menu and from the indicator on a row.
 */
export default function TransactionDetailsDialog({ open, transaction, onClose }: TransactionDetailsDialogProps) {
  const { t } = useTranslation(['transactions', 'common']);
  const { money, date, dateTime } = useFormatters();
  const { transactionVersion, getTransactionDetails, removeTransactionDetail } = useTransactionDetailsSlice();
  const [details, setDetails] = useState<TransactionDetail[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<TransactionDetail | null>(null);
  const [busy, setBusy] = useState(false);
  const transactionId = transaction?.id ?? null;

  // Read on open, and again whenever transactions or their details change.
  useEffect(() => {
    if (!open || transactionId === null) {
      return undefined;
    }
    let cancelled = false;
    getTransactionDetails([transactionId])
      .then((loaded) => {
        if (!cancelled) {
          setDetails(loaded);
          setError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setDetails([]);
          setError(err instanceof Error ? err.message : t('documentDetails.loadFailed'));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, transactionId, transactionVersion, getTransactionDetails, t]);

  useEffect(() => {
    if (!open) {
      setDetails(null);
      setRemoving(null);
      setError(null);
    }
  }, [open]);

  const confirmRemove = async () => {
    if (!removing) {
      return;
    }
    setBusy(true);
    try {
      // The removal bumps transactionVersion, which reads the list again.
      await removeTransactionDetail(removing.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('documentDetails.removeFailed'));
    } finally {
      setBusy(false);
      setRemoving(null);
    }
  };

  return (
    <>
      <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth data-testid="transaction-details-dialog">
        <DialogTitle>{t('documentDetails.dialogTitle')}</DialogTitle>
        <DialogContent>
          {transaction && (
            <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 1, mb: 0.5 }} data-testid="transaction-details-subject">
              <Typography variant="body2" color="text.secondary" sx={{ flexShrink: 0 }}>
                {date(transaction.date)}
              </Typography>
              <Typography variant="subtitle2" component="p" sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
                {transaction.description}
              </Typography>
              <Typography variant="subtitle2" component="p" sx={{ flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>
                {money(transaction.amount, transaction.account_currency)}
              </Typography>
            </Box>
          )}
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1.5 }}>
            {t('documentDetails.dialogSubtitle')}
          </Typography>

          {error && (
            <Alert severity="error" sx={{ mb: 1.5 }} onClose={() => setError(null)}>
              {error}
            </Alert>
          )}

          {details === null ? (
            <Box sx={{ display: 'flex', justifyContent: 'center', py: 3 }}>
              <CircularProgress size={24} aria-label={t('common:status.loading')} />
            </Box>
          ) : details.length === 0 ? (
            <Alert severity="info" data-testid="transaction-details-empty">{t('documentDetails.empty')}</Alert>
          ) : (
            <Stack spacing={1.25}>
              {details.map((detail) => (
                <TransactionDetailsCard
                  key={detail.id}
                  detail={detail}
                  currentTransactionId={transactionId ?? undefined}
                  actions={(
                    <Tooltip title={t('documentDetails.remove')}>
                      <span>
                        <IconButton
                          size="small"
                          onClick={() => setRemoving(detail)}
                          disabled={busy}
                          aria-label={t('documentDetails.removeAria', { title: detail.title })}
                          data-testid={`transaction-details-remove-${detail.id}`}
                        >
                          <DeleteOutline fontSize="small" />
                        </IconButton>
                      </span>
                    </Tooltip>
                  )}
                >
                  {detail.updatedAt && (
                    <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
                      {t('documentDetails.savedOn', { date: dateTime(savedAt(detail.updatedAt)) })}
                    </Typography>
                  )}
                </TransactionDetailsCard>
              ))}
            </Stack>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose} data-testid="transaction-details-close">{t('common:actions.close')}</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={removing !== null} onClose={() => (busy ? undefined : setRemoving(null))} maxWidth="xs" fullWidth>
        <DialogTitle>{t('documentDetails.removeTitle')}</DialogTitle>
        <DialogContent>
          <Typography variant="body2">{t('documentDetails.removeBody', { title: removing?.title ?? '' })}</Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRemoving(null)} disabled={busy}>{t('common:actions.cancel')}</Button>
          <Button
            color="error"
            variant="contained"
            onClick={() => void confirmRemove()}
            disabled={busy}
            data-testid="transaction-details-remove-confirm"
          >
            {t('documentDetails.remove')}
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
