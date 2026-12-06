"use client";

import { useCallback, useMemo, useState } from 'react';

import type { DatabaseService } from '../lib/databaseService';
import type { LabelCarrySummary } from '../lib/labelCarry';
import { logger } from '../lib/logging';
import type {
  AccountCoverage,
  AccountResolution,
  CommitInput,
  CommitResult,
  ImportBatchImpact,
  ImportProfileInput,
  SavedImportProfile,
  StageResult,
  StagedRowInput,
} from '../lib/statementImport/types';
import type {
  AccountCheckpointInput,
  AccountFreshness,
  AccountIdentifier,
  AccountIdentifierInput,
  ImportBatch,
  ImportedStatementBalance,
} from '../types/database';

/**
 * Provider-domain slice for statement import (schema v7). Saved layouts,
 * account identifiers and import history are read on demand by the Import
 * page, not cached. A commit refreshes transactions (nothing else changes
 * until the wizard runs the loan rules and the subscription scan, which
 * refresh their own collections). An undo refreshes transactions too; when it
 * took loan payments with it, the loans' linked account balances are
 * recomputed and loans and accounts are refreshed as well. A commit, an undo
 * and a no-new-rows import can each write or remove statement balances
 * (schema v12), so each tells the statement balances slice.
 */
export interface DatabaseImportsSlice {
  listImportProfiles: () => Promise<SavedImportProfile[]>;
  findImportProfiles: (fingerprint: string) => Promise<SavedImportProfile[]>;
  saveImportProfile: (input: ImportProfileInput, id?: number) => Promise<number>;
  recordImportProfileUse: (id: number, accountId: number | null) => Promise<void>;
  deleteImportProfile: (id: number) => Promise<void>;
  listAccountIdentifiers: (accountId?: number) => Promise<AccountIdentifier[]>;
  addAccountIdentifier: (input: AccountIdentifierInput) => Promise<number>;
  removeAccountIdentifier: (id: number) => Promise<void>;
  resolveImportAccounts: (values: string[], options?: { profileAccountId?: number | null }) => Promise<AccountResolution[]>;
  getAccountImportCoverage: (accountIds: number[]) => Promise<AccountCoverage[]>;
  stageImportRows: (rows: StagedRowInput[]) => Promise<StageResult>;
  discardStagedImport: () => Promise<void>;
  /** Moves the staged rows into transactions as one batch; refreshes transactions. */
  commitStagedImport: (input: CommitInput) => Promise<CommitResult>;
  listImportBatches: (limit?: number) => Promise<ImportBatch[]>;
  getImportBatchImpact: (batchId: number) => Promise<ImportBatchImpact>;
  /**
   * Removes a batch and what it imported; refreshes transactions, plus loans
   * and accounts when loan payments went with it. The subscription scan is the
   * caller's to re-run.
   */
  undoImportBatch: (batchId: number) => Promise<ImportBatchImpact>;
  /** Schema v8: records an import that brought no new rows (no batch), so it still counts as fresh data. */
  recordAccountCheckpoints: (checkpoints: AccountCheckpointInput[]) => Promise<void>;
  /** Schema v12: saves the closing balances of an import that brought no new rows (no batch). */
  recordStatementBalances: (balances: ImportedStatementBalance[]) => Promise<void>;
  /** Schema v8: each account's last import, data-through date and newest transaction. */
  getAccountFreshness: () => Promise<AccountFreshness[]>;
  /**
   * Gives rows with no category or company the ones the user gave earlier
   * transactions with the same description; refreshes transactions when any
   * row changed. Run after an import, before the subscription scan.
   */
  carryLabelsForward: () => Promise<LabelCarrySummary>;
  /** Bumps after every write that changes account freshness (commit, undo, a no-new-rows import). */
  freshnessVersion: number;
}

// `loans` only for syncAccountSnapshot after an undo that removed loan payments.
type ImportsDatabaseService = Pick<DatabaseService, 'imports' | 'loans'>;

const log = logger.child({ component: 'useDatabaseImportsSlice' });

interface UseDatabaseImportsSliceOptions {
  databaseService: ImportsDatabaseService | null;
  refreshTransactions: () => Promise<void>;
  refreshAccounts: () => Promise<void>;
  refreshLoans: () => Promise<void>;
  /** Statement balances were written or removed (`useDatabaseStatementBalancesSlice`). */
  notifyStatementBalancesChanged?: () => void;
}

