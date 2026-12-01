'use client';

// Page-facing slice for document details (schema v11): what a receipt or an
// expense report says about a transaction, shown from the transaction grids.
// Re-exported from useDatabaseSlices.ts (the hub).

import { useDatabaseCollections, useDatabaseTransactionDetails } from './DatabaseContext';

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
