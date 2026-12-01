'use client';

// Page-facing slice for document details (schema v11): what a receipt or an
// expense report says about a transaction, shown from the transaction grids.
// Re-exported from useDatabaseSlices.ts (the hub).

import {
  useDatabaseCollections,
  useDatabaseSubscriptions,
  useDatabaseTransactionDetails,
  useDatabaseTransactions,
} from './DatabaseContext';

/** Reading and removing the document details of transactions (the details dialog). */
export function useTransactionDetailsSlice() {
  const collections = useDatabaseCollections();
  const details = useDatabaseTransactionDetails();

  return {
    /** Changes whenever transactions or their details change: re-read on it. */
    transactionVersion: collections.transactionVersion,
    accounts: collections.accounts,
    users: collections.users,
    getTransactionDetails: details.getTransactionDetails,
    removeTransactionDetail: details.removeTransactionDetail,
  };
}

/**
 * One transaction looked up by its id, wherever it is named: the summary
 * dialog a reference in the AI chat opens, and the lookup that tells which
 * references exist.
 */
export function useTransactionSummarySlice() {
  const collections = useDatabaseCollections();
  const transactions = useDatabaseTransactions();
  const subscriptions = useDatabaseSubscriptions();

  return {
    /** Changes whenever transactions change: read again on it. */
    transactionVersion: collections.transactionVersion,
    accounts: collections.accounts,
    users: collections.users,
    trips: collections.trips,
    getTransactionById: transactions.getTransactionById,
    getTransactionsByIds: subscriptions.getTransactionsByIds,
  };
}
