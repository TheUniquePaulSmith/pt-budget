import { describe, expect, it } from 'vitest';

import {
  allocatePaycheck,
  buildPaychecks,
  fitSchedule,
  detectPayrollCandidates,
  expectedShares,
  groupByPayday,
  incomeRuleMatches,
  inferFrequency,
  inferSplits,
  isBonusDescription,
  paydaysAround,
  planIncomeLinks,
  scheduledPaydays,
  summarizePaychecks,
  validateSplits,
  type ExistingIncomeLink,
} from './incomeMatching';
import { addDaysISO } from './dateOnly';
import type { IncomeSourceSplitInput } from '../types/database';
import type { IncomeDepositRow, IncomePaycheckDeposit } from '../types/incomeSources';

let nextId = 1;
function row(date: string, amount: number, description: string, account_id: number): IncomeDepositRow {
  return { id: nextId++, date, amount, description, account_id };
}

const SPLITS: IncomeSourceSplitInput[] = [
  { account_id: 2, allocation: 'fixed', value: 500 },
  { account_id: 3, allocation: 'percent', value: 10 },
  { account_id: 1, allocation: 'remainder', value: null },
];

describe('scheduledPaydays', () => {
  it('steps biweekly from the first payday and stays inside the range and the end date', () => {
    const source = { frequency: 'biweekly' as const, start_date: '2026-01-02', end_date: '2026-02-20' };
    expect(scheduledPaydays(source, '2026-01-10', '2026-03-31')).toEqual(['2026-01-16', '2026-01-30', '2026-02-13']);
  });

  it('pays semi-monthly on the first payday and fifteen days later', () => {
    const source = { frequency: 'semi_monthly' as const, start_date: '2026-01-01', end_date: null };
    expect(scheduledPaydays(source, '2026-01-01', '2026-02-28')).toEqual(['2026-01-01', '2026-01-16', '2026-02-01', '2026-02-16']);
  });

  it('compounds the monthly day clamp like the expected-income figures always have', () => {
    const source = { frequency: 'monthly' as const, start_date: '2026-01-31', end_date: null };
    expect(scheduledPaydays(source, '2026-01-01', '2026-04-30')).toEqual(['2026-01-31', '2026-02-28', '2026-03-28', '2026-04-28']);
  });

  it('starts at the range start when the source has no start date', () => {
    const source = { frequency: 'weekly' as const, start_date: null, end_date: null };
    expect(scheduledPaydays(source, '2026-03-02', '2026-03-20')).toEqual(['2026-03-02', '2026-03-09', '2026-03-16']);
  });

  it('extends the schedule before the first payday when matching old deposits', () => {
    const source = { frequency: 'biweekly' as const, start_date: '2026-03-06', end_date: null };
    expect(paydaysAround(source, '2026-02-01', '2026-03-10')).toEqual(['2026-02-06', '2026-02-20', '2026-03-06']);
    expect(paydaysAround({ frequency: null, start_date: '2026-03-06', end_date: null }, '2026-02-01', '2026-03-10')).toBeNull();
  });
});

describe('direct-deposit split', () => {
  it('takes fixed and percent lines in order and gives the rest to the remainder', () => {
    expect(allocatePaycheck(3200, SPLITS)).toEqual([500, 320, 2380]);
  });

  it('caps a line at what is left of a small paycheck', () => {
    expect(allocatePaycheck(400, SPLITS)).toEqual([400, 0, 0]);
  });

  it('accepts no split, or one remainder with positive fixed amounts and at most 100 %', () => {
    expect(validateSplits([])).toEqual([]);
    expect(validateSplits(SPLITS)).toEqual([]);
    expect(validateSplits([{ account_id: 1, allocation: 'fixed', value: 100 }])).toEqual(['missingRemainder']);
    expect(validateSplits([
      { account_id: 1, allocation: 'remainder', value: null },
      { account_id: 2, allocation: 'remainder', value: null },
    ])).toEqual(['multipleRemainders']);
    expect(validateSplits([
      { account_id: 1, allocation: 'fixed', value: 0 },
      { account_id: 2, allocation: 'percent', value: 120 },
      { account_id: 3, allocation: 'remainder', value: null },
    ]).sort()).toEqual(['invalidFixed', 'invalidPercent']);
    expect(validateSplits([
      { account_id: 1, allocation: 'percent', value: 60 },
      { account_id: 2, allocation: 'percent', value: 50 },
      { account_id: 3, allocation: 'remainder', value: null },
    ])).toEqual(['percentOver100']);
  });
});

