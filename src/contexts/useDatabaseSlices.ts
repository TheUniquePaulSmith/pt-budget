'use client';

import {
  useDatabaseAiTools,
  useDatabaseAccounts,
  useDatabaseBudget,
  useDatabaseCategories,
  useDatabaseCollections,
  useDatabaseCompanies,
  useDatabaseDiagnostics,
  useDatabaseLifecycle,
  useDatabaseProjects,
  useDatabaseStatus,
  useDatabaseSubscriptions,
  useDatabaseTransactions,
  useDatabaseTrips,
  useDatabaseUsers,
} from './DatabaseContext';

// Feature-owned page slices (schema v3). This file is the hub: feature agents
// add page-facing hooks in their own module and re-export them from here.
export {
  useNotificationsPageSlice,
  useNotificationBadgeSlice,
  useNotificationsRuntimeSlice,
} from './useNotificationsSlices';
export { useAiToolsSlice, useAiProviderSlice } from './useAiToolsSlices';
export { useBudgetFundsSlice } from './useBudgetFundsSlices';
export { useClassificationRulesSlice, useTransactionTypeActionsSlice } from './useClassificationSlices';
export { useLoansPageSlice, useSubscriptionsLoansSlice } from './useLoansSlices';
export { useCurrencyPreferencesSlice } from './usePreferencesSlices';
export { useAccountFreshness, useImportManageSlice, useImportWizardSlice } from './useImportsSlices';
export { useTripAssignSlice, useTripDetailSlice, useTripSummariesSlice } from './useTripExpensesSlices';
export { useTransactionDetailsSlice, useTransactionSummarySlice } from './useTransactionDetailsSlices';
export { useLabelsBackupSlice } from './useLabelsBackupSlices';
export { useAccountBalances } from './useAccountBalances';
export { useAccountStatementBalances, useReconciliationData } from './useStatementBalancesSlices';
export { useW2Slice } from './useW2Slices';

export function useAppShellSlice() {
  const status = useDatabaseStatus();
  const lifecycle = useDatabaseLifecycle();

  return {
    isDatabaseLoaded: status.isDatabaseLoaded,
    workerStatus: status.workerStatus,
    databaseSource: status.databaseSource,
    syncStatus: status.syncStatus,
    syncNow: lifecycle.syncNow,
    reconnectCloudSource: lifecycle.reconnectCloudSource,
    resolveCloudConflict: lifecycle.resolveCloudConflict,
  };
}

export function useSqlQuerySlice() {
  const diagnostics = useDatabaseDiagnostics();
  const status = useDatabaseStatus();

  return {
    executeCustomQuery: diagnostics.executeCustomQuery,
    isDatabaseLoaded: status.isDatabaseLoaded,
  };
}

export function useProjectsSlice() {
  const collections = useDatabaseCollections();
  const projects = useDatabaseProjects();
  const transactions = useDatabaseTransactions();

  return {
    projects: collections.projects,
    transactionVersion: collections.transactionVersion,
    getTransactionsByProjectPaginated: transactions.getTransactionsByProjectPaginated,
    getAllProjectCosts: transactions.getAllProjectCosts,
    addProject: projects.addProject,
    updateProject: projects.updateProject,
    deleteProject: projects.deleteProject,
  };
}

export function useTripsSlice() {
  const collections = useDatabaseCollections();
  const trips = useDatabaseTrips();

  return {
    trips: collections.trips,
    addTrip: trips.addTrip,
    updateTrip: trips.updateTrip,
    deleteTrip: trips.deleteTrip,
  };
}

export function useTransactionComposerSlice() {
  const transactions = useDatabaseTransactions();
  const categories = useDatabaseCategories();
  const companies = useDatabaseCompanies();
  const accountMethods = useDatabaseAccounts();
  const collections = useDatabaseCollections();

  return {
    addTransaction: transactions.addTransaction,
    updateTransaction: transactions.updateTransaction,
    addCategory: categories.addCategory,
    addCompany: companies.addCompany,
    categories: collections.categories,
    companies: collections.companies,
    accounts: collections.accounts,
    getAccountCards: accountMethods.getAccountCards,
    projects: collections.projects,
  };
}

export function useTransactionReportSlice() {
  const collections = useDatabaseCollections();
  const transactions = useDatabaseTransactions();
  const budgets = useDatabaseBudget();

  return {
    transactionVersion: collections.transactionVersion,
    budgetVersion: collections.budgetVersion,
    categories: collections.categories,
    companies: collections.companies,
    projects: collections.projects,
    accounts: collections.accounts,
    users: collections.users,
    trips: collections.trips,
    recurringSeries: collections.recurringSeries,
    defaultCurrency: collections.currencyPreferences.defaultCurrency,
    getTransactionsPaginated: transactions.getTransactionsPaginated,
    getTransactionsForExport: transactions.getTransactionsForExport,
    setTransactionComment: transactions.setTransactionComment,
    getEffectiveBudgetPlan: budgets.getEffectiveBudgetPlan,
    applyTransactionClassifications: transactions.applyTransactionClassifications,
    bulkLinkTransactionsToSeries: transactions.bulkLinkTransactionsToSeries,
  };
}

