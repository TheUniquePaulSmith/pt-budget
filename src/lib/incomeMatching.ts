/**
 * Income-source matching (schema v10). Pure: no React, no database.
 *
 *   scheduledPaydays   the paydays of a source inside a date range (what the
 *                      expected-income figures count)
 *   allocatePaycheck   how a direct-deposit split divides one net paycheck
 *   validateSplits     the split rules the form enforces
 *   planIncomeLinks    which income rows are a source's deposits, grouped
 *                      into paychecks and typed regular / bonus
 *   buildPaychecks     the stored deposits as paychecks compared with the
 *                      expected net pay (the part of it that goes to accounts
 *                      whose data reaches the payday), plus the paydays that
 *                      were missed
 *   detectPayrollCandidates  finds payroll-looking deposits from the
 *                      employer name, expected net pay and pay cadence, and
 *                      proposes the description and the split
 *
 * Dates are `yyyy-MM-dd` strings, which compare in calendar order.
 */

import { addDaysISO, addMonthsISO } from './dateOnly';
import { normalizeDescription } from './merchantMatchingService';
import type {
  IncomeDepositKind,
  IncomeFrequency,
  IncomeSource,
  IncomeSourceMatchRule,
  IncomeSourceSplit,
  IncomeSourceSplitInput,
  MerchantRuleMatchType,
} from '../types/database';
import type {
  AccountDataThrough,
  DetectedPayroll,
  DetectedPayrollSplit,
  DetectPayrollOptions,
  IncomeDepositRow,
  IncomePaycheck,
  IncomePaycheckDeposit,
  IncomePaycheckPendingShare,
  IncomeSourcePaycheckSummary,
} from '../types/incomeSources';

/** Deposits this many days apart (or from their payday) belong to one paycheck. */
export const PAYDAY_WINDOW_DAYS = 3;
/** A regular paycheck within this much of the expected net pay is "as expected". */
export const PAYCHECK_TOLERANCE_RATIO = 0.05;
export const PAYCHECK_TOLERANCE_MIN = 25;
/** A payday counts as missed only this many days after it passed (posting delay). */
export const MISSING_GRACE_DAYS = 3;
/** Regular paychecks that must agree before a new expected amount is suggested. */
export const SUGGESTION_PAYCHECKS = 3;

const BONUS_TOKENS = new Set(['BONUS', 'BNS', 'COMMISSION', 'AWARD', 'INCENTIVE']);
const PAYROLL_TOKENS = new Set(['PAYROLL', 'PAYRL', 'SALARY', 'PAYCHECK', 'DIRDEP', 'WAGES']);
const PAYROLL_PHRASES = ['DIR DEP', 'DIRECT DEP', 'DIRECT DEPOSIT'];
/** Words a bank puts before the payer's name ("ACH DEPOSIT EATON …"). */
const LEADING_GENERIC_TOKENS = new Set(['ACH', 'DEPOSIT', 'DIRECT', 'DEP', 'DIR', 'CREDIT', 'ELECTRONIC', 'PPD', 'CCD', 'FROM', 'ONLINE', 'TRANSFER']);
/** Words of a company name that say nothing about which company it is. */
const EMPLOYER_STOP_WORDS = new Set([
  'INC', 'LLC', 'LTD', 'CORP', 'CORPORATION', 'CORPORATIO', 'CO', 'COMPANY', 'THE', 'GROUP', 'HOLDINGS', 'PAYROLL', 'AND', 'OF', 'PLC', 'GMBH', 'SA',
]);

export function roundCents(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * A deposit in the default currency, for totals across accounts: the
 * converted amount when the query gave one, the amount itself when it gave
 * none (a single currency), 0 while the account's rate is unknown (it drops
 * out of totals, as every money aggregate does).
 */
export function defaultAmount(row: Pick<IncomeDepositRow, 'amount' | 'default_amount'>): number {
  if (row.default_amount === undefined) return row.amount;
  return row.default_amount ?? 0;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function daysBetween(a: string, b: string): number {
  const [ay, am, ad] = a.split('-').map(Number);
  const [by, bm, bd] = b.split('-').map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86_400_000);
}

