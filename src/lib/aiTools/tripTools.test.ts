import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AiDatabaseToolContext } from '@/lib/aiDatabaseTools';
import type { Trip } from '@/types/database';
import type { TripCandidateTransaction, TripExpenseSummary, TripInsightRow } from '@/types/tripExpenses';

import { validateToolArguments } from './toolSchema';
import {
  DEFAULT_TRIP_DAYS_AFTER,
  DEFAULT_TRIP_DAYS_BEFORE,
  MAX_TRIP_SEARCH_DAYS,
  MAX_TRIP_TRANSACTIONS,
  MAX_TRIP_WRITE_TRANSACTIONS,
  MAX_UNMATCHED_TRIP_TRANSACTIONS,
  TRIP_TOOL_DEFINITIONS,
  TRIP_TOOL_EXECUTORS,
  TRIP_TOOL_PREVIEWERS,
  resolveCurrentTrip,
} from './tripTools';

const TODAY = '2026-03-11';

const trip = (id: number, overrides: Partial<Trip> = {}): Trip => ({
  id,
  name: `Trip ${id}`,
  destination: null,
  trip_category: 'vacation',
  status: 'completed',
  start_date: null,
  end_date: null,
  expense_mode: 'personal',
  created_at: '2026-01-01 00:00:00',
  updated_at: '2026-01-01 00:00:00',
  ...overrides,
});

const BEACH = trip(1, { name: 'Beach Week', destination: 'Outer Banks', start_date: '2025-07-12', end_date: '2025-07-19' });
/** The current trip on TODAY: its dates include it. */
const SUMMIT = trip(3, {
  name: 'Client Summit',
  destination: 'Chicago',
  trip_category: 'business',
  start_date: '2026-03-09',
  end_date: '2026-03-13',
  expense_mode: 'mixed',
});
const CONFERENCE = trip(4, {
  name: 'Sales Conference',
  trip_category: 'business',
  status: 'planning',
  start_date: '2026-05-04',
  end_date: '2026-05-06',
  expense_mode: 'business',
});
const SOMEDAY = trip(5, { name: 'Someday', status: 'planning', expense_mode: undefined });
const SKI = trip(6, { name: 'Ski Weekend', status: 'cancelled', start_date: '2026-03-10', end_date: '2026-03-12' });
const TRIPS = [BEACH, SUMMIT, CONFERENCE, SOMEDAY, SKI];

const context = (overrides: Partial<AiDatabaseToolContext> = {}) => ({ trips: TRIPS, ...overrides }) as AiDatabaseToolContext;

const summary = (tripId: number, overrides: Partial<TripExpenseSummary> = {}): TripExpenseSummary => ({
  trip_id: tripId,
  transaction_count: 0,
  gross_spend: 0,
  business_share: 0,
  personal_share: 0,
  denied_share: 0,
  received: 0,
  outstanding: 0,
  net_cost: 0,
  status_counts: { pending: 0, submitted: 0, reimbursed: 0, denied: 0 },
  status_amounts: { pending: 0, submitted: 0, reimbursed: 0, denied: 0 },
  missing_rate_count: 0,
  ...overrides,
});

const insightRow = (id: number, overrides: Partial<TripInsightRow> = {}): TripInsightRow => ({
  transaction_id: id,
  trip_id: 3,
  date: '2026-03-09',
  description: `CHARGE ${id}`,
  comment: null,
  type: 'expense',
  is_excluded: false,
  amount: -50,
  account_id: 2,
  account_currency: 'USD',
  user_id: 1,
  user_name: 'Avery',
  category_id: 5,
  category_name: 'Travel',
  category_color: null,
  company_id: null,
  company_name: null,
  gross_spend: 50,
  rate: 1,
  business_share: 0,
  denied_share: 0,
  business_amount: null,
  status: null,
  note: null,
  ...overrides,
});

const candidate = (id: number, date: string, overrides: Partial<TripCandidateTransaction> = {}): TripCandidateTransaction => ({
  transaction_id: id,
  date,
  description: `CHARGE ${id}`,
  amount: -20,
  account_id: 2,
  account_currency: 'USD',
  user_name: 'Avery',
  category_name: 'Dining',
  company_name: null,
  project_id: null,
  ...overrides,
});

/** A row as the statement of `loadTransactionRows` returns it. */
const dbRow = (id: number, overrides: Record<string, unknown> = {}) => ({
  id,
  date: '2026-03-10',
  amount: -6,
  description: `CHARGE ${id}`,
  type: 'expense',
  trip_id: null,
  account_currency: 'USD',
  trip_name: null,
  business_amount: null,
  ...overrides,
});

const DB_ROWS = [
  dbRow(101, { date: '2026-03-09', amount: -28.12, description: 'CITYRIDE TRIP', trip_id: 3, trip_name: 'Client Summit' }),
  dbRow(102, { amount: -6, description: 'CITYRIDE TIP' }),
  dbRow(103, { amount: -96.4, description: 'HARBORLIGHT TRATTORIA', trip_id: 3, trip_name: 'Client Summit', business_amount: 96.4 }),
  dbRow(104, { date: '2026-03-12', amount: -19.75, description: 'UNION SQUARE GIFTS', trip_id: 1, trip_name: 'Beach Week' }),
  dbRow(105, { date: '2026-03-14', amount: 25, description: 'HOTEL DEPOSIT RETURNED', type: 'refund', trip_id: 3, trip_name: 'Client Summit' }),
  dbRow(107, {
    date: '2026-03-12', amount: -84.2, description: 'LAKESHORE STEAKHOUSE', trip_id: 3, trip_name: 'Client Summit',
    business_amount: 84.2, allocation_status: 'denied',
  }),
  dbRow(108, { amount: -310, description: 'BAYVIEW HOTEL', project_name: 'Kitchen' }),
];

/** Answers the one SELECT of `loadTransactionRows` with the rows whose ids it asks for. */
function queryRows(rows: Array<Record<string, unknown>> = DB_ROWS) {
  return vi.fn(async (sql: string, _timeoutMs?: number) => {
    const match = /WHERE t\.id IN \(([^)]*)\)/.exec(sql);
    const ids = match ? match[1].split(',').map((id) => Number(id.trim())) : [];
    return rows.filter((row) => ids.includes(Number(row.id)));
  });
}

async function run(name: string, args: Record<string, unknown>, toolContext: AiDatabaseToolContext) {
  return (await TRIP_TOOL_EXECUTORS[name](args, toolContext)).result;
}

/** Noon, local time, on TODAY: `todayLocalISO()` reads the local calendar fields. */
function freezeToday() {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 2, 11, 12, 0, 0));
}

const SUMMIT_HEADER = {
  tripId: 3,
  name: 'Client Summit',
  startDate: '2026-03-09',
  endDate: '2026-03-13',
  expenseMode: 'mixed',
  status: 'completed',
};

const ZERO_FIGURES = { transactionCount: 0, grossSpend: 0, businessShare: 0, personalShare: 0, received: 0, outstanding: 0 };

