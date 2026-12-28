'use client';

import React, { useMemo } from 'react';
import { Box, Chip, List, ListItemButton, ListItemText, Stack, Typography } from '@mui/material';
import { CheckCircleOutline, CreditCard as CardIcon, RemoveCircleOutline, Star as StarIcon } from '@mui/icons-material';
import type { GridColDef, GridRowParams } from '@mui/x-data-grid';
import { useTranslation } from 'react-i18next';

import { AppDataGrid } from '@/components/common/DataGrid/AppDataGrid';
import { useFormatters } from '@/contexts/useFormatters';
import { storedTimestampToDate } from '@/lib/formatting';
import { OWED_ACCOUNT_TYPES } from '@/lib/accountBalances';
import type { Account, AccountBalance, AccountCard, AccountFreshness, User } from '@/types/database';
import {
  accountInstitutionDisplay,
  accountTypeLabel,
  compareInstitutions,
  ownerDisplayName,
  type AccountsT,
} from './accountDisplay';

export interface AccountsGridRow {
  id: number;
  name: string;
  type: Account['type'];
  typeLabel: string;
  institution: string;
  owner: string;
  ownership: Account['ownership'];
  cards: AccountCard[];
  /** The current balance (`useAccountBalances`); null when unknown or not read yet. */
  balance: number | null;
  balanceAsOf: string | null;
  currency: string;
  isActive: boolean;
  includeInNetWorth: boolean;
  /** The dates of the account's oldest and newest transactions; null when it has none. */
  firstTransactionDate: string | null;
  latestTransactionDate: string | null;
  /** Schema v8: the date the account's imported data is complete through; null when never imported. */
  dataThrough: string | null;
  /** When the account was last imported (UTC timestamp text). */
  lastImportAt: string | null;
  account: Account;
}

export interface AccountsGridProps {
  accounts: Account[];
  users: User[];
  cardsByAccountId: Record<number, AccountCard[]>;
  selectedAccountId: number | null;
  onSelect: (accountId: number) => void;
  /** `grid` is the desktop DataGrid; `list` is the phone list. */
  variant?: 'grid' | 'list';
  height?: number | string;
  /** Schema v8: each account's last import, data-through date and transaction dates (`useAccountFreshness`). */
  freshness?: ReadonlyMap<number, AccountFreshness>;
  /** Each account's current balance (`useAccountBalances`). */
  balances?: ReadonlyMap<number, AccountBalance>;
}

export function buildAccountsGridRows(
  accounts: Account[],
  users: User[],
  cardsByAccountId: Record<number, AccountCard[]>,
  t: AccountsT,
  freshness?: ReadonlyMap<number, AccountFreshness>,
  balances?: ReadonlyMap<number, AccountBalance>
): AccountsGridRow[] {
  return accounts.map((account) => ({
    id: account.id,
    name: account.name,
    type: account.type,
    typeLabel: accountTypeLabel(account.type, t),
    institution: accountInstitutionDisplay(account),
    owner: ownerDisplayName(account, users, t),
    ownership: account.ownership,
    cards: cardsByAccountId[account.id] ?? [],
    balance: balances?.get(account.id)?.balance ?? null,
    balanceAsOf: balances?.get(account.id)?.asOf ?? null,
    currency: account.currency ?? 'USD',
    isActive: (account.is_active ?? 1) === 1,
    includeInNetWorth: (account.include_in_net_worth ?? 1) === 1,
    firstTransactionDate: freshness?.get(account.id)?.firstTransactionDate ?? null,
    latestTransactionDate: freshness?.get(account.id)?.latestTransactionDate ?? null,
    dataThrough: freshness?.get(account.id)?.dataThrough ?? null,
    lastImportAt: freshness?.get(account.id)?.lastImportAt ?? null,
    account,
  }));
}

function CardChips({ cards }: { cards: AccountCard[] }) {
  const { t } = useTranslation(['accounts', 'common']);
  if (cards.length === 0) {
    return (
      <Typography variant="caption" color="text.secondary">
        {t('grid.noCards')}
      </Typography>
    );
  }
  return (
    <Stack direction="row" spacing={0.5} sx={{ overflow: 'hidden' }}>
      {cards.map((card) => (
        <Chip
          key={card.id}
          size="small"
          variant="outlined"
          icon={<CardIcon />}
          label={`••${card.last_four}`}
          title={card.nickname ?? undefined}
        />
      ))}
    </Stack>
  );
}

type DateFormatter = (value: string | Date | null | undefined) => string;

