/**
 * Database provider grouped into domain slices.
 *
 * The provider still owns initialization and cached collections, but the
 * public context contract is organized by slice instead of mirroring the
 * entire service API as one flat object.
 */

"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo } from 'react';

import { DatabaseInitializationGate } from '../components/setup/DatabaseInitializationGate';
import type { CloudFilePickerState } from './useDatabaseInitialization';
import type { WorkerStatus } from '../lib/databaseWorkerService';
import type { MasterSecret, NewConvenienceSlot, SlotSummary, UnlockMethods } from '../lib/encryptionTypes';
import {
  loadPersistedDatabaseSourceState,
  markPendingChanges,
  type CloudLinkedFile,
  type CloudProvider,
  type DatabaseSource,
  type PersistedDatabaseSourceState,
} from '../lib/databaseSourceStorage';
import type { AutoSyncSnapshot } from '../lib/cloudAutoSyncScheduler';
import {
  disconnectCloudProvider as disconnectCloudProviderAction,
  type ConflictResolutionChoice,
  type SyncStage,
} from '../lib/cloudSyncService';
import { GOOGLE_SCOPE, storeGoogleToken } from '../lib/cloudAuthGoogle';
import { useCloudAutoSync } from './useCloudAutoSync';
import {
  useDatabaseAccountManagementSlices,
  type DatabaseAccountSlice,
  type DatabaseUserSlice,
} from './useDatabaseAccountManagementSlices';
import {
  useDatabaseCatalogAndPlanningSlices,
  type DatabaseCategorySlice,
  type DatabaseCompanySlice,
  type DatabaseProjectSlice,
  type DatabaseTripSlice,
} from './useDatabaseCatalogAndPlanningSlices';
import {
  useDatabaseCollectionsState,
  type DatabaseCollectionsSlice,
} from './useDatabaseCollectionsState';
import {
  useDatabaseTransactionSlice,
  type DatabaseTransactionSlice,
} from './useDatabaseTransactionSlice';
import {
  useDatabaseSubscriptionsSlice,
  type DatabaseSubscriptionsSlice,
} from './useDatabaseSubscriptionsSlice';
import {
  useDatabaseBudgetSlice,
  type DatabaseBudgetSlice,
} from './useDatabaseBudgetSlice';
// Schema v3 domain slices. Each interface is imported from its feature-owned
// hook file, so feature agents extend their slice without editing this file.
import {
  useDatabaseNotificationsSlice,
  type DatabaseNotificationsSlice,
} from './useDatabaseNotificationsSlice';
import {
  useDatabaseAiToolsSlice,
  type DatabaseAiToolsSlice,
} from './useDatabaseAiToolsSlice';
import {
  useDatabaseBudgetFundsSlice,
  type DatabaseBudgetFundsSlice,
} from './useDatabaseBudgetFundsSlice';
// Schema v4: transaction classification (type rules, transfer pairing).
import {
  useDatabaseClassificationSlice,
  type DatabaseClassificationSlice,
} from './useDatabaseClassificationSlice';
// Schema v5: loans (terms, loan-owned payment rules, payment ledger).
import {
  useDatabaseLoansSlice,
  type DatabaseLoansSlice,
} from './useDatabaseLoansSlice';
// Schema v6: currency preferences (default currency, manual exchange rates).
import {
  useDatabasePreferencesSlice,
  type DatabasePreferencesSlice,
} from './useDatabasePreferencesSlice';
// Schema v7: statement import (saved layouts, account identifiers, staging, history).
import {
  useDatabaseImportsSlice,
  type DatabaseImportsSlice,
} from './useDatabaseImportsSlice';
// Schema v9: trip business expenses (business parts, reimbursements).
import {
  useDatabaseTripExpensesSlice,
  type DatabaseTripExpensesSlice,
} from './useDatabaseTripExpensesSlice';
// Schema v11: document details (items from receipts and reports, linked to transactions).
import {
  useDatabaseTransactionDetailsSlice,
  type DatabaseTransactionDetailsSlice,
} from './useDatabaseTransactionDetailsSlice';
// Transaction labels backup (export / import of what the user decided about transactions).
import {
  useDatabaseLabelsBackupSlice,
  type DatabaseLabelsBackupSlice,
} from './useDatabaseLabelsBackupSlice';
// Schema v12: statement balances (what a statement says an account held, and how it reconciles).
import {
  useDatabaseStatementBalancesSlice,
  type DatabaseStatementBalancesSlice,
} from './useDatabaseStatementBalancesSlice';
import { CurrencyPreferencesContext } from './CurrencyPreferencesContext';
import { useDatabaseInitialization } from './useDatabaseInitialization';
import { isDebugMode } from '../lib/debugMode';
//import { appLogger } from '../lib/logger';

