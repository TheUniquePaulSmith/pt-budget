'use client';

// Page-facing slice for statement balances (schema v12): what a bank
// statement says an account held, and how each one reconciles with the
// transactions. Re-exported from useDatabaseSlices.ts (the hub).

import { useEffect, useRef, useState } from 'react';

import { logger } from '../lib/logging';
import type { AccountReconciliationData } from '../lib/reconciliationOverview';
import type { StatementBalanceEntry } from '../types/database';
import { useDatabaseCollections, useDatabaseStatementBalances } from './DatabaseContext';

const log = logger.child({ component: 'useStatementBalances' });

/**
 * One account's statement balances, newest first, each with its check, plus
 * the writes. Read on demand (not a cached collection), and again whenever
 * something a check depends on changes: the statements themselves,
 * transactions, accounts (the opening balance) or loans (which write computed
 * balances). `entries` is null until the first read answers.
 */
export function useAccountStatementBalances(accountId: number | null) {
  const collections = useDatabaseCollections();
  const statements = useDatabaseStatementBalances();
  const [loaded, setLoaded] = useState<{ accountId: number; entries: StatementBalanceEntry[] } | null>(null);
  const latestRequest = useRef(0);
  const { accounts, loans, transactionVersion } = collections;
  const { listStatementBalances, statementBalanceVersion } = statements;

  useEffect(() => {
    if (accountId == null) return undefined;
    const request = ++latestRequest.current;
    listStatementBalances(accountId)
      .then((entries) => {
        if (request === latestRequest.current) setLoaded({ accountId, entries });
      })
      .catch((error) => {
        log.warn('Could not read statement balances', { operation: 'listStatementBalances', accountId, error });
      });
    return () => {
      latestRequest.current += 1;
    };
  }, [accountId, listStatementBalances, accounts, loans, transactionVersion, statementBalanceVersion]);

  return {
    // Another account's list is never shown while this one is being read.
    entries: loaded && loaded.accountId === accountId ? loaded.entries : null,
    addStatementBalance: statements.addStatementBalance,
    updateStatementBalance: statements.updateStatementBalance,
    removeStatementBalance: statements.removeStatementBalance,
    getStatementPeriodTransactions: statements.getStatementPeriodTransactions,
  };
}

/**
 * Every transacted account's statements and monthly activity, for the
 * reconciliation overview; read again on the same changes. `data` is null
 * until the first read answers, and the last good one stays while a later
 * read runs.
 */
export function useReconciliationData() {
  const { accounts, transactionVersion } = useDatabaseCollections();
  const { getReconciliationData, statementBalanceVersion, addStatementBalance, getStatementPeriodTransactions } =
    useDatabaseStatementBalances();
  const [data, setData] = useState<AccountReconciliationData[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getReconciliationData()
      .then((loaded) => {
        if (cancelled) return;
        setData(loaded);
        setFailed(false);
      })
      .catch((error) => {
        log.warn('Could not read the reconciliation overview', { operation: 'getReconciliationData', error });
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [getReconciliationData, accounts, transactionVersion, statementBalanceVersion]);

  return { data, failed, addStatementBalance, getStatementPeriodTransactions };
}
