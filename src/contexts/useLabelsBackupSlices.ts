'use client';

// Page-facing slice for the transaction labels backup (Settings → Data & Backup).
// Re-exported from useDatabaseSlices.ts (the hub).

import { useDatabaseCollections, useDatabaseLabelsBackup, useDatabaseStatus } from './DatabaseContext';

export function useLabelsBackupSlice() {
  const collections = useDatabaseCollections();
  const status = useDatabaseStatus();
  const labels = useDatabaseLabelsBackup();
  return {
    isDatabaseLoaded: status.isDatabaseLoaded,
    accounts: collections.accounts,
    users: collections.users,
    exportTransactionLabels: labels.exportTransactionLabels,
    previewTransactionLabels: labels.previewTransactionLabels,
    countTransactionLabelMatches: labels.countTransactionLabelMatches,
    importTransactionLabels: labels.importTransactionLabels,
  };
}
