'use client';

import React from 'react';
import type { ReactNode } from 'react';

import { Box, Chip, Tooltip, Typography } from '@mui/material';
import { CalendarMonth, CreditCard, Flag, ReceiptLong, Savings, SwapHoriz, Undo, VisibilityOff, Work } from '@mui/icons-material';
import type { GridColDef, GridValidRowModel } from '@mui/x-data-grid';

import AccountLabel from '@/components/accounts/AccountLabel';
import type { AccountLabels } from '@/lib/accountLabels';
import type { Transaction } from '@/types/database';
import {
  describeTypeDecision,
  needsTypeReview,
  presentAwaitingTransfer,
  type AwaitingTransferText,
} from '@/components/transactions/typeSourcePresentation';

/** Formats an amount in a currency; callers pass `useFormatters().money`. */
export type MoneyFormatter = (amount: number | null | undefined, currency?: string | null) => string;

export interface CurrencyColumnOptions<R> {
  headerName?: string;
  /** The currency a row's amount is in (an account's currency); defaults to the default currency. */
  currencyOf?: (row: R) => string | null | undefined;
}

export function currencyColumn<R extends { amount?: number }>(
  field: keyof R & string,
  formatMoney: MoneyFormatter,
  { headerName = 'Amount', currencyOf }: CurrencyColumnOptions<R> = {}
): GridColDef<R> {
  return {
    field,
    headerName,
    type: 'number',
    align: 'right',
    headerAlign: 'right',
    minWidth: 120,
    valueFormatter: (value, row) => formatMoney(Number(value || 0), currencyOf?.(row)),
    renderCell: (params) => {
      const amount = Number(params.value || 0);
      return (
        <Typography variant="body2" color={amount < 0 ? 'error.main' : 'success.main'} fontWeight={600}>
          {formatMoney(amount, currencyOf?.(params.row))}
        </Typography>
      );
    },
  };
}

export function dateColumn<R extends GridValidRowModel>(
  field: keyof R & string,
  headerName = 'Date',
  formatDate?: (value: string) => string
): GridColDef<R> {
  return {
    field,
    headerName,
    minWidth: 120,
    valueFormatter: (value) => {
      const raw = String(value || '');
      return raw && formatDate ? formatDate(raw) : raw;
    },
  };
}

// A transfer moves money between the household's own accounts and never has a
// category: its cell says so in muted text instead of asking for one.
export function categoryChipColumn<R extends { category_name?: string; category_color?: string; type?: string }>(
  field = 'category_name',
  { headerName = 'Category', uncategorized = 'Uncategorized', transfer = 'Transfer' }: { headerName?: string; uncategorized?: string; transfer?: string } = {}
): GridColDef<R> {
  return {
    field,
    headerName,
    minWidth: 160,
    renderCell: (params) => {
      const row = params.row;
      if (row.type === 'transfer') {
        return <Typography variant="body2" color="text.disabled" sx={{ lineHeight: 'inherit' }} data-testid="category-cell-transfer">{transfer}</Typography>;
      }
      return row.category_name ? (
        <Chip
          label={row.category_name}
          size="small"
          sx={{ bgcolor: row.category_color || 'action.selected', color: 'common.white' }}
        />
      ) : (
        <Typography variant="body2" color="text.secondary" sx={{ lineHeight: 'inherit' }}>{uncategorized}</Typography>
      );
    },
  };
}

export interface UserColumnLabels {
  headerName?: string;
  owner?: string;
  effectiveUser?: string;
  unassigned?: string;
}

export function userColumn<R extends Partial<Transaction>>({
  headerName = 'User',
  owner = 'Owner',
  effectiveUser = 'Effective user',
  unassigned = 'Unassigned',
}: UserColumnLabels = {}): GridColDef<R> {
  return {
    field: 'effective_user_name',
    headerName,
    minWidth: 140,
    flex: 0.7,
    renderCell: (params) => {
      const row = params.row;
      const tooltip = [
        row.account_owner_name ? `${owner}: ${row.account_owner_name}` : null,
        row.effective_user_name ? `${effectiveUser}: ${row.effective_user_name}` : null,
      ].filter(Boolean).join('\n');

      return (
        <Tooltip title={<span style={{ whiteSpace: 'pre-line' }}>{tooltip}</span>}>
          <Typography variant="body2" noWrap fontWeight={600} sx={{ minWidth: 0 }}>
            {row.effective_user_name || unassigned}
          </Typography>
        </Tooltip>
      );
    },
  };
}

/**
 * The account a row belongs to, as an account label: the name, the one detail
 * that tells it from a same-named account, and the details card on hover,
 * click or focus. `labels` comes from `useAccountLabels(accounts)` on the
 * page; without it (or for an account that is gone) the cell is the plain name.
 */
export function accountColumn<R extends Partial<Transaction>>({
  headerName = 'Account',
  unknownAccount = 'Unknown Account',
  labels,
}: { headerName?: string; unknownAccount?: string; labels?: AccountLabels } = {}): GridColDef<R> {
  return {
    field: 'account_name',
    headerName,
    minWidth: 160,
    flex: 0.8,
    renderCell: (params) => (
      <Typography variant="body2" component="div" sx={{ minWidth: 0, maxWidth: '100%' }}>
        <AccountLabel
          label={params.row.account_id == null ? undefined : labels?.get(params.row.account_id)}
          fallback={params.row.account_name || unknownAccount}
          noWrap
          // Only the focused cell's label is a tab stop, like every other control inside a grid cell.
          tabIndex={params.tabIndex}
        />
      </Typography>
    ),
  };
}