describe('rules and wording', () => {
  it('matches normalized descriptions by prefix, so a changing payroll reference still matches', () => {
    const rule = { pattern: 'ACME INC PAYROLL', match_type: 'prefix' as const, enabled: 1 };
    expect(incomeRuleMatches('ACME INC PAYROLL', rule)).toBe(true);
    expect(incomeRuleMatches('ACME INC REFUND', rule)).toBe(false);
    expect(incomeRuleMatches('ACME INC PAYROLL', { ...rule, enabled: 0 })).toBe(false);
  });

  it('recognises bonus wording', () => {
    expect(isBonusDescription('CEDAR VALLEY PAYROLL YEAR END BONUS')).toBe(true);
    expect(isBonusDescription('CEDAR VALLEY PAYROLL DIRECT DEP')).toBe(false);
  });

  it('groups deposits within three days into one paycheck', () => {
    const groups = groupByPayday([row('2026-03-06', 1, 'A', 1), row('2026-03-09', 1, 'A', 2), row('2026-03-10', 1, 'A', 1)]);
    expect(groups.map((group) => group.length)).toEqual([2, 1]);
  });
});

function biweeklyPaychecks(start: string, count: number, net: (index: number) => number, description = 'ACME INC PAYROLL RBR261120646100') {
  const rows: IncomeDepositRow[] = [];
  for (let index = 0; index < count; index++) {
    const date = addDaysISO(start, index * 14);
    const amounts = allocatePaycheck(net(index), SPLITS);
    // Each paycheck carries a fresh reference number, as real payroll files do.
    const text = description.replace(/\d+$/, String(261120646100 + index));
    SPLITS.forEach((split, splitIndex) => {
      if (amounts[splitIndex] > 0) rows.push(row(date, amounts[splitIndex], text, split.account_id!));
    });
  }
  return rows;
}

