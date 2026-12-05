import { describe, expect, it } from 'vitest';

import {
  buildLabelsTransactions,
  hashAccountNumber,
  matchLabelsTransactions,
  planLabelUpdates,
  proposeAccountPairs,
  readLabelsFile,
  type LabelsSourceTransactionRow,
  type LabelsTargetAccount,
  type LabelsTargetRow,
} from './labelsBackup';
import type { LabelsFileAccount, LabelsFileTransaction } from '../types/labelsBackup';

const source = (overrides: Partial<LabelsSourceTransactionRow>): LabelsSourceTransactionRow => ({
  account_id: 1,
  date: '2026-01-02',
  amount: -10,
  description: 'SHOP',
  hash_variation_seed: 0,
  external_id: null,
  category_name: null,
  company_name: null,
  project_id: null,
  trip_id: null,
  type: 'expense',
  type_source: 'sign',
  type_locked: 0,
  type_confidence: null,
  transfer_group_id: null,
  comment: null,
  is_excluded: 0,
  is_flagged: 0,
  ...overrides,
});

const target = (overrides: Partial<LabelsTargetRow>): LabelsTargetRow => ({
  id: 1,
  account_id: 9,
  date: '2026-01-02',
  amount: -10,
  description: 'SHOP',
  hash_variation_seed: 0,
  external_id: null,
  category_id: null,
  company_id: null,
  project_id: null,
  trip_id: null,
  type: 'expense',
  type_source: 'sign',
  type_locked: 0,
  type_confidence: null,
  transfer_group_id: null,
  comment: null,
  is_excluded: 0,
  is_flagged: 0,
  ...overrides,
});

const entry = (overrides: Partial<LabelsFileTransaction>): LabelsFileTransaction => ({
  account: 'a1',
  date: '2026-01-02',
  amount: -10,
  description: 'SHOP',
  ...overrides,
});

const fileAccount = (overrides: Partial<LabelsFileAccount>): LabelsFileAccount => ({
  ref: 'a1',
  name: 'Everyday',
  institution: 'First Bank',
  type: 'checking',
  currency: 'USD',
  card_last_fours: [],
  number_last_fours: [],
  number_hashes: [],
  ...overrides,
});

const targetAccount = (overrides: Partial<LabelsTargetAccount>): LabelsTargetAccount => ({
  id: 9,
  name: 'Everyday',
  institution: 'First Bank',
  type: 'checking',
  card_last_fours: [],
  number_last_fours: [],
  number_hashes: [],
  ...overrides,
});

describe('buildLabelsTransactions', () => {
  it('keeps only rows with a label and drops what a fresh import would set anyway', () => {
    const entries = buildLabelsTransactions([
      source({ description: 'PLAIN' }),
      source({ description: 'BLANK COMMENT', comment: '   ' }),
      source({ description: 'CATEGORISED', category_name: 'Food', hash_variation_seed: 2, external_id: 'X1' }),
      source({ description: 'LOCKED', type: 'refund', type_source: 'manual', type_locked: 1 }),
    ]);
    expect(entries).toEqual([
      { account: 'a1', date: '2026-01-02', amount: -10, description: 'CATEGORISED', category: 'Food', seed: 2, bank_id: 'X1' },
      { account: 'a1', date: '2026-01-02', amount: -10, description: 'LOCKED', type: 'refund', type_source: 'manual', type_locked: true },
    ]);
  });

  it('renumbers transfer groups in file order', () => {
    const entries = buildLabelsTransactions([
      source({ type: 'transfer', type_source: 'pair', transfer_group_id: 'uuid-b' }),
      source({ type: 'transfer', type_source: 'pair', transfer_group_id: 'uuid-a' }),
      source({ type: 'transfer', type_source: 'pair', transfer_group_id: 'uuid-b' }),
    ]);
    expect(entries.map((item) => item.transfer_group)).toEqual(['g1', 'g2', 'g1']);
  });
});

describe('hashAccountNumber', () => {
  it('ignores formatting and refuses fragments too short to identify an account', async () => {
    expect(await hashAccountNumber('0001-2345-6789')).toBe(await hashAccountNumber('000123456789'));
    expect(await hashAccountNumber('6789')).toBeNull();
  });
});

describe('readLabelsFile', () => {
  it('leaves out malformed transactions and counts them', () => {
    const { file, rejected } = readLabelsFile({
      kind: 'ptbudget-transaction-labels',
      version: 1,
      accounts: [fileAccount({})],
      transactions: [entry({}), { account: 'a1', date: '02/01/2026', amount: -1, description: 'x' }, entry({ type: 'bogus' as never })],
    });
    expect(file.transactions).toHaveLength(1);
    expect(rejected).toBe(2);
    expect(file.categories).toEqual([]);
  });
});

