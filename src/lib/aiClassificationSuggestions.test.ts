import { describe, expect, it } from 'vitest';

import type { TransactionClassificationSuggestion } from '@/types/ai';
import type { Category, Company, MerchantRule } from '@/types/database';
import {
  buildClassificationSuggestions,
  buildModelSuggestions,
  describeUnmatchedForModel,
  findNameMatch,
  groupClassificationSuggestions,
  mergeClassificationSuggestions,
  normalizeModelProposals,
  suggestedCompanyName,
  type ClassificationCandidateRow,
} from './aiClassificationSuggestions';

const stamp = { created_at: '2026-01-01', updated_at: '2026-01-01' };
const categories: Category[] = [
  { id: 1, name: 'Groceries', type: 'expense', color: '#000', ...stamp },
  { id: 2, name: 'Dining', type: 'expense', color: '#000', ...stamp },
  { id: 3, name: 'Shopping', type: 'expense', color: '#000', ...stamp },
  { id: 4, name: 'Salary', type: 'income', color: '#000', ...stamp },
  { id: 5, name: 'Gas', type: 'expense', color: '#000', ...stamp },
];
const companies: Company[] = [
  { id: 10, name: 'Kroger', ...stamp },
  { id: 11, name: 'Amazon', ...stamp },
  { id: 12, name: 'DoorDash', ...stamp },
];

function row(id: number, description: string, overrides: Partial<ClassificationCandidateRow> = {}): ClassificationCandidateRow {
  return {
    id,
    date: '2026-11-01',
    amount: -20,
    description,
    type: 'expense',
    category_id: null,
    company_id: null,
    account_currency: 'USD',
    ...overrides,
  };
}

function rule(overrides: Partial<MerchantRule>): MerchantRule {
  return {
    id: 1,
    rule_key: 'user:1',
    source: 'user',
    pattern: 'BREEZELINE',
    match_type: 'prefix',
    priority: 50,
    merchant_name: 'Breezeline',
    service_name: null,
    default_kind: 'bill',
    enabled: 1,
    user_modified: 0,
    default_category_id: null,
    ...stamp,
    ...overrides,
  };
}

describe('findNameMatch', () => {
  it('matches whole words only and prefers the longest name', () => {
    expect(findNameMatch('SHELL OIL VEGAS NV', categories)).toBeNull();
    expect(findNameMatch('AMAZON.COM*7S6B37S73', companies)?.name).toBe('Amazon');
    const names = [{ name: 'Amazon' }, { name: 'Amazon Prime' }];
    expect(findNameMatch('AMAZON PRIME*MEMBERSHIP', names)?.name).toBe('Amazon Prime');
  });
});

describe('buildClassificationSuggestions', () => {
  it('prefers the user\'s earlier classifications of the same merchant over catalog names', () => {
    const [suggestion] = buildClassificationSuggestions(
      [row(1, 'KROGER #847 SL')],
      [
        { description: 'KROGER #512 SL', type: 'expense', category_id: 1, company_id: 10, occurrences: 4 },
        { description: 'KROGER #847 SL', type: 'expense', category_id: 3, company_id: null, occurrences: 1 },
      ],
      { categories, companies }
    );

    expect(suggestion).toMatchObject({
      categoryId: 1,
      categoryName: 'Groceries',
      companyId: 10,
      companyName: 'Kroger',
      source: 'history',
      evidenceCount: 4,
      merchantKey: 'KROGER SL',
    });
  });

  it('uses a merchant rule for the company and its default category', () => {
    const [suggestion] = buildClassificationSuggestions(
      [row(1, 'BREEZELINE 800-555-1234')],
      [],
      { categories, companies, merchantRules: [rule({ default_category_id: 3 })] }
    );

    expect(suggestion).toMatchObject({
      categoryId: 3,
      companyName: 'Breezeline',
      companyId: undefined,
      source: 'merchantRule',
    });
  });

  it('credits history only when every proposed field came from it', () => {
    const [suggestion] = buildClassificationSuggestions(
      [row(1, 'GAS & GO 4412')],
      [{ description: 'GAS & GO 9981', type: 'expense', category_id: null, company_id: 10, occurrences: 12 }],
      { categories, companies }
    );

    expect(suggestion).toMatchObject({ categoryId: 5, companyId: 10, source: 'catalog', evidenceCount: undefined });
  });

  it('only proposes the fields a row is missing', () => {
    const [suggestion] = buildClassificationSuggestions(
      [row(1, 'DD *DOORDASH ALADDINSE', { category_id: 2 })],
      [],
      { categories, companies }
    );

    expect(suggestion.categoryId).toBeUndefined();
    expect(suggestion).toMatchObject({ companyId: 12, source: 'catalog' });
  });

  it('draws income from income categories and leaves unmatched rows without values', () => {
    const [payroll, brewery] = buildClassificationSuggestions(
      [
        row(1, 'EATON CORPORATIO PAYROLL', { type: 'income', amount: 2000 }),
        row(2, 'TST* CAMPFIRE BREWING'),
      ],
      [{ description: 'EATON CORPORATIO PAYROLL', type: 'income', category_id: 2, company_id: null, occurrences: 3 }],
      { categories, companies }
    );

    // A Dining (expense) history entry is no evidence for an income row.
    expect(payroll).toMatchObject({ categoryType: 'income', source: undefined, categoryId: undefined });
    expect(brewery).toMatchObject({ source: undefined, merchantKey: 'CAMPFIRE BREWING', confidence: undefined });
  });
});