export function useTransactionQuickActionsSlice() {
  const collections = useDatabaseCollections();
  const transactions = useDatabaseTransactions();
  const companies = useDatabaseCompanies();

  return {
    categories: collections.categories,
    companies: collections.companies,
    trips: collections.trips,
    recurringSeries: collections.recurringSeries,
    setTransactionCategory: transactions.setTransactionCategory,
    setTransactionCompany: transactions.setTransactionCompany,
    setTransactionComment: transactions.setTransactionComment,
    linkTransactionToSeries: transactions.linkTransactionToSeries,
    unlinkTransactionFromSeries: transactions.unlinkTransactionFromSeries,
    updateTransactionLabels: transactions.updateTransactionLabels,
    deleteTransaction: transactions.deleteTransaction,
    setTransactionFlag: transactions.setTransactionFlag,
    setTransactionExcluded: transactions.setTransactionExcluded,
    setTransactionType: transactions.setTransactionType,
    addCompany: companies.addCompany,
    updateCompany: companies.updateCompany,
  };
}

export function useTransactionLabelingSlice() {
  const collections = useDatabaseCollections();
  const transactions = useDatabaseTransactions();

  return {
    projects: collections.projects,
    trips: collections.trips,
    updateTransactionLabels: transactions.updateTransactionLabels,
  };
}

export function useAiDatabaseToolsSlice() {
  const collections = useDatabaseCollections();
  const diagnostics = useDatabaseDiagnostics();
  const transactions = useDatabaseTransactions();
  const subscriptions = useDatabaseSubscriptions();
  const aiTools = useDatabaseAiTools();

  return {
    categories: collections.categories,
    companies: collections.companies,
    projects: collections.projects,
    trips: collections.trips,
    executeCustomQuery: diagnostics.executeCustomQuery,
    applyTransactionClassifications: transactions.applyTransactionClassifications,
    getUnmatchedRecurringClusters: subscriptions.getUnmatchedRecurringClusters,
    addMerchantRule: subscriptions.addMerchantRule,
    runSubscriptionScan: subscriptions.runSubscriptionScan,
    /** Records what an action writes as one change set of the AI change log, so it can be undone. */
    runInAiChangeSet: aiTools.runInAiChangeSet,
  };
}

export function useSubscriptionsSlice() {
  const collections = useDatabaseCollections();
  const subscriptions = useDatabaseSubscriptions();

  return {
    transactionVersion: collections.transactionVersion,
    // For the shared account/user filter (same scope as the Dashboard).
    accounts: collections.accounts,
    users: collections.users,
    companies: collections.companies,
    merchantRules: collections.merchantRules,
    recurringSeries: collections.recurringSeries,
    runSubscriptionScan: subscriptions.runSubscriptionScan,
    addMerchantRule: subscriptions.addMerchantRule,
    updateMerchantRule: subscriptions.updateMerchantRule,
    deleteMerchantRule: subscriptions.deleteMerchantRule,
    previewMerchantRuleMatches: subscriptions.previewMerchantRuleMatches,
    updateRecurringSeries: subscriptions.updateRecurringSeries,
    updateRecurringSeriesStatus: subscriptions.updateRecurringSeriesStatus,
    setRecurringSeriesCompany: subscriptions.setRecurringSeriesCompany,
    deleteRecurringSeries: subscriptions.deleteRecurringSeries,
    getRecurringSeriesWithStats: subscriptions.getRecurringSeriesWithStats,
    getTransactionsByIds: subscriptions.getTransactionsByIds,
    getSeriesTransactions: subscriptions.getSeriesTransactions,
    getUnmatchedRecurringClusters: subscriptions.getUnmatchedRecurringClusters,
  };
}

export function useDashboardSlice() {
  const collections = useDatabaseCollections();
  const transactions = useDatabaseTransactions();
  const budgets = useDatabaseBudget();

  return {
    transactionVersion: collections.transactionVersion,
    budgetVersion: collections.budgetVersion,
    categories: collections.categories,
    accounts: collections.accounts,
    users: collections.users,
    defaultCurrency: collections.currencyPreferences.defaultCurrency,
    exchangeRates: collections.currencyPreferences.exchangeRates,
    getRecentTransactions: transactions.getRecentTransactions,
    getDashboardSummary: transactions.getDashboardSummary,
    getChartData: transactions.getChartData,
    setTransactionComment: transactions.setTransactionComment,
    getBudgetStatus: budgets.getBudgetStatus,
  };
}

