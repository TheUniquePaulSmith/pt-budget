/**
 * W-2s against the paychecks that arrived (pure: no database).
 *
 * A W-2 says what was earned, the bank says what arrived. Box 1 already
 * leaves out pre-tax deductions (401(k), health insurance, HSA), so the
 * expected take-home is box 1 less the taxes withheld and less whatever else
 * was taken out of the pay after tax. This is a check of the app's income
 * figures, not a tax calculation: nothing is estimated from tax tables, and
 * nothing is booked to make the two agree.
 */
import { roundCents } from './incomeMatching';
import type { W2Input, W2Statement } from '../types/database';

export const W2_ERRORS = {
  userRequired: 'W2_USER_REQUIRED',
  employerRequired: 'W2_EMPLOYER_REQUIRED',
  yearInvalid: 'W2_YEAR_INVALID',
  wagesInvalid: 'W2_WAGES_INVALID',
  amountInvalid: 'W2_AMOUNT_INVALID',
  deductionsTooHigh: 'W2_DEDUCTIONS_TOO_HIGH',
  sourceTaken: 'W2_SOURCE_TAKEN',
} as const;
export type W2ErrorCode = (typeof W2_ERRORS)[keyof typeof W2_ERRORS];

export function isW2Error(message: string | null | undefined): message is W2ErrorCode {
  return (Object.values(W2_ERRORS) as string[]).includes(message ?? '');
}

/** What is taken from box 1 on the way to the bank account, in form order. */
export const W2_DEDUCTION_FIELDS = [
  'federal_tax',
  'social_security_tax',
  'medicare_tax',
  'state_tax',
  'local_tax',
  'other_deductions',
] as const;
export type W2DeductionField = (typeof W2_DEDUCTION_FIELDS)[number];

const EARLIEST_YEAR = 1978;

export function w2TakeHome(w2: Pick<W2Input, 'wages' | W2DeductionField>): number {
  return roundCents(W2_DEDUCTION_FIELDS.reduce((left, field) => left - (w2[field] ?? 0), w2.wages));
}

/** The first thing wrong with a W-2, or null. */
export function validateW2(input: W2Input, today: string): W2ErrorCode | null {
  if (input.user_id == null) return W2_ERRORS.userRequired;
  if (input.employer_name.trim() === '') return W2_ERRORS.employerRequired;
  if (!Number.isInteger(input.year) || input.year < EARLIEST_YEAR || input.year > Number(today.slice(0, 4))) return W2_ERRORS.yearInvalid;
  if (!Number.isFinite(input.wages) || input.wages <= 0) return W2_ERRORS.wagesInvalid;
  if (W2_DEDUCTION_FIELDS.some((field) => !Number.isFinite(input[field] ?? 0) || (input[field] ?? 0) < 0)) return W2_ERRORS.amountInvalid;
  return w2TakeHome(input) < 0 ? W2_ERRORS.deductionsTooHigh : null;
}

/**
 *   matches   within the tolerance
 *   below     less arrived than the W-2 leads to
 *   above     more arrived
 *   noPay     no paycheck of that year is known to the app
 *   unlinked  no income source says which paychecks belong to it
 */
export type W2Status = 'matches' | 'below' | 'above' | 'noPay' | 'unlinked';

/** The paychecks of one income source in one year, in the default currency. */
export interface W2Pay {
  /** Regular pay and bonuses, without the trip reimbursements they carried. */
  received: number;
  /** Expected pay the imports do not cover (src/lib/incomeEstimates.ts). */
  estimated: number;
}

export interface W2Comparison extends W2Pay {
  w2: W2Statement;
  takeHome: number;
  /** received + estimated − takeHome; null when there is nothing to compare. */
  difference: number | null;
  status: W2Status;
}

export interface W2Overview {
  year: number;
  rows: W2Comparison[];
  /** Over the W-2s that could be compared. */
  totals: { takeHome: number; received: number; estimated: number; difference: number; compared: number };
  /** Income of the year that is not one of these paychecks: interest, gifts, another job. */
  otherIncome: number;
}

/** Rounding, a payday that slips over New Year's and small benefits: 2 %, at least 100. */
export function w2Tolerance(takeHome: number): number {
  return Math.max(100, takeHome * 0.02);
}

export function compareW2(w2: W2Statement, pay: W2Pay | undefined): W2Comparison {
  const takeHome = w2TakeHome(w2);
  const received = roundCents(pay?.received ?? 0);
  const estimated = roundCents(pay?.estimated ?? 0);
  const base = { w2, takeHome, received, estimated };
  if (w2.income_source_id == null) return { ...base, difference: null, status: 'unlinked' };
  if (received === 0 && estimated === 0) return { ...base, difference: null, status: 'noPay' };
  const difference = roundCents(received + estimated - takeHome);
  const status = Math.abs(difference) <= w2Tolerance(takeHome) ? 'matches' : difference < 0 ? 'below' : 'above';
  return { ...base, difference, status };
}

export function buildW2Overview(
  year: number,
  w2s: ReadonlyArray<W2Statement>,
  payBySource: ReadonlyMap<number, W2Pay>,
  /** Every income row of the year, whoever it came from. */
  totalIncome: number
): W2Overview {
  const rows = w2s
    .filter((w2) => w2.year === year)
    .map((w2) => compareW2(w2, w2.income_source_id == null ? undefined : payBySource.get(w2.income_source_id)));
  const compared = rows.filter((row) => row.difference != null);
  const sum = (value: (row: W2Comparison) => number) => roundCents(compared.reduce((total, row) => total + value(row), 0));
  const received = sum((row) => row.received);
  return {
    year,
    rows,
    totals: {
      takeHome: sum((row) => row.takeHome),
      received,
      estimated: sum((row) => row.estimated),
      difference: sum((row) => row.difference ?? 0),
      compared: compared.length,
    },
    otherIncome: Math.max(0, roundCents(totalIncome - received)),
  };
}