describe('planIncomeLinks', () => {
  const source = {
    id: 7,
    frequency: 'biweekly' as const,
    start_date: '2026-01-02',
    end_date: null,
    splits: SPLITS.map((split, index) => ({ ...split, sort_order: index })),
    match_rules: [{ pattern: 'ACME INC PAYROLL', match_type: 'prefix' as const, enabled: 1 }],
  };

  it('links the split deposits of each payday as one regular paycheck, and a bonus on its own', () => {
    const rows = [
      ...biweeklyPaychecks('2026-01-02', 3, () => 3200),
      row('2026-01-21', 1500, 'ACME INC PAYROLL BONUS', 1),
      row('2026-01-02', 3200, 'ACME INC PAYROLL', 9), // an account the split does not use
      row('2026-01-05', 40, 'INTEREST PAYMENT', 1),
    ];
    const links = planIncomeLinks({ source, rows, existing: new Map(), claimed: new Set() });
    const regular = links.filter((link) => link.kind === 'regular');
    expect(regular).toHaveLength(9);
    expect(new Set(regular.map((link) => link.pay_date))).toEqual(new Set(['2026-01-02', '2026-01-16', '2026-01-30']));
    expect(links.filter((link) => link.kind === 'bonus').map((link) => link.pay_date)).toEqual(['2026-01-21']);
  });

  it('calls an off-cycle deposit with payroll wording a bonus', () => {
    const rows = [...biweeklyPaychecks('2026-01-02', 2, () => 3200), row('2026-01-09', 800, 'ACME INC PAYROLL', 1)];
    const links = planIncomeLinks({ source, rows, existing: new Map(), claimed: new Set() });
    expect(links.find((link) => link.pay_date === '2026-01-09')?.kind).toBe('bonus');
  });

  it('keeps a kind and a link the user chose, and leaves rows another source holds', () => {
    const rows = biweeklyPaychecks('2026-01-02', 2, () => 3200);
    const manualRow = row('2026-02-20', 75, 'EXPENSE REIMB', 1);
    const existing = new Map<number, ExistingIncomeLink>([
      [rows[0].id, { income_source_id: 7, kind: 'other', kind_source: 'manual', match_source: 'rule' }],
      [manualRow.id, { income_source_id: 7, kind: 'reimbursement', kind_source: 'manual', match_source: 'manual' }],
    ]);
    const links = planIncomeLinks({ source, rows: [...rows, manualRow], existing, claimed: new Set([rows[1].id]) });
    expect(links.find((link) => link.transaction_id === rows[0].id)).toMatchObject({ kind: 'other', kind_source: 'manual' });
    expect(links.find((link) => link.transaction_id === manualRow.id)).toMatchObject({ kind: 'reimbursement', match_source: 'manual' });
    expect(links.some((link) => link.transaction_id === rows[1].id)).toBe(false);
  });

  it('never links a deposit the user took off this source again', () => {
    const rows = biweeklyPaychecks('2026-01-02', 1, () => 3200);
    const existing = new Map<number, ExistingIncomeLink>([
      [rows[0].id, { income_source_id: 7, kind: 'regular', kind_source: 'auto', match_source: 'excluded' }],
    ]);
    const links = planIncomeLinks({ source, rows, existing, claimed: new Set() });
    expect(links.map((link) => link.transaction_id)).toEqual([rows[1].id, rows[2].id]);
  });

  it('fits the schedule to the paychecks when the start date is not a payday', () => {
    // 1st/15th pay with a start date of the 25th, and Thursday pay anchored on a Tuesday.
    const semi = { ...source, frequency: 'semi_monthly' as const, start_date: '2025-11-25', splits: [], match_rules: [{ pattern: 'PINE RIDGE', match_type: 'prefix' as const, enabled: 1 }] };
    const semiRows = ['2025-12-01', '2025-12-15', '2026-01-01', '2026-01-15', '2026-02-01', '2026-02-13'].map((date) => row(date, 1480, 'PINE RIDGE HEALTH NETWORK PAYROLL', 4));
    const semiLinks = planIncomeLinks({ source: semi, rows: semiRows, existing: new Map(), claimed: new Set() });
    expect(semiLinks.map((link) => link.kind)).toEqual(Array(6).fill('regular'));

    const thursdays = { ...source, start_date: '2025-11-25', splits: [], match_rules: [{ pattern: 'SUMMIT CAFE', match_type: 'prefix' as const, enabled: 1 }] };
    const thursdayRows = [0, 1, 2, 3].map((index) => row(addDaysISO('2025-12-04', index * 14), 142, 'SUMMIT CAFE PAYROLL', 6));
    const offCycle = row('2025-12-11', 60, 'SUMMIT CAFE PAYROLL', 6);
    const thursdayLinks = planIncomeLinks({ source: thursdays, rows: [...thursdayRows, offCycle], existing: new Map(), claimed: new Set() });
    expect(thursdayLinks.filter((link) => link.kind === 'regular')).toHaveLength(4);
    expect(thursdayLinks.find((link) => link.transaction_id === offCycle.id)?.kind).toBe('bonus');
  });

  it('keeps the start date when it fits as well as any paycheck date', () => {
    const schedule = { frequency: 'biweekly' as const, start_date: '2026-01-02', end_date: null };
    expect(fitSchedule(schedule, ['2026-01-03', '2026-01-16'])).toBe(schedule);
    expect(fitSchedule({ ...schedule, start_date: null }, ['2026-01-08', '2026-01-22']).start_date).toBe('2026-01-08');
  });

  it('links nothing without an enabled rule', () => {
    const rows = biweeklyPaychecks('2026-01-02', 2, () => 3200);
    expect(planIncomeLinks({ source: { ...source, match_rules: [] }, rows, existing: new Map(), claimed: new Set() })).toEqual([]);
  });
});

function deposit(date: string, amount: number, overrides: Partial<IncomePaycheckDeposit> = {}): IncomePaycheckDeposit & { pay_date: string } {
  return {
    id: nextId++,
    date,
    amount,
    description: 'PAY',
    account_id: 1,
    kind: 'regular',
    kind_source: 'auto',
    match_source: 'rule',
    reimbursement_amount: 0,
    pay_date: date,
    ...overrides,
  };
}