describe('model proposals', () => {
  it('validates proposals', () => {
    expect(() => normalizeModelProposals('x')).toThrow('proposals must be an array');
    expect(() => normalizeModelProposals([{ transactionIds: [], categoryName: 'Dining' }])).toThrow('transactionId');
    expect(() => normalizeModelProposals([{ transactionIds: [1] }])).toThrow('categoryName or a companyName');
  });

  it('resolves names to catalog ids and keeps unknown names for creation', () => {
    const proposals = normalizeModelProposals([
      { transactionIds: [1, 2, 99], categoryName: 'dining', companyName: 'Campfire Brewing', reason: 'A brewery' },
      { transactionIds: [3], categoryName: 'Paychecks', companyName: 'kroger' },
    ]);
    const { suggestions, unknownTransactionIds } = buildModelSuggestions(
      proposals,
      [row(1, 'TST* CAMPFIRE BREWING'), row(2, 'TST*CAMPFIRE BREWING 2'), row(3, 'KROGER PAYROLL', { type: 'income' })],
      { categories, companies }
    );

    expect(unknownTransactionIds).toEqual([99]);
    expect(suggestions[0]).toMatchObject({
      transactionId: 1,
      categoryId: 2,
      categoryName: 'Dining',
      companyName: 'Campfire Brewing',
      companyId: undefined,
      source: 'model',
      reason: 'A brewery',
    });
    expect(buildModelSuggestions(
      normalizeModelProposals([{ transactionIds: [7], categoryName: 'Dining' }]),
      [row(7, 'AMAZON MKTPL*X1', { category_id: 3 })],
      { categories, companies }
    )).toEqual({ suggestions: [], unknownTransactionIds: [], alreadyClassifiedIds: [7] });
    // "Paychecks" is not an income category yet: it stays a name (created on apply).
    expect(suggestions[2]).toMatchObject({ categoryId: undefined, categoryName: 'Paychecks', companyId: 10, categoryType: 'income' });
  });
});

describe('grouping and merging', () => {
  const staged = buildClassificationSuggestions(
    [
      row(1, 'AMAZON MKTPL*HW3D56NA3'),
      row(2, 'AMAZON MKTPL*JU5DJ1NK3'),
      row(3, 'AMAZON.COM*7S6B37S73'),
      row(4, 'TST* CAMPFIRE BREWING'),
      row(5, 'AMERICAN 00175326700625'),
      row(6, 'AMERICAN 00175326700636'),
    ],
    [],
    { categories, companies }
  );

  it('groups one proposal together and unmatched rows by merchant, matched first', () => {
    const groups = groupClassificationSuggestions(staged);

    expect(groups.map((group) => [group.label, group.matched, group.suggestions.length])).toEqual([
      ['Amazon', true, 3],
      ['AMERICAN', false, 2],
      ['CAMPFIRE BREWING', false, 1],
    ]);
  });

  it('describes only the unmatched groups for the model', () => {
    expect(describeUnmatchedForModel(staged)).toEqual([
      expect.objectContaining({ merchant: 'AMERICAN', transactionIds: [5, 6], categoryType: 'expense' }),
      expect.objectContaining({ merchant: 'CAMPFIRE BREWING', transactionIds: [4] }),
    ]);
  });

  it('replaces an earlier suggestion for the same transaction', () => {
    const modelPick: TransactionClassificationSuggestion = { transactionId: 4, categoryId: 2, source: 'model' };
    const merged = mergeClassificationSuggestions(staged, [modelPick]);

    expect(merged).toHaveLength(staged.length);
    expect(merged.find((suggestion) => suggestion.transactionId === 4)).toBe(modelPick);
  });

  it('keeps rows with different trips apart and merges one proposal across sources', () => {
    const tx = (id: number) => ({ id, date: '2026-11-01', amount: -9, description: 'UBER *TRIP' });
    const groups = groupClassificationSuggestions([
      { transactionId: 1, tripId: 5, merchantKey: 'UBER TRIP', categoryType: 'expense', source: 'model', transaction: tx(1) },
      { transactionId: 2, tripId: 6, merchantKey: 'UBER TRIP', categoryType: 'expense', source: 'model', transaction: tx(2) },
      { transactionId: 3, companyId: 11, companyName: 'Amazon', categoryType: 'expense', source: 'history', evidenceCount: 4, transaction: tx(3) },
      { transactionId: 4, companyId: 11, companyName: 'Amazon', categoryType: 'expense', source: 'catalog', transaction: tx(4) },
    ]);

    expect(groups.filter((group) => group.label === 'UBER TRIP')).toHaveLength(2);
    const amazon = groups.filter((group) => group.label === 'Amazon');
    expect(amazon).toHaveLength(1);
    // The group's source line is its weakest row's.
    expect(amazon[0]).toMatchObject({ source: 'catalog', evidenceCount: undefined });
  });

  it('suggests a readable company name from a merchant key', () => {
    expect(suggestedCompanyName('CAMPFIRE BREWING')).toBe('Campfire Brewing');
  });
});