describe('trip tools', () => {
  it('are five built-in tools of the Trips group: reads run without asking, writes ask', () => {
    expect(TRIP_TOOL_DEFINITIONS.map((tool) => tool.name)).toEqual([
      'list_trips',
      'get_trip_transactions',
      'get_unmatched_trip_transactions',
      'assign_transactions_to_trip',
      'set_trip_expense_split',
    ]);
    for (const tool of TRIP_TOOL_DEFINITIONS) {
      expect(tool).toMatchObject({ group: 'Trips', source: 'builtin', enabled: true });
      expect(tool.inputSchema.additionalProperties).toBe(false);
      expect(tool.description.length).toBeGreaterThan(100);
    }
    expect(TRIP_TOOL_DEFINITIONS.slice(0, 3).map((tool) => [tool.crud, tool.consentDefault])).toEqual([
      ['read', 'always'],
      ['read', 'always'],
      ['read', 'always'],
    ]);
    expect(TRIP_TOOL_DEFINITIONS.slice(3).map((tool) => [tool.crud, tool.consentDefault])).toEqual([
      ['update', 'ask'],
      ['update', 'ask'],
    ]);
    expect(Object.keys(TRIP_TOOL_EXECUTORS).sort()).toEqual(TRIP_TOOL_DEFINITIONS.map((tool) => tool.name).sort());
    expect(Object.keys(TRIP_TOOL_PREVIEWERS).sort()).toEqual(['assign_transactions_to_trip', 'set_trip_expense_split']);
  });

  it('has the documented caps', () => {
    expect(MAX_TRIP_TRANSACTIONS).toBe(500);
    expect(MAX_UNMATCHED_TRIP_TRANSACTIONS).toBe(200);
    expect(MAX_TRIP_WRITE_TRANSACTIONS).toBe(200);
    expect(MAX_TRIP_SEARCH_DAYS).toBe(14);
    expect(DEFAULT_TRIP_DAYS_BEFORE).toBe(1);
    expect(DEFAULT_TRIP_DAYS_AFTER).toBe(3);
  });

  it('declares schemas that accept a typical call and refuse a wrong one', () => {
    const [list, transactions, unmatched, assign, split] = TRIP_TOOL_DEFINITIONS;
    expect(validateToolArguments(list.inputSchema, {})).toEqual([]);
    expect(validateToolArguments(list.inputSchema, { status: 'in_progress' })).toEqual([]);
    expect(validateToolArguments(list.inputSchema, { status: null })).toEqual([]);
    expect(validateToolArguments(list.inputSchema, { status: 'done' })).not.toEqual([]);

    expect(validateToolArguments(transactions.inputSchema, {})).toEqual([]);
    expect(validateToolArguments(transactions.inputSchema, { tripId: 3, share: 'business' })).toEqual([]);
    expect(validateToolArguments(transactions.inputSchema, { tripId: null, share: null })).toEqual([]);
    expect(validateToolArguments(transactions.inputSchema, { tripId: '3' })).not.toEqual([]);
    expect(validateToolArguments(transactions.inputSchema, { share: 'split' })).not.toEqual([]);

    expect(validateToolArguments(unmatched.inputSchema, { tripId: 3, daysBefore: 0, daysAfter: 14 })).toEqual([]);
    expect(validateToolArguments(unmatched.inputSchema, { daysAfter: 2.5 })).not.toEqual([]);
    expect(validateToolArguments(unmatched.inputSchema, { dateFrom: '2026-03-01' })).not.toEqual([]);

    expect(validateToolArguments(assign.inputSchema, { transactionIds: [102, 104], tripId: 3 })).toEqual([]);
    expect(validateToolArguments(assign.inputSchema, { transactionIds: [102], tripId: null })).toEqual([]);
    expect(validateToolArguments(assign.inputSchema, { transactionIds: [102] })).toEqual(['$.tripId is required']);
    expect(validateToolArguments(assign.inputSchema, { transactionIds: ['102'], tripId: 3 })).not.toEqual([]);

    expect(validateToolArguments(split.inputSchema, { items: [{ transactionId: 101, share: 'business' }, { transactionId: 103, businessAmount: 60 }] })).toEqual([]);
    expect(validateToolArguments(split.inputSchema, { items: [{ transactionId: 101, share: null, businessAmount: 12.5 }] })).toEqual([]);
    expect(validateToolArguments(split.inputSchema, { items: [{ transactionId: 101, share: 'split' }] })).not.toEqual([]);
    expect(validateToolArguments(split.inputSchema, { items: [{ transactionId: 101, businessAmount: '60' }] })).not.toEqual([]);
    expect(validateToolArguments(split.inputSchema, { items: [{ share: 'business' }] })).not.toEqual([]);
  });
});

describe('resolveCurrentTrip', () => {
  it('takes the trip in progress first, with or without dates', () => {
    const underway = trip(1, { start_date: '2026-03-10', end_date: '2026-03-12' });
    const inProgress = trip(2, { status: 'in_progress' });
    expect(resolveCurrentTrip([underway, inProgress], TODAY)).toBe(inProgress);
    // Its own dates do not matter either: the status is the user's word.
    const inProgressLongAgo = trip(2, { status: 'in_progress', start_date: '2024-01-01', end_date: '2024-01-05' });
    expect(resolveCurrentTrip([underway, inProgressLongAgo], TODAY)).toBe(inProgressLongAgo);
  });

  it('takes the higher id of two trips in progress', () => {
    const trips = [trip(7, { status: 'in_progress' }), trip(9, { status: 'in_progress' }), trip(8, { status: 'in_progress' })];
    expect(resolveCurrentTrip(trips, TODAY)?.id).toBe(9);
  });

  it('then takes the trip whose dates include today, both ends included', () => {
    const endsToday = trip(1, { start_date: '2026-03-01', end_date: TODAY });
    const startsToday = trip(2, { status: 'planning', start_date: TODAY, end_date: '2026-03-20' });
    // Ended yesterday: it would be the answer of the next rule, and has the highest id.
    const endedYesterday = trip(3, { start_date: '2026-03-01', end_date: '2026-03-10' });
    expect(resolveCurrentTrip([endedYesterday, endsToday], TODAY)).toBe(endsToday);
    expect(resolveCurrentTrip([endedYesterday, startsToday], TODAY)).toBe(startsToday);
    // Both include today: the higher id.
    expect(resolveCurrentTrip([startsToday, endsToday], TODAY)).toBe(startsToday);
    expect(resolveCurrentTrip([endsToday, startsToday], TODAY)).toBe(startsToday);
  });

  it('skips a cancelled trip and a trip without both dates for the dates rule', () => {
    const cancelled = trip(9, { status: 'cancelled', start_date: '2026-03-10', end_date: '2026-03-12' });
    const onlyStart = trip(8, { start_date: '2026-03-10' });
    const underway = trip(2, { start_date: '2026-03-10', end_date: '2026-03-12' });
    expect(resolveCurrentTrip([cancelled, onlyStart, underway], TODAY)).toBe(underway);
  });

  it('then takes the trip that ended last, the higher id of two that ended the same day', () => {
    const older = trip(1, { end_date: '2026-02-01', start_date: '2026-01-28' });
    const newer = trip(2, { end_date: '2026-03-10', start_date: '2026-03-05' });
    const upcoming = trip(3, { status: 'planning', start_date: '2026-04-01', end_date: '2026-04-05' });
    const cancelledNewest = trip(4, { status: 'cancelled', start_date: '2026-03-06', end_date: '2026-03-10' });
    const undated = trip(5, { status: 'planning' });
    expect(resolveCurrentTrip([older, newer, upcoming, cancelledNewest, undated], TODAY)).toBe(newer);

    const sameDay = trip(6, { start_date: '2026-03-08', end_date: '2026-03-10' });
    expect(resolveCurrentTrip([sameDay, newer, older], TODAY)).toBe(sameDay);
    expect(resolveCurrentTrip([newer, sameDay, older], TODAY)).toBe(sameDay);
  });

  it('is null when no trip qualifies', () => {
    expect(resolveCurrentTrip([], TODAY)).toBeNull();
    expect(
      resolveCurrentTrip(
        [
          trip(1, { status: 'planning', start_date: '2026-04-01', end_date: '2026-04-05' }),
          trip(2, { status: 'cancelled', start_date: '2026-02-01', end_date: '2026-02-05' }),
          trip(3, { status: 'planning' }),
        ],
        TODAY
      )
    ).toBeNull();
  });
});

