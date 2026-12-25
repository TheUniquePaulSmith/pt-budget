'use client';

import React, { useMemo, useState } from 'react';
import {
  Box,
  Chip,
  Collapse,
  Button,
  IconButton,
  Tooltip,
  Typography,
} from '@mui/material';
import {
  CheckCircleOutline as ConfirmIcon,
  Edit as EditIcon,
  EventBusy as StoppedIcon,
  ExpandLess as ExpandLessIcon,
  ExpandMore as ExpandMoreIcon,
  ReceiptLong as ViewIcon,
  Restore as RestoreIcon,
  VisibilityOff as IgnoreIcon,
} from '@mui/icons-material';
import type { GridColDef } from '@mui/x-data-grid';
import { useTranslation } from 'react-i18next';

import { AppDataGrid } from '@/components/common/DataGrid/AppDataGrid';
import { cardColumn } from '@/components/common/DataGrid/columns';
import { useFormatters } from '@/contexts/useFormatters';
import { DEFAULT_POSTING_GRACE_DAYS, dueConfirmation, type DueConfirmation } from '@/lib/accountFreshness';
import { todayLocalISO } from '@/lib/dateOnly';
import { hasPaymentInWindow, seriesDueDate } from '@/lib/notificationService';
import { seriesLapse } from '@/lib/seriesLapse';
import type { AccountFreshness, RecurringSeries } from '@/types/database';

/**
 * Whether an active series' charge is late, by the payment alert's rule: the
 * due date is its `due_day` in the current cycle (else `next_expected_date`),
 * and a payment within half a cycle of it counts. 'confirmed' once the
 * account's imports run past the due date (plus the grace) without it,
 * 'unconfirmed' while they do not reach that far yet (schema v8).
 */
function overdueState(
  series: RecurringSeries,
  freshness: ReadonlyMap<number, AccountFreshness> | undefined,
  graceDays: number
): DueConfirmation {
  if (series.status !== 'active') return 'not_due';
  const today = todayLocalISO();
  // No lead time: the latest due date on or before today is the one that can be late.
  const dueDate = seriesDueDate(series, today, 0);
  if (!dueDate) return 'not_due';
  const lastPayment = series.last_seen_date ? [{ series_id: series.id, date: series.last_seen_date }] : [];
  if (hasPaymentInWindow(lastPayment, series.id, series.cadence, dueDate, today)) return 'not_due';
  const account = series.latest_account_id == null ? undefined : freshness?.get(series.latest_account_id);
  return dueConfirmation(dueDate, account, today, graceDays);
}

/** The last charge of an active series that looks stopped (`seriesLapse`), else null. */
function stoppedSince(
  series: RecurringSeries,
  freshness: ReadonlyMap<number, AccountFreshness> | undefined,
  graceDays: number
): string | null {
  if (series.status !== 'active') return null;
  const account = series.latest_account_id == null ? undefined : freshness?.get(series.latest_account_id);
  return seriesLapse(series, account?.dataThrough ?? null, todayLocalISO(), graceDays)?.lastPaid ?? null;
}

interface SeriesTableProps {
  title: string;
  series: RecurringSeries[];
  emptyMessage?: string;
  onConfirm?: (series: RecurringSeries) => void;
  onIgnore?: (series: RecurringSeries) => void;
  onRestore?: (series: RecurringSeries) => void;
  /** Offered on a series that looks stopped. */
  onStopped?: (series: RecurringSeries) => void;
  onEdit: (series: RecurringSeries) => void;
  onViewTransactions: (series: RecurringSeries) => void;
  collapsible?: boolean;
  defaultExpanded?: boolean;
  /** Schema v8: how far each account's imports go, so a charge is only "Overdue" once an import should show it. */
  freshness?: ReadonlyMap<number, AccountFreshness>;
  graceDays?: number;
  /** The label of an account, for the "not confirmed" tooltip. */
  accountName?: (accountId: number) => string;
}