describe('proposeAccountPairs', () => {
  it('prefers an account number over a name, and a last four over a name', () => {
    const proposals = proposeAccountPairs(
      {
        accounts: [
          fileAccount({ ref: 'a1', number_hashes: ['h'] }),
          fileAccount({ ref: 'a2', name: 'Visa', type: 'credit', card_last_fours: ['4821'] }),
        ],
        transactions: [entry({ account: 'a1' }), entry({ account: 'a2' }), entry({ account: 'a2' })],
      },
      [
        targetAccount({ id: 1, name: 'Everyday' }),
        targetAccount({ id: 2, name: 'Renamed', number_hashes: ['h'] }),
        targetAccount({ id: 3, name: 'Other card', type: 'credit', card_last_fours: ['4821'] }),
      ]
    );
    expect(proposals.map((proposal) => [proposal.ref, proposal.accountId, proposal.reason, proposal.transactionCount])).toEqual([
      ['a1', 2, 'accountNumber', 1],
      ['a2', 3, 'lastFour', 2],
    ]);
  });

  it('leaves a tie for the user and never proposes one account twice', () => {
    const proposals = proposeAccountPairs(
      {
        accounts: [fileAccount({ ref: 'a1', institution: null }), fileAccount({ ref: 'a2', institution: null })],
        transactions: [],
      },
      [targetAccount({ id: 1, institution: null }), targetAccount({ id: 2, institution: null })]
    );
    expect(proposals.map((proposal) => proposal.accountId)).toEqual([null, null]);

    const single = proposeAccountPairs(
      { accounts: [fileAccount({ ref: 'a1' }), fileAccount({ ref: 'a2' })], transactions: [] },
      [targetAccount({ id: 1 })]
    );
    expect(single.map((proposal) => proposal.accountId)).toEqual([1, null]);
  });
});

describe('matchLabelsTransactions', () => {
  it('matches by bank id, then fingerprint, then loosely, each row once', () => {
    const rows = [
      target({ id: 1, hash_variation_seed: 0 }),
      target({ id: 2, hash_variation_seed: 5 }),
      target({ id: 3, description: 'BANK ROW', external_id: 'F1', amount: -99 }),
    ];
    const result = matchLabelsTransactions(
      [
        entry({ seed: 1 }), // its seed is gone: takes the first unclaimed identical row
        entry({}), // exact
        entry({ description: 'BANK ROW (renamed by the bank)', bank_id: 'F1', amount: -99 }),
        entry({ seed: 2 }), // a third identical charge with no row left
        entry({ account: 'a2' }),
      ],
      { a1: 9, a2: null },
      rows
    );
    expect(result.matches.sort((left, right) => left.index - right.index)).toEqual([
      { index: 0, rowId: 2, method: 'loose' },
      { index: 1, rowId: 1, method: 'fingerprint' },
      { index: 2, rowId: 3, method: 'bankId' },
    ]);
    expect(result.unmatched).toEqual([3]);
    expect(result.accountSkipped).toEqual([4]);
    expect(result.counts).toEqual({ bankId: 1, fingerprint: 1, loose: 1, unmatched: 1, accountSkipped: 1 });
  });

  it('never matches across accounts or on the description alone', () => {
    const result = matchLabelsTransactions(
      [entry({ amount: -11 }), entry({ date: '2026-01-03' })],
      { a1: 9 },
      [target({ id: 1 }), target({ id: 2, account_id: 8, amount: -11 })]
    );
    expect(result.matches).toEqual([]);
  });
});

describe('planLabelUpdates', () => {
  const resolvers = {
    category: (name: string) => ({ Food: 1 })[name as 'Food'] ?? null,
    company: () => 7,
    project: () => null,
    trip: (ref: string) => (ref === 't1' ? 3 : null),
    newGroupId: () => 'new-group',
  };

  it('applies what the file has, keeps what it has not, and skips rows that would not change', () => {
    const rows = new Map([
      [1, target({ id: 1, company_id: 5, comment: 'mine' })],
      [2, target({ id: 2, category_id: 1 })],
    ]);
    const { updates } = planLabelUpdates(
      [entry({ category: 'Food', trip: 't1', flagged: true }), entry({ category: 'Food' })],
      [
        { index: 0, rowId: 1, method: 'fingerprint' },
        { index: 1, rowId: 2, method: 'fingerprint' },
      ],
      rows,
      resolvers
    );
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({ id: 1, category_id: 1, company_id: 5, trip_id: 3, comment: 'mine', is_flagged: 1, previousTripId: null });
  });

  it("does not override a type locked here with the file's automatic one", () => {
    const rows = new Map([[1, target({ id: 1, type: 'refund', type_locked: 1, type_source: 'manual' })]]);
    const { updates } = planLabelUpdates(
      [entry({ type: 'expense', type_source: 'rule' })],
      [{ index: 0, rowId: 1, method: 'fingerprint' }],
      rows,
      resolvers
    );
    expect(updates).toEqual([]);
  });

  it('restores a transfer pair only when every leg matched', () => {
    const rows = new Map([
      [1, target({ id: 1 })],
      [2, target({ id: 2, amount: 10, type: 'income' })],
    ]);
    const entries = [
      entry({ type: 'transfer', type_source: 'pair', transfer_group: 'g1' }),
      entry({ amount: 10, type: 'transfer', type_source: 'pair', transfer_group: 'g1' }),
    ];
    const both = planLabelUpdates(entries, [
      { index: 0, rowId: 1, method: 'fingerprint' },
      { index: 1, rowId: 2, method: 'fingerprint' },
    ], rows, resolvers);
    expect(both.transferGroups).toBe(1);
    expect(both.updates.map((update) => update.transfer_group_id)).toEqual(['new-group', 'new-group']);
    expect(both.updates[1].typeChanged).toBe(true);

    const one = planLabelUpdates(entries, [{ index: 0, rowId: 1, method: 'fingerprint' }], rows, resolvers);
    expect(one.transferGroups).toBe(0);
    expect(one.updates[0]).toMatchObject({ type: 'transfer', transfer_group_id: null });
  });
});