export function useBudgetPageSlice() {
  const collections = useDatabaseCollections();
  const budgets = useDatabaseBudget();

  return {
    categories: collections.categories,
    accounts: collections.accounts,
    users: collections.users,
    budgetVersion: collections.budgetVersion,
    transactionVersion: collections.transactionVersion,
    getBudgetPlans: budgets.getBudgetPlans,
    saveBudgetPlan: budgets.saveBudgetPlan,
    deleteBudgetPlan: budgets.deleteBudgetPlan,
    getEffectiveBudgetPlan: budgets.getEffectiveBudgetPlan,
    getBudgetStatus: budgets.getBudgetStatus,
    getIncomeSources: budgets.getIncomeSources,
    addIncomeSource: budgets.addIncomeSource,
    updateIncomeSource: budgets.updateIncomeSource,
    deleteIncomeSource: budgets.deleteIncomeSource,
    syncIncomeDeposits: budgets.syncIncomeDeposits,
    getIncomePaychecks: budgets.getIncomePaychecks,
    getIncomePaycheckSummaries: budgets.getIncomePaycheckSummaries,
    previewIncomeMatches: budgets.previewIncomeMatches,
    detectPayroll: budgets.detectPayroll,
    setIncomePaycheckKind: budgets.setIncomePaycheckKind,
    excludeIncomeDeposit: budgets.excludeIncomeDeposit,
    updateIncomeSourceAmount: budgets.updateIncomeSourceAmount,
  };
}

export function useAccountManagementSlice() {
  const collections = useDatabaseCollections();
  const accounts = useDatabaseAccounts();
  const users = useDatabaseUsers();

  return {
    accounts: collections.accounts,
    users: collections.users,
    defaultCurrency: collections.currencyPreferences.defaultCurrency,
    addAccountWithCard: accounts.addAccountWithCard,
    deleteAccount: accounts.deleteAccount,
    updateAccount: accounts.updateAccount,
    addUser: users.addUser,
    updateUser: users.updateUser,
    deleteUser: users.deleteUser,
    getAccountCards: accounts.getAccountCards,
    addAccountCard: accounts.addAccountCard,
    deleteAccountCard: accounts.deleteAccountCard,
    updateAccountCard: accounts.updateAccountCard,
  };
}

export function useManageDataSlice() {
  const collections = useDatabaseCollections();
  const categories = useDatabaseCategories();
  const companies = useDatabaseCompanies();

  return {
    categories: collections.categories,
    companies: collections.companies,
    addCategory: categories.addCategory,
    addCompany: companies.addCompany,
    updateCompany: companies.updateCompany,
  };
}

export function useSettingsSlice() {
  const lifecycle = useDatabaseLifecycle();
  const status = useDatabaseStatus();
  const subscriptions = useDatabaseSubscriptions();
  const collections = useDatabaseCollections();

  return {
    /** The primary user names a new passkey in the OS picker. */
    users: collections.users,
    exportDatabase: lifecycle.exportDatabase,
    reseedCommunityRules: subscriptions.reseedCommunityRules,
    getMerchantRuleCounts: subscriptions.getMerchantRuleCounts,
    getMerchantRulesSeedVersion: subscriptions.getMerchantRulesSeedVersion,
    exportMerchantRules: subscriptions.exportMerchantRules,
    importMerchantRules: subscriptions.importMerchantRules,
    connectCloudSource: lifecycle.connectCloudSource,
    migrateDatabaseToCloud: lifecycle.migrateDatabaseToCloud,
    saveDatabaseToCurrentCloud: lifecycle.saveDatabaseToCurrentCloud,
    switchToLocalSource: lifecycle.switchToLocalSource,
    changeMaster: lifecycle.changeMaster,
    getUnlockMethods: lifecycle.getUnlockMethods,
    addUnlockSlot: lifecycle.addUnlockSlot,
    removeUnlockSlot: lifecycle.removeUnlockSlot,
    renameUnlockSlot: lifecycle.renameUnlockSlot,
    lockDatabase: lifecycle.lockDatabase,
    syncNow: lifecycle.syncNow,
    setAutoSyncEnabled: lifecycle.setAutoSyncEnabled,
    setSyncIntervalMinutes: lifecycle.setSyncIntervalMinutes,
    reconnectCloudSource: lifecycle.reconnectCloudSource,
    resolveCloudConflict: lifecycle.resolveCloudConflict,
    disconnectCloudProvider: lifecycle.disconnectCloudProvider,
    closeCloudFilePicker: lifecycle.closeCloudFilePicker,
    handleCloudFileSelected: lifecycle.handleCloudFileSelected,
    disconnectWorker: lifecycle.disconnectWorker,
    terminateWorker: lifecycle.terminateWorker,
    isDatabaseLoaded: status.isDatabaseLoaded,
    databaseSource: status.databaseSource,
    databaseSourceState: status.databaseSourceState,
    syncStatus: status.syncStatus,
    syncStage: status.syncStage,
    cloudFilePicker: status.cloudFilePicker,
    error: status.error,
  };
}