describe('list_trips', () => {
  beforeEach(freezeToday);
  afterEach(() => {
    vi.useRealTimers();
  });

  const summaries = {
    1: summary(1, { transaction_count: 4, gross_spend: 812.5, business_share: 0, personal_share: 812.5, received: 0, outstanding: 0 }),
    3: summary(3, { transaction_count: 12, gross_spend: 1840.456, business_share: 1210.4, personal_share: 630.056, received: 900, outstanding: 310.4 }),
  };

  it('lists the trips newest first with the app\'s figures and names the current trip', async () => {
    const getTripExpenseSummaries = vi.fn(async () => summaries);

    const result = await run('list_trips', {}, context({ getTripExpenseSummaries }));

    expect(getTripExpenseSummaries).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      currentTripId: 3,
      trips: [
        {
          tripId: 4, name: 'Sales Conference', destination: null, category: 'business', status: 'planning',
          startDate: '2026-05-04', endDate: '2026-05-06', expenseMode: 'business', isCurrent: false, ...ZERO_FIGURES,
        },
        {
          tripId: 6, name: 'Ski Weekend', destination: null, category: 'vacation', status: 'cancelled',
          startDate: '2026-03-10', endDate: '2026-03-12', expenseMode: 'personal', isCurrent: false, ...ZERO_FIGURES,
        },
        {
          tripId: 3, name: 'Client Summit', destination: 'Chicago', category: 'business', status: 'completed',
          startDate: '2026-03-09', endDate: '2026-03-13', expenseMode: 'mixed', isCurrent: true,
          transactionCount: 12, grossSpend: 1840.46, businessShare: 1210.4, personalShare: 630.06, received: 900, outstanding: 310.4,
        },
        {
          tripId: 1, name: 'Beach Week', destination: 'Outer Banks', category: 'vacation', status: 'completed',
          startDate: '2025-07-12', endDate: '2025-07-19', expenseMode: 'personal', isCurrent: false,
          transactionCount: 4, grossSpend: 812.5, businessShare: 0, personalShare: 812.5, received: 0, outstanding: 0,
        },
        // No dates: last. No expense mode stored: personal.
        {
          tripId: 5, name: 'Someday', destination: null, category: 'vacation', status: 'planning',
          startDate: null, endDate: null, expenseMode: 'personal', isCurrent: false, ...ZERO_FIGURES,
        },
      ],
    });
  });

  it('leaves the figures out where the app cannot give them', async () => {
    const result = await run('list_trips', {}, context({ trips: [SUMMIT, SOMEDAY] }));

    expect(result).toEqual({
      currentTripId: 3,
      trips: [
        {
          tripId: 3, name: 'Client Summit', destination: 'Chicago', category: 'business', status: 'completed',
          startDate: '2026-03-09', endDate: '2026-03-13', expenseMode: 'mixed', isCurrent: true,
        },
        {
          tripId: 5, name: 'Someday', destination: null, category: 'vacation', status: 'planning',
          startDate: null, endDate: null, expenseMode: 'personal', isCurrent: false,
        },
      ],
    });
  });

  it('filters by status; the current trip is still the current one of all trips', async () => {
    const getTripExpenseSummaries = vi.fn(async () => summaries);

    const planning = (await run('list_trips', { status: 'planning' }, context({ getTripExpenseSummaries }))) as {
      currentTripId: number | null;
      trips: Array<{ tripId: number; isCurrent: boolean }>;
    };
    expect(planning.currentTripId).toBe(3);
    expect(planning.trips.map((item) => item.tripId)).toEqual([4, 5]);
    expect(planning.trips.map((item) => item.isCurrent)).toEqual([false, false]);

    const all = (await run('list_trips', { status: null }, context({ getTripExpenseSummaries }))) as { trips: Array<{ tripId: number }> };
    expect(all.trips.map((item) => item.tripId)).toEqual([4, 6, 3, 1, 5]);

    await expect(run('list_trips', { status: 'in_progress' }, context({ getTripExpenseSummaries }))).resolves.toEqual({ currentTripId: 3, trips: [] });
  });

  it('puts the higher id first among trips that start the same day, and does not reorder the caller\'s list', async () => {
    const trips = [trip(1, { start_date: '2026-02-01', end_date: '2026-02-02' }), trip(2, { start_date: '2026-02-01', end_date: '2026-02-03' }), trip(3)];
    const result = (await run('list_trips', {}, context({ trips }))) as { currentTripId: number | null; trips: Array<{ tripId: number }> };
    expect(result.trips.map((item) => item.tripId)).toEqual([2, 1, 3]);
    expect(result.currentTripId).toBe(2);
    expect(trips.map((item) => item.id)).toEqual([1, 2, 3]);
  });

  it('has no current trip when none qualifies, and refuses an unknown status', async () => {
    await expect(run('list_trips', {}, context({ trips: [CONFERENCE, SKI, SOMEDAY] }))).resolves.toMatchObject({ currentTripId: null });
    await expect(run('list_trips', { status: 'done' }, context())).rejects.toThrow(
      'Invalid arguments for list_trips: $.status must be one of planning, in_progress, completed, cancelled, null'
    );
  });
});

