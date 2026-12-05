"use client";

import { useCallback, useMemo } from 'react';

import type { DatabaseService } from '../lib/databaseService';
import type {
  LabelsAccountMapping,
  LabelsFile,
  LabelsImportPreview,
  LabelsImportResult,
  LabelsMatchCounts,
} from '../types/labelsBackup';

/**
 * Provider-domain slice for the transaction labels backup. Exporting and
 * previewing only read; applying a file can create categories, companies,
 * projects, trips and rules and changes transactions, so it refreshes all of
 * those collections.
 */
export interface DatabaseLabelsBackupSlice {
  exportTransactionLabels: () => Promise<LabelsFile>;
  /** Checks a parsed file and proposes an account here for each of its accounts. */
  previewTransactionLabels: (file: unknown) => Promise<LabelsImportPreview & { rejected: number }>;
  countTransactionLabelMatches: (file: LabelsFile, mapping: LabelsAccountMapping) => Promise<LabelsMatchCounts>;
  importTransactionLabels: (file: LabelsFile, mapping: LabelsAccountMapping) => Promise<LabelsImportResult>;
}

interface UseDatabaseLabelsBackupSliceOptions {
  databaseService: Pick<DatabaseService, 'labelsBackup'> | null;
  refreshTransactions: () => Promise<void>;
  refreshCategories: () => Promise<void>;
  refreshCompanies: () => Promise<void>;
  refreshProjects: () => Promise<void>;
  refreshTrips: () => Promise<void>;
  refreshMerchantRules: () => Promise<void>;
  refreshClassificationRules: () => Promise<void>;
}

export function useDatabaseLabelsBackupSlice({
  databaseService,
  refreshTransactions,
  refreshCategories,
  refreshCompanies,
  refreshProjects,
  refreshTrips,
  refreshMerchantRules,
  refreshClassificationRules,
}: UseDatabaseLabelsBackupSliceOptions): DatabaseLabelsBackupSlice {
  const requireService = useCallback(() => {
    if (!databaseService) {
      throw new Error('Database service not initialized');
    }
    return databaseService.labelsBackup;
  }, [databaseService]);

  const exportTransactionLabels = useCallback(async () => requireService().exportFile(), [requireService]);

  const previewTransactionLabels = useCallback(async (file: unknown) => requireService().preview(file), [requireService]);

  const countTransactionLabelMatches = useCallback(
    async (file: LabelsFile, mapping: LabelsAccountMapping) => requireService().countMatches(file, mapping),
    [requireService]
  );

  const importTransactionLabels = useCallback(
    async (file: LabelsFile, mapping: LabelsAccountMapping) => {
      const result = await requireService().apply(file, mapping);
      await Promise.all([
        refreshCategories(),
        refreshCompanies(),
        refreshProjects(),
        refreshTrips(),
        refreshMerchantRules(),
        refreshClassificationRules(),
      ]);
      await refreshTransactions();
      return result;
    },
    [
      refreshCategories,
      refreshClassificationRules,
      refreshCompanies,
      refreshMerchantRules,
      refreshProjects,
      refreshTransactions,
      refreshTrips,
      requireService,
    ]
  );

  return useMemo(
    () => ({ exportTransactionLabels, previewTransactionLabels, countTransactionLabelMatches, importTransactionLabels }),
    [exportTransactionLabels, previewTransactionLabels, countTransactionLabelMatches, importTransactionLabels]
  );
}
