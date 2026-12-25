import { describe, expect, it } from 'vitest';

import type { MerchantRule, TransactionType } from '@/types/database';

import type { ClassifiedHistoryRow } from './aiClassificationSuggestions';
import { planLabelCarry, summarizeLabelCarry, type LabelCarryCandidate } from './labelCarry';

const SALARY = 1;
const GROCERIES = 2;
const DINING = 3;
const EMPLOYER = 10;
const MARKET = 11;

function catalog(merchantRules: MerchantRule[] = []) {
  return {
    categories: [
      { id: SALARY, type: 'income' as const },
      { id: GROCERIES, type: 'expense' as const },
      { id: DINING, type: 'expense' as const },
    ],
    companyIds: new Set([EMPLOYER, MARKET]),
    merchantRules,
  };
}

function candidate(id: number, description: string, type: TransactionType = 'expense', labels: Partial<LabelCarryCandidate> = {}): LabelCarryCandidate {
  return { id, description, type, category_id: null, company_id: null, ...labels };
}

function labelled(description: string, type: TransactionType, category_id: number | null, company_id: number | null, occurrences = 1): ClassifiedHistoryRow {
  return { description, type, category_id, company_id, occurrences };
}

function rule(overrides: Partial<MerchantRule> = {}): MerchantRule {
  return {
    id: 1,
    rule_key: 'user:market',
    source: 'user',
    pattern: 'FRESH MARKET',
    match_type: 'prefix',
    priority: 50,
    merchant_name: 'Fresh Market',
    service_name: null,
    default_kind: 'purchase',
    enabled: 1,
    user_modified: 0,
    notes: null,
    default_category_id: GROCERIES,
    created_at: '',
    updated_at: '',
    ...overrides,
  };
}

describe('planLabelCarry', () => {
  it('gives a new paycheck the category and company of the earlier ones, whatever its reference number', () => {
    const history = [
      labelled('CEDAR VALLEY PAYROLL RBR261120646100', 'income', SALARY, EMPLOYER),
      labelled('CEDAR VALLEY PAYROLL RBR261120646101', 'income', SALARY, EMPLOYER),
    ];
    const plan = planLabelCarry([candidate(7, 'Cedar Valley Payroll RBR261120646105', 'income')], history, catalog());
    expect(plan).toEqual([{ transactionId: 7, categoryId: SALARY, companyId: EMPLOYER, categorySource: 'history' }]);
  });

  it('needs two labelled rows before it carries anything', () => {
    const history = [labelled('CEDAR VALLEY PAYROLL', 'income', SALARY, EMPLOYER)];
    expect(planLabelCarry([candidate(7, 'CEDAR VALLEY PAYROLL', 'income')], history, catalog())).toEqual([]);
  });

  it('leaves a merchant the user files case by case alone, and forgives one stray label in ten', () => {
    const rows = [candidate(7, 'FRESH MARKET #214')];
    const divided = [labelled('FRESH MARKET', 'expense', GROCERIES, null, 5), labelled('FRESH MARKET', 'expense', DINING, null, 5)];
    expect(planLabelCarry(rows, divided, catalog())).toEqual([]);

    const mostly = [labelled('FRESH MARKET', 'expense', GROCERIES, null, 8), labelled('FRESH MARKET', 'expense', DINING, null, 2)];
    expect(planLabelCarry(rows, mostly, catalog())).toEqual([]);

    const nearlyAll = [labelled('FRESH MARKET', 'expense', GROCERIES, null, 9), labelled('FRESH MARKET', 'expense', DINING, null, 1)];
    expect(planLabelCarry(rows, nearlyAll, catalog())).toEqual([
      { transactionId: 7, categoryId: GROCERIES, companyId: null, categorySource: 'history' },
    ]);
  });

  it('fills only what is missing and never replaces a label', () => {
    const history = [labelled('FRESH MARKET', 'expense', GROCERIES, MARKET, 4)];
    const plan = planLabelCarry(
      [
        candidate(1, 'FRESH MARKET #214', 'expense', { category_id: DINING }),
        candidate(2, 'FRESH MARKET #907', 'expense', { company_id: EMPLOYER }),
      ],
      history,
      catalog()
    );
    expect(plan).toEqual([
      { transactionId: 1, categoryId: null, companyId: MARKET, categorySource: null },
      { transactionId: 2, categoryId: GROCERIES, companyId: null, categorySource: 'history' },
    ]);
  });

  it('keeps income and expense categories apart, and knows the merchant across types', () => {
    const history = [labelled('FRESH MARKET', 'expense', GROCERIES, MARKET, 3)];
    const plan = planLabelCarry(
      [candidate(1, 'FRESH MARKET', 'refund'), candidate(2, 'FRESH MARKET', 'income'), candidate(3, 'FRESH MARKET', 'transfer')],
      history,
      catalog()
    );
    expect(plan).toEqual([
      // A refund nets out of the spending it reverses: it takes the expense category.
      { transactionId: 1, categoryId: GROCERIES, companyId: MARKET, categorySource: 'history' },
      { transactionId: 2, categoryId: null, companyId: MARKET, categorySource: null },
    ]);
  });

  it('uses the category of a merchant rule only for a merchant with no labels of the user', () => {
    const rows = [candidate(7, 'FRESH MARKET #214')];
    // The company is left to the subscription scan, which reads the same rule.
    expect(planLabelCarry(rows, [], catalog([rule()]))).toEqual([
      { transactionId: 7, categoryId: GROCERIES, companyId: null, categorySource: 'merchantRule' },
    ]);
    const divided = [labelled('FRESH MARKET', 'expense', GROCERIES, null), labelled('FRESH MARKET', 'expense', DINING, null)];
    expect(planLabelCarry(rows, divided, catalog([rule()]))).toEqual([]);
    expect(planLabelCarry(rows, [], catalog([rule({ enabled: 0 })]))).toEqual([]);
    expect(planLabelCarry(rows, [], catalog([rule({ default_category_id: null })]))).toEqual([]);
    // An expense category is not for an income row.
    expect(planLabelCarry([candidate(8, 'FRESH MARKET REBATE', 'income')], [], catalog([rule()]))).toEqual([]);
  });

  it('takes no evidence from a deleted company or a category of the wrong type', () => {
    const history = [
      labelled('CEDAR VALLEY PAYROLL', 'income', GROCERIES, 99, 6), // an expense category on income rows, a company that is gone
    ];
    expect(planLabelCarry([candidate(7, 'CEDAR VALLEY PAYROLL', 'income')], history, catalog())).toEqual([]);
  });

  it('counts what it carried', () => {
    const plan = planLabelCarry(
      [candidate(1, 'FRESH MARKET', 'expense', { category_id: DINING }), candidate(2, 'FRESH MARKET'), candidate(3, 'UNKNOWN SHOP')],
      [labelled('FRESH MARKET', 'expense', GROCERIES, MARKET, 3)],
      catalog()
    );
    expect(summarizeLabelCarry(3, plan)).toEqual({ scanned: 3, labelled: 2, categories: 1, companies: 2 });
  });
});
