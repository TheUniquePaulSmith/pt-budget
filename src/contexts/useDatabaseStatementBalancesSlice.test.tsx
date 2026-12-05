// @vitest-environment jsdom

import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { CommitInput } from '../lib/statementImport/types';
import { useDatabaseImportsSlice } from './useDatabaseImportsSlice';
import { useDatabaseStatementBalancesSlice } from './useDatabaseStatementBalancesSlice';

function setup() {
  const statementBalances = {
    listForAccount: vi.fn(async () => []),
    add: vi.fn(async () => 5),
    update: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
    getPeriodTransactions: vi.fn(async () => ({ rows: [], truncated: false })),
  };
  const { result } = renderHook(() => useDatabaseStatementBalancesSlice({ databaseService: { statementBalances } as never }));
  return { slice: result, statementBalances };
}

describe('useDatabaseStatementBalancesSlice', () => {
  it('throws when called without an initialized service', async () => {
    const { result } = renderHook(() => useDatabaseStatementBalancesSlice({ databaseService: null }));
    await expect(result.current.listStatementBalances(1)).rejects.toThrow('Database service not initialized');
  });

  it('passes reads straight through without telling anyone', async () => {
    const { slice, statementBalances } = setup();
    const entry = { account_id: 1, as_of_date: '2026-10-31', check: { status: 'baseline', expected: null, difference: null, from: null, transactionCount: 0 } } as const;

    await act(async () => {
      await slice.current.listStatementBalances(1);
      await slice.current.getStatementPeriodTransactions(entry);
    });

    expect(statementBalances.listForAccount).toHaveBeenCalledWith(1);
    expect(statementBalances.getPeriodTransactions).toHaveBeenCalledWith(entry);
    expect(slice.current.statementBalanceVersion).toBe(0);
  });

  it('bumps the version after every write, so balances and lists read again', async () => {
    const { slice, statementBalances } = setup();

    await act(async () => {
      expect(await slice.current.addStatementBalance({ account_id: 1, as_of_date: '2026-10-31', balance: 100 })).toBe(5);
    });
    expect(slice.current.statementBalanceVersion).toBe(1);
    await act(async () => {
      await slice.current.updateStatementBalance(5, { as_of_date: '2026-10-31', balance: 120, note: 'fixed' });
    });
    expect(statementBalances.update).toHaveBeenCalledWith(5, { as_of_date: '2026-10-31', balance: 120, note: 'fixed' });
    expect(slice.current.statementBalanceVersion).toBe(2);
    await act(async () => {
      await slice.current.removeStatementBalance(5);
    });
    expect(slice.current.statementBalanceVersion).toBe(3);
    // A writer elsewhere (an import) says so itself.
    act(() => slice.current.notifyStatementBalancesChanged());
    expect(slice.current.statementBalanceVersion).toBe(4);
  });

  it('leaves the version alone when a write is refused', async () => {
    const { slice, statementBalances } = setup();
    statementBalances.add.mockRejectedValueOnce(new Error('STATEMENT_BALANCE_DATE_TAKEN'));

    await act(async () => {
      await expect(slice.current.addStatementBalance({ account_id: 1, as_of_date: '2026-10-31', balance: 100 })).rejects.toThrow(
        'STATEMENT_BALANCE_DATE_TAKEN'
      );
    });
    expect(slice.current.statementBalanceVersion).toBe(0);
  });
});

describe('useDatabaseImportsSlice and statement balances', () => {
  const commitInput: CommitInput = {
    fileName: 'october.qfx',
    format: 'ofx',
    profileId: null,
    accountIds: [1],
    totalRows: 3,
    skippedRows: 0,
    rejectedRows: 0,
    issues: { counts: {}, assumptions: [], fixedRows: 0 },
    excludedTempIds: [],
    stagedDecisions: [],
    existingDecisions: [],
    statementBalances: [{ accountId: 1, asOfDate: '2026-10-31', balance: 4231.25 }],
  };

  function setupImports() {
    const imports = {
      commitStaged: vi.fn(async () => ({ batchId: 7, inserted: 3, duplicates: 0 })),
      recordStatementBalances: vi.fn(async () => undefined),
      getBatchLoanIds: vi.fn(async () => []),
      undoBatch: vi.fn(async () => ({ batchId: 7, transactions: 3, editedSinceImport: 0, loanPayments: 0, transferPairs: 0 })),
    };
    const notifyStatementBalancesChanged = vi.fn();
    const { result } = renderHook(() =>
      useDatabaseImportsSlice({
        databaseService: { imports, loans: { syncAccountSnapshot: vi.fn() } } as never,
        refreshTransactions: vi.fn(async () => undefined),
        refreshAccounts: vi.fn(async () => undefined),
        refreshLoans: vi.fn(async () => undefined),
        notifyStatementBalancesChanged,
      })
    );
    return { slice: result, imports, notifyStatementBalancesChanged };
  }

  it('says so after a commit, an undo and a file with nothing new, each of which can write or remove a balance', async () => {
    const { slice, imports, notifyStatementBalancesChanged } = setupImports();

    await act(async () => {
      await slice.current.commitStagedImport(commitInput);
    });
    expect(imports.commitStaged).toHaveBeenCalledWith(commitInput);
    expect(notifyStatementBalancesChanged).toHaveBeenCalledTimes(1);

    await act(async () => {
      await slice.current.recordStatementBalances(commitInput.statementBalances!);
    });
    expect(imports.recordStatementBalances).toHaveBeenCalledWith(commitInput.statementBalances);
    expect(notifyStatementBalancesChanged).toHaveBeenCalledTimes(2);

    await act(async () => {
      await slice.current.undoImportBatch(7);
    });
    expect(notifyStatementBalancesChanged).toHaveBeenCalledTimes(3);
  });

  it('says nothing when the write fails', async () => {
    const { slice, imports, notifyStatementBalancesChanged } = setupImports();
    imports.recordStatementBalances.mockRejectedValueOnce(new Error('disk full'));
    imports.commitStaged.mockRejectedValueOnce(new Error('insert refused'));

    await act(async () => {
      await expect(slice.current.recordStatementBalances([])).rejects.toThrow('disk full');
      await expect(slice.current.commitStagedImport(commitInput)).rejects.toThrow('insert refused');
    });
    expect(notifyStatementBalancesChanged).not.toHaveBeenCalled();
  });
});
