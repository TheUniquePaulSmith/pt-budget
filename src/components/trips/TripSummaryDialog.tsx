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
  List,
  ListItemButton,
  Stack,
  Typography,
} from '@mui/material';
import { useTranslation } from 'react-i18next';

import { useTripDetailSlice } from '@/contexts/useDatabaseSlices';
import { useFormatters } from '@/contexts/useFormatters';
import type { TripExpenseDetail } from '@/lib/databaseServiceTripExpenses';

export interface TripSummaryDialogProps {
  open: boolean;
  tripId: number | null;
  onClose: () => void;
  /** Makes each of the trip's transactions a button (the AI chat opens the transaction's summary). */
  onOpenTransaction?: (transactionId: number) => void;
}

function Figure({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <Box sx={{ minWidth: 110 }}>
      <Typography variant="caption" color="text.secondary" component="p">
        {label}
      </Typography>
      <Typography variant="subtitle2" component="p" sx={{ fontVariantNumeric: 'tabular-nums' }} data-testid={testId}>
        {value}
      </Typography>
    </Box>
  );
}

/**
 * A trip at a glance: its dates and mode, what was spent and how much of that
 * is business, and the transactions on it. Opened where a trip is named rather
 * than shown: a reference in the AI chat. Editing stays on the Trips page.
 */
export default function TripSummaryDialog({ open, tripId, onClose, onOpenTransaction }: TripSummaryDialogProps) {
  const { t } = useTranslation(['trips', 'common']);
  const { money, date } = useFormatters();
  const { trips, transactionVersion, getTripExpenseDetail } = useTripDetailSlice();
  const trip = tripId === null ? undefined : trips.find((candidate) => candidate.id === tripId);
  const [detail, setDetail] = useState<TripExpenseDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || tripId === null || !trip) {
      return undefined;
    }
    let cancelled = false;
    getTripExpenseDetail(tripId)
      .then((loaded) => {
        if (!cancelled) {
          setDetail(loaded);
          setError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : t('summary.loadFailed'));
        }
      });
    return () => {
      cancelled = true;
    };
    // `trip` is looked up from `trips` on every render; its presence is what matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, tripId, Boolean(trip), transactionVersion, getTripExpenseDetail, t]);

  useEffect(() => {
    if (!open) {
      setDetail(null);
      setError(null);
    }
  }, [open]);

  const summary = detail?.summary;
  const rows = detail?.rows ?? [];

  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth data-testid="trip-summary-dialog">
      <DialogTitle>{trip?.name ?? t('summary.title')}</DialogTitle>
      <DialogContent>
        {error && <Alert severity="error" sx={{ mb: 1.5 }}>{error}</Alert>}
        {!trip ? (
          <Alert severity="info" data-testid="trip-summary-missing">{t('summary.notFound')}</Alert>
        ) : (
          <>
            <Stack direction="row" spacing={0.75} alignItems="center" flexWrap="wrap" useFlexGap>
              <Chip size="small" variant="outlined" label={t(`status.${trip.status}`)} />
              <Chip size="small" variant="outlined" label={t(`expenseMode.${trip.expense_mode ?? 'personal'}`)} />
              {(trip.start_date || trip.end_date) && (
                <Typography variant="body2" color="text.secondary" data-testid="trip-summary-dates">
                  {[trip.start_date, trip.end_date].filter(Boolean).map((day) => date(day)).join(' – ')}
                </Typography>
              )}
            </Stack>

            {!detail && !error ? (
              <Box sx={{ display: 'flex', justifyContent: 'center', py: 3 }}>
                <CircularProgress size={24} aria-label={t('common:status.loading')} />
              </Box>
            ) : summary && (
              <>
                <Stack direction="row" spacing={2} flexWrap="wrap" useFlexGap sx={{ mt: 2 }}>
                  <Figure label={t('overview.spent')} value={money(summary.gross_spend)} testId="trip-summary-spent" />
                  <Figure label={t('overview.business')} value={money(summary.business_share)} testId="trip-summary-business" />
                  <Figure label={t('overview.personal')} value={money(summary.personal_share)} testId="trip-summary-personal" />
                  {summary.received !== 0 && <Figure label={t('overview.received')} value={money(summary.received)} />}
                  {summary.outstanding > 0 && <Figure label={t('overview.outstanding')} value={money(summary.outstanding)} />}
                </Stack>

                <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 2, mb: 0.5 }}>
                  {rows.length === 0 ? t('overview.empty') : t('plurals.transactions', { ns: 'common', count: rows.length })}
                </Typography>
                <List dense disablePadding sx={{ maxHeight: 320, overflow: 'auto' }}>
                  {rows.map((row) => {
                    const businessPart = Number(row.business_amount ?? 0);
                    const line = (
                      <>
                        <Typography variant="body2" color="text.secondary" sx={{ flexShrink: 0, mr: 1 }}>
                          {date(row.date)}
                        </Typography>
                        <Typography variant="body2" sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
                          {row.description}
                          {businessPart > 0 && row.status !== 'denied' && (
                            <Box component="span" sx={{ color: 'text.secondary' }}>
                              {` · ${t('summary.businessPart', { amount: money(businessPart, row.account_currency) })}`}
                            </Box>
                          )}
                        </Typography>
                        <Typography variant="body2" sx={{ flexShrink: 0, ml: 1, fontVariantNumeric: 'tabular-nums' }}>
                          {money(row.amount, row.account_currency)}
                        </Typography>
                      </>
                    );
                    return onOpenTransaction ? (
                      <ListItemButton
                        key={row.transaction_id}
                        onClick={() => onOpenTransaction(row.transaction_id)}
                        sx={{ px: 1, alignItems: 'baseline' }}
                        data-testid={`trip-summary-transaction-${row.transaction_id}`}
                      >
                        {line}
                      </ListItemButton>
                    ) : (
                      <Box
                        component="li"
                        key={row.transaction_id}
                        sx={{ display: 'flex', alignItems: 'baseline', px: 1, py: 0.5 }}
                        data-testid={`trip-summary-transaction-${row.transaction_id}`}
                      >
                        {line}
                      </Box>
                    );
                  })}
                </List>
              </>
            )}
          </>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} data-testid="trip-summary-close">{t('common:actions.close')}</Button>
      </DialogActions>
    </Dialog>
  );
}