describe('get_trip_transactions', () => {
  beforeEach(freezeToday);
  afterEach(() => {
    vi.useRealTimers();
  });

  const rows: TripInsightRow[] = [
    // Not in date order: the tool sorts.
    insightRow(105, { date: '2026-03-14', description: 'HOTEL DEPOSIT RETURNED', type: 'refund', amount: 25, gross_spend: -25, category_name: 'Lodging' }),
    insightRow(103, { date: '2026-03-10', description: 'HARBORLIGHT TRATTORIA', amount: -96.4, business_amount: 60, status: 'pending', category_name: 'Dining', company_name: 'Harborlight', comment: 'Client dinner' }),
    insightRow(101, { date: '2026-03-09', description: 'SKYWAY AIR', amount: -120, business_amount: 120, status: 'submitted' }),
    insightRow(104, { date: '2026-03-12', description: 'LAKESHORE STEAKHOUSE', amount: -84.2, business_amount: 84.2, status: 'denied', category_name: 'Dining' }),
    insightRow(102, { date: '2026-03-09', description: 'UNION SQUARE GIFTS', amount: -19.75, category_name: null, user_name: null }),
  ];
  const tripSummary = summary(3, { transaction_count: 5, gross_spend: 295.35, business_share: 180, personal_share: 115.35, denied_share: 84.2, received: 100, outstanding: 80 });
  const detail = (list: TripInsightRow[] = rows) => vi.fn(async (_tripId: number) => ({ rows: list, summary: tripSummary }));

  const AIR = {
    transactionId: 101, date: '2026-03-09', description: 'SKYWAY AIR', amount: -120, currency: 'USD', category: 'Travel', company: null,
    person: 'Avery', comment: null, type: 'expense', share: 'business', businessAmount: 120, personalAmount: 0, reimbursementStatus: 'submitted',
  };
  const GIFTS = {
    transactionId: 102, date: '2026-03-09', description: 'UNION SQUARE GIFTS', amount: -19.75, currency: 'USD', category: null, company: null,
    person: null, comment: null, type: 'expense', share: 'personal', businessAmount: 0, personalAmount: 19.75, reimbursementStatus: null,
  };
  const DINNER = {
    transactionId: 103, date: '2026-03-10', description: 'HARBORLIGHT TRATTORIA', amount: -96.4, currency: 'USD', category: 'Dining', company: 'Harborlight',
    person: 'Avery', comment: 'Client dinner', type: 'expense', share: 'split', businessAmount: 60, personalAmount: 36.4, reimbursementStatus: 'pending',
  };
  // Denied: it counts as personal, as in the trip's figures; what was claimed is kept apart.
  const DENIED = {
    transactionId: 104, date: '2026-03-12', description: 'LAKESHORE STEAKHOUSE', amount: -84.2, currency: 'USD', category: 'Dining', company: null,
    person: 'Avery', comment: null, type: 'expense', share: 'personal', businessAmount: 0, personalAmount: 84.2, deniedBusinessAmount: 84.2,
    reimbursementStatus: 'denied',
  };
  const REFUND = {
    transactionId: 105, date: '2026-03-14', description: 'HOTEL DEPOSIT RETURNED', amount: 25, currency: 'USD', category: 'Lodging', company: null,
    person: 'Avery', comment: null, type: 'refund', share: null, businessAmount: null, personalAmount: null, reimbursementStatus: null,
  };
  const SUMMARY = { transactionCount: 5, grossSpend: 295.35, businessShare: 180, personalShare: 115.35, received: 100, outstanding: 80 };

  it('returns a trip\'s transactions oldest first, each with its business and personal part', async () => {
    const getTripExpenseDetail = detail();

    const result = await run('get_trip_transactions', { tripId: 3 }, context({ getTripExpenseDetail }));

    expect(getTripExpenseDetail).toHaveBeenCalledWith(3);
    expect(result).toEqual({
      trip: SUMMIT_HEADER,
      summary: SUMMARY,
      transactions: [AIR, GIFTS, DINNER, DENIED, REFUND],
      returned: 5,
      omitted: 0,
    });
  });

  it('filters by share: a split expense is on both sides, a denied one is personal, a refund on neither', async () => {
    const getTripExpenseDetail = detail();

    await expect(run('get_trip_transactions', { tripId: 3, share: 'business' }, context({ getTripExpenseDetail }))).resolves.toEqual({
      trip: SUMMIT_HEADER,
      summary: SUMMARY,
      transactions: [AIR, DINNER],
      returned: 2,
      omitted: 0,
    });
    await expect(run('get_trip_transactions', { tripId: 3, share: 'personal' }, context({ getTripExpenseDetail }))).resolves.toEqual({
      trip: SUMMIT_HEADER,
      summary: SUMMARY,
      transactions: [GIFTS, DINNER, DENIED],
      returned: 3,
      omitted: 0,
    });
    for (const share of ['all', null]) {
      await expect(run('get_trip_transactions', { tripId: 3, share }, context({ getTripExpenseDetail }))).resolves.toMatchObject({
        transactions: [AIR, GIFTS, DINNER, DENIED, REFUND],
        returned: 5,
      });
    }
  });

  it('adds up like the trip figures: a denied row is all personal, so business plus personal is the charge and the sums match', async () => {
    const result = (await run('get_trip_transactions', { tripId: 3 }, context({ getTripExpenseDetail: detail() }))) as {
      transactions: Array<{ businessAmount: number | null; personalAmount: number | null; amount: number }>;
    };
    const expenses = result.transactions.filter((row) => row.businessAmount !== null);
    for (const row of expenses) {
      expect(Math.round(((row.businessAmount ?? 0) + (row.personalAmount ?? 0)) * 100)).toBe(Math.round(-row.amount * 100));
    }
    const cents = (values: Array<number | null>) => values.reduce<number>((total, value) => total + Math.round((value ?? 0) * 100), 0);
    // The summary's business share leaves the denied dinner out, and so do the rows.
    expect(cents(expenses.map((row) => row.businessAmount))).toBe(Math.round(SUMMARY.businessShare * 100));
  });

  it('rounds money to cents, compares in cents and caps the business part at the charge', async () => {
    const getTripExpenseDetail = vi.fn(async (_tripId: number) => ({
      rows: [
        insightRow(1, { amount: -45.678, business_amount: 10.004 }),
        // 0.1 + 0.2 is the whole of 0.30.
        insightRow(2, { amount: -0.3, business_amount: 0.1 + 0.2 }),
        insightRow(3, { amount: -50, business_amount: 80 }),
        // An expense-typed row with money in has no split.
        insightRow(4, { amount: 12, business_amount: null }),
        insightRow(5, { amount: -50, business_amount: 0, status: 'pending' }),
      ],
      summary: summary(3, { transaction_count: 5, gross_spend: 133.978, business_share: 60.3041, personal_share: 73.6739, received: 0.005, outstanding: 60.2991 }),
    }));

    const result = (await run('get_trip_transactions', { tripId: 3 }, context({ getTripExpenseDetail }))) as {
      summary: unknown;
      transactions: Array<Record<string, unknown>>;
    };

    expect(result.summary).toEqual({ transactionCount: 5, grossSpend: 133.98, businessShare: 60.3, personalShare: 73.67, received: 0.01, outstanding: 60.3 });
    expect(result.transactions.map(({ transactionId, amount, share, businessAmount, personalAmount, reimbursementStatus }) => (
      { transactionId, amount, share, businessAmount, personalAmount, reimbursementStatus }
    ))).toEqual([
      { transactionId: 1, amount: -45.68, share: 'split', businessAmount: 10, personalAmount: 35.68, reimbursementStatus: null },
      { transactionId: 2, amount: -0.3, share: 'business', businessAmount: 0.3, personalAmount: 0, reimbursementStatus: null },
      { transactionId: 3, amount: -50, share: 'business', businessAmount: 50, personalAmount: 0, reimbursementStatus: null },
      { transactionId: 4, amount: 12, share: null, businessAmount: null, personalAmount: null, reimbursementStatus: null },
      { transactionId: 5, amount: -50, share: 'personal', businessAmount: 0, personalAmount: 50, reimbursementStatus: 'pending' },
    ]);
  });

  it('reads the current trip when none is named', async () => {
    const getTripExpenseDetail = detail([]);

    const result = await run('get_trip_transactions', {}, context({ getTripExpenseDetail }));

    expect(getTripExpenseDetail).toHaveBeenCalledWith(3);
    expect(result).toEqual({ trip: SUMMIT_HEADER, summary: SUMMARY, transactions: [], returned: 0, omitted: 0 });

    await run('get_trip_transactions', { tripId: null }, context({ getTripExpenseDetail }));
    expect(getTripExpenseDetail).toHaveBeenLastCalledWith(3);
    // A named trip wins over the current one.
    await run('get_trip_transactions', { tripId: 1 }, context({ getTripExpenseDetail }));
    expect(getTripExpenseDetail).toHaveBeenLastCalledWith(1);
  });

  it('says what to do when the trip is unknown or there is no current trip', async () => {
    const getTripExpenseDetail = detail();
    await expect(run('get_trip_transactions', { tripId: 99 }, context({ getTripExpenseDetail }))).rejects.toThrow(
      'Unknown tripId 99. Call list_trips for the trips.'
    );
    await expect(run('get_trip_transactions', {}, context({ getTripExpenseDetail, trips: [CONFERENCE, SKI, SOMEDAY] }))).rejects.toThrow(
      'There is no current trip. Call list_trips and pass a tripId.'
    );
    await expect(run('get_trip_transactions', { tripId: 3, share: 'split' }, context({ getTripExpenseDetail }))).rejects.toThrow(
      'Invalid arguments for get_trip_transactions: $.share must be one of all, business, personal, null'
    );
    expect(getTripExpenseDetail).not.toHaveBeenCalled();
    await expect(run('get_trip_transactions', { tripId: 3 }, context())).rejects.toThrow('get_trip_transactions is not available in this context');
  });

  it(`returns at most ${MAX_TRIP_TRANSACTIONS} rows, the oldest, and counts the rest`, async () => {
    // Newest first, ids descending within a day: the tool has to sort by date, then id.
    const many = Array.from({ length: MAX_TRIP_TRANSACTIONS + 3 }, (_unused, index) => {
      const id = MAX_TRIP_TRANSACTIONS + 3 - index;
      return insightRow(id, { date: id <= 2 ? '2026-03-09' : '2026-03-10' });
    });

    const result = (await run('get_trip_transactions', { tripId: 3 }, context({ getTripExpenseDetail: detail(many) }))) as {
      transactions: Array<{ transactionId: number }>;
      returned: number;
      omitted: number;
    };

    expect(result.returned).toBe(MAX_TRIP_TRANSACTIONS);
    expect(result.omitted).toBe(3);
    expect(result.transactions).toHaveLength(MAX_TRIP_TRANSACTIONS);
    expect(result.transactions.slice(0, 3).map((item) => item.transactionId)).toEqual([1, 2, 3]);
    expect(result.transactions[MAX_TRIP_TRANSACTIONS - 1].transactionId).toBe(MAX_TRIP_TRANSACTIONS);

    // The cap counts what the filter kept: nothing here has a business part.
    await expect(run('get_trip_transactions', { tripId: 3, share: 'business' }, context({ getTripExpenseDetail: detail(many) }))).resolves.toMatchObject({
      transactions: [],
      returned: 0,
      omitted: 0,
    });
  });
});