export function useDatabaseImportsSlice({
  databaseService,
  refreshTransactions,
  refreshAccounts,
  refreshLoans,
  notifyStatementBalancesChanged,
}: UseDatabaseImportsSliceOptions): DatabaseImportsSlice {
  const requireDatabase = useCallback(() => {
    if (!databaseService) {
      throw new Error('Database service not initialized');
    }
    return databaseService;
  }, [databaseService]);
  const requireService = useCallback(() => requireDatabase().imports, [requireDatabase]);
  const [freshnessVersion, setFreshnessVersion] = useState(0);
  const bumpFreshness = useCallback(() => setFreshnessVersion((version) => version + 1), []);

  const listImportProfiles = useCallback(async () => requireService().listProfiles(), [requireService]);
  const findImportProfiles = useCallback(
    async (fingerprint: string) => requireService().findProfilesByFingerprint(fingerprint),
    [requireService]
  );
  const saveImportProfile = useCallback(
    async (input: ImportProfileInput, id?: number) => requireService().saveProfile(input, id),
    [requireService]
  );
  const recordImportProfileUse = useCallback(
    async (id: number, accountId: number | null) => requireService().recordProfileUse(id, accountId),
    [requireService]
  );
  const deleteImportProfile = useCallback(async (id: number) => requireService().deleteProfile(id), [requireService]);

  const listAccountIdentifiers = useCallback(
    async (accountId?: number) => requireService().listAccountIdentifiers(accountId),
    [requireService]
  );
  const addAccountIdentifier = useCallback(
    async (input: AccountIdentifierInput) => requireService().addAccountIdentifier(input),
    [requireService]
  );
  const removeAccountIdentifier = useCallback(
    async (id: number) => requireService().removeAccountIdentifier(id),
    [requireService]
  );

  const resolveImportAccounts = useCallback(
    async (values: string[], options?: { profileAccountId?: number | null }) =>
      requireService().resolveAccounts(values, options),
    [requireService]
  );
  const getAccountImportCoverage = useCallback(
    async (accountIds: number[]) => requireService().getAccountCoverage(accountIds),
    [requireService]
  );

  const stageImportRows = useCallback(async (rows: StagedRowInput[]) => requireService().stageRows(rows), [requireService]);
  const discardStagedImport = useCallback(async () => requireService().discardStaged(), [requireService]);

  const commitStagedImport = useCallback(
    async (input: CommitInput) => {
      const result = await requireService().commitStaged(input);
      bumpFreshness();
      notifyStatementBalancesChanged?.();
      await refreshTransactions();
      return result;
    },
    [bumpFreshness, notifyStatementBalancesChanged, refreshTransactions, requireService]
  );

  const recordAccountCheckpoints = useCallback(
    async (checkpoints: AccountCheckpointInput[]) => {
      await requireService().recordAccountCheckpoints(checkpoints);
      bumpFreshness();
    },
    [bumpFreshness, requireService]
  );
  const recordStatementBalances = useCallback(
    async (balances: ImportedStatementBalance[]) => {
      await requireService().recordStatementBalances(balances);
      notifyStatementBalancesChanged?.();
    },
    [notifyStatementBalancesChanged, requireService]
  );
  const getAccountFreshness = useCallback(async () => requireService().getAccountFreshness(), [requireService]);

  const carryLabelsForward = useCallback(async () => {
    const summary = await requireService().carryLabelsForward();
    if (summary.labelled > 0) await refreshTransactions();
    return summary;
  }, [refreshTransactions, requireService]);

  const listImportBatches = useCallback(async (limit?: number) => requireService().listImportBatches(limit), [requireService]);
  const getImportBatchImpact = useCallback(
    async (batchId: number) => requireService().getBatchImpact(batchId),
    [requireService]
  );

  const undoImportBatch = useCallback(
    async (batchId: number) => {
      const { imports, loans } = requireDatabase();
      // Asked first: once the batch is gone, nothing says which loans it paid.
      const loanIds = await imports.getBatchLoanIds(batchId);
      const impact = await imports.undoBatch(batchId);
      // The batch is gone from here on. Nothing below may turn that into a
      // failed undo: the caller would offer to undo an import that no longer exists.
      try {
        // A linked loan / credit account shows the balance the ledger computes;
        // without this it would still count the payments that were just removed.
        for (const loanId of loanIds) {
          try {
            await loans.syncAccountSnapshot(loanId);
          } catch (error) {
            // The balance is written again by the next change to that loan.
            log.warn('Loan balance not recomputed after an undone import', {
              operation: 'undoImportBatch',
              batchId,
              loanId,
              error,
            });
          }
        }
      } finally {
        bumpFreshness();
        notifyStatementBalancesChanged?.();
        await Promise.all([
          refreshTransactions(),
          ...(loanIds.length > 0 ? [refreshLoans(), refreshAccounts()] : []),
        ]);
      }
      return impact;
    },
    [bumpFreshness, notifyStatementBalancesChanged, refreshAccounts, refreshLoans, refreshTransactions, requireDatabase]
  );

  return useMemo(
    () => ({
      listImportProfiles,
      findImportProfiles,
      saveImportProfile,
      recordImportProfileUse,
      deleteImportProfile,
      listAccountIdentifiers,
      addAccountIdentifier,
      removeAccountIdentifier,
      resolveImportAccounts,
      getAccountImportCoverage,
      stageImportRows,
      discardStagedImport,
      commitStagedImport,
      listImportBatches,
      getImportBatchImpact,
      undoImportBatch,
      recordAccountCheckpoints,
      recordStatementBalances,
      getAccountFreshness,
      carryLabelsForward,
      freshnessVersion,
    }),
    [
      freshnessVersion,
      getAccountFreshness,
      carryLabelsForward,
      recordAccountCheckpoints,
      recordStatementBalances,
      addAccountIdentifier,
      commitStagedImport,
      deleteImportProfile,
      discardStagedImport,
      findImportProfiles,
      getAccountImportCoverage,
      getImportBatchImpact,
      listAccountIdentifiers,
      listImportBatches,
      listImportProfiles,
      recordImportProfileUse,
      removeAccountIdentifier,
      resolveImportAccounts,
      saveImportProfile,
      stageImportRows,
      undoImportBatch,
    ]
  );
}
