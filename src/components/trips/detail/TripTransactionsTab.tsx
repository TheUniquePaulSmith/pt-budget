'use client';

import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  IconButton,
  Menu,
  MenuItem,
  Paper,
  Stack,
  Tooltip,
  Typography,
} from '@mui/material';
import {
  Add as AddIcon,
  Business as BusinessIcon,
  CallSplit as SplitIcon,
  Category as CategoryIcon,
  EditNote as CommentIcon,
  LinkOff as RemoveIcon,
  MoreVert as MoreIcon,
  Person as PersonalIcon,
  Flag as StatusIcon,
  Storefront as CompanyIcon,
} from '@mui/icons-material';
import type { GridColDef, GridRowSelectionModel } from '@mui/x-data-grid';
import { useTranslation } from 'react-i18next';

import AccountLabel from '@/components/accounts/AccountLabel';
import { useAccountLabels } from '@/components/accounts/useAccountLabels';
import { AppDataGrid } from '@/components/common/DataGrid/AppDataGrid';
import { useLongPress } from '@/components/common/DataGrid/useLongPress';
import BulkSetCategoryDialog from '@/components/transactions/BulkSetCategoryDialog';
import BulkSetCompanyDialog from '@/components/transactions/BulkSetCompanyDialog';
import TransactionCommentDialog from '@/components/transactions/TransactionCommentDialog';
import TransactionRowActionsMenu, {
  type HideableRowAction,
  type RowMenuContextAction,
} from '@/components/transactions/TransactionRowActionsMenu';
import { useTransactionQuickActionsSlice, useTripDetailSlice } from '@/contexts/useDatabaseSlices';
import { useFormatters } from '@/contexts/useFormatters';
import { logger } from '@/lib/logging';
import { fullBusinessAmount } from '@/lib/tripInsights';
import type { Transaction, Trip } from '@/types/database';
import type { TripInsightRow, TripReimbursementStatus } from '@/types/tripExpenses';
import { TRIP_REIMBURSEMENT_STATUSES } from '@/types/tripExpenses';

import AddTripTransactionsDialog from './AddTripTransactionsDialog';
import TripCandidatesTable from './TripCandidatesTable';
import TripSplitDialog from './TripSplitDialog';
import { reimbursementStatusColor, tripExpenseErrorKey } from './tripExpensePresentation';

const log = logger.child({ component: 'TripTransactionsTab' });

const EMPTY_SELECTION: GridRowSelectionModel = { type: 'include', ids: new Set() };

/** Already this trip's rows: moving them to a trip or a subscription belongs to the Transactions page. */
const HIDDEN_ROW_ACTIONS: readonly HideableRowAction[] = ['trip', 'series'];

type RowMenuState = {
  anchorEl?: HTMLElement | null;
  anchorPosition?: { top: number; left: number } | null;
  transaction: Transaction;
};

/** The personal part of a row in its account currency (money out positive, a refund negative). */
function personalAmount(row: TripInsightRow): number {
  if (row.type === 'refund') return -row.amount;
  if (row.type !== 'expense') return 0;
  const business = row.status === 'denied' ? 0 : row.business_amount ?? 0;
  return Math.round((-row.amount - business) * 100) / 100;
}

export interface TripTransactionsTabProps {
  trip: Trip;
  rows: TripInsightRow[];
}