describe('get_unmatched_trip_transactions', () => {
  beforeEach(freezeToday);
  afterEach(() => {
    vi.useRealTimers();
  });

  const candidates = [
    candidate(204, '2026-03-14', { description: 'CITYRIDE TIP', amount: -6, category_name: 'Transport', company_name: 'CityRide' }),
    candidate(202, '2026-03-09'),
    candidate(201, '2026-03-08', { description: 'SKYWAY AIR SEAT FEE', amount: -35.999, user_name: null, category_name: null }),
    candidate(203, '2026-03-13', { description: 'AIRPORT SHOP REFUND', amount: 12.5 }),
  ];

  it('searches a day before to three days after the trip and marks what is dated inside it', async () => {
    const findTripCandidates = vi.fn(async (_from: string, _to: string) => candidates);

    const result = await run('get_unmatched_trip_transactions', { tripId: 3 }, context({ findTripCandidates }));

    expect(findTripCandidates).toHaveBeenCalledWith('2026-03-08', '2026-03-16');
    expect(result).toEqual({
      trip: SUMMIT_HEADER,
      range: { from: '2026-03-08', to: '2026-03-16' },
      transactions: [
        { transactionId: 201, date: '2026-03-08', description: 'SKYWAY AIR SEAT FEE', amount: -36, currency: 'USD', category: null, company: null, person: null, withinTripDates: false },
        { transactionId: 202, date: '2026-03-09', description: 'CHARGE 202', amount: -20, currency: 'USD', category: 'Dining', company: null, person: 'Avery', withinTripDates: true },
        { transactionId: 203, date: '2026-03-13', description: 'AIRPORT SHOP REFUND', amount: 12.5, currency: 'USD', category: 'Dining', company: null, person: 'Avery', withinTripDates: true },
        { transactionId: 204, date: '2026-03-14', description: 'CITYRIDE TIP', amount: -6, currency: 'USD', category: 'Transport', company: 'CityRide', person: 'Avery', withinTripDates: false },
      ],
      returned: 4,
      omitted: 0,
    });
  });

  it('takes the range from daysBefore and daysAfter, across a month end, and defaults to the current trip', async () => {
    const findTripCandidates = vi.fn(async (_from: string, _to: string) => [] as TripCandidateTransaction[]);

    await expect(run('get_unmatched_trip_transactions', { daysBefore: 0, daysAfter: 0 }, context({ findTripCandidates }))).resolves.toEqual({
      trip: SUMMIT_HEADER,
      range: { from: '2026-03-09', to: '2026-03-13' },
      transactions: [],
      returned: 0,
      omitted: 0,
    });
    expect(findTripCandidates).toHaveBeenLastCalledWith('2026-03-09', '2026-03-13');

    await run('get_unmatched_trip_transactions', { tripId: 3, daysBefore: 14, daysAfter: 14 }, context({ findTripCandidates }));
    expect(findTripCandidates).toHaveBeenLastCalledWith('2026-02-23', '2026-03-27');

    await run('get_unmatched_trip_transactions', { tripId: 4, daysBefore: null, daysAfter: null }, context({ findTripCandidates }));
    expect(findTripCandidates).toHaveBeenLastCalledWith('2026-05-03', '2026-05-09');
  });

  it('refuses days outside 0 to 14', async () => {
    const findTripCandidates = vi.fn(async (_from: string, _to: string) => candidates);
    const toolContext = context({ findTripCandidates });

    await expect(run('get_unmatched_trip_transactions', { tripId: 3, daysBefore: 15 }, toolContext)).rejects.toThrow('daysBefore must be a whole number from 0 to 14');
    await expect(run('get_unmatched_trip_transactions', { tripId: 3, daysBefore: -1 }, toolContext)).rejects.toThrow('daysBefore must be a whole number from 0 to 14');
    await expect(run('get_unmatched_trip_transactions', { tripId: 3, daysAfter: 15 }, toolContext)).rejects.toThrow('daysAfter must be a whole number from 0 to 14');
    await expect(run('get_unmatched_trip_transactions', { tripId: 3, daysAfter: -1 }, toolContext)).rejects.toThrow('daysAfter must be a whole number from 0 to 14');
    await expect(run('get_unmatched_trip_transactions', { tripId: 3, daysAfter: 2.5 }, toolContext)).rejects.toThrow(
      'Invalid arguments for get_unmatched_trip_transactions: $.daysAfter must be of type integer | null'
    );
    expect(findTripCandidates).not.toHaveBeenCalled();
  });

  it('needs a trip with both dates, a known trip, and the capability', async () => {
    const findTripCandidates = vi.fn(async (_from: string, _to: string) => candidates);
    const onlyStart = trip(8, { start_date: '2026-03-01' });
    const toolContext = context({ findTripCandidates, trips: [...TRIPS, onlyStart] });

    await expect(run('get_unmatched_trip_transactions', { tripId: 5 }, toolContext)).rejects.toThrow(
      'Trip 5 has no dates; set them, or use query_transactions with a date range.'
    );
    await expect(run('get_unmatched_trip_transactions', { tripId: 8 }, toolContext)).rejects.toThrow(
      'Trip 8 has no dates; set them, or use query_transactions with a date range.'
    );
    await expect(run('get_unmatched_trip_transactions', { tripId: 99 }, toolContext)).rejects.toThrow('Unknown tripId 99. Call list_trips for the trips.');
    await expect(run('get_unmatched_trip_transactions', {}, context({ findTripCandidates, trips: [SOMEDAY] }))).rejects.toThrow(
      'There is no current trip. Call list_trips and pass a tripId.'
    );
    expect(findTripCandidates).not.toHaveBeenCalled();
    await expect(run('get_unmatched_trip_transactions', { tripId: 3 }, context())).rejects.toThrow(
      'get_unmatched_trip_transactions is not available in this context'
    );
  });

  it(`returns at most ${MAX_UNMATCHED_TRIP_TRANSACTIONS} charges, the oldest, and counts the rest`, async () => {
    const many = Array.from({ length: MAX_UNMATCHED_TRIP_TRANSACTIONS + 5 }, (_unused, index) => {
      const id = MAX_UNMATCHED_TRIP_TRANSACTIONS + 5 - index;
      return candidate(id, id === 1 ? '2026-03-08' : '2026-03-10');
    });
    const findTripCandidates = vi.fn(async (_from: string, _to: string) => many);

    const result = (await run('get_unmatched_trip_transactions', { tripId: 3 }, context({ findTripCandidates }))) as {
      transactions: Array<{ transactionId: number }>;
      returned: number;
      omitted: number;
    };

    expect(result.returned).toBe(MAX_UNMATCHED_TRIP_TRANSACTIONS);
    expect(result.omitted).toBe(5);
    expect(result.transactions.slice(0, 2).map((item) => item.transactionId)).toEqual([1, 2]);
    expect(result.transactions[MAX_UNMATCHED_TRIP_TRANSACTIONS - 1].transactionId).toBe(MAX_UNMATCHED_TRIP_TRANSACTIONS);
  });
});

