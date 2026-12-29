"use client";

import { useCallback, useMemo, useState } from 'react';

import type { DatabaseService } from '../lib/databaseService';
import type { AccountReconciliationData } from '../lib/reconciliationOverview';
import type { StatementBalanceEntry, StatementBalanceInput, StatementPeriodTransaction } from '../types/database';

/**
 * Provider-domain slice for statement balances (schema v12): what a bank
 * statement says an account held, entered on the Accounts page or captured by
 * an import. They are read per account (not a cached collection). Every write
 * bumps `statementBalanceVersion`, which the account balances and the
 * statement lists re-read on; a writer elsewhere (an import that captured a
 * balance without bringing new rows) calls `notifyStatementBalancesChanged`.
 */
export interface DatabaseStatementBalancesSlice {
  /** One account's balances, newest first, each checked against the one before it. */
  listStatementBalances: (accountId: number) => Promise<StatementBalanceEntry[]>;
  /** Every transacted account with its checked statements and monthly activity (the reconciliation overview). */
  getReconciliationData: () => Promise<AccountReconciliationData[]>;
  addStatementBalance: (input: StatementBalanceInput) => Promise<number>;
  updateStatementBalance: (
    id: number,
    input: Pick<StatementBalanceInput, 'as_of_date' | 'balance' | 'note'>
  ) => Promise<void>;
  removeStatementBalance: (id: number) => Promise<void>;
  /** The transactions one check counted, oldest first, each with the balance after it. */
  getStatementPeriodTransactions: (
    entry: Pick<StatementBalanceEntry, 'account_id' | 'as_of_date' | 'check'>
  ) => Promise<{ rows: StatementPeriodTransaction[]; truncated: boolean }>;
  statementBalanceVersion: number;
  notifyStatementBalancesChanged: () => void;
}

interface UseDatabaseStatementBalancesSliceOptions {
  databaseService: Pick<DatabaseService, 'statementBalances'> | null;
}

export function useDatabaseStatementBalancesSlice({
  databaseService,
}: UseDatabaseStatementBalancesSliceOptions): DatabaseStatementBalancesSlice {
  const requireService = useCallback(() => {
    if (!databaseService) {
      throw new Error('Database service not initialized');
    }
    return databaseService.statementBalances;
  }, [databaseService]);

  const [statementBalanceVersion, setStatementBalanceVersion] = useState(0);
  const notifyStatementBalancesChanged = useCallback(() => setStatementBalanceVersion((version) => version + 1), []);

  const listStatementBalances = useCallback(
    async (accountId: number) => requireService().listForAccount(accountId),
    [requireService]
  );

  const getReconciliationData = useCallback(async () => requireService().getReconciliationData(), [requireService]);

  const addStatementBalance = useCallback(
    async (input: StatementBalanceInput) => {
      const id = await requireService().add(input);
      notifyStatementBalancesChanged();
      return id;
    },
    [notifyStatementBalancesChanged, requireService]
  );

  const updateStatementBalance = useCallback(
    async (id: number, input: Pick<StatementBalanceInput, 'as_of_date' | 'balance' | 'note'>) => {
      await requireService().update(id, input);
      notifyStatementBalancesChanged();
    },
    [notifyStatementBalancesChanged, requireService]
  );

  const removeStatementBalance = useCallback(
    async (id: number) => {
      await requireService().remove(id);
      notifyStatementBalancesChanged();
    },
    [notifyStatementBalancesChanged, requireService]
  );

  const getStatementPeriodTransactions = useCallback(
    async (entry: Pick<StatementBalanceEntry, 'account_id' | 'as_of_date' | 'check'>) =>
      requireService().getPeriodTransactions(entry),
    [requireService]
  );

  return useMemo(
    () => ({
      listStatementBalances,
      getReconciliationData,
      addStatementBalance,
      updateStatementBalance,
      removeStatementBalance,
      getStatementPeriodTransactions,
      statementBalanceVersion,
      notifyStatementBalancesChanged,
    }),
    [
      listStatementBalances,
      getReconciliationData,
      addStatementBalance,
      updateStatementBalance,
      removeStatementBalance,
      getStatementPeriodTransactions,
      statementBalanceVersion,
      notifyStatementBalancesChanged,
    ]
  );
}