describe('buildPaychecks and summarizePaychecks', () => {
  const source = { amount: 3200, frequency: 'biweekly' as const, start_date: '2026-01-02', end_date: null, is_active: 1 };

  it('compares regular paychecks with the expected net, explains a reimbursement and lists a missed payday', () => {
    const paychecks = buildPaychecks({
      source,
      today: '2026-02-20',
      deposits: [
        deposit('2026-01-02', 500), deposit('2026-01-02', 2700),
        deposit('2026-01-16', 3512, { reimbursement_amount: 312 }),
        deposit('2026-02-13', 3600),
        deposit('2026-01-21', 1500, { kind: 'bonus' }),
      ],
    });
    const byDate = Object.fromEntries(paychecks.map((paycheck) => [paycheck.pay_date, paycheck]));
    expect(byDate['2026-01-02']).toMatchObject({ received: 3200, status: 'as_expected', difference: 0 });
    expect(byDate['2026-01-16']).toMatchObject({ reimbursement: 312, status: 'as_expected' });
    expect(byDate['2026-01-30']).toMatchObject({ status: 'missing', received: 0 });
    expect(byDate['2026-02-13']).toMatchObject({ status: 'above', difference: 400 });
    expect(byDate['2026-01-21']).toMatchObject({ kind: 'bonus', status: 'extra', expected: null });
    expect(paychecks[0].pay_date).toBe('2026-02-13');

    const summary = summarizePaychecks(1, 3200, paychecks);
    expect(summary).toMatchObject({ regularCount: 3, extraCount: 1, extraTotal: 1500, missingCount: 1, suggestedAmount: null });
    expect(summary.last?.pay_date).toBe('2026-02-13');
  });

  it('totals a paycheck split across currencies in the default currency', () => {
    const paychecks = buildPaychecks({
      source,
      today: '2026-01-05',
      deposits: [
        deposit('2026-01-02', 2900, { default_amount: 2900 }),
        // 280 EUR at 1.08 into the default USD; an account with no rate drops out.
        deposit('2026-01-02', 280, { account_currency: 'EUR', default_amount: 302.4 }),
        deposit('2026-01-02', 50, { account_currency: 'GBP', default_amount: null }),
      ],
    });
    expect(paychecks[0]).toMatchObject({ received: 3202.4, status: 'as_expected' });
  });

  it('keeps a payday covered when the user re-labels its paycheck', () => {
    const paychecks = buildPaychecks({
      source,
      today: '2026-02-20',
      deposits: [
        deposit('2026-01-02', 3200),
        deposit('2026-01-16', 4200, { kind: 'bonus', kind_source: 'manual' }),
        deposit('2026-01-30', 3200),
      ],
    });
    expect(paychecks.filter((paycheck) => paycheck.status === 'missing').map((paycheck) => paycheck.pay_date)).toEqual(['2026-02-13']);
  });

  it('suggests a new expected amount after three paychecks off the same way', () => {
    const paychecks = buildPaychecks({
      source,
      today: '2026-01-31',
      deposits: [deposit('2026-01-02', 3400), deposit('2026-01-16', 3400), deposit('2026-01-30', 3412)],
    });
    expect(summarizePaychecks(1, 3200, paychecks).suggestedAmount).toBe(3404);
  });
});

