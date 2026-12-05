'use client';

/**
 * One statement check, opened up: the balance it started from, the
 * transactions of the period with the balance after each, what they add up
 * to and what the statement says. The running balance is what the user holds
 * against the statement's own to find the row where the two part.
 */

import React, { useEffect, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material';
import { useTranslation } from 'react-i18next';

import { useFormatters } from '@/contexts/useFormatters';
import { OWED_ACCOUNT_TYPES } from '@/lib/accountBalances';
import { logger } from '@/lib/logging';
import type { Account, StatementBalanceEntry, StatementPeriodTransaction } from '@/types/database';

const log = logger.child({ component: 'StatementPeriodDialog' });

export interface StatementPeriodDialogProps {
  account: Account;
  /** A balance that was compared with an earlier one (`check.from` is set). */
  entry: StatementBalanceEntry;
  getStatementPeriodTransactions: (
    entry: Pick<StatementBalanceEntry, 'account_id' | 'as_of_date' | 'check'>
  ) => Promise<{ rows: StatementPeriodTransaction[]; truncated: boolean }>;
  onClose: () => void;
}

interface FigureProps {
  label: string;
  value: string;
  testId: string;
  color?: string;
}

function Figure({ label, value, testId, color = 'text.primary' }: FigureProps) {
  return (
    <Box sx={{ minWidth: 0 }} data-testid={testId}>
      <Typography variant="caption" color="text.secondary" component="div">
        {label}
      </Typography>
      <Typography variant="body1" component="div" color={color} sx={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}>
        {value}
      </Typography>
    </Box>
  );
}

export default function StatementPeriodDialog({ account, entry, getStatementPeriodTransactions, onClose }: StatementPeriodDialogProps) {
  const { t } = useTranslation(['accounts', 'common']);
  const { money, date } = useFormatters();
  const currency = account.currency ?? 'USD';
  const owedAccount = OWED_ACCOUNT_TYPES.has(account.type);
  const { check } = entry;
  const [period, setPeriod] = useState<{ rows: StatementPeriodTransaction[]; truncated: boolean } | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setPeriod(null);
    setFailed(false);
    getStatementPeriodTransactions(entry)
      .then((loaded) => {
        if (!cancelled) setPeriod(loaded);
      })
      .catch((error) => {
        log.warn('Could not read the transactions of a statement period', { operation: 'getStatementPeriodTransactions', error });
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [entry, getStatementPeriodTransactions]);

  const balanceText = (value: number) =>
    owedAccount && value < 0 ? t('balance.owed', { amount: money(-value, currency) }) : money(value, currency);

  const start = check.from;
  const startLabel = !start
    ? ''
    : start.kind === 'statement'
      ? t('statements.period.fromStatement', { date: date(start.date ?? entry.as_of_date) })
      : start.date
        ? t('statements.period.fromOpening', { date: date(start.date) })
        : t('statements.period.fromOpeningNoDate');
  const difference = check.difference ?? 0;
  const reconciled = check.status === 'reconciled';

  return (
    <Dialog open onClose={onClose} maxWidth="md" fullWidth data-testid="statement-period-dialog">
      <DialogTitle>{t('statements.period.title', { date: date(entry.as_of_date) })}</DialogTitle>
      <DialogContent dividers sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <Box
          sx={{
            display: 'grid',
            gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', sm: 'repeat(4, minmax(0, 1fr))' },
            gap: 2,
          }}
        >
          <Figure label={startLabel} value={start ? balanceText(start.balance) : '—'} testId="statement-period-start" />
          <Figure
            label={t('statements.period.transactions', { count: check.transactionCount })}
            value={check.expected == null || !start ? '—' : money(check.expected - start.balance, currency)}
            testId="statement-period-net"
          />
          <Figure
            label={t('statements.period.expected')}
            value={check.expected == null ? '—' : balanceText(check.expected)}
            testId="statement-period-expected"
          />
          <Figure
            label={t('statements.period.statement')}
            value={balanceText(entry.balance)}
            testId="statement-period-statement"
            color={reconciled ? 'success.main' : 'warning.main'}
          />
        </Box>

        <Alert severity={reconciled ? 'success' : 'warning'} data-testid="statement-period-result">
          {reconciled
            ? t('statements.period.reconciled')
            : difference > 0
              ? t('statements.period.more', { amount: money(difference, currency) })
              : t('statements.period.less', { amount: money(-difference, currency) })}
        </Alert>

        {!reconciled && (
          <Typography variant="body2" color="text.secondary">
            {t('statements.period.postingHint')}
          </Typography>
        )}

        {failed && <Alert severity="error">{t('statements.period.loadFailed')}</Alert>}

        {period?.truncated && (
          <Alert severity="info" data-testid="statement-period-truncated">
            {t('statements.period.truncated', { count: period.rows.length })}
          </Alert>
        )}

        <TableContainer sx={{ maxHeight: { xs: 320, md: 420 }, border: 1, borderColor: 'divider', borderRadius: 1 }}>
          <Table size="small" stickyHeader aria-label={t('statements.period.tableLabel')}>
            <TableHead>
              <TableRow>
                <TableCell>{t('statements.period.columnDate')}</TableCell>
                <TableCell>{t('statements.period.columnDescription')}</TableCell>
                <TableCell align="right">{t('statements.period.columnAmount')}</TableCell>
                <TableCell align="right">{t('statements.period.columnBalance')}</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {(!period || period.rows.length === 0) && !failed && (
                <TableRow>
                  <TableCell colSpan={4}>
                    <Typography variant="body2" color="text.secondary" sx={{ fontStyle: 'italic' }}>
                      {period ? t('statements.period.empty') : t('common:status.loading')}
                    </Typography>
                  </TableCell>
                </TableRow>
              )}
              {period?.rows.map((row) => (
                <TableRow key={row.id} hover data-testid={`statement-period-row-${row.id}`}>
                  <TableCell sx={{ whiteSpace: 'nowrap' }}>{date(row.date)}</TableCell>
                  <TableCell sx={{ overflowWrap: 'anywhere' }}>{row.description}</TableCell>
                  <TableCell align="right" sx={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                    {money(row.amount, currency)}
                  </TableCell>
                  <TableCell align="right" sx={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                    {balanceText(row.runningBalance)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('common:actions.close')}</Button>
      </DialogActions>
    </Dialog>
  );
}
