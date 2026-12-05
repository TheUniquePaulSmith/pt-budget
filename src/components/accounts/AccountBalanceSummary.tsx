'use client';

/**
 * The current balance of one account (`src/lib/accountBalances.ts`) with the
 * line that says what it is based on, so an estimate never reads as a bank
 * figure. On a card or loan a negative balance reads as the amount owed.
 * When the account's statements were checked against its transactions, a
 * second line says whether the newest one adds up.
 */

import React from 'react';
import { Box, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';

import { useFormatters } from '@/contexts/useFormatters';
import { OWED_ACCOUNT_TYPES } from '@/lib/accountBalances';
import type { ReconciliationSummary } from '@/lib/statementReconciliation';
import type { Account, AccountBalance } from '@/types/database';

export interface AccountBalanceSummaryProps {
  account: Account;
  balance: AccountBalance | undefined;
  /** The state of the newest checked statement (`summarizeReconciliation`). */
  reconciliation?: ReconciliationSummary;
}

export default function AccountBalanceSummary({ account, balance, reconciliation }: AccountBalanceSummaryProps) {
  const { t } = useTranslation('accounts');
  const { money, date } = useFormatters();
  const currency = account.currency ?? 'USD';

  if (!balance || balance.balance == null) {
    return (
      <Box data-testid="account-balance-summary">
        <Typography variant="caption" color="text.secondary" component="div">
          {t('balance.title')}
        </Typography>
        <Typography variant="body2" color="text.secondary" data-testid="account-balance-basis">
          {balance ? t('balance.none') : '—'}
        </Typography>
      </Box>
    );
  }

  const owed = OWED_ACCOUNT_TYPES.has(account.type) && balance.balance < 0;
  const amount = money(owed ? -balance.balance : balance.balance, currency);
  const anchor = balance.anchorDate ? date(balance.anchorDate) : null;
  const count = balance.transactionCount;

  let basis: string;
  if (balance.source === 'statement') {
    basis = t('balance.basis.statement', { date: anchor });
  } else if (balance.source === 'statementAndTransactions') {
    basis = t('balance.basis.statementAndTransactions', { date: anchor, count });
  } else if (balance.startingBalanceMissing) {
    basis = t('balance.basis.noStartingBalance', { count });
  } else if (anchor) {
    basis = t('balance.basis.startingBalance', { date: anchor, count });
  } else {
    basis = t('balance.basis.startingBalanceNoDate', { count });
  }

  return (
    <Box data-testid="account-balance-summary">
      <Typography variant="caption" color="text.secondary" component="div">
        {balance.asOf ? t('balance.titleAsOf', { date: date(balance.asOf) }) : t('balance.title')}
      </Typography>
      <Typography
        variant="h5"
        component="div"
        sx={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}
        color={owed ? 'error.main' : 'text.primary'}
        data-testid="account-balance-amount"
      >
        {owed ? t('balance.owed', { amount }) : amount}
      </Typography>
      <Typography
        variant="caption"
        color={balance.startingBalanceMissing ? 'warning.main' : 'text.secondary'}
        component="p"
        data-testid="account-balance-basis"
      >
        {basis}
      </Typography>
      {reconciliation?.entry && reconciliation.status !== 'none' && (
        <Typography
          variant="caption"
          color={reconciliation.status === 'reconciled' ? 'success.main' : 'warning.main'}
          component="p"
          data-testid="account-balance-reconciliation"
        >
          {reconciliation.status === 'reconciled'
            ? t('balance.reconciled', { date: date(reconciliation.entry.as_of_date) })
            : t('balance.notReconciled', {
                date: date(reconciliation.entry.as_of_date),
                amount: money(Math.abs(reconciliation.entry.check.difference ?? 0), currency),
              })}
        </Typography>
      )}
    </Box>
  );
}
