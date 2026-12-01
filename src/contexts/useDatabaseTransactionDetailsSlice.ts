"use client";

import { useCallback, useMemo } from 'react';

import type { DatabaseService } from '../lib/databaseService';
import type {
  TransactionDetail,
  TransactionDetailPreview,
  TransactionDetailSaveResult,
  TransactionDetailSource,
} from '../types/transactionDetails';

/**
 * Provider-domain slice for document details (schema v11): items read from
 * receipts and expense reports, linked to the transactions they cover. They
 * are read per transaction (not a cached collection); a save or a removal
 * bumps transactionVersion, which is what the grids re-read on (the indicator
 * on a row, and a comment a save filled in).
 */
export interface DatabaseTransactionDetailsSlice {
  /** Every item that covers any of these transactions, each with all of its charges. */
  getTransactionDetails: (transactionIds: number[]) => Promise<TransactionDetail[]>;
  /** What a save would do, without writing (the consent card shows it). Throws what the save would throw. */
  previewTransactionDetails: (records: unknown) => Promise<TransactionDetailPreview[]>;
  /** Saves a batch, all or nothing. `records` is validated by the service. */
  saveTransactionDetails: (records: unknown, source?: TransactionDetailSource) => Promise<TransactionDetailSaveResult[]>;
  removeTransactionDetail: (detailId: number) => Promise<void>;
}

interface UseDatabaseTransactionDetailsSliceOptions {
  databaseService: Pick<DatabaseService, 'transactionDetails'> | null;
  refreshTransactions: () => Promise<void>;
}

export function useDatabaseTransactionDetailsSlice({
  databaseService,
  refreshTransactions,
}: UseDatabaseTransactionDetailsSliceOptions): DatabaseTransactionDetailsSlice {
  const requireService = useCallback(() => {
    if (!databaseService) {
      throw new Error('Database service not initialized');
    }
    return databaseService.transactionDetails;
  }, [databaseService]);

  const getTransactionDetails = useCallback(
    async (transactionIds: number[]) => requireService().listForTransactions(transactionIds),
    [requireService]
  );

  const previewTransactionDetails = useCallback(async (records: unknown) => requireService().preview(records), [requireService]);

  const saveTransactionDetails = useCallback(
    async (records: unknown, source: TransactionDetailSource = 'ai') => {
      const saved = await requireService().saveMany(records, source);
      await refreshTransactions();
      return saved;
    },
    [refreshTransactions, requireService]
  );

  const removeTransactionDetail = useCallback(
    async (detailId: number) => {
      await requireService().remove(detailId);
      await refreshTransactions();
    },
    [refreshTransactions, requireService]
  );

  return useMemo(
    () => ({ getTransactionDetails, previewTransactionDetails, saveTransactionDetails, removeTransactionDetail }),
    [getTransactionDetails, previewTransactionDetails, saveTransactionDetails, removeTransactionDetail]
  );
}