describe('assign_transactions_to_trip', () => {
  it('links transactions to a business trip and says they now count as business', async () => {
    const assignTransactionsToTrip = vi.fn(async (_ids: number[], _tripId: number | null) => undefined);
    const executeCustomQuery = queryRows();

    const result = await run('assign_transactions_to_trip', { transactionIds: [102, 104], tripId: 4 }, context({ executeCustomQuery, assignTransactionsToTrip }));

    expect(assignTransactionsToTrip).toHaveBeenCalledTimes(1);
    expect(assignTransactionsToTrip).toHaveBeenCalledWith([102, 104], 4);
    expect(result).toEqual({
      assigned: 2,
      tripId: 4,
      tripName: 'Sales Conference',
      transactionIds: [102, 104],
      note: 'Sales Conference is a business trip: each linked expense now counts fully as business. Use set_trip_expense_split for one that is personal or only partly business.',
    });
    expect(executeCustomQuery).toHaveBeenCalledTimes(1);
    expect(executeCustomQuery.mock.calls[0][0]).toContain('WHERE t.id IN (102, 104)');
  });

  it('links to a mixed, personal or unset trip with the note that expenses start as personal', async () => {
    const assignTransactionsToTrip = vi.fn(async (_ids: number[], _tripId: number | null) => undefined);
    const toolContext = context({ executeCustomQuery: queryRows(), assignTransactionsToTrip });
    const note = 'Each linked expense starts as personal. Use set_trip_expense_split to set the business part of the ones that are business.';

    await expect(run('assign_transactions_to_trip', { transactionIds: [102], tripId: 3 }, toolContext)).resolves.toEqual({
      assigned: 1,
      tripId: 3,
      tripName: 'Client Summit',
      transactionIds: [102],
      note,
    });
    expect(assignTransactionsToTrip).toHaveBeenLastCalledWith([102], 3);
    await expect(run('assign_transactions_to_trip', { transactionIds: [102], tripId: 1 }, toolContext)).resolves.toMatchObject({ tripName: 'Beach Week', note });
    await expect(run('assign_transactions_to_trip', { transactionIds: [102], tripId: 5 }, toolContext)).resolves.toMatchObject({ tripName: 'Someday', note });
  });

  it('takes transactions off their trip with tripId null, without a note', async () => {
    const assignTransactionsToTrip = vi.fn(async (_ids: number[], _tripId: number | null) => undefined);

    const result = await run('assign_transactions_to_trip', { transactionIds: [101, 103], tripId: null }, context({ executeCustomQuery: queryRows(), assignTransactionsToTrip }));

    expect(assignTransactionsToTrip).toHaveBeenCalledWith([101, 103], null);
    expect(result).toEqual({ assigned: 2, tripId: null, tripName: null, transactionIds: [101, 103] });
    expect(result).not.toHaveProperty('note');
  });

  it('sends each id once, in the order given', async () => {
    const assignTransactionsToTrip = vi.fn(async (_ids: number[], _tripId: number | null) => undefined);

    const result = await run('assign_transactions_to_trip', { transactionIds: [104, 102, 104, 102], tripId: 3 }, context({ executeCustomQuery: queryRows(), assignTransactionsToTrip }));

    expect(assignTransactionsToTrip).toHaveBeenCalledWith([104, 102], 3);
    expect(result).toMatchObject({ assigned: 2, transactionIds: [104, 102] });
  });

  it('writes nothing when an id or the trip is unknown', async () => {
    const assignTransactionsToTrip = vi.fn(async (_ids: number[], _tripId: number | null) => undefined);
    const executeCustomQuery = queryRows();
    const toolContext = context({ executeCustomQuery, assignTransactionsToTrip });

    await expect(run('assign_transactions_to_trip', { transactionIds: [102, 404, 405], tripId: 3 }, toolContext)).rejects.toThrow(
      'No transaction with id 404, 405. Use ids that a tool returned.'
    );
    executeCustomQuery.mockClear();
    await expect(run('assign_transactions_to_trip', { transactionIds: [102], tripId: 99 }, toolContext)).rejects.toThrow(
      'Unknown tripId 99. Call list_trips for the trips.'
    );
    // The trip is checked before any row is read.
    expect(executeCustomQuery).not.toHaveBeenCalled();
    expect(assignTransactionsToTrip).not.toHaveBeenCalled();
  });

  it('checks the arguments before anything else', async () => {
    const assignTransactionsToTrip = vi.fn(async (_ids: number[], _tripId: number | null) => undefined);
    const executeCustomQuery = queryRows();
    const toolContext = context({ executeCustomQuery, assignTransactionsToTrip });

    await expect(run('assign_transactions_to_trip', { transactionIds: [102] }, toolContext)).rejects.toThrow(
      'Invalid arguments for assign_transactions_to_trip: $.tripId is required'
    );
    await expect(run('assign_transactions_to_trip', { transactionIds: [102, 1.5], tripId: 3 }, toolContext)).rejects.toThrow(
      'Invalid arguments for assign_transactions_to_trip: $.transactionIds[1] must be of type integer'
    );
    await expect(run('assign_transactions_to_trip', { transactionIds: [], tripId: 3 }, toolContext)).rejects.toThrow(
      'transactionIds must list at least one transaction id'
    );
    await expect(run('assign_transactions_to_trip', { transactionIds: [102, 0, -3], tripId: 3 }, toolContext)).rejects.toThrow(
      'transactionIds must be positive transaction ids; got 0, -3'
    );
    const tooMany = Array.from({ length: MAX_TRIP_WRITE_TRANSACTIONS + 1 }, (_unused, index) => index + 1);
    await expect(run('assign_transactions_to_trip', { transactionIds: tooMany, tripId: 3 }, toolContext)).rejects.toThrow(
      `transactionIds lists ${MAX_TRIP_WRITE_TRANSACTIONS + 1} transactions; send at most ${MAX_TRIP_WRITE_TRANSACTIONS} per call`
    );
    expect(executeCustomQuery).not.toHaveBeenCalled();
    expect(assignTransactionsToTrip).not.toHaveBeenCalled();
  });

  it('accepts the most ids a call may carry, counted after duplicates are dropped', async () => {
    const assignTransactionsToTrip = vi.fn(async (_ids: number[], _tripId: number | null) => undefined);
    const ids = Array.from({ length: MAX_TRIP_WRITE_TRANSACTIONS }, (_unused, index) => index + 1);
    const executeCustomQuery = queryRows(ids.map((id) => dbRow(id)));

    const result = await run('assign_transactions_to_trip', { transactionIds: [...ids, 1, 2], tripId: 3 }, context({ executeCustomQuery, assignTransactionsToTrip }));

    expect(assignTransactionsToTrip).toHaveBeenCalledWith(ids, 3);
    expect(result).toMatchObject({ assigned: MAX_TRIP_WRITE_TRANSACTIONS });
  });

  it('says so where linking is not available', async () => {
    await expect(run('assign_transactions_to_trip', { transactionIds: [102], tripId: 3 }, context({ executeCustomQuery: queryRows() }))).rejects.toThrow(
      'assign_transactions_to_trip is not available in this context'
    );
  });

  describe('preview', () => {
    const preview = TRIP_TOOL_PREVIEWERS.assign_transactions_to_trip;

    it('lists the transactions in the order given, with the trip each is on now, and writes nothing', async () => {
      const assignTransactionsToTrip = vi.fn(async (_ids: number[], _tripId: number | null) => undefined);
      const toolContext = context({ executeCustomQuery: queryRows(), assignTransactionsToTrip });

      await expect(preview({ transactionIds: [104, 102, 101, 104], tripId: 3 }, toolContext)).resolves.toEqual({
        type: 'tripAssignment',
        trip: { id: 3, name: 'Client Summit' },
        transactions: [
          { transactionId: 104, date: '2026-03-12', description: 'UNION SQUARE GIFTS', amount: -19.75, currency: 'USD', currentTripId: 1, currentTripName: 'Beach Week', currentProjectName: null },
          { transactionId: 102, date: '2026-03-10', description: 'CITYRIDE TIP', amount: -6, currency: 'USD', currentTripId: null, currentTripName: null, currentProjectName: null },
          { transactionId: 101, date: '2026-03-09', description: 'CITYRIDE TRIP', amount: -28.12, currency: 'USD', currentTripId: 3, currentTripName: 'Client Summit', currentProjectName: null },
        ],
      });
      await expect(preview({ transactionIds: [105], tripId: null }, toolContext)).resolves.toEqual({
        type: 'tripAssignment',
        trip: null,
        transactions: [
          { transactionId: 105, date: '2026-03-14', description: 'HOTEL DEPOSIT RETURNED', amount: 25, currency: 'USD', currentTripId: 3, currentTripName: 'Client Summit', currentProjectName: null },
        ],
      });
      expect(assignTransactionsToTrip).not.toHaveBeenCalled();
    });

    it('names the project a transaction is on now, which linking it to a trip takes it off', async () => {
      const assignTransactionsToTrip = vi.fn(async (_ids: number[], _tripId: number | null) => undefined);
      const toolContext = context({ executeCustomQuery: queryRows(), assignTransactionsToTrip });

      await expect(preview({ transactionIds: [108], tripId: 3 }, toolContext)).resolves.toMatchObject({
        transactions: [{ transactionId: 108, currentTripId: null, currentProjectName: 'Kitchen' }],
      });
    });

    it('shows what a row lacks as null', async () => {
      const executeCustomQuery = queryRows([{ id: 300, date: null, amount: -4, description: null, type: 'expense', trip_id: null, account_currency: null, trip_name: null, business_amount: null }]);
      const assignTransactionsToTrip = vi.fn(async (_ids: number[], _tripId: number | null) => undefined);

      await expect(preview({ transactionIds: [300], tripId: 3 }, context({ executeCustomQuery, assignTransactionsToTrip }))).resolves.toEqual({
        type: 'tripAssignment',
        trip: { id: 3, name: 'Client Summit' },
        transactions: [{ transactionId: 300, date: null, description: null, amount: -4, currency: null, currentTripId: null, currentTripName: null, currentProjectName: null }],
      });
    });

    it('refuses what the write would refuse, with the same message', async () => {
      const assignTransactionsToTrip = vi.fn(async (_ids: number[], _tripId: number | null) => undefined);
      const toolContext = context({ executeCustomQuery: queryRows(), assignTransactionsToTrip });
      const invalidCalls: Array<[Record<string, unknown>, string]> = [
        [{ transactionIds: [102, 404], tripId: 3 }, 'No transaction with id 404. Use ids that a tool returned.'],
        [{ transactionIds: [102], tripId: 99 }, 'Unknown tripId 99. Call list_trips for the trips.'],
        [{ transactionIds: [102] }, 'Invalid arguments for assign_transactions_to_trip: $.tripId is required'],
        [{ transactionIds: [], tripId: 3 }, 'transactionIds must list at least one transaction id'],
        [{ transactionIds: [-3], tripId: 3 }, 'transactionIds must be positive transaction ids; got -3'],
      ];

      for (const [args, message] of invalidCalls) {
        await expect(preview(args, toolContext)).rejects.toThrow(message);
        await expect(run('assign_transactions_to_trip', args, toolContext)).rejects.toThrow(message);
      }
      expect(assignTransactionsToTrip).not.toHaveBeenCalled();
    });

    it('has nothing to show where linking is not available', async () => {
      const executeCustomQuery = queryRows();
      await expect(preview({ transactionIds: [102], tripId: 3 }, context({ executeCustomQuery }))).resolves.toBeNull();
      expect(executeCustomQuery).not.toHaveBeenCalled();
    });
  });
});