const SeriesTable: React.FC<SeriesTableProps> = ({
  title,
  series,
  emptyMessage,
  onConfirm,
  onIgnore,
  onRestore,
  onStopped,
  onEdit,
  onViewTransactions,
  collapsible = true,
  defaultExpanded = true,
  freshness,
  graceDays = DEFAULT_POSTING_GRACE_DAYS,
  accountName,
}) => {
  const { t } = useTranslation('subscriptions');
  const { money, date } = useFormatters();
  const [expanded, setExpanded] = useState(defaultExpanded);

  const columns = useMemo<GridColDef<RecurringSeries>[]>(() => {
    // A series' expected amount and total are cross-transaction figures: default currency.
    const formatAmount = (row: RecurringSeries): string => {
      if (row.expected_amount == null) return '—';
      const formatted = money(row.expected_amount);
      return row.amount_is_variable ? t('seriesTable.variesAmount', { amount: formatted }) : formatted;
    };

    return [
      {
        field: 'name',
        headerName: t('seriesTable.columnName'),
        flex: 1.2,
        minWidth: 170,
        renderCell: (params) => (
          <Typography variant="body2" fontWeight={600} noWrap>
            {params.row.name}
          </Typography>
        ),
      },
      {
        field: 'company_name',
        headerName: t('seriesTable.columnMerchant'),
        flex: 1,
        minWidth: 140,
        valueGetter: (_, row) => row.company_name || '—',
      },
      cardColumn<RecurringSeries>({ headerName: t('columns.card'), noCard: t('columns.noCard') }),
      {
        field: 'cadence',
        headerName: t('seriesTable.columnCadence'),
        width: 150,
        renderCell: (params) => (
          <Chip
            label={t(`cadence.${params.row.cadence}`)}
            size="small"
            color={params.row.cadence === 'irregular' ? 'default' : 'primary'}
            variant="outlined"
          />
        ),
      },
      {
        field: 'expected_amount',
        headerName: t('seriesTable.columnAmount'),
        width: 150,
        align: 'right',
        headerAlign: 'right',
        renderCell: (params) => formatAmount(params.row),
      },
      {
        field: 'last_seen_date',
        headerName: t('seriesTable.columnLastPaid'),
        width: 115,
        valueGetter: (_, row) => row.last_seen_date || '—',
      },
      {
        field: 'next_expected_date',
        headerName: t('seriesTable.columnNextExpected'),
        width: 220,
        renderCell: (params) => {
          const stopped = stoppedSince(params.row, freshness, graceDays);
          const state = stopped ? 'not_due' : overdueState(params.row, freshness, graceDays);
          const accountId = params.row.latest_account_id;
          const through = accountId == null ? null : freshness?.get(accountId)?.dataThrough;
          return (
            <Box display="flex" alignItems="center" gap={1}>
              {params.row.next_expected_date || '—'}
              {stopped && (
                <Tooltip title={t('seriesTable.possiblyStoppedHelp', { date: date(stopped) })}>
                  <Chip
                    label={t('seriesTable.possiblyStopped')}
                    size="small"
                    color="warning"
                    variant="outlined"
                    data-testid={`series-possibly-stopped-${params.row.id}`}
                  />
                </Tooltip>
              )}
              {state === 'confirmed' && <Chip label={t('seriesTable.overdue')} size="small" color="warning" />}
              {state === 'unconfirmed' && (
                <Tooltip
                  title={t('seriesTable.notConfirmedHelp', {
                    account: accountId == null ? '' : (accountName?.(accountId) ?? ''),
                    date: through ? date(through) : '',
                  })}
                >
                  <Chip
                    label={t('seriesTable.notConfirmed')}
                    size="small"
                    color="warning"
                    variant="outlined"
                    data-testid={`series-not-confirmed-${params.row.id}`}
                  />
                </Tooltip>
              )}
            </Box>
          );
        },
      },
      {
        field: 'is_autopay',
        headerName: t('seriesTable.columnPayment'),
        width: 130,
        valueGetter: (_, row) =>
          row.is_autopay ? t('seriesTable.autopay') : row.due_day ? t('seriesTable.manualDayValue', { day: row.due_day }) : t('seriesTable.manual'),
        renderCell: (params) => (
          <Chip
            label={
              params.row.is_autopay
                ? t('seriesTable.autopay')
                : params.row.due_day
                  ? t('seriesTable.manualDay', { day: params.row.due_day })
                  : t('seriesTable.manual')
            }
            size="small"
            color={params.row.is_autopay ? 'success' : 'default'}
            variant="outlined"
            data-testid={`series-payment-${params.row.id}`}
          />
        ),
      },
      {
        field: 'transaction_count',
        headerName: t('seriesTable.columnCharges'),
        width: 100,
        align: 'right',
        headerAlign: 'right',
        valueGetter: (_, row) => row.transaction_count ?? 0,
      },
      {
        field: 'total_spent',
        headerName: t('seriesTable.columnTotalSpent'),
        width: 130,
        align: 'right',
        headerAlign: 'right',
        renderCell: (params) =>
          params.row.total_spent != null ? money(params.row.total_spent) : '—',
      },
      {
        field: 'actions',
        headerName: t('seriesTable.columnActions'),
        width: 180,
        align: 'right',
        headerAlign: 'right',
        sortable: false,
        filterable: false,
        renderCell: (params) => (
          <Box display="flex" justifyContent="flex-end">
            {onConfirm && (
              <Tooltip title={t('seriesTable.confirmTooltip')}>
                <IconButton size="small" color="success" onClick={() => onConfirm(params.row)}>
                  <ConfirmIcon fontSize="small" />
                </IconButton>
              </Tooltip>
            )}
            {onStopped && stoppedSince(params.row, freshness, graceDays) && (
              <Tooltip title={t('seriesTable.stoppedTooltip')}>
                <IconButton
                  size="small"
                  color="warning"
                  onClick={() => onStopped(params.row)}
                  data-testid={`series-stopped-${params.row.id}`}
                >
                  <StoppedIcon fontSize="small" />
                </IconButton>
              </Tooltip>
            )}
            {onIgnore && (
              <Tooltip title={t('seriesTable.ignoreTooltip')}>
                <IconButton size="small" onClick={() => onIgnore(params.row)}>
                  <IgnoreIcon fontSize="small" />
                </IconButton>
              </Tooltip>
            )}
            {onRestore && (
              <Tooltip title={t('seriesTable.restoreTooltip')}>
                <IconButton size="small" color="primary" onClick={() => onRestore(params.row)}>
                  <RestoreIcon fontSize="small" />
                </IconButton>
              </Tooltip>
            )}
            <Tooltip title={t('seriesTable.editTooltip')}>
              <IconButton size="small" onClick={() => onEdit(params.row)}>
                <EditIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            <Tooltip title={t('seriesTable.viewTransactionsTooltip')}>
              <IconButton size="small" onClick={() => onViewTransactions(params.row)}>
                <ViewIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          </Box>
        ),
      },
    ];
  }, [accountName, date, freshness, graceDays, money, onConfirm, onIgnore, onRestore, onStopped, onEdit, onViewTransactions, t]);

  if (series.length === 0 && !emptyMessage) {
    return null;
  }

  const hasTitle = title.trim().length > 0;

  return (
    <Box mb={4}>
      {hasTitle && (
        collapsible ? (
          <Button
            size="small"
            onClick={() => setExpanded((value) => !value)}
            endIcon={expanded ? <ExpandLessIcon /> : <ExpandMoreIcon />}
            sx={{ mb: 1, px: 0, justifyContent: 'flex-start' }}
          >
            <Typography variant="h6" component="span">
              {title}
            </Typography>
          </Button>
        ) : (
          <Typography variant="h6" gutterBottom>
            {title}
          </Typography>
        )
      )}
      <Collapse in={!collapsible || expanded}>
        {series.length === 0 ? (
          <Typography variant="body2" color="text.secondary">
            {emptyMessage}
          </Typography>
        ) : (
          <AppDataGrid
            rows={series}
            columns={columns}
            height={Math.min(series.length * 52 + 72, 560)}
            hideFooter
            disableVirtualization={process.env.NODE_ENV === 'test'}
          />
        )}
      </Collapse>
    </Box>
  );
};

export default SeriesTable;