declare global {
  interface Window {
    __budgetTrackerTestApi?: {
      disconnectWorker: () => void;
      cancelSampleDataImport?: () => void;
      cloudSync?: {
        getSchedulerState: () => string;
        syncNow: () => Promise<void>;
        injectGoogleToken: (token: string, expiresAtMs: number) => void;
      };
    };
  }
}

interface DatabaseStatusSlice {
  isInitialized: boolean;
  isDatabaseLoaded: boolean;
  isLoading: boolean;
  error: string | null;
  workerStatus: WorkerStatus | null;
  databaseSource: DatabaseSource;
  databaseSourceState: PersistedDatabaseSourceState;
  syncStatus: AutoSyncSnapshot;
  /** Fine-grained progress within a single sync attempt, null when not actively syncing. */
  syncStage: SyncStage | null;
  /** Shared with the pre-init gate — Settings also needs it for "Open from Google Drive/OneDrive" once the app is already running. */
  cloudFilePicker: CloudFilePickerState;
}

interface DatabaseLifecycleSlice {
  createOrOpenDatabase: (isNew: boolean) => Promise<void>;
  loadDatabaseFromFile: (file: File) => Promise<void>;
  exportDatabase: () => Promise<Uint8Array | null>;
  connectCloudSource: (provider?: CloudProvider) => Promise<void>;
  migrateDatabaseToCloud: (provider: CloudProvider) => Promise<void>;
  saveDatabaseToCurrentCloud: () => Promise<void>;
  switchToLocalSource: () => void;
  /**
   * Verifies `current`, then re-wraps the root key under `next` (a new
   * password, or a switch between password and recovery phrase) and (if
   * cloud-linked) immediately re-syncs so the cloud copy carries the new
   * master slot. No stored block is re-encrypted.
   */
  changeMaster: (current: MasterSecret, next: MasterSecret) => Promise<{ syncError: string | null }>;
  /** The key slots registered on this device (readable while locked). */
  getUnlockMethods: () => Promise<UnlockMethods>;
  /** Registers a passkey or cloud unlock slot on this device. */
  addUnlockSlot: (slot: NewConvenienceSlot) => Promise<SlotSummary>;
  /** Removes a passkey or cloud slot; the master slot cannot be removed. */
  removeUnlockSlot: (slotId: string) => Promise<void>;
  renameUnlockSlot: (slotId: string, label: string) => Promise<void>;
  /** Syncs to cloud (if linked), closes the connection, and gates the app until the password is re-entered. Pass `{ skipSync: true }` to lock anyway after a failed sync attempt. */
  lockDatabase: (options?: { skipSync?: boolean }) => Promise<{ locked: boolean; syncError: string | null }>;
  syncNow: () => Promise<void>;
  setAutoSyncEnabled: (enabled: boolean) => void;
  setSyncIntervalMinutes: (minutes: number) => void;
  reconnectCloudSource: () => Promise<void>;
  resolveCloudConflict: (choice: ConflictResolutionChoice) => Promise<void>;
  disconnectCloudProvider: (provider: CloudProvider) => void;
  closeCloudFilePicker: () => void;
  handleCloudFileSelected: (file: CloudLinkedFile) => Promise<void>;
  /** Best-effort teardown of this tab's SharedWorker connection — used by the dev-only test API. */
  disconnectWorker: () => void;
  /** Debug-only Reset App: terminates the SharedWorker itself and the storage it holds. */
  terminateWorker: (options?: { includeLogs?: boolean }) => Promise<void>;
}

interface DatabaseDiagnosticsSlice {
  executeCustomQuery: (sql: string, timeoutMs?: number) => Promise<any[]>;
}

