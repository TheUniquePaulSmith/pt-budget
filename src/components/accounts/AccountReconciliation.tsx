'use client';

/**
 * The Reconciliation view of the Accounts page: every checking, savings and
 * credit account against its statements, one year at a time
 * (src/lib/reconciliationOverview.ts). A checked month opens the transactions
 * of its period; a month without a statement opens the quick entry. A table
 * on desktop, one card of twelve months per account on a phone.
 */

import React, { useMemo, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  ButtonBase,
  Chip,
  IconButton,
  MenuItem,
  Paper,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Tooltip,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import {
  Add as AddIcon,
  CheckCircle as ReconciledIcon,
  CheckCircleOutline as CoveredIcon,
  ChevronRight as OpenIcon,
  ErrorOutline as DifferenceIcon,
  FlagOutlined as BaselineIcon,
} from '@mui/icons-material';
import { useTranslation } from 'react-i18next';

import { useReconciliationData } from '@/contexts/useDatabaseSlices';
import { useFormatters } from '@/contexts/useFormatters';
import { accountLabelText } from '@/lib/accountLabels';
import { todayLocalISO } from '@/lib/dateOnly';
import {
  buildReconciliationOverview,
  reconciliationYears,
  suggestStatementDate,
  type ReconciliationCell,
  type ReconciliationRow,
} from '@/lib/reconciliationOverview';
import type { Account, StatementBalanceEntry, User } from '@/types/database';
import AccountLabel from './AccountLabel';
import StatementEntryDialog from './StatementEntryDialog';
import StatementPeriodDialog from './StatementPeriodDialog';
import { useAccountLabels } from './useAccountLabels';

export interface AccountReconciliationProps {
  /** In the order to show them. */
  accounts: Account[];
  users: User[];
  /** Shows the account's own page, where statements are edited and deleted. */
  onOpenAccount: (accountId: number) => void;
}

interface EntryTarget {
  accountId: number;
  date: string;
  /** Null for the starting balance, which has no month in the row to go on from. */
  month: string | null;
}

const NEEDS_NOTHING = new Set<ReconciliationCell['status']>(['none', 'future']);

export default function AccountReconciliation({ accounts, users, onOpenAccount }: AccountReconciliationProps) {
  const { t } = useTranslation(['accounts', 'common']);
  const { money, date, month: monthName, shortMonth } = useFormatters();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('md'));
  const { data, failed, addStatementBalance, getStatementPeriodTransactions } = useReconciliationData();
  const labels = useAccountLabels(accounts, users);

  const today = todayLocalISO();
  const [year, setYear] = useState(() => Number(today.slice(0, 4)));
  const [periodEntry, setPeriodEntry] = useState<StatementBalanceEntry | null>(null);
  const [entryTarget, setEntryTarget] = useState<EntryTarget | null>(null);

  const accountById = useMemo(() => new Map(accounts.map((account) => [account.id, account])), [accounts]);
  const ordered = useMemo(() => {
    const byId = new Map((data ?? []).map((entry) => [entry.account_id, entry]));
    return accounts.flatMap((account) => byId.get(account.id) ?? []);
  }, [accounts, data]);
  const years = useMemo(() => reconciliationYears(ordered, today), [ordered, today]);
  const overview = useMemo(() => buildReconciliationOverview(ordered, year, today), [ordered, year, today]);

  const labelOf = (accountId: number) => accountLabelText(labels, accountId, accountById.get(accountId)?.name ?? '');
  const entriesOf = (accountId: number) => ordered.find((account) => account.account_id === accountId)?.entries ?? [];

  const openEntry = (accountId: number, month: string) =>
    setEntryTarget({ accountId, month, date: suggestStatementDate(entriesOf(accountId), month, today) });
  /** The account's next month without a statement, after the one being entered. */
  const nextMissing = (target: EntryTarget) =>
    overview.rows
      .find((row) => row.accountId === target.accountId)
      ?.cells.find((cell) => cell.status === 'missing' && (target.month == null || cell.month > target.month))?.month;

  const statusText = (cell: ReconciliationCell, currency: string): string => {
    switch (cell.status) {
      case 'reconciled':
        return t('statements.check.reconciled');
      case 'difference':
        return t('statements.check.difference', { amount: money(Math.abs(cell.entry?.check.difference ?? 0), currency) });
      case 'baseline':
        return t('statements.check.baseline');
      case 'covered':
        return t('overview.covered', { date: date(cell.entry?.as_of_date) });
      case 'open':
        return t('overview.open');
      case 'missing':
        return `${t('overview.missing')} · ${t('overview.transactions', { count: cell.transactionCount })}`;
      default:
        return '';
    }
  };

  const renderCell = (row: ReconciliationRow, cell: ReconciliationCell) => {
    if (NEEDS_NOTHING.has(cell.status)) {
      return <Box component="span" sx={{ color: 'text.disabled' }} data-testid={`reconciliation-cell-${row.accountId}-${cell.month}`} data-status={cell.status} />;
    }
    const currency = accountById.get(row.accountId)?.currency ?? 'USD';
    const text = statusText(cell, currency);
    const addable = cell.status === 'missing' || cell.status === 'open';
    const style = {
      reconciled: { color: 'success.main' },
      covered: { color: 'success.main', opacity: 0.7 },
      difference: { color: 'warning.dark', bgcolor: 'action.hover' },
      baseline: { color: 'text.secondary' },
      missing: { color: 'primary.main', border: '1px dashed', borderColor: 'divider' },
      open: { color: 'text.secondary' },
      none: {},
      future: {},
    }[cell.status];
    const content =
      cell.status === 'reconciled' ? <ReconciledIcon fontSize="small" />
      : cell.status === 'covered' ? <CoveredIcon fontSize="small" />
      : cell.status === 'baseline' ? <BaselineIcon fontSize="small" />
      : cell.status === 'difference' ? (
        <>
          <DifferenceIcon fontSize="small" />
          <Typography component="span" variant="caption" sx={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
            {money(Math.abs(cell.entry?.check.difference ?? 0), currency)}
          </Typography>
        </>
      ) : <AddIcon fontSize="small" />;
    return (
      <Tooltip title={text}>
        <ButtonBase
          aria-label={t('overview.cellLabel', { account: labelOf(row.accountId), month: monthName(cell.month), status: text })}
          onClick={() => {
            if (addable) openEntry(row.accountId, cell.month);
            else if (cell.entry?.check.from) setPeriodEntry(cell.entry);
            else onOpenAccount(row.accountId);
          }}
          data-testid={`reconciliation-cell-${row.accountId}-${cell.month}`}
          data-status={cell.status}
          sx={{
            width: '100%',
            minHeight: 40,
            px: 0.5,
            borderRadius: 1,
            display: 'inline-flex',
            flexDirection: 'column',
            '&:hover, &.Mui-focusVisible': { bgcolor: 'action.hover', outline: '1px solid', outlineColor: 'divider' },
            ...style,
          }}
        >
          {content}
        </ButtonBase>
      </Tooltip>
    );
  };

  const renderAccount = (row: ReconciliationRow) => (
    <Box sx={{ minWidth: 0 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
        <Box sx={{ minWidth: 0, flexGrow: 1 }}>
          <AccountLabel label={labels.get(row.accountId)} users={users} fallback={labelOf(row.accountId)} />
        </Box>
        <IconButton
          size="small"
          onClick={() => onOpenAccount(row.accountId)}
          aria-label={t('overview.openAccount', { account: labelOf(row.accountId) })}
          title={t('overview.openAccount', { account: labelOf(row.accountId) })}
        >
          <OpenIcon fontSize="small" />
        </IconButton>
      </Box>
      {row.startingBalanceDate && (
        <Button
          size="small"
          startIcon={<AddIcon />}
          onClick={() => setEntryTarget({ accountId: row.accountId, month: null, date: row.startingBalanceDate! })}
          data-testid={`reconciliation-start-${row.accountId}`}
          sx={{ textAlign: 'start' }}
        >
          {t('overview.addStart')}
        </Button>
      )}
    </Box>
  );

  const shortName = (month: string) => shortMonth(Number(month.slice(5, 7)));
  const entryAccount = entryTarget ? accountById.get(entryTarget.accountId) : undefined;
  const upcoming = entryTarget ? nextMissing(entryTarget) : undefined;
  const periodAccount = periodEntry ? accountById.get(periodEntry.account_id) : undefined;
  const { counts } = overview;

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }} data-testid="account-reconciliation">
      <Typography variant="body2" color="text.secondary">
        {t('overview.description')}
      </Typography>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
        <TextField
          select
          size="small"
          label={t('overview.year')}
          value={year}
          onChange={(event) => setYear(Number(event.target.value))}
          sx={{ minWidth: 110 }}
          data-testid="reconciliation-year"
        >
          {years.map((option) => (
            <MenuItem key={option} value={option}>
              {String(option)}
            </MenuItem>
          ))}
        </TextField>
        <Chip size="small" color="success" variant="outlined" icon={<ReconciledIcon />} label={t('overview.countReconciled', { count: counts.reconciled })} data-testid="reconciliation-count-reconciled" />
        <Chip size="small" color={counts.difference > 0 ? 'warning' : 'default'} variant="outlined" icon={<DifferenceIcon />} label={t('overview.countDifference', { count: counts.difference })} data-testid="reconciliation-count-difference" />
        <Chip size="small" variant="outlined" icon={<AddIcon />} label={t('overview.countMissing', { count: counts.missing })} data-testid="reconciliation-count-missing" />
      </Box>

      {failed && <Alert severity="error">{t('overview.loadFailed')}</Alert>}
      {!failed && overview.rows.length === 0 && (
        <Typography variant="body2" color="text.secondary" sx={{ fontStyle: 'italic' }}>
          {data == null ? t('common:status.loading') : t('overview.empty')}
        </Typography>
      )}

      {overview.rows.length > 0 && (isMobile ? (
        overview.rows.map((row) => (
          <Paper key={row.accountId} variant="outlined" sx={{ p: 1.5 }} data-testid={`reconciliation-row-${row.accountId}`}>
            {renderAccount(row)}
            <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 0.5, mt: 1 }}>
              {row.cells.map((cell) => (
                <Box key={cell.month} sx={{ textAlign: 'center' }}>
                  <Typography variant="caption" color={NEEDS_NOTHING.has(cell.status) ? 'text.disabled' : 'text.secondary'} component="div">
                    {shortName(cell.month)}
                  </Typography>
                  {renderCell(row, cell)}
                </Box>
              ))}
            </Box>
          </Paper>
        ))
      ) : (
        <TableContainer component={Paper} variant="outlined">
          <Table size="small" aria-label={t('overview.tableLabel', { year: String(year) })} sx={{ minWidth: 960, tableLayout: 'fixed' }}>
            <TableHead>
              <TableRow>
                <TableCell sx={{ width: 230, position: 'sticky', left: 0, bgcolor: 'background.paper', zIndex: 1 }}>{t('overview.account')}</TableCell>
                {overview.rows[0].cells.map((cell) => (
                  <TableCell key={cell.month} align="center" sx={{ px: 0.25 }}>
                    {shortName(cell.month)}
                  </TableCell>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {overview.rows.map((row) => (
                <TableRow key={row.accountId} data-testid={`reconciliation-row-${row.accountId}`}>
                  <TableCell component="th" scope="row" sx={{ position: 'sticky', left: 0, bgcolor: 'background.paper', zIndex: 1 }}>
                    {renderAccount(row)}
                  </TableCell>
                  {row.cells.map((cell) => (
                    <TableCell key={cell.month} align="center" sx={{ px: 0.25 }}>
                      {renderCell(row, cell)}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      ))}

      {overview.rows.length > 0 && (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 2, rowGap: 0.5, color: 'text.secondary' }} aria-hidden>
          {([
            [ReconciledIcon, t('statements.check.reconciled'), 'success.main'],
            [CoveredIcon, t('overview.legendCovered'), 'success.main'],
            [DifferenceIcon, t('overview.legendDifference'), 'warning.dark'],
            [BaselineIcon, t('statements.check.baseline'), 'text.secondary'],
            [AddIcon, t('overview.legendMissing'), 'primary.main'],
          ] as const).map(([Icon, label, color]) => (
            <Typography key={label} variant="caption" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5 }}>
              <Icon sx={{ fontSize: 16, color }} />
              {label}
            </Typography>
          ))}
        </Box>
      )}

      {entryTarget && entryAccount && (
        <StatementEntryDialog
          account={entryAccount}
          accountLabel={labelOf(entryTarget.accountId)}
          date={entryTarget.date}
          hint={entryTarget.month == null ? t('overview.startHint') : t('overview.monthHint', { month: monthName(entryTarget.month) })}
          hasNext={upcoming != null}
          onSave={addStatementBalance}
          onSaved={(next) => (next && upcoming ? openEntry(entryTarget.accountId, upcoming) : setEntryTarget(null))}
          onClose={() => setEntryTarget(null)}
        />
      )}
      {periodEntry && periodAccount && (
        <StatementPeriodDialog
          account={periodAccount}
          entry={periodEntry}
          getStatementPeriodTransactions={getStatementPeriodTransactions}
          onClose={() => setPeriodEntry(null)}
        />
      )}
    </Box>
  );
}
