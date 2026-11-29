'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Box, Button, Chip, IconButton, Paper, Stack, Tooltip, Typography } from '@mui/material';
import { AddCircleOutline as AddIcon, PlaylistAdd as AddSelectedIcon } from '@mui/icons-material';
import type { GridColDef, GridRowSelectionModel } from '@mui/x-data-grid';
import { useTranslation } from 'react-i18next';

import AccountLabel from '@/components/accounts/AccountLabel';
import { useAccountLabels } from '@/components/accounts/useAccountLabels';
import { AppDataGrid } from '@/components/common/DataGrid/AppDataGrid';
import { useTripDetailSlice } from '@/contexts/useDatabaseSlices';
import { useFormatters } from '@/contexts/useFormatters';
import { logger } from '@/lib/logging';
import type { Trip } from '@/types/database';
import type { TripCandidateTransaction } from '@/types/tripExpenses';

import { tripDateWindow, tripExpenseErrorKey } from './tripExpensePresentation';

const log = logger.child({ component: 'TripCandidatesTable' });

const EMPTY_SELECTION: GridRowSelectionModel = { type: 'include', ids: new Set() };

export interface TripCandidatesTableProps {
  trip: Trip;
}

/**
 * Charges and refunds inside the trip's own dates that are on no trip yet,
 * one click (or one selection) away from being added. Hidden for a trip
 * without dates: the Add transactions dialog covers that case.
 */