interface DatabaseContextType {
  status: DatabaseStatusSlice;
  collections: DatabaseCollectionsSlice;
  lifecycle: DatabaseLifecycleSlice;
  transactions: DatabaseTransactionSlice;
  categories: DatabaseCategorySlice;
  companies: DatabaseCompanySlice;
  accounts: DatabaseAccountSlice;
  projects: DatabaseProjectSlice;
  users: DatabaseUserSlice;
  trips: DatabaseTripSlice;
  subscriptions: DatabaseSubscriptionsSlice;
  budgets: DatabaseBudgetSlice;
  diagnostics: DatabaseDiagnosticsSlice;
  notifications: DatabaseNotificationsSlice;
  aiTools: DatabaseAiToolsSlice;
  budgetFunds: DatabaseBudgetFundsSlice;
  classification: DatabaseClassificationSlice;
  loans: DatabaseLoansSlice;
  preferences: DatabasePreferencesSlice;
  imports: DatabaseImportsSlice;
  tripExpenses: DatabaseTripExpensesSlice;
  transactionDetails: DatabaseTransactionDetailsSlice;
  labelsBackup: DatabaseLabelsBackupSlice;
  statementBalances: DatabaseStatementBalancesSlice;
}

const DatabaseStatusContext = createContext<DatabaseStatusSlice | null>(null);
const DatabaseCollectionsContext =
  createContext<DatabaseCollectionsSlice | null>(null);
const DatabaseLifecycleContext =
  createContext<DatabaseLifecycleSlice | null>(null);
const DatabaseTransactionsContext =
  createContext<DatabaseTransactionSlice | null>(null);
const DatabaseCategoriesContext =
  createContext<DatabaseCategorySlice | null>(null);
const DatabaseCompaniesContext =
  createContext<DatabaseCompanySlice | null>(null);
const DatabaseAccountsContext =
  createContext<DatabaseAccountSlice | null>(null);
const DatabaseProjectsContext =
  createContext<DatabaseProjectSlice | null>(null);
const DatabaseUsersContext = createContext<DatabaseUserSlice | null>(null);
const DatabaseTripsContext = createContext<DatabaseTripSlice | null>(null);
const DatabaseSubscriptionsContext =
  createContext<DatabaseSubscriptionsSlice | null>(null);
const DatabaseBudgetContext = createContext<DatabaseBudgetSlice | null>(null);
const DatabaseDiagnosticsContext =
  createContext<DatabaseDiagnosticsSlice | null>(null);
const DatabaseNotificationsContext =
  createContext<DatabaseNotificationsSlice | null>(null);
const DatabaseAiToolsContext = createContext<DatabaseAiToolsSlice | null>(null);
const DatabaseBudgetFundsContext =
  createContext<DatabaseBudgetFundsSlice | null>(null);
const DatabaseClassificationContext =
  createContext<DatabaseClassificationSlice | null>(null);
const DatabaseLoansContext = createContext<DatabaseLoansSlice | null>(null);
const DatabasePreferencesContext = createContext<DatabasePreferencesSlice | null>(null);
const DatabaseImportsContext = createContext<DatabaseImportsSlice | null>(null);
const DatabaseTripExpensesContext = createContext<DatabaseTripExpensesSlice | null>(null);
const DatabaseTransactionDetailsContext = createContext<DatabaseTransactionDetailsSlice | null>(null);
const DatabaseLabelsBackupContext = createContext<DatabaseLabelsBackupSlice | null>(null);
const DatabaseStatementBalancesContext = createContext<DatabaseStatementBalancesSlice | null>(null);

function useRequiredContext<T>(
  context: React.Context<T | null>,
  hookName: string
): T {
  const value = useContext(context);
  if (!value) {
    throw new Error(`${hookName} must be used within a DatabaseProvider`);
  }

  return value;
}

export const useDatabaseStatus = () =>
  useRequiredContext(DatabaseStatusContext, 'useDatabaseStatus');

export const useDatabaseCollections = () =>
  useRequiredContext(DatabaseCollectionsContext, 'useDatabaseCollections');

export const useDatabaseLifecycle = () =>
  useRequiredContext(DatabaseLifecycleContext, 'useDatabaseLifecycle');

export const useDatabaseTransactions = () =>
  useRequiredContext(DatabaseTransactionsContext, 'useDatabaseTransactions');

export const useDatabaseCategories = () =>
  useRequiredContext(DatabaseCategoriesContext, 'useDatabaseCategories');

export const useDatabaseCompanies = () =>
  useRequiredContext(DatabaseCompaniesContext, 'useDatabaseCompanies');

export const useDatabaseAccounts = () =>
  useRequiredContext(DatabaseAccountsContext, 'useDatabaseAccounts');

export const useDatabaseProjects = () =>
  useRequiredContext(DatabaseProjectsContext, 'useDatabaseProjects');

