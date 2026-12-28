'use client';

// Page-facing slices for statement import (schema v7). Re-exported from
// useDatabaseSlices.ts (the hub).

import { useEffect, useMemo, useRef, useState } from 'react';

import { logger } from '../lib/logging';
import type { AccountFreshness } from '../types/database';

import {
  useDatabaseAccounts,
  useDatabaseClassification,
  useDatabaseCollections,
  useDatabaseImports,
  useDatabaseLoans,
  useDatabaseSubscriptions,
  useDatabaseUsers,
} from './DatabaseContext';

/**
 * The Import Wizard: reading a file is pure (src/lib/statementImport); this
 * is everything the wizard needs from the database to place, stage and commit
 * it. After the last file is committed the wizard runs `applyLoanRules` (loan
 * rules claim their payments first), `carryLabelsForward` (the user's own
 * category and company on new rows of a known description) and then
 * `runSubscriptionScan`.
 */
export function useImportWizardSlice() {
  const collections = useDatabaseCollections();
  const imports = useDatabaseImports();
  const accounts = useDatabaseAccounts();
  const users = useDatabaseUsers();
  const classification = useDatabaseClassification();
  const subscriptions = useDatabaseSubscriptions();
  const loans = useDatabaseLoans();

  return {
    accounts: collections.accounts,
    users: collections.users,
    defaultCurrency: collections.currencyPreferences.defaultCurrency,
    // Inline account / person creation (mutations refresh the collections).
    addAccountWithCard: accounts.addAccountWithCard,
    addUser: users.addUser,
    getAccountCards: accounts.getAccountCards,
    // Saved layouts and what files call each account.
    findImportProfiles: imports.findImportProfiles,
    saveImportProfile: imports.saveImportProfile,
    recordImportProfileUse: imports.recordImportProfileUse,
    resolveImportAccounts: imports.resolveImportAccounts,
    addAccountIdentifier: imports.addAccountIdentifier,
    getAccountImportCoverage: imports.getAccountImportCoverage,
    // Staging, transfer / refund detection on the staged rows, commit.
    stageImportRows: imports.stageImportRows,
    discardStagedImport: imports.discardStagedImport,
    previewImportClassification: classification.previewImportClassification,
    decisionsForTransferPairs: classification.decisionsForTransferPairs,
    commitStagedImport: imports.commitStagedImport,
    // A statement with nothing new still records how far its accounts' data goes.
    recordAccountCheckpoints: imports.recordAccountCheckpoints,
    // ...and what the file says its account held (schema v12).
    recordStatementBalances: imports.recordStatementBalances,
    undoImportBatch: imports.undoImportBatch,
    applyLoanRules: loans.applyLoanRules,
    carryLabelsForward: imports.carryLabelsForward,
    runSubscriptionScan: subscriptions.runSubscriptionScan,
  };
}

/** Import history with undo, saved layouts and account identifiers. */
export function useImportManageSlice() {
  const collections = useDatabaseCollections();
  const imports = useDatabaseImports();
  const subscriptions = useDatabaseSubscriptions();

  return {
    accounts: collections.accounts,
    // Bumps whenever transactions change, so the history list knows to reload.
    transactionVersion: collections.transactionVersion,
    listImportBatches: imports.listImportBatches,
    getImportBatchImpact: imports.getImportBatchImpact,
    // Refreshes transactions and, when loan payments went with the batch, the
    // loans and their linked account balances.
    undoImportBatch: imports.undoImportBatch,
    // An undo removes rows the detected series were built from: run this after it.
    runSubscriptionScan: subscriptions.runSubscriptionScan,
    listImportProfiles: imports.listImportProfiles,
    saveImportProfile: imports.saveImportProfile,
    deleteImportProfile: imports.deleteImportProfile,
    listAccountIdentifiers: imports.listAccountIdentifiers,
    addAccountIdentifier: imports.addAccountIdentifier,
    removeAccountIdentifier: imports.removeAccountIdentifier,
  };
}

const freshnessLog = logger.child({ component: 'useAccountFreshness' });

/**
 * Each account's last import, the date its imported data is complete through
 * and its oldest and newest transactions (schema v8), by account id. Read on demand (not a
 * cached collection) and again after transactions change or an import records
 * how far an account's data goes. Empty until the first read answers.
 */
export function useAccountFreshness(): ReadonlyMap<number, AccountFreshness> {
  const collections = useDatabaseCollections();
  const { getAccountFreshness, freshnessVersion } = useDatabaseImports();
  const [rows, setRows] = useState<AccountFreshness[]>([]);
  const latestRequest = useRef(0);
  const reloadKey = `${collections.transactionVersion}:${freshnessVersion}:${collections.accounts.length}`;

  useEffect(() => {
    const request = ++latestRequest.current;
    getAccountFreshness()
      .then((loaded) => {
        if (request === latestRequest.current) setRows(loaded);
      })
      .catch((error) => {
        // Without it every account reads as never imported, which is how overdue worked before v8.
        freshnessLog.warn('Could not read account freshness', { operation: 'getAccountFreshness', error });
      });
    return () => {
      latestRequest.current += 1;
    };
  }, [getAccountFreshness, reloadKey]);

  return useMemo(() => new Map(rows.map((row) => [row.accountId, row])), [rows]);
}
