"use client";

import { useDatabaseBudget, useDatabaseCollections } from './DatabaseContext';

/** W-2s of the household (the Budget page's W-2 section). */
export function useW2Slice() {
  const collections = useDatabaseCollections();
  const budgets = useDatabaseBudget();

  return {
    users: collections.users,
    /** Bumped by every budget, income source and W-2 change, and by transactions. */
    dataVersion: `${collections.budgetVersion}:${collections.transactionVersion}`,
    getW2s: budgets.getW2s,
    getW2Overview: budgets.getW2Overview,
    saveW2: budgets.saveW2,
    deleteW2: budgets.deleteW2,
  };
}