export default function TripTransactionsTab({ trip, rows }: TripTransactionsTabProps) {
  const { t } = useTranslation(['trips', 'transactions', 'common']);
  const { money, date } = useFormatters();
  const { accounts, users, assignTransactionsToTrip, setTripAllocations, setTripReimbursementStatus, getTransactionById } =
    useTripDetailSlice();
  const { setTransactionComment } = useTransactionQuickActionsSlice();
  const labels = useAccountLabels(accounts, users);
  const hasBusiness = (trip.expense_mode ?? 'personal') !== 'personal';

  const [selection, setSelection] = useState<GridRowSelectionModel>(EMPTY_SELECTION);
  const [splitRow, setSplitRow] = useState<TripInsightRow | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [statusAnchor, setStatusAnchor] = useState<HTMLElement | null>(null);
  const [rowMenu, setRowMenu] = useState<RowMenuState | null>(null);
  const [commentRow, setCommentRow] = useState<TripInsightRow | null>(null);
  const [bulkLabel, setBulkLabel] = useState<'category' | 'company' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const selectedRows = useMemo(() => {
    const ids = selection.ids;
    return rows.filter((row) => (selection.type === 'include' ? ids.has(row.transaction_id) : !ids.has(row.transaction_id)));
  }, [rows, selection]);
  const selectedExpenses = selectedRows.filter((row) => row.type === 'expense' && row.amount < 0);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      setSelection(EMPTY_SELECTION);
    } catch (runError) {
      setError(t(tripExpenseErrorKey(runError)));
    } finally {
      setBusy(false);
    }
  };

  const markAll = (business: boolean) =>
    run(() =>
      setTripAllocations(
        selectedExpenses.map((row) => ({
          transactionId: row.transaction_id,
          businessAmount: business ? fullBusinessAmount(row.amount) : 0,
        }))
      )
    );

  const setStatus = (status: TripReimbursementStatus) => {
    setStatusAnchor(null);
    void run(() => setTripReimbursementStatus(selectedExpenses.map((row) => row.transaction_id), status));
  };

  const remove = (ids: number[]) => run(() => assignTransactionsToTrip(ids, null));

  // The row menu is the Transactions page's, so it works on the full row: read it when the menu opens.
  // Only the latest request opens it, so two quick right-clicks cannot show the first row at the second's place.
  const rowMenuRequest = useRef(0);
  const openRowMenu = useCallback(
    async (transactionId: number, anchor: Omit<RowMenuState, 'transaction'>) => {
      const request = ++rowMenuRequest.current;
      try {
        const transaction = await getTransactionById(transactionId);
        if (transaction && request === rowMenuRequest.current) setRowMenu({ ...anchor, transaction });
      } catch (err) {
        log.error('Failed to load the row for its menu', { operation: 'openRowMenu', transactionId, error: err });
        if (request === rowMenuRequest.current) setError(t('errors.loadFailed'));
      }
    },
    [getTransactionById, t]
  );
  const handleRowContextMenu = (event: React.MouseEvent<HTMLElement>) => {
    const rowId = Number(event.currentTarget.getAttribute('data-id'));
    if (!Number.isFinite(rowId)) return;
    event.preventDefault();
    void openRowMenu(rowId, { anchorPosition: { top: event.clientY, left: event.clientX } });
  };
  const longPressHandlers = useLongPress(({ target, clientX, clientY }) => {
    const rowId = Number(target.getAttribute('data-id'));
    if (Number.isFinite(rowId)) void openRowMenu(rowId, { anchorPosition: { top: clientY, left: clientX } });
  });

  const contextActions = useMemo<RowMenuContextAction[]>(() => {
    const rowFor = (transaction: Transaction) => rows.find((row) => row.transaction_id === transaction.id) ?? null;
    return [
      {
        key: 'split',
        label: t('transactions.split'),
        icon: <SplitIcon fontSize="small" />,
        visible: (transaction) =>
          hasBusiness && transaction.type === 'expense' && transaction.amount < 0 && rowFor(transaction) !== null,
        onSelect: (transaction) => setSplitRow(rowFor(transaction)),
        testId: 'row-action-trip-split',
      },
      {
        key: 'remove',
        label: t('transactions.remove'),
        icon: <RemoveIcon fontSize="small" />,
        onSelect: (transaction) => void remove([transaction.id]),
        testId: 'row-action-trip-remove',
      },
    ];
    // `remove` only closes over stable callbacks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasBusiness, rows, t]);

  const columns = useMemo<GridColDef<TripInsightRow>[]>(() => {
    const list: GridColDef<TripInsightRow>[] = [
      {
        field: 'date',
        headerName: t('common:fields.date'),
        minWidth: 110,
        valueFormatter: (value) => (value ? date(String(value)) : ''),
      },
      { field: 'description', headerName: t('common:fields.description'), flex: 1, minWidth: 180 },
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
        field: 'user_name',
        headerName: t('common:fields.user'),
        minWidth: 110,
        valueFormatter: (value) => (value ? String(value) : t('common:fields.none')),
      },
      {
        field: 'category_name',
        headerName: t('common:fields.category'),
        minWidth: 140,
        renderCell: (params) =>
          params.row.category_name ? (
            <Chip
              size="small"
              label={params.row.category_name}
              sx={{ bgcolor: params.row.category_color || 'action.selected', color: 'common.white' }}
            />
          ) : (
            <Typography variant="body2" color="text.secondary">
              {t('insights.uncategorized')}
            </Typography>
          ),
      },
      {
        field: 'company_name',
        headerName: t('common:fields.company'),
        minWidth: 130,
        flex: 0.5,
        valueGetter: (_value, row) => row.company_name ?? '',
      },
      {
        field: 'comment',
        headerName: t('common:fields.comment'),
        minWidth: 150,
        flex: 0.7,
        valueGetter: (_value, row) => row.comment ?? '',
        renderCell: (params) =>
          params.row.comment ? (
            <Typography
              variant="body2"
              noWrap
              title={params.row.comment}
              data-testid={`trip-row-comment-${params.row.transaction_id}`}
            >
              {params.row.comment}
            </Typography>
          ) : null,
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
    ];
    if (hasBusiness) {
      list.push(
        {
          field: 'business_amount',
          headerName: t('transactions.business'),
          type: 'number',
          minWidth: 110,
          renderCell: (params) =>
            (params.row.business_amount ?? 0) > 0 ? (
              <Typography
                variant="body2"
                sx={params.row.status === 'denied' ? { textDecoration: 'line-through' } : undefined}
                data-testid={`trip-row-business-${params.row.transaction_id}`}
              >
                {money(params.row.business_amount, params.row.account_currency)}
              </Typography>
            ) : (
              <Typography variant="body2" color="text.secondary">
                —
              </Typography>
            ),
        },
        {
          field: 'personal',
          headerName: t('transactions.personal'),
          type: 'number',
          minWidth: 110,
          valueGetter: (_value, row) => personalAmount(row),
          renderCell: (params) => (
            <Typography variant="body2" data-testid={`trip-row-personal-${params.row.transaction_id}`}>
              {money(personalAmount(params.row), params.row.account_currency)}
            </Typography>
          ),
        },
        {
          field: 'status',
          headerName: t('transactions.status'),
          minWidth: 120,
          renderCell: (params) =>
            params.row.status && (params.row.business_amount ?? 0) > 0 ? (
              <Chip
                size="small"
                color={reimbursementStatusColor(params.row.status)}
                label={t(`reimbursementStatus.${params.row.status}`)}
              />
            ) : null,
        }
      );
    }
    list.push({
      field: 'actions',
      headerName: t('common:fields.actions'),
      sortable: false,
      filterable: false,
      minWidth: hasBusiness ? 160 : 130,
      renderCell: (params) => (
        <Box sx={{ display: 'flex', alignItems: 'center', height: '100%' }}>
          <Tooltip title={t('transactions:report.editComment')}>
            <IconButton
              size="small"
              aria-label={t('transactions.commentRow', { description: params.row.description })}
              onClick={() => setCommentRow(params.row)}
              tabIndex={params.tabIndex}
              data-testid={`trip-row-comment-button-${params.row.transaction_id}`}
            >
              <CommentIcon fontSize="small" />
            </IconButton>
          </Tooltip>
          {hasBusiness && params.row.type === 'expense' && params.row.amount < 0 && (
            <Tooltip title={t('transactions.split')}>
              <IconButton
                size="small"
                aria-label={t('transactions.splitRow', { description: params.row.description })}
                onClick={() => setSplitRow(params.row)}
                tabIndex={params.tabIndex}
                data-testid={`trip-row-split-${params.row.transaction_id}`}
              >
                <SplitIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          )}
          <Tooltip title={t('transactions.remove')}>
            <IconButton
              size="small"
              aria-label={t('transactions.removeRow', { description: params.row.description })}
              onClick={() => void remove([params.row.transaction_id])}
              tabIndex={params.tabIndex}
            >
              <RemoveIcon fontSize="small" />
            </IconButton>
          </Tooltip>
          <Tooltip title={t('transactions:report.moreActions')}>
            <IconButton
              size="small"
              aria-label={t('transactions.moreRow', { description: params.row.description })}
              aria-haspopup="menu"
              onClick={(event) => void openRowMenu(params.row.transaction_id, { anchorEl: event.currentTarget })}
              tabIndex={params.tabIndex}
              data-testid={`trip-row-more-${params.row.transaction_id}`}
            >
              <MoreIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        </Box>
      ),
    });
    // The money first, so the split stays in view on narrow screens; who and where after it.
    const order = [
      'date', 'description', 'amount', 'business_amount', 'personal', 'status',
      'category_name', 'company_name', 'comment', 'user_name', 'account_id', 'actions',
    ];
    return [...list].sort((a, b) => order.indexOf(a.field) - order.indexOf(b.field));
    // `remove` only closes over stable callbacks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date, hasBusiness, labels, money, openRowMenu, t]);

  return (
    <Stack spacing={2}>
      {error && (
        <Alert severity="error" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}
      <Paper variant="outlined" sx={{ p: 2 }} data-testid="trip-linked-transactions">
        <Stack direction="row" alignItems="center" sx={{ mb: 1.5, gap: 1, flexWrap: 'wrap' }}>
          <Typography variant="subtitle1" component="h2" fontWeight="bold" sx={{ flexGrow: 1 }}>
            {t('transactions.title', { count: rows.length })}
          </Typography>
          <Button variant="contained" startIcon={<AddIcon />} onClick={() => setAddOpen(true)} data-testid="trip-add-transactions">
            {t('transactions.add')}
          </Button>
        </Stack>
        {hasBusiness && (
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
            {trip.expense_mode === 'business' ? t('transactions.helpBusiness') : t('transactions.helpMixed')}
          </Typography>
        )}

        {selectedRows.length > 0 && (
          <Stack
            direction="row"
            alignItems="center"
            data-testid="trip-bulk-actions"
            sx={{ mb: 1.5, p: 1, gap: 1, flexWrap: 'wrap', bgcolor: 'action.hover', borderRadius: 1 }}
          >
            <Typography variant="body2" sx={{ mr: 1 }}>
              {t('transactions.selected', { count: selectedRows.length })}
            </Typography>
            {hasBusiness && (
              <>
                <Button
                  size="small"
                  startIcon={<BusinessIcon />}
                  disabled={busy || selectedExpenses.length === 0}
                  onClick={() => void markAll(true)}
                  data-testid="trip-bulk-business"
                >
                  {t('transactions.allBusiness')}
                </Button>
                <Button
                  size="small"
                  startIcon={<PersonalIcon />}
                  disabled={busy || selectedExpenses.length === 0}
                  onClick={() => void markAll(false)}
                  data-testid="trip-bulk-personal"
                >
                  {t('transactions.allPersonal')}
                </Button>
                <Button
                  size="small"
                  startIcon={<StatusIcon />}
                  disabled={busy || selectedExpenses.length === 0}
                  onClick={(event) => setStatusAnchor(event.currentTarget)}
                  aria-haspopup="menu"
                  data-testid="trip-bulk-status"
                >
                  {t('transactions.setStatus')}
                </Button>
                <Menu anchorEl={statusAnchor} open={statusAnchor !== null} onClose={() => setStatusAnchor(null)}>
                  {TRIP_REIMBURSEMENT_STATUSES.map((status) => (
                    <MenuItem key={status} onClick={() => setStatus(status)}>
                      {t(`reimbursementStatus.${status}`)}
                    </MenuItem>
                  ))}
                </Menu>
              </>
            )}
            <Button
              size="small"
              startIcon={<CategoryIcon />}
              disabled={busy}
              onClick={() => setBulkLabel('category')}
              data-testid="trip-bulk-category"
            >
              {t('transactions:bulkBar.setCategory')}
            </Button>
            <Button
              size="small"
              startIcon={<CompanyIcon />}
              disabled={busy}
              onClick={() => setBulkLabel('company')}
              data-testid="trip-bulk-company"
            >
              {t('transactions:bulkBar.setCompany')}
            </Button>
            <Button
              size="small"
              color="error"
              startIcon={<RemoveIcon />}
              disabled={busy}
              onClick={() => void remove(selectedRows.map((row) => row.transaction_id))}
              data-testid="trip-bulk-remove"
            >
              {t('transactions.removeSelected')}
            </Button>
          </Stack>
        )}

        <AppDataGrid<TripInsightRow>
          rows={rows}
          columns={columns}
          getRowId={(row) => row.transaction_id}
          checkboxSelection
          rowSelectionModel={selection}
          onRowSelectionModelChange={setSelection}
          initialState={{ pagination: { paginationModel: { pageSize: 25, page: 0 } } }}
          emptyMessage={t('transactions.empty')}
          height={560}
          // Right-click (desktop) and long-press (touch) open the row menu, like the Transactions page.
          slotProps={{ row: { onContextMenu: handleRowContextMenu, ...longPressHandlers } }}
          getRowClassName={(params) => (params.row.is_excluded ? 'trip-row--excluded' : '')}
          // Custom cells (amounts, the account label) sit on the row's centre line like the chips.
          sx={{
            '& .MuiDataGrid-cell': { display: 'flex', alignItems: 'center' },
            '& .MuiDataGrid-cell--textRight': { justifyContent: 'flex-end' },
            '& .trip-row--excluded': { opacity: 0.55 },
          }}
        />
      </Paper>

      <TripCandidatesTable trip={trip} />

      {splitRow && <TripSplitDialog row={splitRow} onClose={() => setSplitRow(null)} />}
      {addOpen && <AddTripTransactionsDialog trip={trip} onClose={() => setAddOpen(false)} />}

      <TransactionRowActionsMenu
        anchorEl={rowMenu?.anchorEl ?? null}
        anchorPosition={rowMenu?.anchorPosition ?? null}
        transaction={rowMenu?.transaction ?? null}
        onClose={() => setRowMenu(null)}
        hiddenActions={HIDDEN_ROW_ACTIONS}
        contextActions={contextActions}
      />
      <TransactionCommentDialog
        open={commentRow !== null}
        initialComment={commentRow?.comment}
        onClose={() => setCommentRow(null)}
        onSave={async (comment) => {
          if (commentRow) await setTransactionComment(commentRow.transaction_id, comment);
        }}
      />
      <BulkSetCategoryDialog
        open={bulkLabel === 'category'}
        transactionIds={selectedRows.map((row) => row.transaction_id)}
        onClose={() => setBulkLabel(null)}
      />
      <BulkSetCompanyDialog
        open={bulkLabel === 'company'}
        transactionIds={selectedRows.map((row) => row.transaction_id)}
        onClose={() => setBulkLabel(null)}
      />
    </Stack>
  );
}