function buildColumns(
  money: (amount: number, currency?: string | null) => string,
  date: DateFormatter,
  t: AccountsT
): GridColDef<AccountsGridRow>[] {
  return [
  { field: 'name', headerName: t('grid.columnAccount'), flex: 1.2, minWidth: 150 },
  {
    field: 'typeLabel',
    headerName: t('grid.columnType'),
    minWidth: 120,
    renderCell: (params) => (
      <Chip size="small" label={params.row.typeLabel} color={params.row.type === 'credit' ? 'secondary' : 'default'} variant="outlined" />
    ),
  },
  {
    field: 'institution',
    headerName: t('grid.columnInstitution'),
    flex: 0.9,
    minWidth: 130,
    sortComparator: (a, b) => compareInstitutions(String(a), String(b)),
  },
  {
    field: 'owner',
    headerName: t('grid.columnOwner'),
    flex: 0.8,
    minWidth: 120,
    renderCell: (params) => (
      <Typography variant="body2" noWrap>
        {params.row.ownership === 'joint' ? t('grid.ownerJoint', { owner: params.row.owner }) : params.row.owner}
      </Typography>
    ),
  },
  {
    field: 'cards',
    headerName: t('grid.columnCards'),
    sortable: false,
    filterable: false,
    flex: 1,
    minWidth: 120,
    renderCell: (params) => <CardChips cards={params.row.cards} />,
  },
  {
    field: 'currency',
    headerName: t('grid.columnCurrency'),
    width: 84,
    renderCell: (params) => <Chip size="small" variant="outlined" label={params.row.currency} />,
  },
  {
    field: 'balance',
    headerName: t('grid.columnBalance'),
    type: 'number',
    align: 'right',
    headerAlign: 'right',
    minWidth: 120,
    renderCell: (params) =>
      params.row.balance == null ? (
        <Typography variant="caption" color="text.secondary">
          {t('grid.balanceUnknown')}
        </Typography>
      ) : (
        // One line, so it fits compact rows; the date it is as of is the tooltip.
        <Typography
          variant="body2"
          noWrap
          component="span"
          sx={{ fontVariantNumeric: 'tabular-nums' }}
          color={OWED_ACCOUNT_TYPES.has(params.row.type) && params.row.balance < 0 ? 'error.main' : 'text.primary'}
          title={params.row.balanceAsOf ? t('grid.balanceAsOf', { date: date(params.row.balanceAsOf) }) : undefined}
          data-testid={`account-balance-${params.row.id}`}
        >
          {money(params.row.balance, params.row.currency)}
        </Typography>
      ),
  },
  {
    // Sorts by the oldest transaction, so the accounts with the longest history come first.
    field: 'firstTransactionDate',
    headerName: t('grid.columnTransactionDates'),
    minWidth: 200,
    valueGetter: (_, row) => row.firstTransactionDate ?? '',
    renderCell: (params) =>
      params.row.firstTransactionDate && params.row.latestTransactionDate ? (
        <Typography variant="body2" noWrap component="span" data-testid={`account-transaction-dates-${params.row.id}`}>
          {t('grid.transactionDates', {
            from: date(params.row.firstTransactionDate),
            to: date(params.row.latestTransactionDate),
          })}
        </Typography>
      ) : (
        <Typography variant="caption" color="text.secondary">
          {t('grid.noTransactions')}
        </Typography>
      ),
  },
  {
    field: 'dataThrough',
    headerName: t('grid.columnDataThrough'),
    minWidth: 130,
    valueGetter: (_, row) => row.dataThrough ?? '',
    renderCell: (params) =>
      params.row.dataThrough ? (
        <Box sx={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', height: '100%', minWidth: 0 }}>
          <Typography variant="body2" noWrap>
            {date(params.row.dataThrough)}
          </Typography>
          {params.row.lastImportAt && (
            <Typography variant="caption" color="text.secondary" noWrap>
              {t('grid.importedOn', { date: date(storedTimestampToDate(params.row.lastImportAt)) })}
            </Typography>
          )}
        </Box>
      ) : (
        <Typography variant="caption" color="text.secondary">
          {t('grid.neverImported')}
        </Typography>
      ),
  },
  {
    field: 'isActive',
    headerName: t('grid.columnActive'),
    type: 'boolean',
    width: 76,
    renderCell: (params) =>
      params.row.isActive ? (
        <CheckCircleOutline fontSize="small" color="success" titleAccess={t('grid.activeTitle')} />
      ) : (
        <RemoveCircleOutline fontSize="small" color="disabled" titleAccess={t('grid.closedTitle')} />
      ),
  },
  {
    field: 'includeInNetWorth',
    headerName: t('grid.columnNetWorth'),
    type: 'boolean',
    width: 96,
    renderCell: (params) =>
      params.row.includeInNetWorth ? (
        <StarIcon fontSize="small" color="warning" titleAccess={t('grid.countedInNetWorth')} />
      ) : (
        <Typography variant="caption" color="text.secondary">
          {t('grid.excluded')}
        </Typography>
      ),
  },
  ];
}

export default function AccountsGrid({
  accounts,
  users,
  cardsByAccountId,
  selectedAccountId,
  onSelect,
  variant = 'grid',
  height = '100%',
  freshness,
  balances,
}: AccountsGridProps) {
  const { t } = useTranslation(['accounts', 'common']);
  const { money, date } = useFormatters();
  const columns = useMemo(() => buildColumns(money, date, t), [date, money, t]);
  const rows = useMemo(
    () => buildAccountsGridRows(accounts, users, cardsByAccountId, t, freshness, balances),
    [accounts, users, cardsByAccountId, t, freshness, balances]
  );

  if (variant === 'list') {
    return (
      <List dense disablePadding data-testid="accounts-list">
        {rows.length === 0 && (
          <Typography variant="body2" color="text.secondary" sx={{ p: 2, textAlign: 'center' }}>
            {t('grid.empty')}
          </Typography>
        )}
        {rows.map((row) => (
          <ListItemButton
            key={row.id}
            divider
            selected={row.id === selectedAccountId}
            onClick={() => onSelect(row.id)}
            data-testid={`account-row-${row.id}`}
            sx={{ alignItems: 'flex-start', py: 1 }}
          >
            <ListItemText
              primary={
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0 }}>
                  <Typography variant="subtitle2" noWrap sx={{ minWidth: 0 }}>
                    {row.name}
                  </Typography>
                  {!row.isActive && <Chip size="small" label={t('common:status.closed')} />}
                  {row.balance != null && (
                    <Typography
                      variant="subtitle2"
                      noWrap
                      component="span"
                      sx={{ ml: 'auto', flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}
                      color={OWED_ACCOUNT_TYPES.has(row.type) && row.balance < 0 ? 'error.main' : 'text.primary'}
                      data-testid={`account-balance-${row.id}`}
                    >
                      {money(row.balance, row.currency)}
                    </Typography>
                  )}
                </Box>
              }
              secondary={
                <Box component="span" sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, alignItems: 'center', mt: 0.25 }}>
                  <Chip size="small" variant="outlined" label={row.typeLabel} />
                  <Typography variant="caption" color="text.secondary" component="span">
                    {row.institution !== '—' ? `${row.institution} • ` : ''}
                    {row.owner}
                    {row.cards.length > 0 ? ` • ${row.cards.map((card) => `••${card.last_four}`).join(', ')}` : ''}
                  </Typography>
                  {row.firstTransactionDate && row.latestTransactionDate && (
                    <Typography
                      variant="caption"
                      color="text.secondary"
                      component="span"
                      sx={{ width: '100%' }}
                      data-testid={`account-transaction-dates-${row.id}`}
                    >
                      {t('grid.transactionDatesLine', {
                        from: date(row.firstTransactionDate),
                        to: date(row.latestTransactionDate),
                      })}
                    </Typography>
                  )}
                  {row.dataThrough && (
                    <Typography variant="caption" color="text.secondary" component="span" sx={{ width: '100%' }}>
                      {t('grid.dataThroughLine', { date: date(row.dataThrough) })}
                    </Typography>
                  )}
                </Box>
              }
              slotProps={{ secondary: { component: 'div' } }}
            />
          </ListItemButton>
        ))}
      </List>
    );
  }

  return (
    <AppDataGrid<AccountsGridRow>
      rows={rows}
      columns={columns}
      height={height}
      // `auto`: as tall as its rows, so the page scrolls instead of the grid.
      autoHeight={height === 'auto'}
      emptyMessage={t('grid.empty')}
      hideFooter={rows.length <= 25}
      disableRowSelectionOnClick={false}
      rowSelectionModel={selectedAccountId == null ? { type: 'include', ids: new Set() } : { type: 'include', ids: new Set([selectedAccountId]) }}
      onRowClick={(params: GridRowParams<AccountsGridRow>) => onSelect(params.row.id)}
      initialState={{ sorting: { sortModel: [{ field: 'name', sort: 'asc' }] } }}
      sx={{
        '& .MuiDataGrid-row': { cursor: 'pointer' },
        '& .MuiDataGrid-row.Mui-selected': { bgcolor: 'action.selected' },
      }}
    />
  );
}