describe('buildPaychecks with a direct-deposit split', () => {
  // $1,200 and $250 to two accounts, $200 to an account not in this app, the rest ($2,161.89) to checking.
  const source = {
    amount: 3811.89,
    frequency: 'biweekly' as const,
    start_date: '2026-09-09',
    end_date: null,
    is_active: 1,
    splits: [
      { account_id: 2, allocation: 'fixed' as const, value: 1200, sort_order: 0 },
      { account_id: 3, allocation: 'fixed' as const, value: 250, sort_order: 1 },
      { account_id: null, allocation: 'fixed' as const, value: 200, sort_order: 2 },
      { account_id: 1, allocation: 'remainder' as const, value: null, sort_order: 3 },
    ],
  };
  const everyAccount = (date: string, checking = 2161.89) => [
    deposit(date, checking, { account_id: 1 }),
    deposit(date, 1200, { account_id: 2 }),
    deposit(date, 250, { account_id: 3 }),
  ];

  it('divides the expected pay between the accounts of the app and the ones outside it', () => {
    const shares = expectedShares(3811.89, source.splits);
    expect([...shares.tracked]).toEqual([[2, 1200], [3, 250], [1, 2161.89]]);
    expect(shares.untracked).toBe(200);
    expect(expectedShares(3200, [])).toEqual({ tracked: new Map(), untracked: 0 });
  });

  it('never counts the share of an account not in this app as a shortfall', () => {
    const [paycheck] = buildPaychecks({ source, today: '2026-09-10', deposits: everyAccount('2026-09-09') });
    expect(paycheck).toMatchObject({
      received: 3611.89,
      expected: 3811.89,
      expectedCovered: 3611.89,
      untracked: 200,
      pending: [],
      difference: 0,
      status: 'as_expected',
    });
  });

  it('leaves out the share of a split account whose data ends before the payday', () => {
    const [paycheck] = buildPaychecks({
      source,
      today: '2026-09-10',
      deposits: [deposit('2026-09-09', 2161.89, { account_id: 1 })],
      dataThrough: new Map([[1, '2026-09-09'], [2, '2026-08-28'], [3, null]]),
    });
    expect(paycheck).toMatchObject({ received: 2161.89, expected: 3811.89, expectedCovered: 2161.89, difference: 0, status: 'as_expected' });
    expect(paycheck.pending).toEqual([
      { account_id: 2, amount: 1200, data_through: '2026-08-28' },
      { account_id: 3, amount: 250, data_through: null },
    ]);
  });

  it('counts a share as short once the data of its account runs past the payday', () => {
    const [paycheck] = buildPaychecks({
      source,
      today: '2026-09-20',
      deposits: [deposit('2026-09-09', 2161.89, { account_id: 1 })],
      // Three days past the payday is far enough; two is not (a deposit may post that late).
      dataThrough: new Map([[1, '2026-09-18'], [2, '2026-09-12'], [3, '2026-09-11']]),
    });
    expect(paycheck).toMatchObject({ expectedCovered: 3361.89, difference: -1200, status: 'below' });
    expect(paycheck.pending).toEqual([{ account_id: 3, amount: 250, data_through: '2026-09-11' }]);
  });

  it('compares with the whole split when it is not told how far the data reaches', () => {
    const [paycheck] = buildPaychecks({ source, today: '2026-09-20', deposits: [deposit('2026-09-09', 2161.89, { account_id: 1 })] });
    expect(paycheck).toMatchObject({ expectedCovered: 3611.89, pending: [], difference: -1450, status: 'below' });
  });

  it('lists a payday as missing only once an account the pay goes to has data past it', () => {
    const deposits = everyAccount('2026-09-09');
    const missing = (dataThrough: Map<number, string | null>) => buildPaychecks({ source, today: '2026-10-20', deposits, dataThrough })
      .filter((paycheck) => paycheck.status === 'missing');

    // Nothing imported since the paycheck: the paydays since are not known to be missed.
    expect(missing(new Map([[1, '2026-09-15'], [2, '2026-09-15'], [3, '2026-09-15']]))).toEqual([]);

    // Checking runs to the end of September: its share of the Sep 23 payday is missing, the rest is pending.
    const [september, ...others] = missing(new Map([[1, '2026-09-30'], [2, '2026-09-15'], [3, '2026-09-15']]));
    expect(others).toEqual([]);
    expect(september).toMatchObject({ pay_date: '2026-09-23', expected: 3811.89, expectedCovered: 2161.89, difference: -2161.89 });
    expect(september.pending.map((share) => share.account_id)).toEqual([2, 3]);
  });

  it('looks for a missed payday in the accounts the pay came into when there is no split', () => {
    const plain = { amount: 3200, frequency: 'biweekly' as const, start_date: '2026-09-09', end_date: null, is_active: 1 };
    const deposits = [deposit('2026-09-09', 3200, { account_id: 4 })];
    const missing = (through: string) => buildPaychecks({ source: plain, today: '2026-10-20', deposits, dataThrough: new Map([[4, through], [5, '2026-10-19']]) })
      .filter((paycheck) => paycheck.status === 'missing')
      .map((paycheck) => paycheck.pay_date);
    expect(missing('2026-09-12')).toEqual([]);
    expect(missing('2026-10-19')).toEqual(['2026-10-07', '2026-09-23']);
  });

  it('suggests the whole net pay, and nothing while a share is pending', () => {
    const dates = ['2026-09-09', '2026-09-23', '2026-10-07'];
    // $300 more in checking each time: above what the app can see ($3,611.89).
    const raised = buildPaychecks({ source, today: '2026-10-08', deposits: dates.flatMap((date) => everyAccount(date, 2461.89)) });
    expect(raised.map((paycheck) => paycheck.status)).toEqual(['above', 'above', 'above']);
    expect(summarizePaychecks(1, 3811.89, raised).suggestedAmount).toBe(4111.89);

    const partial = buildPaychecks({
      source,
      today: '2026-10-08',
      deposits: dates.map((date) => deposit(date, 2461.89, { account_id: 1 })),
      dataThrough: new Map([[1, '2026-10-08'], [2, '2026-08-28'], [3, '2026-08-28']]),
    });
    expect(partial.map((paycheck) => paycheck.status)).toEqual(['above', 'above', 'above']);
    expect(summarizePaychecks(1, 3811.89, partial).suggestedAmount).toBeNull();
  });
});