export const useDatabaseUsers = () =>
  useRequiredContext(DatabaseUsersContext, 'useDatabaseUsers');

export const useDatabaseTrips = () =>
  useRequiredContext(DatabaseTripsContext, 'useDatabaseTrips');

export const useDatabaseSubscriptions = () =>
  useRequiredContext(DatabaseSubscriptionsContext, 'useDatabaseSubscriptions');

export const useDatabaseBudget = () =>
  useRequiredContext(DatabaseBudgetContext, 'useDatabaseBudget');

export const useDatabaseDiagnostics = () =>
  useRequiredContext(DatabaseDiagnosticsContext, 'useDatabaseDiagnostics');

export const useDatabaseNotifications = () =>
  useRequiredContext(DatabaseNotificationsContext, 'useDatabaseNotifications');

export const useDatabaseAiTools = () =>
  useRequiredContext(DatabaseAiToolsContext, 'useDatabaseAiTools');

export const useDatabaseBudgetFunds = () =>
  useRequiredContext(DatabaseBudgetFundsContext, 'useDatabaseBudgetFunds');

export const useDatabaseClassification = () =>
  useRequiredContext(DatabaseClassificationContext, 'useDatabaseClassification');

export const useDatabaseLoans = () =>
  useRequiredContext(DatabaseLoansContext, 'useDatabaseLoans');

export const useDatabasePreferences = () =>
  useRequiredContext(DatabasePreferencesContext, 'useDatabasePreferences');

export const useDatabaseImports = () =>
  useRequiredContext(DatabaseImportsContext, 'useDatabaseImports');

export const useDatabaseTripExpenses = () =>
  useRequiredContext(DatabaseTripExpensesContext, 'useDatabaseTripExpenses');

export const useDatabaseTransactionDetails = () =>
  useRequiredContext(DatabaseTransactionDetailsContext, 'useDatabaseTransactionDetails');

export const useDatabaseLabelsBackup = () =>
  useRequiredContext(DatabaseLabelsBackupContext, 'useDatabaseLabelsBackup');
export const useDatabaseStatementBalances = () =>
  useRequiredContext(DatabaseStatementBalancesContext, 'useDatabaseStatementBalances');

export const useDatabaseContext = (): DatabaseContextType => ({
  status: useDatabaseStatus(),
  collections: useDatabaseCollections(),
  lifecycle: useDatabaseLifecycle(),
  transactions: useDatabaseTransactions(),
  categories: useDatabaseCategories(),
  companies: useDatabaseCompanies(),
  accounts: useDatabaseAccounts(),
  projects: useDatabaseProjects(),
  users: useDatabaseUsers(),
  trips: useDatabaseTrips(),
  subscriptions: useDatabaseSubscriptions(),
  budgets: useDatabaseBudget(),
  diagnostics: useDatabaseDiagnostics(),
  notifications: useDatabaseNotifications(),
  aiTools: useDatabaseAiTools(),
  budgetFunds: useDatabaseBudgetFunds(),
  classification: useDatabaseClassification(),
  loans: useDatabaseLoans(),
  preferences: useDatabasePreferences(),
  imports: useDatabaseImports(),
  tripExpenses: useDatabaseTripExpenses(),
  transactionDetails: useDatabaseTransactionDetails(),
  labelsBackup: useDatabaseLabelsBackup(),
  statementBalances: useDatabaseStatementBalances(),
});

interface DatabaseProviderProps {
  children: React.ReactNode;
}