function lastDayOfMonth(year: number, monthIndex: number): number {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

function isoOf(year: number, monthIndex: number, day: number): string {
  return `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** The second semi-monthly payday that goes with the first one (1st → 16th, 15th → 30th → 28th cap). */
function semiMonthlyDays(firstDay: number): [number, number] {
  const secondDay = firstDay <= 15 ? Math.min(firstDay + 15, 28) : Math.max(firstDay - 15, 1);
  return [firstDay, secondDay];
}

// ---------------------------------------------------------------------------
// Schedule
// ---------------------------------------------------------------------------

type ScheduleSource = Pick<IncomeSource, 'frequency' | 'start_date' | 'end_date'>;

/**
 * The paydays of a source between `startDate` and `endDate` (inclusive),
 * never before its start date or after its end date. The schedule steps from
 * the start date (the range start when it has none); a source with no
 * frequency is monthly. This is what the expected-income figures count.
 */
export function scheduledPaydays(source: ScheduleSource, startDate: string, endDate: string): string[] {
  const frequency = source.frequency ?? 'monthly';
  const sourceStart = source.start_date || startDate;
  const effectiveStart = sourceStart > startDate ? sourceStart : startDate;
  const effectiveEnd = source.end_date && source.end_date < endDate ? source.end_date : endDate;
  if (effectiveStart > effectiveEnd) return [];

  const paydays: string[] = [];
  if (frequency === 'semi_monthly') {
    const [y0, m0] = effectiveStart.split('-').map(Number);
    const [y1, m1] = effectiveEnd.split('-').map(Number);
    const days = semiMonthlyDays(Number(sourceStart.slice(8, 10)));
    let year = y0;
    let monthIndex = m0 - 1;
    while (year < y1 || (year === y1 && monthIndex <= m1 - 1)) {
      for (const day of days) {
        const date = isoOf(year, monthIndex, Math.min(day, lastDayOfMonth(year, monthIndex)));
        if (date >= sourceStart && date >= effectiveStart && date <= effectiveEnd) paydays.push(date);
      }
      monthIndex += 1;
      if (monthIndex > 11) {
        monthIndex = 0;
        year += 1;
      }
    }
    return paydays.sort();
  }

  // Monthly steps compound the day clamp (Jan 31 → Feb 28 → Mar 28), as the
  // expected-income figures always have.
  const step = (date: string) => (
    frequency === 'monthly' ? addMonthsISO(date, 1) : addDaysISO(date, frequency === 'weekly' ? 7 : 14)
  );
  let current = sourceStart;
  while (current < effectiveStart) current = step(current);
  while (current <= effectiveEnd) {
    paydays.push(current);
    current = step(current);
  }
  return paydays;
}

/**
 * The paydays near the deposits, for telling a paycheck from an off-cycle
 * payment: the schedule is extended before the first payday too (a source
 * set up today still recognises last year's paychecks). Null when the source
 * has no schedule to compare with.
 */
export function paydaysAround(source: ScheduleSource, from: string, to: string): string[] | null {
  if (!source.frequency || !source.start_date) return null;
  const anchor = source.start_date;
  if (source.frequency === 'weekly' || source.frequency === 'biweekly') {
    const interval = source.frequency === 'weekly' ? 7 : 14;
    const offset = Math.floor(daysBetween(anchor, from) / interval) * interval;
    const paydays: string[] = [];
    for (let date = addDaysISO(anchor, offset); date <= to; date = addDaysISO(date, interval)) {
      if (date >= from) paydays.push(date);
    }
    return paydays;
  }
  const anchorDay = Number(anchor.slice(8, 10));
  const days = source.frequency === 'semi_monthly' ? semiMonthlyDays(anchorDay) : [anchorDay];
  const paydays: string[] = [];
  const [fromYear, fromMonth] = from.split('-').map(Number);
  let year = fromYear;
  let monthIndex = fromMonth - 1;
  const [endYear, endMonth] = to.split('-').map(Number);
  while (year < endYear || (year === endYear && monthIndex <= endMonth - 1)) {
    for (const day of days) {
      const date = isoOf(year, monthIndex, Math.min(day, lastDayOfMonth(year, monthIndex)));
      if (date >= from && date <= to) paydays.push(date);
    }
    monthIndex += 1;
    if (monthIndex > 11) {
      monthIndex = 0;
      year += 1;
    }
  }
  return paydays.sort();
}

/**
 * The schedule that fits the paychecks. The start date anchors the paydays,
 * but it is often not a real payday (the day the source was set up, or the
 * first of a month for 1st/15th pay that lands on the 15th): the deposits
 * then never meet a payday and every paycheck would read as off-cycle. So
 * the anchor is the one, of the start date and the paycheck dates
 * themselves, that puts the most paychecks within PAYDAY_WINDOW_DAYS of a
 * payday; the start date wins a tie. A source without a start date gets
 * its schedule from the deposits. Unchanged without a frequency or dates.
 */
export function fitSchedule<T extends ScheduleSource>(source: T, paycheckDates: ReadonlyArray<string>): T {
  if (!source.frequency || paycheckDates.length === 0) return source;
  const sorted = [...paycheckDates].sort();
  const from = addDaysISO(sorted[0], -PAYDAY_WINDOW_DAYS - 31);
  const to = addDaysISO(sorted[sorted.length - 1], PAYDAY_WINDOW_DAYS + 31);
  const fits = (anchor: string) => {
    const paydays = paydaysAround({ ...source, start_date: anchor }, from, to) ?? [];
    return sorted.filter((date) => paydays.some((payday) => Math.abs(daysBetween(payday, date)) <= PAYDAY_WINDOW_DAYS)).length;
  };
  const candidates = [...(source.start_date ? [source.start_date] : []), ...new Set(sorted)];
  let best = candidates[0];
  let bestFit = fits(best);
  for (const candidate of candidates.slice(1)) {
    if (bestFit === sorted.length) break;
    const fit = fits(candidate);
    if (fit > bestFit) {
      best = candidate;
      bestFit = fit;
    }
  }
  return best === source.start_date ? source : { ...source, start_date: best };
}

// ---------------------------------------------------------------------------
// Direct-deposit split
// ---------------------------------------------------------------------------

export type SplitValidationCode =
  | 'missingRemainder'
  | 'multipleRemainders'
  | 'invalidFixed'
  | 'invalidPercent'
  | 'percentOver100';

/**
 * The split rules: none at all (not set up), or exactly one remainder line,
 * fixed amounts above zero, percentages above zero and at most 100 in total.
 */
export function validateSplits(splits: ReadonlyArray<IncomeSourceSplitInput>): SplitValidationCode[] {
  if (splits.length === 0) return [];
  const codes = new Set<SplitValidationCode>();
  const remainders = splits.filter((split) => split.allocation === 'remainder').length;
  if (remainders === 0) codes.add('missingRemainder');
  if (remainders > 1) codes.add('multipleRemainders');
  let percentTotal = 0;
  for (const split of splits) {
    const value = split.value == null ? NaN : Number(split.value);
    if (split.allocation === 'fixed' && !(value > 0)) codes.add('invalidFixed');
    if (split.allocation === 'percent') {
      if (!(value > 0) || value > 100) codes.add('invalidPercent');
      else percentTotal += value;
    }
  }
  if (percentTotal > 100) codes.add('percentOver100');
  return [...codes];
}

/**
 * What each split line receives from one net paycheck, in the order given:
 * fixed and percent lines take their share (a percent is of the net pay)
 * capped at what is left, the remainder line gets the rest. Returns one
 * amount per line, aligned with `splits`.
 */
export function allocatePaycheck(net: number, splits: ReadonlyArray<IncomeSourceSplitInput>): number[] {
  const amounts = splits.map(() => 0);
  let left = Math.max(0, roundCents(net));
  splits.forEach((split, index) => {
    if (split.allocation === 'remainder') return;
    const wanted = split.allocation === 'fixed'
      ? Number(split.value ?? 0)
      : roundCents((net * Number(split.value ?? 0)) / 100);
    const amount = roundCents(Math.min(Math.max(0, wanted), left));
    amounts[index] = amount;
    left = roundCents(left - amount);
  });
  const remainderIndex = splits.findIndex((split) => split.allocation === 'remainder');
  if (remainderIndex >= 0) amounts[remainderIndex] = left;
  return amounts;
}

export interface ExpectedShares {
  /** What the split sends to each account of the app from one paycheck. */
  tracked: Map<number, number>;
  /** What it sends to accounts not in this app: deposits the app never sees. */
  untracked: number;
}

/** Where one net paycheck goes by the split (in its stored order). No split: nowhere in particular. */
export function expectedShares(net: number, splits: ReadonlyArray<IncomeSourceSplit>): ExpectedShares {
  const ordered = orderedSplits(splits);
  const amounts = allocatePaycheck(net, ordered);
  const tracked = new Map<number, number>();
  let untracked = 0;
  ordered.forEach((split, index) => {
    if (split.account_id == null) untracked = roundCents(untracked + amounts[index]);
    else tracked.set(split.account_id, roundCents((tracked.get(split.account_id) ?? 0) + amounts[index]));
  });
  return { tracked, untracked };
}

// ---------------------------------------------------------------------------
// Rule matching
// ---------------------------------------------------------------------------

type RuleProbe = Pick<IncomeSourceMatchRule, 'pattern' | 'match_type' | 'enabled'>;

export function incomeRuleMatches(normalizedDescription: string, rule: RuleProbe): boolean {
  if (!rule.enabled || !rule.pattern) return false;
  switch (rule.match_type) {
    case 'exact':
      return normalizedDescription === rule.pattern;
    case 'prefix':
      return normalizedDescription.startsWith(rule.pattern);
    case 'contains':
      return normalizedDescription.includes(rule.pattern);
    default:
      return false;
  }
}

/** The rule shape stored: the pattern normalized like the descriptions it is compared with. */
export function normalizeIncomeRule<T extends { pattern: string; match_type: MerchantRuleMatchType }>(rule: T): T {
  return { ...rule, pattern: normalizeDescription(rule.pattern) };
}

export function isBonusDescription(normalizedDescription: string): boolean {
  return normalizedDescription.split(' ').some((token) => BONUS_TOKENS.has(token));
}

function hasPayrollWording(normalizedDescription: string): boolean {
  if (normalizedDescription.split(' ').some((token) => PAYROLL_TOKENS.has(token))) return true;
  return PAYROLL_PHRASES.some((phrase) => normalizedDescription.includes(phrase));
}

// ---------------------------------------------------------------------------
// Grouping deposits into paychecks
// ---------------------------------------------------------------------------

/** Deposits within PAYDAY_WINDOW_DAYS of the group's first deposit form one paycheck. */
export function groupByPayday<T extends { id: number; date: string }>(rows: ReadonlyArray<T>): T[][] {
  const sorted = [...rows].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  const groups: T[][] = [];
  for (const row of sorted) {
    const current = groups[groups.length - 1];
    if (current && daysBetween(current[0].date, row.date) <= PAYDAY_WINDOW_DAYS) current.push(row);
    else groups.push([row]);
  }
  return groups;
}

export interface ExistingIncomeLink {
  income_source_id: number;
  kind: IncomeDepositKind;
  kind_source: 'auto' | 'manual';
  /** 'excluded': the user said the row is not this source's deposit. */
  match_source: 'rule' | 'manual' | 'excluded';
}

export interface PlannedIncomeLink {
  transaction_id: number;
  income_source_id: number;
  pay_date: string;
  kind: IncomeDepositKind;
  kind_source: 'auto' | 'manual';
  match_source: 'rule' | 'manual';
}

export interface PlanIncomeLinksInput {
  source: Pick<IncomeSource, 'id' | 'frequency' | 'start_date' | 'end_date' | 'splits' | 'match_rules'>;
  /** Every income row that could be a deposit (type income, not excluded). */
  rows: ReadonlyArray<IncomeDepositRow>;
  /** Links stored now, by transaction id (any source). */
  existing: ReadonlyMap<number, ExistingIncomeLink>;
  /** Transactions another source already holds in this run. */
  claimed: ReadonlySet<number>;
}

/**
 * The deposits of one source: the rows it was linked to by hand, plus the
 * unclaimed rows an enabled rule matches in one of its tracked split
 * accounts (any account when it tracks none). Deposits of one payday form a
 * paycheck; a description with a bonus word is a paycheck of its own. With a
 * schedule (frequency + first payday), the paycheck closest to each payday
 * is the regular one and any other (off-cycle) is a bonus; without one every
 * paycheck is regular. A kind the user chose is kept.
 */
export function planIncomeLinks({ source, rows, existing, claimed }: PlanIncomeLinksInput): PlannedIncomeLink[] {
  const rules = (source.match_rules ?? []).filter((rule) => rule.enabled && rule.pattern);
  const trackedAccounts = new Set(
    (source.splits ?? []).map((split) => split.account_id).filter((id): id is number => id != null)
  );
  const members: Array<IncomeDepositRow & { bonus: boolean; match_source: 'rule' | 'manual' }> = [];
  for (const row of rows) {
    const link = existing.get(row.id);
    const normalized = normalizeDescription(row.description);
    if (link?.match_source === 'manual') {
      if (link.income_source_id === source.id) members.push({ ...row, bonus: isBonusDescription(normalized), match_source: 'manual' });
      continue;
    }
    if (link?.match_source === 'excluded' && link.income_source_id === source.id) continue;
    if (claimed.has(row.id) || rules.length === 0) continue;
    if (trackedAccounts.size > 0 && !trackedAccounts.has(row.account_id)) continue;
    if (!rules.some((rule) => incomeRuleMatches(normalized, rule))) continue;
    members.push({ ...row, bonus: isBonusDescription(normalized), match_source: 'rule' });
  }
  if (members.length === 0) return [];

  const groups = [
    ...groupByPayday(members.filter((member) => !member.bonus)).map((deposits) => ({ deposits, bonus: false })),
    ...groupByPayday(members.filter((member) => member.bonus)).map((deposits) => ({ deposits, bonus: true })),
  ];

  const dates = members.map((member) => member.date).sort();
  const paycheckDates = groups.filter((group) => !group.bonus).map((group) => group.deposits[0].date);
  const paydays = paydaysAround(
    fitSchedule(source, paycheckDates),
    addDaysISO(dates[0], -PAYDAY_WINDOW_DAYS - 31),
    addDaysISO(dates[dates.length - 1], PAYDAY_WINDOW_DAYS + 31)
  );

  // The regular paycheck of each payday: the closest group, the larger one on a tie.
  const regularGroups = new Set<number>();
  const groupKind = new Map<number, IncomeDepositKind>();
  if (paydays) {
    const bestByPayday = new Map<string, { index: number; distance: number; total: number }>();
    groups.forEach((group, index) => {
      if (group.bonus) return;
      const first = group.deposits[0].date;
      let nearest: { payday: string; distance: number } | null = null;
      for (const payday of paydays) {
        const distance = Math.abs(daysBetween(payday, first));
        if (distance <= PAYDAY_WINDOW_DAYS && (!nearest || distance < nearest.distance)) nearest = { payday, distance };
      }
      if (!nearest) return;
      const total = group.deposits.reduce((sum, deposit) => sum + defaultAmount(deposit), 0);
      const best = bestByPayday.get(nearest.payday);
      if (!best || nearest.distance < best.distance || (nearest.distance === best.distance && total > best.total)) {
        bestByPayday.set(nearest.payday, { index, distance: nearest.distance, total });
      }
    });
    for (const { index } of bestByPayday.values()) regularGroups.add(index);
  }
  groups.forEach((group, index) => {
    const regular = paydays ? regularGroups.has(index) : !group.bonus;
    groupKind.set(index, regular ? 'regular' : 'bonus');
  });

  const links: PlannedIncomeLink[] = [];
  groups.forEach((group, index) => {
    const payDate = group.deposits[0].date;
    for (const deposit of group.deposits) {
      const previous = existing.get(deposit.id);
      const keepKind = previous?.income_source_id === source.id && previous.kind_source === 'manual';
      links.push({
        transaction_id: deposit.id,
        income_source_id: source.id,
        pay_date: payDate,
        kind: keepKind ? previous.kind : groupKind.get(index) ?? 'regular',
        kind_source: keepKind ? 'manual' : 'auto',
        match_source: deposit.match_source,
      });
    }
  });
  return links;
}

// ---------------------------------------------------------------------------
// Paychecks: stored deposits compared with the expected pay
// ---------------------------------------------------------------------------

export function paycheckTolerance(expected: number): number {
  return Math.max(PAYCHECK_TOLERANCE_MIN, Math.abs(expected) * PAYCHECK_TOLERANCE_RATIO);
}

export interface BuildPaychecksInput {
  source: Pick<IncomeSource, 'amount' | 'frequency' | 'start_date' | 'end_date' | 'is_active' | 'splits'>;
  deposits: ReadonlyArray<IncomePaycheckDeposit & { pay_date: string }>;
  /** Today (local); paydays later than today − MISSING_GRACE_DAYS are not missed yet. */
  today: string;
  /**
   * How far each account's data reaches. Without it every account counts as
   * complete: a split account with no deposit is a shortfall at once.
   */
  dataThrough?: AccountDataThrough;
}

/**
 * The paychecks of a source, newest first: its deposits grouped by stored
 * payday and kind, each regular one compared with the expected net pay
 * (a reimbursement it carried is taken out first), and every scheduled
 * payday since the first regular paycheck that has none, as missing.
 *
 * The comparison is with what the app can see of the expected pay. The
 * split's share for an account not in this app never arrives here, and the
 * share of a split account whose data ends before the payday is not known
 * to be missing: both are left out (`untracked`, `pending`), so a paycheck
 * is "below" only when an account whose data reaches the payday got less.
 * A payday is "missing" only once the data of an account the pay goes to
 * reaches it.
 */
export function buildPaychecks({ source, deposits, today, dataThrough }: BuildPaychecksInput): IncomePaycheck[] {
  const byKey = new Map<string, Array<IncomePaycheckDeposit & { pay_date: string }>>();
  for (const deposit of deposits) {
    const key = `${deposit.pay_date}|${deposit.kind}`;
    const list = byKey.get(key) ?? [];
    list.push(deposit);
    byKey.set(key, list);
  }
  const expected = source.amount == null ? null : Number(source.amount);
  const shares = expectedShares(expected ?? 0, source.splits ?? []);

  // A deposit can post up to PAYDAY_WINDOW_DAYS after the paycheck's first
  // one, so the data has to run that far before its absence means anything.
  const reaches = (accountId: number, payDate: string) => {
    if (!dataThrough) return true;
    const through = dataThrough.get(accountId);
    return through != null && through >= addDaysISO(payDate, PAYDAY_WINDOW_DAYS);
  };
  /** What a payday's deposits are compared with, given the accounts that have one. */
  const expectation = (payDate: string, present: ReadonlySet<number>) => {
    if (expected == null) return { expectedCovered: null, untracked: 0, pending: [] as IncomePaycheckPendingShare[] };
    const pending: IncomePaycheckPendingShare[] = [];
    for (const [accountId, amount] of shares.tracked) {
      if (amount <= 0 || present.has(accountId) || reaches(accountId, payDate)) continue;
      pending.push({ account_id: accountId, amount, data_through: dataThrough?.get(accountId) ?? null });
    }
    const pendingTotal = pending.reduce((sum, share) => sum + share.amount, 0);
    return {
      expectedCovered: Math.max(0, roundCents(expected - shares.untracked - pendingTotal)),
      untracked: shares.untracked,
      pending,
    };
  };

  const paychecks: IncomePaycheck[] = [];
  for (const [key, list] of byKey) {
    const [payDate, kind] = key.split('|') as [string, IncomeDepositKind];
    const received = roundCents(list.reduce((sum, deposit) => sum + defaultAmount(deposit), 0));
    const reimbursement = roundCents(
      list.reduce((sum, deposit) => sum + Math.min(Math.max(0, deposit.reimbursement_amount), defaultAmount(deposit)), 0)
    );
    const sortedDeposits = [...list].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
    const base = { pay_date: payDate, kind, deposits: sortedDeposits, received, reimbursement };
    if (kind !== 'regular' || expected == null) {
      paychecks.push({
        ...base,
        expected: null,
        expectedCovered: null,
        untracked: 0,
        pending: [],
        difference: null,
        status: kind !== 'regular' ? 'extra' : 'as_expected',
      });
      continue;
    }
    const compared = expectation(payDate, new Set(list.map((deposit) => deposit.account_id)));
    const difference = roundCents(received - reimbursement - (compared.expectedCovered ?? 0));
    const tolerance = paycheckTolerance(compared.expectedCovered ?? 0);
    const status = Math.abs(difference) <= tolerance ? 'as_expected' : difference > 0 ? 'above' : 'below';
    paychecks.push({ ...base, expected, ...compared, difference, status });
  }

  const regular = paychecks.filter((paycheck) => paycheck.kind === 'regular').sort((a, b) => a.pay_date.localeCompare(b.pay_date));
  const regularDates = regular.map((paycheck) => paycheck.pay_date);
  // A paycheck the user re-labelled (a regular payday that carried a bonus,
  // say) was still that payday's pay: it covers the payday.
  const coveringDates = paychecks
    .filter((paycheck) => paycheck.kind === 'regular' || paycheck.deposits.some((deposit) => deposit.kind_source === 'manual'))
    .map((paycheck) => paycheck.pay_date);
  if (regularDates.length > 0 && source.is_active === 1 && source.frequency) {
    // Where the pay is looked for: the split's accounts, else (no split) the
    // accounts the newest regular paycheck came into.
    const splitAccounts = [...shares.tracked].filter(([, amount]) => amount > 0).map(([accountId]) => accountId);
    const payAccounts = splitAccounts.length > 0
      ? splitAccounts
      : [...new Set(regular[regular.length - 1].deposits.map((deposit) => deposit.account_id))];
    // Missed paydays come from the schedule that fits the paychecks, from the
    // first one on (never before the start date, never after the end date).
    const until = addDaysISO(today, -MISSING_GRACE_DAYS);
    const from = source.start_date && source.start_date > regularDates[0] ? source.start_date : regularDates[0];
    const last = source.end_date && source.end_date < until ? source.end_date : until;
    const schedule = fitSchedule(source, regularDates);
    for (const payday of from <= last ? paydaysAround(schedule, from, last) ?? [] : []) {
      const covered = coveringDates.some((date) => Math.abs(daysBetween(payday, date)) <= PAYDAY_WINDOW_DAYS);
      if (covered) continue;
      // Nothing is known to be missed while no account's data reaches the payday.
      if (payAccounts.length > 0 && !payAccounts.some((accountId) => reaches(accountId, payday))) continue;
      const compared = expectation(payday, new Set());
      paychecks.push({
        pay_date: payday,
        kind: 'regular',
        deposits: [],
        received: 0,
        expected,
        ...compared,
        difference: compared.expectedCovered == null ? null : -compared.expectedCovered,
        reimbursement: 0,
        status: 'missing',
      });
    }
  }
  return paychecks.sort((a, b) => b.pay_date.localeCompare(a.pay_date) || a.kind.localeCompare(b.kind));
}

/** The list row's figures: the newest paycheck, counts, and a new expected amount to suggest. */
export function summarizePaychecks(sourceId: number, expectedAmount: number | null, paychecks: ReadonlyArray<IncomePaycheck>): IncomeSourcePaycheckSummary {
  const received = paychecks.filter((paycheck) => paycheck.status !== 'missing');
  const regular = received.filter((paycheck) => paycheck.kind === 'regular');
  const extra = received.filter((paycheck) => paycheck.kind !== 'regular');
  let suggestedAmount: number | null = null;
  const recent = regular.slice(0, SUGGESTION_PAYCHECKS);
  // Only from paychecks seen in full: one with a share still pending says
  // nothing about the net pay. The share that goes to an account not in this
  // app is added back, because the expected amount is the whole net pay.
  if (expectedAmount != null && recent.length === SUGGESTION_PAYCHECKS && recent.every((paycheck) => paycheck.pending.length === 0)) {
    const allAbove = recent.every((paycheck) => paycheck.status === 'above');
    const allBelow = recent.every((paycheck) => paycheck.status === 'below');
    if (allAbove || allBelow) {
      suggestedAmount = roundCents(
        recent.reduce((sum, paycheck) => sum + paycheck.received - paycheck.reimbursement + paycheck.untracked, 0) / recent.length
      );
    }
  }
  return {
    sourceId,
    last: received[0] ?? null,
    regularCount: regular.length,
    extraCount: extra.length,
    extraTotal: roundCents(extra.reduce((sum, paycheck) => sum + paycheck.received, 0)),
    missingCount: paychecks.filter((paycheck) => paycheck.status === 'missing').length,
    suggestedAmount,
  };
}

// ---------------------------------------------------------------------------
// Payroll detection
// ---------------------------------------------------------------------------

function stripLeadingGeneric(normalized: string): { key: string; stripped: boolean } {
  const tokens = normalized.split(' ');
  let start = 0;
  while (start < tokens.length - 1 && LEADING_GENERIC_TOKENS.has(tokens[start])) start += 1;
  return { key: tokens.slice(start).join(' '), stripped: start > 0 };
}

function commonTokenPrefix(keys: string[]): string {
  const split = keys.map((key) => key.split(' '));
  const prefix: string[] = [];
  for (let index = 0; index < split[0].length; index++) {
    const token = split[0][index];
    if (split.every((tokens) => tokens[index] === token)) prefix.push(token);
    else break;
  }
  return prefix.join(' ');
}

function tokensMatch(a: string, b: string): boolean {
  if (a === b) return true;
  // Banks cut names short: "CORPORATIO", "NETWOR".
  return Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a));
}

function employerTokens(employerName: string | null | undefined): string[] {
  if (!employerName) return [];
  return normalizeDescription(employerName)
    .replace(/[^A-Z0-9 ]/g, ' ')
    .split(' ')
    .filter((token) => token.length >= 3 && !EMPLOYER_STOP_WORDS.has(token));
}

/** The pay cadence of a series of paycheck dates, when it has one. */
export function inferFrequency(dates: ReadonlyArray<string>): IncomeFrequency | null {
  const sorted = [...dates].sort();
  if (sorted.length < 2) return null;
  const gaps: number[] = [];
  for (let index = 1; index < sorted.length; index++) gaps.push(daysBetween(sorted[index - 1], sorted[index]));
  const gap = median(gaps);
  if (gap >= 5 && gap <= 9) return 'weekly';
  if (gap >= 12 && gap <= 18) {
    // Every-other-week pay is 14 days apart nearly every time; 1st/15th pay
    // alternates 14 with 13-17 day gaps around the month end. A long run of
    // 14-day gaps can still be semi-monthly if it keeps landing on the same
    // few days of the month.
    const fortnightly = gaps.filter((value) => value >= 13 && value <= 15).length / gaps.length;
    if (fortnightly < 0.8) return 'semi_monthly';
    const days = new Set(sorted.map((date) => Number(date.slice(8, 10))));
    return sorted.length >= 6 && days.size <= 4 ? 'semi_monthly' : 'biweekly';
  }
  if (gap >= 26 && gap <= 33) return 'monthly';
  return null;
}

function roundPercent(share: number): number {
  const percent = Math.round(share * 1000) / 10;
  return Math.abs(percent - Math.round(percent)) <= 0.15 ? Math.round(percent) : percent;
}

/**
 * The split a set of paychecks shows: an account that always gets the same
 * amount is a fixed line, one that always gets the same share a percent
 * line, and the account with the largest varying (else largest) amount is
 * the remainder. Fixed lines first, then percent, then the remainder.
 */
export function inferSplits(paychecks: ReadonlyArray<ReadonlyArray<IncomeDepositRow>>): DetectedPayrollSplit[] {
  const byAccount = new Map<number, Array<{ amount: number; share: number }>>();
  for (const deposits of paychecks) {
    const total = deposits.reduce((sum, deposit) => sum + deposit.amount, 0);
    if (total <= 0) continue;
    const perAccount = new Map<number, number>();
    for (const deposit of deposits) perAccount.set(deposit.account_id, (perAccount.get(deposit.account_id) ?? 0) + deposit.amount);
    for (const [accountId, amount] of perAccount) {
      const list = byAccount.get(accountId) ?? [];
      list.push({ amount, share: amount / total });
      byAccount.set(accountId, list);
    }
  }
  const accounts = [...byAccount.entries()].map(([accountId, list]) => {
    const amounts = list.map((entry) => entry.amount);
    const shares = list.map((entry) => entry.share);
    const medianAmount = median(amounts);
    const constantAmount = Math.max(...amounts) - Math.min(...amounts) <= Math.max(0.5, medianAmount * 0.005);
    const constantShare = Math.max(...shares) - Math.min(...shares) <= 0.005;
    return {
      accountId,
      averageAmount: roundCents(amounts.reduce((sum, value) => sum + value, 0) / amounts.length),
      medianAmount,
      medianShare: median(shares),
      constantAmount,
      constantShare,
    };
  });
  if (accounts.length === 0) return [];
  const varying = accounts.filter((account) => !account.constantAmount && !account.constantShare);
  const remainder = (varying.length > 0 ? varying : accounts).reduce((best, account) => (
    account.averageAmount > best.averageAmount ? account : best
  ));
  const lines: DetectedPayrollSplit[] = [];
  for (const account of accounts) {
    if (account === remainder) continue;
    if (account.constantAmount) {
      lines.push({ account_id: account.accountId, allocation: 'fixed', value: roundCents(account.medianAmount), averageAmount: account.averageAmount });
    }
  }
  for (const account of accounts) {
    if (account === remainder || account.constantAmount) continue;
    lines.push({ account_id: account.accountId, allocation: 'percent', value: roundPercent(account.medianShare), averageAmount: account.averageAmount });
  }
  lines.push({ account_id: remainder.accountId, allocation: 'remainder', value: null, averageAmount: remainder.averageAmount });
  return lines;
}

/**
 * Payroll-looking deposit families among income rows, best first (at most
 * three). A family is the rows whose description, after the bank's leading
 * words, starts with the same two words; its pattern is what they all start
 * with. Scored on the employer name, payroll wording, a pay cadence (and the
 * asked frequency), the paycheck total against the expected net pay, and
 * how often it was paid.
 */
export function detectPayrollCandidates(rows: ReadonlyArray<IncomeDepositRow>, options: DetectPayrollOptions = {}): DetectedPayroll[] {
  const families = new Map<string, Array<IncomeDepositRow & { key: string; stripped: boolean; bonus: boolean }>>();
  for (const row of rows) {
    if (!(row.amount > 0)) continue;
    const normalized = normalizeDescription(row.description);
    if (!normalized) continue;
    const { key, stripped } = stripLeadingGeneric(normalized);
    const familyKey = key.split(' ').slice(0, 2).join(' ');
    const list = families.get(familyKey) ?? [];
    list.push({ ...row, key, stripped, bonus: isBonusDescription(key) });
    families.set(familyKey, list);
  }

  const wantedTokens = employerTokens(options.employerName);
  const expectedNet = options.expectedNet != null && options.expectedNet > 0 ? Number(options.expectedNet) : null;
  const candidates: DetectedPayroll[] = [];

  for (const members of families.values()) {
    const regular = members.filter((member) => !member.bonus);
    const paychecks = groupByPayday(regular);
    if (paychecks.length < 2) continue;

    const keys = [...new Set(members.map((member) => member.key))];
    let pattern = commonTokenPrefix(keys);
    if (!pattern.split(' ').some((token) => token.length >= 3)) pattern = keys[0];
    const matchType: MerchantRuleMatchType = members.some((member) => member.stripped) ? 'contains' : 'prefix';

    const descriptionTokens = [...new Set(keys.flatMap((key) => key.split(' ')))];
    const matchedEmployer = wantedTokens.filter((wanted) => descriptionTokens.some((token) => tokensMatch(wanted, token)));
    const employerMatched = wantedTokens.length > 0 && matchedEmployer.length === wantedTokens.length;

    const totals = paychecks.map((deposits) => deposits.reduce((sum, deposit) => sum + defaultAmount(deposit), 0));
    const typicalNet = roundCents(median(totals));
    const frequency = inferFrequency(paychecks.map((deposits) => deposits[0].date));

    let score = 0;
    if (employerMatched) score += 5;
    else if (matchedEmployer.length > 0) score += 2;
    if (keys.some(hasPayrollWording)) score += 3;
    if (frequency) score += 2;
    if (options.frequency) score += frequency === options.frequency ? 2 : -1;
    if (expectedNet != null) {
      const off = Math.abs(typicalNet - expectedNet) / expectedNet;
      if (off <= 0.1) score += 4;
      else if (off <= 0.25) score += 1;
    }
    if (paychecks.length >= 3) score += 1;
    if (paychecks.length >= 6) score += 1;
    if (score < 4) continue;

    const dates = members.map((member) => member.date).sort();
    const examples = [...members]
      .sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id)
      .slice(0, 5)
      .map(({ key: _key, stripped: _stripped, bonus: _bonus, ...row }) => row);
    candidates.push({
      pattern,
      match_type: matchType,
      descriptions: [...new Set(members.map((member) => member.description.trim()))].slice(0, 3),
      occurrences: paychecks.length,
      firstDate: dates[0],
      lastDate: dates[dates.length - 1],
      frequency,
      typicalNet,
      splits: inferSplits(paychecks),
      employerMatched,
      examples,
      score,
    });
  }

  return candidates
    .sort((a, b) => b.score - a.score || b.occurrences - a.occurrences || b.lastDate.localeCompare(a.lastDate))
    .slice(0, 3);
}

/** Splits in their stored order, as the editor and the allocation expect. */
export function orderedSplits<T extends Pick<IncomeSourceSplit, 'sort_order'>>(splits: ReadonlyArray<T>): T[] {
  return [...splits].sort((a, b) => a.sort_order - b.sort_order);
}