export function cardColumn<R extends Partial<Transaction>>({
  headerName = 'Card',
  noCard = 'No card',
}: { headerName?: string; noCard?: string } = {}): GridColDef<R> {
  return {
    field: 'card_last_four',
    headerName,
    minWidth: 110,
    flex: 0.45,
    renderCell: (params) => {
      const row = params.row;
      const label = row.card_last_four ? `••${row.card_last_four}` : noCard;
      return (
        <Tooltip title={row.card_nickname || label}>
          <Typography variant="body2" noWrap sx={{ minWidth: 0 }}>
            {label}
          </Typography>
        </Tooltip>
      );
    },
  };
}

export interface IndicatorLabels {
  headerName?: string;
  flagged?: string;
  excluded?: string;
  refund?: string;
  refundUnconfirmed?: string;
  transfer?: string;
  transferUnconfirmed?: string;
  budget?: string;
  trip?: string;
  project?: string;
  series?: string;
  card?: string;
  /** Document details saved for the row (from receipts and expense reports). */
  details?: string;
  /** Tooltip of that chip: how many document items cover the row. */
  detailsTooltip?: (count: number) => string;
}

export interface IndicatorActions {
  /** Makes the document-details chip a button that opens the row's details. */
  onDetailsClick?: (row: Transaction) => void;
  /** Where each pending transfer's other side is expected (`useAwaitingTransfers`), for its tooltip. */
  awaitingTransfers?: ReadonlyMap<number, AwaitingTransferText>;
}

export function indicatorsColumn(
  budgetedCategoryIds: Set<number>,
  labels: IndicatorLabels = {},
  actions: IndicatorActions = {}
): GridColDef<Transaction> {
  const text = {
    headerName: 'Indicators',
    flagged: 'Flagged',
    excluded: 'Excluded',
    refund: 'Refund',
    refundUnconfirmed: 'Refund?',
    transfer: 'Transfer',
    transferUnconfirmed: 'Transfer?',
    budget: 'Budget',
    trip: 'Trip',
    project: 'Project',
    series: 'Series',
    card: 'Card',
    details: 'Details',
    ...labels,
  };
  return {
    field: 'indicators',
    headerName: text.headerName,
    sortable: false,
    filterable: false,
    width: 150,
    renderCell: (params) => {
      const chips: ReactNode[] = [];
      // Review and reporting state first: these change what the totals mean.
      if (params.row.is_flagged) chips.push(<Chip key="flagged" size="small" color="warning" icon={<Flag />} label={text.flagged} />);
      if (params.row.is_excluded) chips.push(<Chip key="excluded" size="small" icon={<VisibilityOff />} label={text.excluded} />);
      // What a receipt or a report says about the row is one click away.
      const detailCount = Number(params.row.detail_count ?? 0);
      if (detailCount > 0) {
        const onDetailsClick = actions.onDetailsClick;
        chips.push(
          <Tooltip key="details" title={text.detailsTooltip ? text.detailsTooltip(detailCount) : ''}>
            <Chip
              size="small"
              color="primary"
              variant="outlined"
              icon={<ReceiptLong />}
              label={text.details}
              data-testid="indicator-details"
              onClick={onDetailsClick
                ? (event) => {
                  // The chip's click is its own: the row's double-click and selection stay out of it.
                  event.stopPropagation();
                  onDetailsClick(params.row);
                }
                : undefined}
            />
          </Tooltip>
        );
      }
      // Refund / transfer chips say how the type was decided; an automatic,
      // unconfirmed type is dashed so the user knows it can still be reviewed.
      const unconfirmed = needsTypeReview(params.row);
      const autoChipSx = unconfirmed ? { borderStyle: 'dashed' } : undefined;
      if (params.row.type === 'refund') {
        chips.push(
          <Tooltip key="refund" title={describeTypeDecision(params.row)}>
            <Chip size="small" color="success" variant="outlined" icon={<Undo />} label={unconfirmed ? text.refundUnconfirmed : text.refund} sx={autoChipSx} data-testid="indicator-refund" />
          </Tooltip>
        );
      }
      if (params.row.type === 'transfer') {
        const awaiting = presentAwaitingTransfer(params.row, actions.awaitingTransfers?.get(params.row.id));
        chips.push(
          <Tooltip key="transfer" title={awaiting?.tooltip ?? describeTypeDecision(params.row)}>
            <Chip size="small" color="info" variant="outlined" icon={<SwapHoriz />} label={awaiting?.label ?? (unconfirmed ? text.transferUnconfirmed : text.transfer)} sx={autoChipSx} data-testid="indicator-transfer" />
          </Tooltip>
        );
      }
      if (params.row.category_id && budgetedCategoryIds.has(params.row.category_id)) chips.push(<Chip key="budget" size="small" icon={<Savings />} label={text.budget} />);
      if (params.row.trip_id) chips.push(<Chip key="trip" size="small" icon={<CalendarMonth />} label={text.trip} />);
      if (params.row.project_id) chips.push(<Chip key="project" size="small" icon={<Work />} label={text.project} />);
      if (params.row.series_id) chips.push(<Chip key="series" size="small" icon={<CalendarMonth />} label={text.series} />);
      if (params.row.card_id) chips.push(<Chip key="card" size="small" icon={<CreditCard />} label={text.card} />);
      return <Box sx={{ display: 'flex', gap: 0.5, overflow: 'hidden' }}>{chips}</Box>;
    },
  };
}