export default function TripCandidatesTable({ trip }: TripCandidatesTableProps) {
  const { t } = useTranslation(['trips', 'common']);
  const { money, date } = useFormatters();
  const { accounts, users, transactionVersion, findTripCandidates, assignTransactionsToTrip } = useTripDetailSlice();
  const labels = useAccountLabels(accounts, users);
  const dateWindow = useMemo(() => tripDateWindow(trip), [trip]);

  const [candidates, setCandidates] = useState<TripCandidateTransaction[] | null>(null);
  const [selection, setSelection] = useState<GridRowSelectionModel>(EMPTY_SELECTION);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Re-read after every transaction change: adding a row here (or anywhere) moves it off this list.
  useEffect(() => {
    if (!dateWindow) return;
    let cancelled = false;
    findTripCandidates(dateWindow.start, dateWindow.end)
      .then((found) => {
        if (!cancelled) setCandidates(found);
      })
      .catch((loadError) => {
        log.error('Failed to load trip candidates', { operation: 'loadTripCandidates', tripId: trip.id, error: loadError });
        if (!cancelled) setCandidates([]);
      });
    return () => {
      cancelled = true;
    };
  }, [findTripCandidates, transactionVersion, trip.id, dateWindow]);

  const rows = useMemo(() => candidates ?? [], [candidates]);
  const selectedIds = useMemo(() => {
    const ids = selection.ids;
    return rows
      .map((row) => row.transaction_id)
      .filter((id) => (selection.type === 'include' ? ids.has(id) : !ids.has(id)));
  }, [rows, selection]);
  const selectedOnProject = rows.some((row) => row.project_id != null && selectedIds.includes(row.transaction_id));

  const add = async (ids: number[]) => {
    if (ids.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      await assignTransactionsToTrip(ids, trip.id);
      setSelection(EMPTY_SELECTION);
    } catch (addError) {
      setError(t(tripExpenseErrorKey(addError)));
    } finally {
      setBusy(false);
    }
  };

  const columns = useMemo<GridColDef<TripCandidateTransaction>[]>(
    () => [
      {
        field: 'date',
        headerName: t('common:fields.date'),
        minWidth: 110,
        valueFormatter: (value) => (value ? date(String(value)) : ''),
      },
      {
        field: 'description',
        headerName: t('common:fields.description'),
        flex: 1,
        minWidth: 180,
        renderCell: (params) => (
          <Stack direction="row" alignItems="center" spacing={1} sx={{ minWidth: 0 }}>
            <Typography variant="body2" noWrap>
              {params.row.description}
            </Typography>
            {params.row.project_id != null && <Chip size="small" variant="outlined" label={t('add.onProject')} />}
          </Stack>
        ),
      },
      {
        field: 'amount',
        headerName: t('common:fields.amount'),
        type: 'number',
        minWidth: 120,
        renderCell: (params) => (
          <Typography variant="body2" fontWeight={600} color={params.row.amount < 0 ? 'error.main' : 'success.main'}>
            {money(params.row.amount, params.row.account_currency)}
          </Typography>
        ),
      },
      {
        field: 'category_name',
        headerName: t('common:fields.category'),
        minWidth: 140,
        valueFormatter: (value) => (value ? String(value) : t('insights.uncategorized')),
      },
      {
        field: 'user_name',
        headerName: t('common:fields.user'),
        minWidth: 110,
        valueFormatter: (value) => (value ? String(value) : t('common:fields.none')),
      },
      {
        field: 'account_id',
        headerName: t('common:fields.account'),
        minWidth: 150,
        flex: 0.7,
        sortable: false,
        renderCell: (params) => (
          <Typography variant="body2" component="div" sx={{ minWidth: 0, maxWidth: '100%' }}>
            <AccountLabel label={labels.get(params.row.account_id)} noWrap tabIndex={params.tabIndex} />
          </Typography>
        ),
      },
      {
        field: 'actions',
        headerName: t('common:fields.actions'),
        sortable: false,
        filterable: false,
        minWidth: 80,
        renderCell: (params) => (
          <Tooltip title={t('candidates.add')}>
            <span>
              <IconButton
                size="small"
                color="primary"
                aria-label={t('candidates.addRow', { description: params.row.description })}
                onClick={() => void add([params.row.transaction_id])}
                disabled={busy}
                tabIndex={params.tabIndex}
                data-testid={`trip-candidate-add-${params.row.transaction_id}`}
              >
                <AddIcon fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>
        ),
      },
    ],
    // `add` only closes over stable callbacks and the trip id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [busy, date, labels, money, t, trip.id]
  );

  if (!dateWindow) return null;

  return (
    <Paper variant="outlined" sx={{ p: 2 }} data-testid="trip-candidates">
      <Stack direction="row" alignItems="center" sx={{ mb: 0.5, gap: 1, flexWrap: 'wrap' }}>
        <Typography variant="subtitle1" component="h2" fontWeight="bold" sx={{ flexGrow: 1 }}>
          {t('candidates.title')}
        </Typography>
        {selectedIds.length > 0 && (
          <Button
            variant="contained"
            size="small"
            startIcon={<AddSelectedIcon />}
            disabled={busy}
            onClick={() => void add(selectedIds)}
            data-testid="trip-candidates-add-selected"
          >
            {t('candidates.addSelected', { count: selectedIds.length })}
          </Button>
        )}
      </Stack>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
        {t('candidates.intro', { start: date(dateWindow.start), end: date(dateWindow.end) })}
      </Typography>
      {error && (
        <Alert severity="error" onClose={() => setError(null)} sx={{ mb: 1.5 }}>
          {error}
        </Alert>
      )}
      {selectedOnProject && (
        <Alert severity="info" sx={{ mb: 1.5 }}>
          {t('add.clearsProject')}
        </Alert>
      )}
      <Box>
        <AppDataGrid<TripCandidateTransaction>
          rows={rows}
          columns={columns}
          loading={candidates === null}
          getRowId={(row) => row.transaction_id}
          checkboxSelection
          rowSelectionModel={selection}
          onRowSelectionModelChange={setSelection}
          initialState={{ pagination: { paginationModel: { pageSize: 25, page: 0 } } }}
          emptyMessage={t('candidates.empty')}
          aria-label={t('candidates.listLabel')}
          height={420}
          sx={{
            '& .MuiDataGrid-cell': { display: 'flex', alignItems: 'center' },
            '& .MuiDataGrid-cell--textRight': { justifyContent: 'flex-end' },
          }}
        />
      </Box>
    </Paper>
  );
}