describe('set_trip_expense_split', () => {
  it('turns a share into amounts: the whole charge for business, nothing for personal', async () => {
    const setTripAllocations = vi.fn(async (_items: unknown[]) => undefined);

    const result = await run(
      'set_trip_expense_split',
      { items: [{ transactionId: 101, share: 'business' }, { transactionId: 103, share: 'personal', businessAmount: null }] },
      context({ executeCustomQuery: queryRows(), setTripAllocations })
    );

    // Exactly these two keys per item: status and note are the app's to keep.
    expect(setTripAllocations).toHaveBeenCalledTimes(1);
    expect(setTripAllocations).toHaveBeenCalledWith([
      { transactionId: 101, businessAmount: 28.12 },
      { transactionId: 103, businessAmount: 0 },
    ]);
    expect(Object.keys(setTripAllocations.mock.calls[0][0][0] as object).sort()).toEqual(['businessAmount', 'transactionId']);
    expect(result).toEqual({
      updated: 2,
      items: [
        { transactionId: 101, businessAmount: 28.12, personalAmount: 0, share: 'business' },
        { transactionId: 103, businessAmount: 0, personalAmount: 96.4, share: 'personal' },
      ],
    });
  });

  it('takes a business amount: rounded to cents, capped at the charge, 0 for all personal', async () => {
    const setTripAllocations = vi.fn(async (_items: unknown[]) => undefined);
    const toolContext = context({ executeCustomQuery: queryRows(), setTripAllocations });

    await expect(run('set_trip_expense_split', { items: [{ transactionId: 103, businessAmount: 60 }] }, toolContext)).resolves.toEqual({
      updated: 1,
      items: [{ transactionId: 103, businessAmount: 60, personalAmount: 36.4, share: 'split' }],
    });
    expect(setTripAllocations).toHaveBeenLastCalledWith([{ transactionId: 103, businessAmount: 60 }]);

    await expect(run('set_trip_expense_split', { items: [{ transactionId: 103, share: null, businessAmount: 33.333 }] }, toolContext)).resolves.toEqual({
      updated: 1,
      items: [{ transactionId: 103, businessAmount: 33.33, personalAmount: 63.07, share: 'split' }],
    });
    expect(setTripAllocations).toHaveBeenLastCalledWith([{ transactionId: 103, businessAmount: 33.33 }]);

    await expect(
      run('set_trip_expense_split', { items: [{ transactionId: 101, businessAmount: 500 }, { transactionId: 103, businessAmount: 0 }] }, toolContext)
    ).resolves.toEqual({
      updated: 2,
      items: [
        { transactionId: 101, businessAmount: 28.12, personalAmount: 0, share: 'business' },
        { transactionId: 103, businessAmount: 0, personalAmount: 96.4, share: 'personal' },
      ],
    });
    expect(setTripAllocations).toHaveBeenLastCalledWith([
      { transactionId: 101, businessAmount: 28.12 },
      { transactionId: 103, businessAmount: 0 },
    ]);
  });

  it('needs exactly one of share and businessAmount per item', async () => {
    const setTripAllocations = vi.fn(async (_items: unknown[]) => undefined);
    const executeCustomQuery = queryRows();
    const toolContext = context({ executeCustomQuery, setTripAllocations });

    await expect(
      run('set_trip_expense_split', { items: [{ transactionId: 101, share: 'business' }, { transactionId: 103, share: 'business', businessAmount: 60 }] }, toolContext)
    ).rejects.toThrow('items[1]: give share ("business" or "personal") or businessAmount, not both');
    await expect(run('set_trip_expense_split', { items: [{ transactionId: 101 }] }, toolContext)).rejects.toThrow('items[0]: give share or businessAmount');
    await expect(
      run('set_trip_expense_split', { items: [{ transactionId: 101, share: 'personal' }, { transactionId: 103, share: null, businessAmount: null }] }, toolContext)
    ).rejects.toThrow('items[1]: give share or businessAmount');
    await expect(run('set_trip_expense_split', { items: [{ transactionId: 101, businessAmount: -5 }] }, toolContext)).rejects.toThrow(
      'items[0]: businessAmount must be 0 or more'
    );
    expect(executeCustomQuery).not.toHaveBeenCalled();
    expect(setTripAllocations).not.toHaveBeenCalled();
  });

  it('refuses a transaction listed twice, an empty or oversized list and arguments off the schema', async () => {
    const setTripAllocations = vi.fn(async (_items: unknown[]) => undefined);
    const executeCustomQuery = queryRows();
    const toolContext = context({ executeCustomQuery, setTripAllocations });

    await expect(
      run('set_trip_expense_split', { items: [{ transactionId: 101, share: 'business' }, { transactionId: 103, share: 'personal' }, { transactionId: 101, businessAmount: 5 }] }, toolContext)
    ).rejects.toThrow('items[2]: transaction 101 is listed twice. Give each transaction once.');
    await expect(run('set_trip_expense_split', { items: [] }, toolContext)).rejects.toThrow('items must list at least one expense');
    const tooMany = Array.from({ length: MAX_TRIP_WRITE_TRANSACTIONS + 1 }, (_unused, index) => ({ transactionId: index + 1, share: 'personal' }));
    await expect(run('set_trip_expense_split', { items: tooMany }, toolContext)).rejects.toThrow(
      `items lists ${MAX_TRIP_WRITE_TRANSACTIONS + 1} expenses; send at most ${MAX_TRIP_WRITE_TRANSACTIONS} per call`
    );
    await expect(run('set_trip_expense_split', { items: [{ transactionId: 0, share: 'business' }] }, toolContext)).rejects.toThrow(
      'items[0]: transactionId must be a positive transaction id'
    );
    await expect(run('set_trip_expense_split', {}, toolContext)).rejects.toThrow('Invalid arguments for set_trip_expense_split: $.items is required');
    await expect(run('set_trip_expense_split', { items: [{ transactionId: 101, share: 'split' }] }, toolContext)).rejects.toThrow(
      'Invalid arguments for set_trip_expense_split: $.items[0].share must be one of business, personal, null'
    );
    await expect(run('set_trip_expense_split', { items: [{ transactionId: 101, share: 'business', status: 'reimbursed' }] }, toolContext)).rejects.toThrow(
      'Invalid arguments for set_trip_expense_split: $.items[0].status is not an allowed argument'
    );
    expect(executeCustomQuery).not.toHaveBeenCalled();
    expect(setTripAllocations).not.toHaveBeenCalled();
  });

  it('only splits an expense that is on a trip, and only transactions that exist', async () => {
    const setTripAllocations = vi.fn(async (_items: unknown[]) => undefined);
    const rows = [...DB_ROWS, dbRow(106, { amount: 40, type: 'expense', trip_id: 3, trip_name: 'Client Summit' })];
    const toolContext = context({ executeCustomQuery: queryRows(rows), setTripAllocations });

    // On no trip.
    await expect(
      run('set_trip_expense_split', { items: [{ transactionId: 101, share: 'business' }, { transactionId: 102, share: 'business' }] }, toolContext)
    ).rejects.toThrow('Transaction 102 is not an expense on a trip. Link it first with assign_transactions_to_trip.');
    // A refund on the trip.
    await expect(run('set_trip_expense_split', { items: [{ transactionId: 105, businessAmount: 10 }] }, toolContext)).rejects.toThrow(
      'Transaction 105 is not an expense on a trip. Link it first with assign_transactions_to_trip.'
    );
    // Typed as an expense, but money in.
    await expect(run('set_trip_expense_split', { items: [{ transactionId: 106, share: 'business' }] }, toolContext)).rejects.toThrow(
      'Transaction 106 is not an expense on a trip. Link it first with assign_transactions_to_trip.'
    );
    await expect(
      run('set_trip_expense_split', { items: [{ transactionId: 404, share: 'business' }, { transactionId: 101, share: 'business' }, { transactionId: 405, businessAmount: 1 }] }, toolContext)
    ).rejects.toThrow('No transaction with id 404, 405. Use ids that a tool returned.');
    expect(setTripAllocations).not.toHaveBeenCalled();
  });

  it('says so where the split cannot be set', async () => {
    await expect(
      run('set_trip_expense_split', { items: [{ transactionId: 101, share: 'business' }] }, context({ executeCustomQuery: queryRows() }))
    ).rejects.toThrow('set_trip_expense_split is not available in this context');
  });

  it('stores the business part of a denied expense but reports it as personal, with a note', async () => {
    const setTripAllocations = vi.fn(async (_items: unknown[]) => undefined);
    const toolContext = context({ executeCustomQuery: queryRows(), setTripAllocations });

    await expect(run('set_trip_expense_split', { items: [{ transactionId: 107, businessAmount: 50 }, { transactionId: 103, share: 'business' }] }, toolContext)).resolves.toEqual({
      updated: 2,
      items: [
        { transactionId: 107, businessAmount: 0, personalAmount: 84.2, share: 'personal', deniedBusinessAmount: 50 },
        { transactionId: 103, businessAmount: 96.4, personalAmount: 0, share: 'business' },
      ],
      note: 'The business part of 107 was denied: it is saved, but counts as personal until the user changes its reimbursement status on the Trips page.',
    });
    // What was asked for is what is stored; the status is left to the user.
    expect(setTripAllocations).toHaveBeenCalledWith([{ transactionId: 107, businessAmount: 50 }, { transactionId: 103, businessAmount: 96.4 }]);
  });

  describe('preview', () => {
    const preview = TRIP_TOOL_PREVIEWERS.set_trip_expense_split;

    it('marks a denied expense, and shows the business part that will be stored', async () => {
      const setTripAllocations = vi.fn(async (_items: unknown[]) => undefined);
      const toolContext = context({ executeCustomQuery: queryRows(), setTripAllocations });

      await expect(preview({ items: [{ transactionId: 107, share: 'business' }] }, toolContext)).resolves.toMatchObject({
        type: 'tripSplit',
        items: [{ transactionId: 107, businessAmount: 84.2, previousBusinessAmount: 84.2, denied: true }],
      });
    });

    it('shows each expense with its new business part and the one it had, and writes nothing', async () => {
      const setTripAllocations = vi.fn(async (_items: unknown[]) => undefined);
      const toolContext = context({ executeCustomQuery: queryRows(), setTripAllocations });

      await expect(
        preview({ items: [{ transactionId: 103, businessAmount: 60 }, { transactionId: 101, share: 'business' }] }, toolContext)
      ).resolves.toEqual({
        type: 'tripSplit',
        items: [
          {
            transactionId: 103, date: '2026-03-10', description: 'HARBORLIGHT TRATTORIA', amount: -96.4, currency: 'USD', currentTripId: 3, currentTripName: 'Client Summit', currentProjectName: null,
            businessAmount: 60, previousBusinessAmount: 96.4,
          },
          {
            transactionId: 101, date: '2026-03-09', description: 'CITYRIDE TRIP', amount: -28.12, currency: 'USD', currentTripId: 3, currentTripName: 'Client Summit', currentProjectName: null,
            businessAmount: 28.12, previousBusinessAmount: null,
          },
        ],
      });
      await expect(preview({ items: [{ transactionId: 103, share: 'personal' }, { transactionId: 101, businessAmount: 99 }] }, toolContext)).resolves.toMatchObject({
        items: [
          { transactionId: 103, businessAmount: 0, previousBusinessAmount: 96.4 },
          { transactionId: 101, businessAmount: 28.12, previousBusinessAmount: null },
        ],
      });
      expect(setTripAllocations).not.toHaveBeenCalled();
    });

    it('refuses what the write would refuse, with the same message', async () => {
      const setTripAllocations = vi.fn(async (_items: unknown[]) => undefined);
      const toolContext = context({ executeCustomQuery: queryRows(), setTripAllocations });
      const invalidCalls: Array<[Record<string, unknown>, string]> = [
        [{ items: [{ transactionId: 101, share: 'business', businessAmount: 5 }] }, 'items[0]: give share ("business" or "personal") or businessAmount, not both'],
        [{ items: [{ transactionId: 101 }] }, 'items[0]: give share or businessAmount'],
        [{ items: [{ transactionId: 101, share: 'business' }, { transactionId: 101, share: 'personal' }] }, 'items[1]: transaction 101 is listed twice. Give each transaction once.'],
        [{ items: [{ transactionId: 102, share: 'business' }] }, 'Transaction 102 is not an expense on a trip. Link it first with assign_transactions_to_trip.'],
        [{ items: [{ transactionId: 404, share: 'business' }] }, 'No transaction with id 404. Use ids that a tool returned.'],
        [{ items: [] }, 'items must list at least one expense'],
      ];

      for (const [args, message] of invalidCalls) {
        await expect(preview(args, toolContext)).rejects.toThrow(message);
        await expect(run('set_trip_expense_split', args, toolContext)).rejects.toThrow(message);
      }
      expect(setTripAllocations).not.toHaveBeenCalled();
    });

    it('has nothing to show where the split cannot be set', async () => {
      const executeCustomQuery = queryRows();
      await expect(preview({ items: [{ transactionId: 101, share: 'business' }] }, context({ executeCustomQuery }))).resolves.toBeNull();
      expect(executeCustomQuery).not.toHaveBeenCalled();
    });
  });
});
