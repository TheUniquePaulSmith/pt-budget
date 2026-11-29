'use client';

import React, { useEffect, useState } from 'react';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  TextField,
  Typography,
} from '@mui/material';
import { Clear as ClearIcon, FlightTakeoff as TripIcon } from '@mui/icons-material';
import { useTranslation } from 'react-i18next';

import { useTripAssignSlice } from '@/contexts/useDatabaseSlices';
import type { Transaction, Trip } from '@/types/database';

interface BulkSetTripDialogProps {
  open: boolean;
  transactionIds: number[];
  /** Opened from one row's menu: names the row and starts on its current trip. */
  transaction?: Pick<Transaction, 'description' | 'trip_id'> | null;
  onClose: () => void;
}

/** Puts the selected transactions (or one row) on a trip, or takes them off theirs. */
export default function BulkSetTripDialog({ open, transactionIds, transaction = null, onClose }: BulkSetTripDialogProps) {
  const { t } = useTranslation(['transactions', 'common']);
  const { trips, assignTransactionsToTrip } = useTripAssignSlice();

  const [selected, setSelected] = useState<Trip | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const currentTripId = transaction?.trip_id ?? null;
  useEffect(() => {
    if (open) {
      setSelected(currentTripId != null ? trips.find((trip) => trip.id === currentTripId) ?? null : null);
      setError(null);
    }
    // Only when the dialog opens: a trips refresh must not reset the user's pick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const apply = async (tripId: number | null) => {
    if (transactionIds.length === 0) return;
    setLoading(true);
    setError(null);
    try {
      await assignTransactionsToTrip(transactionIds, tripId);
      onClose();
    } catch {
      setError(t('bulkTrip.setFailed'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <TripIcon />
          {t('bulkTrip.title')}
        </Box>
      </DialogTitle>

      <DialogContent>
        <Box sx={{ mb: 3 }}>
          <Typography variant="body2" color="text.secondary">
            {transaction
              ? t('bulkTrip.applyToRow', { description: transaction.description })
              : t('bulkTrip.applyTo', { count: transactionIds.length })}
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
            {t('bulkTrip.clearsProject')}
          </Typography>
          {selected?.expense_mode === 'business' && (
            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
              {t('bulkTrip.businessDefault')}
            </Typography>
          )}
        </Box>

        {error && (
          <Alert severity="error" sx={{ mb: 2 }}>
            {error}
          </Alert>
        )}

        <Autocomplete
          options={trips}
          getOptionLabel={(option) => option.name}
          value={selected}
          onChange={(_, value) => setSelected(value)}
          isOptionEqualToValue={(option, value) => option.id === value.id}
          renderInput={(params) => (
            <TextField
              {...params}
              label={t('common:fields.trip')}
              placeholder={t('bulkTrip.searchPlaceholder')}
              autoFocus
              fullWidth
              inputProps={{ ...params.inputProps, 'data-testid': 'bulk-trip-select' }}
            />
          )}
        />
      </DialogContent>

      <DialogActions>
        <Button onClick={onClose}>{t('common:actions.cancel')}</Button>
        <Button
          color="inherit"
          startIcon={<ClearIcon />}
          onClick={() => void apply(null)}
          // One row that is on no trip has nothing to take off.
          disabled={loading || (transaction !== null && currentTripId == null)}
          data-testid="bulk-trip-remove"
        >
          {t('bulkTrip.remove')}
        </Button>
        <Button
          variant="contained"
          onClick={() => void apply(selected?.id ?? null)}
          disabled={loading || !selected || selected.id === currentTripId}
          data-testid="bulk-trip-apply"
        >
          {loading ? t('common:status.saving') : t('common:actions.apply')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