describe('payroll detection', () => {
  it('infers the pay cadence', () => {
    expect(inferFrequency(['2026-01-02', '2026-01-16', '2026-01-30', '2026-02-13'])).toBe('biweekly');
    expect(inferFrequency(['2026-01-01', '2026-01-15', '2026-02-01', '2026-02-15', '2026-03-01', '2026-03-15'])).toBe('semi_monthly');
    expect(inferFrequency(['2026-01-28', '2026-02-27', '2026-03-28'])).toBe('monthly');
    expect(inferFrequency(['2026-01-28'])).toBeNull();
  });

  it('reads fixed, percent and remainder lines from the deposits', () => {
    const paychecks = groupByPayday(biweeklyPaychecks('2026-01-02', 4, (index) => 3200 + index * 75));
    const splits = inferSplits(paychecks);
    expect(splits.map(({ account_id, allocation, value }) => ({ account_id, allocation, value }))).toEqual([
      { account_id: 2, allocation: 'fixed', value: 500 },
      { account_id: 3, allocation: 'percent', value: 10 },
      { account_id: 1, allocation: 'remainder', value: null },
    ]);
  });

  it('finds a payroll from the employer name and expected net, with its split', () => {
    const rows = [
      ...biweeklyPaychecks('2026-01-02', 6, (index) => 3200 + (index % 2) * 40),
      row('2026-01-07', 2950, 'EATON CORPORATIO PAYROLL', 5),
      row('2026-01-21', 2950, 'EATON CORPORATIO PAYROLL', 5),
      row('2026-02-04', 2950, 'EATON CORPORATIO PAYROLL', 5),
      row('2026-01-11', 25, 'ZELLE FROM SAM', 1),
    ];
    const [best] = detectPayrollCandidates(rows, { employerName: 'Acme Inc', expectedNet: 3200, frequency: 'biweekly' });
    expect(best).toMatchObject({ pattern: 'ACME INC PAYROLL', match_type: 'prefix', frequency: 'biweekly', employerMatched: true, occurrences: 6 });
    expect(best.typicalNet).toBeCloseTo(3220, 0);
    expect(best.splits.map((split) => split.allocation)).toEqual(['fixed', 'percent', 'remainder']);
    expect(best.examples[0].date).toBe('2026-03-13');
  });

  it('finds a truncated employer name behind bank wording, matching by "contains"', () => {
    const rows = [0, 1, 2, 3].map((index) => row(addDaysISO('2026-01-07', index * 14), 2950, 'ACH DEPOSIT EATON CORPORATIO PAYROLL', 5));
    const [best] = detectPayrollCandidates(rows, { employerName: 'Eaton Corporation' });
    expect(best).toMatchObject({ pattern: 'EATON CORPORATIO PAYROLL', match_type: 'contains', employerMatched: true });
    expect(best.splits).toEqual([{ account_id: 5, allocation: 'remainder', value: null, averageAmount: 2950 }]);
  });

  it('keeps the bonus wording out of the pattern, so one rule finds both', () => {
    const rows = [
      ...[0, 1, 2].map((index) => row(addDaysISO('2026-01-02', index * 14), 2480, 'CEDAR VALLEY PAYROLL DIRECT DEP', 1)),
      row('2026-01-20', 985, 'CEDAR VALLEY PAYROLL YEAR END BONUS', 1),
    ];
    const [best] = detectPayrollCandidates(rows, {});
    expect(best.pattern).toBe('CEDAR VALLEY PAYROLL');
    expect(best.occurrences).toBe(3);
  });

  it('ignores one-off income', () => {
    expect(detectPayrollCandidates([row('2026-02-05', 2175, 'STATE REVENUE DEPT TAX REFUND', 2)], {})).toEqual([]);
  });
});