export const DatabaseProvider: React.FC<DatabaseProviderProps> = ({
  children,
}) => {
  const {
    collections,
    loadAllData,
    refreshTransactions,
    refreshBudgets,
    refreshCategories,
    refreshCompanies,
    refreshAccounts,
    refreshProjects,
    refreshUsers,
    refreshTrips,
    refreshMerchantRules,
    refreshRecurringSeries,
    refreshNotifications,
    refreshClassificationRules,
    refreshLoans,
    refreshCurrencyPreferences,
  } = useDatabaseCollectionsState({
    getDatabaseService: () => databaseService,
  });

  const {
    databaseService,
    databaseSource,
    databaseSourceState,
    setDatabaseSourceState,
    initializationState,
    isLoading,
    error,
    workerStatus,
    sampleDataImportProgress,
    disconnectWorker,
    terminateWorker,
    storageMigrationStage,
    cloudFilePicker,
    setError,
    handleBrowserTestComplete,
    handlePasswordSetupConfirmed,
    handlePreferencesConfirmed,
    skipPreferences,
    setupDefaultCurrency,
    handleInitialAccountConfirmed,
    skipInitialAccount,
    handlePasswordEntrySubmitted,
    cancelPasswordEntry,
    handleStorageChoiceSelected,
    createOrOpenDatabase,
    loadDatabaseFromFile,
    connectCloudSource,
    closeCloudFilePicker,
    handleCloudFileSelected,
    migrateDatabaseToCloud,
    saveDatabaseToCurrentCloud,
    switchToLocalSource,
    cancelSampleDataImport,
    lockDatabaseState,
    handleUnlockSubmitted,
    handleLockedResetRequested,
    unlockMethods,
    refreshUnlockMethods,
    unlockOrigin,
    pendingArchiveMasterType,
    handleLegacyResetRequested,
  } = useDatabaseInitialization({ loadAllData });

  const {
    syncStatus,
    syncStage,
    syncNow,
    setAutoSyncEnabled,
    setSyncIntervalMinutes,
    reconnect: reconnectCloudSource,
    resolveConflict: resolveCloudConflict,
  } = useCloudAutoSync({
    databaseService,
    databaseSourceState,
    setDatabaseSourceState,
    initializationState,
  });

  // Dev-only test hooks, consolidated here (rather than split across the
  // hooks that own each piece) so there's a single owner of this global —
  // two independent effects racing to set/merge the same window property
  // would be fragile.
  useEffect(() => {
    if (typeof window === 'undefined' || process.env.NODE_ENV === 'production') {
      return;
    }

    window.__budgetTrackerTestApi = {
      disconnectWorker,
      cancelSampleDataImport,
      cloudSync: {
        getSchedulerState: () => syncStatus.state,
        syncNow,
        injectGoogleToken: (token: string, expiresAtMs: number) => {
          storeGoogleToken({ accessToken: token, expiresAtMs, scope: GOOGLE_SCOPE });
        },
      },
    };

    return () => {
      delete window.__budgetTrackerTestApi;
    };
  }, [disconnectWorker, cancelSampleDataImport, syncStatus.state, syncNow]);

  const disconnectCloudProvider = useCallback(
    (provider: CloudProvider) => {
      setDatabaseSourceState(disconnectCloudProviderAction(provider));
    },
    [setDatabaseSourceState]
  );

  const exportDatabase = useCallback(async (): Promise<Uint8Array | null> => {
    if (!databaseService) {
      return null;
    }

    try {
      return await databaseService.exportDatabase();
    } catch (err) {
      console.error('Failed to export database:', err);
      setError(err instanceof Error ? err.message : 'Failed to export database');
      return null;
    }
  }, [databaseService, setError]);

  /**
   * Re-wraps the root key under the new master secret (verifying the current
   * one first) and, when cloud-linked, immediately re-syncs so the cloud
   * copy carries the new master slot rather than the old one. A re-wrap
   * writes no SQL, so nothing marks the database dirty by itself — mark it
   * here, or syncNow would report "no changes" and upload nothing.
   */
  const changeMaster = useCallback(
    async (current: MasterSecret, next: MasterSecret): Promise<{ syncError: string | null }> => {
      if (!databaseService) throw new Error('Database service not initialized');

      await databaseService.replaceMaster(current, next);
      void refreshUnlockMethods();

      if (databaseSource === 'local') {
        return { syncError: null };
      }

      setDatabaseSourceState(markPendingChanges(new Date().toISOString()));
      await syncNow();
      return { syncError: loadPersistedDatabaseSourceState().lastSyncError };
    },
    [databaseService, databaseSource, syncNow, refreshUnlockMethods, setDatabaseSourceState]
  );

  const getUnlockMethods = useCallback(async (): Promise<UnlockMethods> => {
    if (!databaseService) throw new Error('Database service not initialized');
    return databaseService.getUnlockMethods();
  }, [databaseService]);

  const addUnlockSlot = useCallback(
    async (slot: NewConvenienceSlot): Promise<SlotSummary> => {
      if (!databaseService) throw new Error('Database service not initialized');
      const summary = await databaseService.addSlot(slot);
      void refreshUnlockMethods();
      return summary;
    },
    [databaseService, refreshUnlockMethods]
  );

  const removeUnlockSlot = useCallback(
    async (slotId: string): Promise<void> => {
      if (!databaseService) throw new Error('Database service not initialized');
      await databaseService.removeSlot(slotId);
      void refreshUnlockMethods();
    },
    [databaseService, refreshUnlockMethods]
  );

  const renameUnlockSlot = useCallback(
    async (slotId: string, label: string): Promise<void> => {
      if (!databaseService) throw new Error('Database service not initialized');
      await databaseService.renameSlot(slotId, label);
      void refreshUnlockMethods();
    },
    [databaseService, refreshUnlockMethods]
  );

  /**
   * Syncs to cloud (if linked) then closes the connection and forgets the
   * key, gating the app until it's re-entered. If a cloud sync is needed and
   * fails, the connection is left open and the caller (Settings UI) gets the
   * failure back to decide whether to confirm locking anyway via
   * `{ skipSync: true }`.
   */
  const lockDatabase = useCallback(
    async (options?: { skipSync?: boolean }): Promise<{ locked: boolean; syncError: string | null }> => {
      if (!databaseService) throw new Error('Database service not initialized');

      if (databaseSource !== 'local' && !options?.skipSync) {
        await syncNow();
        const syncError = loadPersistedDatabaseSourceState().lastSyncError;
        if (syncError) {
          return { locked: false, syncError };
        }
      }

      await databaseService.lockDatabase();
      lockDatabaseState();
      return { locked: true, syncError: null };
    },
    [databaseService, databaseSource, syncNow, lockDatabaseState]
  );

  const transactionsSlice = useDatabaseTransactionSlice({
    databaseService,
    refreshTransactions,
    refreshCategories,
    refreshCompanies,
    refreshRecurringSeries,
  });
  const { accountsSlice, usersSlice } = useDatabaseAccountManagementSlices({
    databaseService,
    refreshAccounts,
    refreshUsers,
  });
  const {
    categoriesSlice,
    companiesSlice,
    projectsSlice,
    tripsSlice,
  } = useDatabaseCatalogAndPlanningSlices({
    databaseService,
    refreshCategories,
    refreshCompanies,
    refreshProjects,
    refreshTrips,
    refreshTransactions,
  });
  const subscriptionsSlice = useDatabaseSubscriptionsSlice({
    databaseService,
    refreshTransactions,
    refreshCompanies,
    refreshMerchantRules,
    refreshRecurringSeries,
  });
  const budgetSlice = useDatabaseBudgetSlice({
    databaseService,
    refreshBudgets,
  });
  const notificationsSlice = useDatabaseNotificationsSlice({
    databaseService,
    refreshNotifications,
  });
  // Undoing an AI change can put back rows of any table.
  const refreshAllCollections = useCallback(async () => {
    await Promise.all([
      refreshTransactions(),
      refreshBudgets(),
      refreshCategories(),
      refreshCompanies(),
      refreshAccounts(),
      refreshProjects(),
      refreshUsers(),
      refreshTrips(),
      refreshMerchantRules(),
      refreshRecurringSeries(),
      refreshNotifications(),
      refreshClassificationRules(),
      refreshLoans(),
      refreshCurrencyPreferences(),
    ]);
  }, [
    refreshAccounts,
    refreshBudgets,
    refreshCategories,
    refreshClassificationRules,
    refreshCompanies,
    refreshCurrencyPreferences,
    refreshLoans,
    refreshMerchantRules,
    refreshNotifications,
    refreshProjects,
    refreshRecurringSeries,
    refreshTransactions,
    refreshTrips,
    refreshUsers,
  ]);
  const aiToolsSlice = useDatabaseAiToolsSlice({ databaseService, refreshAllCollections });
  const budgetFundsSlice = useDatabaseBudgetFundsSlice({ databaseService });
  const classificationSlice = useDatabaseClassificationSlice({
    databaseService,
    refreshTransactions,
    refreshClassificationRules,
  });
  const loansSlice = useDatabaseLoansSlice({
    databaseService,
    refreshLoans,
    refreshTransactions,
    refreshAccounts,
  });
  const preferencesSlice = useDatabasePreferencesSlice({
    databaseService,
    refreshCurrencyPreferences,
    refreshTransactions,
    refreshBudgets,
  });
  const statementBalancesSlice = useDatabaseStatementBalancesSlice({ databaseService });
  const importsSlice = useDatabaseImportsSlice({
    databaseService,
    refreshTransactions,
    refreshAccounts,
    refreshLoans,
    notifyStatementBalancesChanged: statementBalancesSlice.notifyStatementBalancesChanged,
  });
  const tripExpensesSlice = useDatabaseTripExpensesSlice({
    databaseService,
    refreshTransactions,
  });
  const transactionDetailsSlice = useDatabaseTransactionDetailsSlice({
    databaseService,
    refreshTransactions,
  });
  const labelsBackupSlice = useDatabaseLabelsBackupSlice({
    databaseService,
    refreshTransactions,
    refreshCategories,
    refreshCompanies,
    refreshProjects,
    refreshTrips,
    refreshMerchantRules,
    refreshClassificationRules,
  });

  // Custom SQL query execution
  const executeCustomQuery = useCallback(async (sql: string, timeoutMs?: number): Promise<any[]> => {
    if (!databaseService) {
      throw new Error('Database service not initialized');
    }

    try {
      // Sanitize the query to prevent dangerous operations
      const trimmedSql = sql.trim().toLowerCase();

      // Block potentially dangerous operations
      const dangerousKeywords = ['drop', 'delete', 'update', 'insert', 'alter', 'truncate'];
      const isDangerous = dangerousKeywords.some(keyword =>
        trimmedSql.includes(keyword + ' ') || trimmedSql.startsWith(keyword)
      );

      if (isDangerous) {
        throw new Error('Only SELECT queries are allowed for security reasons');
      }

      if (timeoutMs !== undefined) {
        return await databaseService.executeCustomQueryWithTimeout(sql, timeoutMs);
      }
      return await databaseService.executeCustomQuery(sql);
    } catch (err) {
      console.error('Failed to execute custom query:', err);
      throw err;
    }
  }, [databaseService]);

  const statusValue = useMemo(
    () => ({
      isInitialized: initializationState === 'initialized',
      isDatabaseLoaded: initializationState === 'initialized',
      isLoading,
      error,
      workerStatus,
      databaseSource,
      databaseSourceState,
      syncStatus,
      syncStage,
      cloudFilePicker,
    }),
    [
      initializationState,
      isLoading,
      error,
      workerStatus,
      databaseSource,
      databaseSourceState,
      syncStatus,
      syncStage,
      cloudFilePicker,
    ]
  );

  const lifecycleValue = useMemo(
    () => ({
      createOrOpenDatabase,
      loadDatabaseFromFile,
      exportDatabase,
      connectCloudSource,
      migrateDatabaseToCloud,
      saveDatabaseToCurrentCloud,
      switchToLocalSource,
      changeMaster,
      getUnlockMethods,
      addUnlockSlot,
      removeUnlockSlot,
      renameUnlockSlot,
      lockDatabase,
      syncNow,
      setAutoSyncEnabled,
      setSyncIntervalMinutes,
      reconnectCloudSource,
      resolveCloudConflict,
      disconnectCloudProvider,
      closeCloudFilePicker,
      handleCloudFileSelected,
      disconnectWorker,
      terminateWorker,
    }),
    [
      createOrOpenDatabase,
      loadDatabaseFromFile,
      exportDatabase,
      connectCloudSource,
      migrateDatabaseToCloud,
      saveDatabaseToCurrentCloud,
      switchToLocalSource,
      changeMaster,
      getUnlockMethods,
      addUnlockSlot,
      removeUnlockSlot,
      renameUnlockSlot,
      lockDatabase,
      syncNow,
      setAutoSyncEnabled,
      setSyncIntervalMinutes,
      reconnectCloudSource,
      resolveCloudConflict,
      disconnectCloudProvider,
      closeCloudFilePicker,
      handleCloudFileSelected,
      disconnectWorker,
      terminateWorker,
    ]
  );

  const diagnosticsValue = useMemo(
    () => ({
      executeCustomQuery,
    }),
    [executeCustomQuery]
  );

  if (initializationState !== 'initialized') {
    return (
      <DatabaseInitializationGate
        databaseSource={databaseSource}
        initializationState={initializationState}
        isLoading={isLoading}
        error={error}
        sampleDataImportProgress={sampleDataImportProgress}
        storageMigrationStage={storageMigrationStage}
        cloudFilePicker={cloudFilePicker}
        onBrowserTestComplete={handleBrowserTestComplete}
        onCreateOrOpenDatabase={createOrOpenDatabase}
        onLoadDatabaseFromFile={loadDatabaseFromFile}
        onConnectCloudSource={connectCloudSource}
        onCloseCloudFilePicker={closeCloudFilePicker}
        onCloudFileSelected={handleCloudFileSelected}
        onSwitchToLocalSource={switchToLocalSource}
        onCancelSampleDataImport={cancelSampleDataImport}
        onPasswordSetupConfirmed={handlePasswordSetupConfirmed}
        onPreferencesConfirmed={handlePreferencesConfirmed}
        onSkipPreferences={skipPreferences}
        setupDefaultCurrency={setupDefaultCurrency}
        onInitialAccountConfirmed={handleInitialAccountConfirmed}
        onSkipInitialAccount={skipInitialAccount}
        onPasswordEntrySubmitted={handlePasswordEntrySubmitted}
        onCancelPasswordEntry={cancelPasswordEntry}
        onStorageChoiceSelected={handleStorageChoiceSelected}
        onUnlockSubmitted={handleUnlockSubmitted}
        onResetApp={isDebugMode() ? handleLockedResetRequested : undefined}
        unlockMethods={unlockMethods}
        unlockOrigin={unlockOrigin}
        pendingArchiveMasterType={pendingArchiveMasterType}
        onLegacyReset={handleLegacyResetRequested}
      />
    );
  }

  return (
    <DatabaseStatusContext.Provider value={statusValue}>
      <DatabaseCollectionsContext.Provider value={collections}>
        <DatabaseLifecycleContext.Provider value={lifecycleValue}>
          <DatabaseTransactionsContext.Provider value={transactionsSlice}>
            <DatabaseCategoriesContext.Provider value={categoriesSlice}>
              <DatabaseCompaniesContext.Provider value={companiesSlice}>
                <DatabaseAccountsContext.Provider value={accountsSlice}>
                  <DatabaseProjectsContext.Provider value={projectsSlice}>
                    <DatabaseUsersContext.Provider value={usersSlice}>
                      <DatabaseTripsContext.Provider value={tripsSlice}>
                        <DatabaseSubscriptionsContext.Provider value={subscriptionsSlice}>
                          <DatabaseBudgetContext.Provider value={budgetSlice}>
                            <DatabaseDiagnosticsContext.Provider value={diagnosticsValue}>
                            <DatabaseNotificationsContext.Provider value={notificationsSlice}>
                            <DatabaseAiToolsContext.Provider value={aiToolsSlice}>
                            <DatabaseBudgetFundsContext.Provider value={budgetFundsSlice}>
                            <DatabaseClassificationContext.Provider value={classificationSlice}>
                            <DatabaseLoansContext.Provider value={loansSlice}>
                            <DatabasePreferencesContext.Provider value={preferencesSlice}>
                            <DatabaseImportsContext.Provider value={importsSlice}>
                            <DatabaseTripExpensesContext.Provider value={tripExpensesSlice}>
                            <DatabaseTransactionDetailsContext.Provider value={transactionDetailsSlice}>
                            <DatabaseLabelsBackupContext.Provider value={labelsBackupSlice}>
                            <DatabaseStatementBalancesContext.Provider value={statementBalancesSlice}>
                            <CurrencyPreferencesContext.Provider value={collections.currencyPreferences}>
                              {children}
                            </CurrencyPreferencesContext.Provider>
                            </DatabaseStatementBalancesContext.Provider>
                            </DatabaseLabelsBackupContext.Provider>
                            </DatabaseTransactionDetailsContext.Provider>
                            </DatabaseTripExpensesContext.Provider>
                            </DatabaseImportsContext.Provider>
                            </DatabasePreferencesContext.Provider>
                            </DatabaseLoansContext.Provider>
                            </DatabaseClassificationContext.Provider>
                            </DatabaseBudgetFundsContext.Provider>
                            </DatabaseAiToolsContext.Provider>
                            </DatabaseNotificationsContext.Provider>
                            </DatabaseDiagnosticsContext.Provider>
                          </DatabaseBudgetContext.Provider>
                        </DatabaseSubscriptionsContext.Provider>
                      </DatabaseTripsContext.Provider>
                    </DatabaseUsersContext.Provider>
                  </DatabaseProjectsContext.Provider>
                </DatabaseAccountsContext.Provider>
              </DatabaseCompaniesContext.Provider>
            </DatabaseCategoriesContext.Provider>
          </DatabaseTransactionsContext.Provider>
        </DatabaseLifecycleContext.Provider>
      </DatabaseCollectionsContext.Provider>
    </DatabaseStatusContext.Provider>
  );
};
