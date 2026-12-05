'use client';

import { useEffect, useMemo, useRef, useState } from 'react';

import { logger } from '@/lib/logging';
import type { AccountBalance } from '@/types/database';
import { useDatabaseAccounts, useDatabaseCollections, useDatabaseStatementBalances } from './DatabaseContext';

const log = logger.child({ component: 'useAccountBalances' });

/**
 * Every account's current balance (`src/lib/accountBalances.ts`), by account
 * id. Read on demand, not a cached collection: again whenever transactions,
 * accounts (a new starting balance), loans (which write computed balances) or
 * statement balances change. Empty until the first read answers.
 */
export function useAccountBalances(): ReadonlyMap<number, AccountBalance> {
  const collections = useDatabaseCollections();
  const { getAccountBalances } = useDatabaseAccounts();
  const { statementBalanceVersion } = useDatabaseStatementBalances();
  const [rows, setRows] = useState<AccountBalance[]>([]);
  const latestRequest = useRef(0);
  const { accounts, loans, transactionVersion } = collections;

  useEffect(() => {
    const request = ++latestRequest.current;
    getAccountBalances()
      .then((loaded) => {
        if (request === latestRequest.current) setRows(loaded);
      })
      .catch((error) => {
        log.warn('Could not read account balances', { operation: 'getAccountBalances', error });
      });
    return () => {
      latestRequest.current += 1;
    };
  }, [getAccountBalances, accounts, loans, transactionVersion, statementBalanceVersion]);

  return useMemo(() => new Map(rows.map((row) => [row.accountId, row])), [rows]);
}
