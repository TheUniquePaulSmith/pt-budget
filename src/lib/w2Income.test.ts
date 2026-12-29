import { describe, expect, it } from 'vitest';

import type { W2Statement } from '../types/database';
import { buildW2Overview, compareW2, validateW2, W2_ERRORS, w2TakeHome } from './w2Income';

const TODAY = '2026-12-28';

function w2(overrides: Partial<W2Statement> = {}): W2Statement {
  return {
    id: 1, user_id: 1, income_source_id: 5, year: 2025, employer_name: 'ACME', wages: 80000,
    federal_tax: 9000, social_security_tax: 5270, medicare_tax: 1232.5, state_tax: 3000, local_tax: 0,
    other_deductions: 1497.5, created_at: '', updated_at: '', ...overrides,
  };
}

describe('w2Income', () => {
  it('works out the take-home from box 1 and what was withheld', () => {
    expect(w2TakeHome(w2())).toBe(60000);
    expect(w2TakeHome(w2({ local_tax: 0.1, other_deductions: 1497.7 }))).toBe(59999.7);
  });

  it('names the first thing wrong with a W-2', () => {
    expect(validateW2(w2(), TODAY)).toBeNull();
    expect(validateW2(w2({ year: 2026 }), TODAY)).toBeNull();
    expect(validateW2(w2({ user_id: null }), TODAY)).toBe(W2_ERRORS.userRequired);
    expect(validateW2(w2({ employer_name: '  ' }), TODAY)).toBe(W2_ERRORS.employerRequired);
    expect(validateW2(w2({ year: 2027 }), TODAY)).toBe(W2_ERRORS.yearInvalid);
    expect(validateW2(w2({ year: 25 }), TODAY)).toBe(W2_ERRORS.yearInvalid);
    expect(validateW2(w2({ wages: 0 }), TODAY)).toBe(W2_ERRORS.wagesInvalid);
    expect(validateW2(w2({ state_tax: -1 }), TODAY)).toBe(W2_ERRORS.amountInvalid);
    expect(validateW2(w2({ federal_tax: 90000 }), TODAY)).toBe(W2_ERRORS.deductionsTooHigh);
  });

  it('compares with what arrived plus what the imports cannot show, within 2 %', () => {
    expect(compareW2(w2(), { received: 45000, estimated: 14000 })).toMatchObject({ difference: -1000, status: 'matches' });
    expect(compareW2(w2(), { received: 45000, estimated: 0 })).toMatchObject({ difference: -15000, status: 'below' });
    expect(compareW2(w2(), { received: 62000, estimated: 0 })).toMatchObject({ difference: 2000, status: 'above' });
    // A small job is not held to a few dollars.
    const small = w2({ wages: 1000, federal_tax: 0, social_security_tax: 0, medicare_tax: 0, state_tax: 0, other_deductions: 0 });
    expect(compareW2(small, { received: 910, estimated: 0 }).status).toBe('matches');
  });

  it('does not call a W-2 off when there is nothing to compare it with', () => {
    expect(compareW2(w2({ income_source_id: null }), { received: 1, estimated: 0 })).toMatchObject({ difference: null, status: 'unlinked' });
    expect(compareW2(w2(), undefined)).toMatchObject({ difference: null, status: 'noPay' });
  });

  it('totals the compared W-2s of the year and leaves the rest as other income', () => {
    const pay = new Map([[5, { received: 60000, estimated: 0 }], [6, { received: 30000, estimated: 25000 }]]);
    const overview = buildW2Overview(2025, [w2(), w2({ id: 2, user_id: 2, income_source_id: 6 }), w2({ id: 3, income_source_id: null }), w2({ id: 4, year: 2024 })], pay, 91234.5);
    expect(overview.rows.map((row) => row.w2.id)).toEqual([1, 2, 3]);
    expect(overview.totals).toEqual({ takeHome: 120000, received: 90000, estimated: 25000, difference: -5000, compared: 2 });
    expect(overview.otherIncome).toBe(1234.5);
  });
});
