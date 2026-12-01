/**
 * Tools for trips: which trips there are and which one is "the trip", a
 * trip's transactions with their business / personal split, the charges
 * around a trip that are on no trip yet, and the two writes (put transactions
 * on a trip, set the business part of trip expenses). The figures and the
 * writes are the app's own (`databaseServiceTripExpenses.ts`); the tools only
 * choose the trip, check the call and shape what the model reads. Both writes
 * ask the user first, with a preview of the transactions they touch.
 */
import {
  loadTransactionRows,
  type AiDatabaseToolContext,
  type AiToolExecutor,
  type AiToolPreviewer,
  type AiTransactionRow,
} from '@/lib/aiDatabaseTools';
import { addDaysISO, isDateOnly, todayLocalISO } from '@/lib/dateOnly';
import type { AiPreviewTransaction, AiToolDefinition } from '@/types/aiTools';
import type { Trip } from '@/types/database';
import type { TripCandidateTransaction, TripExpenseSummary, TripInsightRow } from '@/types/tripExpenses';
import { validateToolArguments } from './toolSchema';

/** Rows of a trip one read returns; `omitted` counts the rest. */
export const MAX_TRIP_TRANSACTIONS = 500;
/** Charges near a trip one read returns; `omitted` counts the rest. */
export const MAX_UNMATCHED_TRIP_TRANSACTIONS = 200;
/** Transactions one write (link, split) may touch. */
export const MAX_TRIP_WRITE_TRANSACTIONS = 200;
/** How far before the start and after the end of a trip the search for unlinked charges may reach. */
export const MAX_TRIP_SEARCH_DAYS = 14;
export const DEFAULT_TRIP_DAYS_BEFORE = 1;
export const DEFAULT_TRIP_DAYS_AFTER = 3;

const TRIP_STATUSES: ReadonlyArray<Trip['status']> = ['planning', 'in_progress', 'completed', 'cancelled'];

const listTripsTool: AiToolDefinition = {
  name: 'list_trips',
  description:
    'List the user\'s trips, newest first: tripId, name, destination, category, status, dates, expenseMode (how a newly linked expense counts: "business" = fully business, "mixed" or "personal" = personal until it is split) and each trip\'s figures in the default currency: transactionCount, grossSpend (expenses less refunds), businessShare, personalShare, received (reimbursements) and outstanding (business share not received yet). currentTripId is the trip the user means by "my trip" or "the trip" when they name none: the trip in progress, else the one whose dates include today, else the one that ended last; null when there is none. Call it to find a tripId and for a trip\'s totals instead of adding them up with query_transactions: the figures follow the app\'s rules (refunds netted, a denied business part counted as personal).',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      status: {
        type: ['string', 'null'],
        enum: [...TRIP_STATUSES, null] as unknown as Array<string | number>,
        description: 'Only trips with this status. Leave out for all trips.',
      },
    },
    required: [],
  },
  crud: 'read',
  group: 'Trips',
  consentDefault: 'always',
  source: 'builtin',
  enabled: true,
};

const getTripTransactionsTool: AiToolDefinition = {
  name: 'get_trip_transactions',
  description:
    `Read the transactions linked to one trip with their business / personal split. Without tripId it reads the current trip (currentTripId of list_trips). Each expense has businessAmount and personalAmount in the account's currency (they add up to the charge) and share: "business" (the whole charge), "personal" (none of it) or "split". reimbursementStatus is the state of the business part: pending, submitted, reimbursed or denied. A denied business part counts as personal, as in the trip's figures: share is "personal", businessAmount 0, personalAmount the whole charge, and deniedBusinessAmount what was claimed. A row that is not an expense, such as a refund, has share, businessAmount and personalAmount null. Returns the trip, its summary in the default currency (transactionCount, grossSpend, businessShare, personalShare, received, outstanding) and the transactions oldest first, at most ${MAX_TRIP_TRANSACTIONS}; omitted counts the ones left out. Prefer it over query_transactions for anything about a trip's expenses: the split is not on the transaction row, and this tool applies the app's rules.`,
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      tripId: { type: ['integer', 'null'], description: 'Trip id from list_trips. Leave out for the current trip.' },
      share: {
        type: ['string', 'null'],
        enum: ['all', 'business', 'personal', null] as unknown as Array<string | number>,
        description: '"business": only expenses with a business part. "personal": only expenses with a personal part. A split expense is in both. "all" (default) also has the rows that are not expenses.',
      },
    },
    required: [],
  },
  crud: 'read',
  group: 'Trips',
  consentDefault: 'always',
  source: 'builtin',
  enabled: true,
};

const getUnmatchedTripTransactionsTool: AiToolDefinition = {
  name: 'get_unmatched_trip_transactions',
  description:
    `Find charges that may belong to a trip and are on no trip yet: the expenses and refunds dated from daysBefore days before the trip's start to daysAfter days after its end that are linked to no trip. Without tripId it looks around the current trip (currentTripId of list_trips). Use it when the user asks what is missing from a trip, and before linking, instead of a date query with query_transactions: everything that is already on a trip is left out. withinTripDates is true for a charge dated inside the trip; one dated after it is often a tip or a hotel bill that posted late, one before it a booking. Returns the trip, the range searched and the transactions oldest first, at most ${MAX_UNMATCHED_TRIP_TRANSACTIONS}; omitted counts the ones left out. It changes nothing: link the charges that belong with assign_transactions_to_trip.`,
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      tripId: { type: ['integer', 'null'], description: 'Trip id from list_trips. Leave out for the current trip.' },
      daysBefore: {
        type: ['integer', 'null'],
        description: `Days before the trip's start to include, 0 to ${MAX_TRIP_SEARCH_DAYS} (default ${DEFAULT_TRIP_DAYS_BEFORE}).`,
      },
      daysAfter: {
        type: ['integer', 'null'],
        description: `Days after the trip's end to include, 0 to ${MAX_TRIP_SEARCH_DAYS} (default ${DEFAULT_TRIP_DAYS_AFTER}).`,
      },
    },
    required: [],
  },
  crud: 'read',
  group: 'Trips',
  consentDefault: 'always',
  source: 'builtin',
  enabled: true,
};

const assignTransactionsToTripTool: AiToolDefinition = {
  name: 'assign_transactions_to_trip',
  description:
    'Put transactions on a trip, or take them off the trip they are on with tripId null. Use transaction ids that a tool returned (get_unmatched_trip_transactions, match_document_lines, query_transactions); never guess an id. A transaction is on one trip at a time and not on a project as well: linking one that is on another trip moves it and starts its split again, and linking clears its project. On a business trip a newly linked expense counts fully as business; on a mixed or personal trip it starts as personal (change it with set_trip_expense_split). All of the transactions are linked, or none: an unknown id or trip fails the call. The user sees the list and has to allow it. Returns assigned (how many), tripId, tripName, transactionIds and a note on how the linked expenses count.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      transactionIds: {
        type: 'array',
        description: `Ids of the transactions, 1 to ${MAX_TRIP_WRITE_TRANSACTIONS}.`,
        items: { type: 'integer' },
      },
      tripId: { type: ['integer', 'null'], description: 'Trip id from list_trips, or null to take the transactions off their trip.' },
    },
    required: ['transactionIds', 'tripId'],
  },
  crud: 'update',
  group: 'Trips',
  consentDefault: 'ask',
  source: 'builtin',
  enabled: true,
};

const setTripExpenseSplitTool: AiToolDefinition = {
  name: 'set_trip_expense_split',
  description:
    'Set how much of trip expenses is business; the rest of each charge is personal. Each item is one expense that is on a trip (ids from get_trip_transactions), with either share ("business" = the whole charge, "personal" = none of it) or businessAmount for a split: a positive amount in the account\'s currency, capped at the charge. Give one of the two, not both. It replaces the business part the expense had and keeps its reimbursement status; an expense whose business part was denied keeps counting as personal (the result says so) until its status is changed on the Trips page. A transaction that is not on a trip has to be linked first with assign_transactions_to_trip; refunds and income have no split. All items are set, or none. The user sees each expense with its new split and has to allow it. Returns updated (how many) and per item businessAmount, personalAmount and share ("business", "personal" or "split") as the app counts them, with deniedBusinessAmount for a denied one.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      items: {
        type: 'array',
        description: `The expenses to set, 1 to ${MAX_TRIP_WRITE_TRANSACTIONS}, each transaction once.`,
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            transactionId: { type: 'integer', description: 'An expense that is on a trip.' },
            share: {
              type: ['string', 'null'],
              enum: ['business', 'personal', null] as unknown as Array<string | number>,
              description: '"business": the whole charge is business. "personal": none of it. Leave out when you give businessAmount.',
            },
            businessAmount: {
              type: ['number', 'null'],
              description: 'The business part as a plain number in the account\'s currency, 0 or more. Leave out when you give share.',
            },
          },
          required: ['transactionId'],
        },
      },
    },
    required: ['items'],
  },
  crud: 'update',
  group: 'Trips',
  consentDefault: 'ask',
  source: 'builtin',
  enabled: true,
};

function requireArgs(tool: AiToolDefinition, args: Record<string, unknown>): void {
  const errors = validateToolArguments(tool.inputSchema, args);
  if (errors.length > 0) {
    throw new Error(`Invalid arguments for ${tool.name}: ${errors.join('; ')}`);
  }
}

function requireCapability<T>(capability: T | undefined, toolName: string): T {
  if (!capability) {
    throw new Error(`${toolName} is not available in this context`);
  }
  return capability;
}

// --- money -------------------------------------------------------------------

function toCents(value: number): number {
  const cents = Math.round(value * 100);
  // Never -0: it would not equal 0 in a comparison of results.
  return cents === 0 ? 0 : cents;
}

function fromCents(cents: number): number {
  return cents === 0 ? 0 : cents / 100;
}

function roundMoney(value: number | null | undefined): number {
  const amount = Number(value ?? 0);
  return Number.isFinite(amount) ? fromCents(toCents(amount)) : 0;
}

// --- which trip ----------------------------------------------------------------

/** The calendar day of a trip date, or null when the trip has none. */
function tripDay(value: string | null | undefined): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const day = value.slice(0, 10);
  return isDateOnly(day) ? day : null;
}

/**
 * The trip a question means when it names none: the trip in progress, else
 * the trip whose dates include today, else the trip that ended last. Cancelled
 * trips never count, a trip without dates only while it is in progress, and
 * of two equal candidates the one with the higher id wins.
 */
export function resolveCurrentTrip(trips: Trip[], today: string): Trip | null {
  const higherId = (best: Trip | null, trip: Trip): Trip => (best === null || trip.id > best.id ? trip : best);

  const inProgress = trips.filter((trip) => trip.status === 'in_progress').reduce<Trip | null>(higherId, null);
  if (inProgress) {
    return inProgress;
  }

  const open = trips.filter((trip) => trip.status !== 'cancelled');
  const underway = open
    .filter((trip) => {
      const start = tripDay(trip.start_date);
      const end = tripDay(trip.end_date);
      return start !== null && end !== null && start <= today && today <= end;
    })
    .reduce<Trip | null>(higherId, null);
  if (underway) {
    return underway;
  }

  let lastEnded: Trip | null = null;
  let lastEnd = '';
  for (const trip of open) {
    const end = tripDay(trip.end_date);
    if (end === null || end > today) {
      continue;
    }
    if (lastEnded === null || end > lastEnd || (end === lastEnd && trip.id > lastEnded.id)) {
      lastEnded = trip;
      lastEnd = end;
    }
  }
  return lastEnded;
}

function findTrip(tripId: number, context: AiDatabaseToolContext): Trip {
  const trip = context.trips.find((candidate) => candidate.id === tripId);
  if (!trip) {
    throw new Error(`Unknown tripId ${tripId}. Call list_trips for the trips.`);
  }
  return trip;
}

/** The trip a read is about: the one named, else the current one. */
function resolveTrip(args: Record<string, unknown>, context: AiDatabaseToolContext): Trip {
  if (typeof args.tripId === 'number') {
    return findTrip(args.tripId, context);
  }
  const current = resolveCurrentTrip(context.trips, todayLocalISO());
  if (!current) {
    throw new Error('There is no current trip. Call list_trips and pass a tripId.');
  }
  return current;
}

const expenseModeOf = (trip: Trip) => trip.expense_mode ?? 'personal';

function describeTripHeader(trip: Trip) {
  return {
    tripId: trip.id,
    name: trip.name,
    startDate: tripDay(trip.start_date),
    endDate: tripDay(trip.end_date),
    expenseMode: expenseModeOf(trip),
    status: trip.status,
  };
}

/** A trip's figures, in the default currency. A trip the app has no figures for has none linked: zeros. */
function describeFigures(summary: TripExpenseSummary | undefined) {
  return {
    transactionCount: summary?.transaction_count ?? 0,
    grossSpend: roundMoney(summary?.gross_spend),
    businessShare: roundMoney(summary?.business_share),
    personalShare: roundMoney(summary?.personal_share),
    received: roundMoney(summary?.received),
    outstanding: roundMoney(summary?.outstanding),
  };
}

/** Newest first by start date, trips without one last; the higher id first among equals. */
function compareNewestFirst(a: Trip, b: Trip): number {
  const startA = tripDay(a.start_date);
  const startB = tripDay(b.start_date);
  if (startA !== startB) {
    if (startA === null) {
      return 1;
    }
    if (startB === null) {
      return -1;
    }
    return startA < startB ? 1 : -1;
  }
  return b.id - a.id;
}

// --- the business / personal split -------------------------------------------

type TripShare = 'business' | 'personal' | 'split';

interface TripSplit {
  businessAmount: number;
  personalAmount: number;
  share: TripShare;
  /** Only for a denied business part: what was claimed. It counts as personal, so businessAmount is 0. */
  deniedBusinessAmount?: number;
}

/** A split exists for money that left an account as an expense; a refund or a deposit has none. */
function isExpenseCharge(type: unknown, amount: number): boolean {
  return type === 'expense' && amount < 0;
}

/** The business part as stored: in cents, at least 0 and at most the charge. */
function capBusiness(chargeCents: number, businessCents: number): number {
  return Math.min(Math.max(businessCents, 0), chargeCents);
}

/**
 * The business and the personal part of a charge as the app counts them, in
 * cents so that 0.1 + 0.2 is the whole of 0.30. A denied business part counts
 * as personal, as in the trip's figures: the whole charge is personal, and
 * what was claimed is kept as deniedBusinessAmount.
 */
function splitCharge(chargeCents: number, businessCents: number, denied = false): TripSplit {
  const business = capBusiness(chargeCents, businessCents);
  if (denied && business > 0) {
    return { businessAmount: 0, personalAmount: fromCents(chargeCents), share: 'personal', deniedBusinessAmount: fromCents(business) };
  }
  const share: TripShare = business === 0 ? 'personal' : business === chargeCents ? 'business' : 'split';
  return { businessAmount: fromCents(business), personalAmount: fromCents(chargeCents - business), share };
}

function describeTripRow(row: TripInsightRow) {
  const amount = Number(row.amount);
  const split = isExpenseCharge(row.type, amount)
    ? splitCharge(toCents(-amount), toCents(Number(row.business_amount ?? 0)), row.status === 'denied')
    : null;
  return {
    transactionId: row.transaction_id,
    date: row.date,
    description: row.description,
    amount: roundMoney(amount),
    currency: row.account_currency,
    category: row.category_name ?? null,
    company: row.company_name ?? null,
    person: row.user_name ?? null,
    comment: row.comment ?? null,
    type: row.type,
    share: split ? split.share : null,
    businessAmount: split ? split.businessAmount : null,
    personalAmount: split ? split.personalAmount : null,
    ...(split?.deniedBusinessAmount !== undefined ? { deniedBusinessAmount: split.deniedBusinessAmount } : {}),
    reimbursementStatus: row.status ?? null,
  };
}

type ShareFilter = 'all' | 'business' | 'personal';

/** A split expense has a business and a personal part, so both filters keep it; rows without a split only "all". */
function matchesShareFilter(share: TripShare | null, filter: ShareFilter): boolean {
  if (filter === 'all') {
    return true;
  }
  return share === filter || share === 'split';
}

function describeCandidate(row: TripCandidateTransaction, start: string, end: string) {
  const day = String(row.date).slice(0, 10);
  return {
    transactionId: row.transaction_id,
    date: row.date,
    description: row.description,
    amount: roundMoney(row.amount),
    currency: row.account_currency,
    category: row.category_name ?? null,
    company: row.company_name ?? null,
    person: row.user_name ?? null,
    withinTripDates: day >= start && day <= end,
  };
}

function compareOldestFirst(a: { date: string; transaction_id: number }, b: { date: string; transaction_id: number }): number {
  if (a.date !== b.date) {
    return a.date < b.date ? -1 : 1;
  }
  return a.transaction_id - b.transaction_id;
}

function requireSearchDays(value: unknown, field: string, fallback: number): number {
  if (value === undefined || value === null) {
    return fallback;
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > MAX_TRIP_SEARCH_DAYS) {
    throw new Error(`${field} must be a whole number from 0 to ${MAX_TRIP_SEARCH_DAYS}`);
  }
  return value;
}

// --- the writes: one check for the preview and the write -----------------------

/** The rows of the ids a write names. An id without a row fails the call: nothing is written for the others either. */
async function loadKnownRows(ids: number[], context: AiDatabaseToolContext): Promise<Map<number, AiTransactionRow>> {
  const rows = await loadTransactionRows(ids, context);
  const unknown = ids.filter((id) => !rows.has(id));
  if (unknown.length > 0) {
    throw new Error(`No transaction with id ${unknown.join(', ')}. Use ids that a tool returned.`);
  }
  return rows;
}

function previewTransaction(row: AiTransactionRow): AiPreviewTransaction {
  return {
    transactionId: row.id,
    date: row.date || null,
    description: row.description || null,
    amount: row.amount,
    currency: row.accountCurrency ?? null,
    currentTripId: row.tripId,
    currentTripName: row.tripName ?? null,
    currentProjectName: row.projectName ?? null,
  };
}

interface TripAssignmentPlan {
  /** Null takes the transactions off their trip. */
  trip: Trip | null;
  /** Each id once, in the order given. */
  transactionIds: number[];
  rows: AiTransactionRow[];
}

/** What assign_transactions_to_trip would do; throws what the write would throw. */
async function planTripAssignment(args: Record<string, unknown>, context: AiDatabaseToolContext): Promise<TripAssignmentPlan> {
  requireArgs(assignTransactionsToTripTool, args);
  const given = args.transactionIds as number[];
  const notPositive = given.filter((id) => id <= 0);
  if (notPositive.length > 0) {
    throw new Error(`transactionIds must be positive transaction ids; got ${notPositive.join(', ')}`);
  }
  const transactionIds = [...new Set(given)];
  if (transactionIds.length === 0) {
    throw new Error('transactionIds must list at least one transaction id');
  }
  if (transactionIds.length > MAX_TRIP_WRITE_TRANSACTIONS) {
    throw new Error(`transactionIds lists ${transactionIds.length} transactions; send at most ${MAX_TRIP_WRITE_TRANSACTIONS} per call`);
  }
  const trip = typeof args.tripId === 'number' ? findTrip(args.tripId, context) : null;
  const rows = await loadKnownRows(transactionIds, context);
  return { trip, transactionIds, rows: transactionIds.map((id) => rows.get(id) as AiTransactionRow) };
}

function describeAssignmentDefault(trip: Trip): string {
  return expenseModeOf(trip) === 'business'
    ? `${trip.name} is a business trip: each linked expense now counts fully as business. Use set_trip_expense_split for one that is personal or only partly business.`
    : 'Each linked expense starts as personal. Use set_trip_expense_split to set the business part of the ones that are business.';
}

interface TripSplitInput {
  transactionId: number;
  share?: 'business' | 'personal' | null;
  businessAmount?: number | null;
}

interface TripSplitPlanItem extends TripSplit {
  transactionId: number;
  row: AiTransactionRow;
  /** What is stored as the business part (capped at the charge); for a denied part it differs from businessAmount. */
  storedBusinessAmount: number;
  denied: boolean;
}

/** What set_trip_expense_split would store, per item in the order given; throws what the write would throw. */
async function planTripSplit(args: Record<string, unknown>, context: AiDatabaseToolContext): Promise<TripSplitPlanItem[]> {
  requireArgs(setTripExpenseSplitTool, args);
  const items = args.items as TripSplitInput[];
  if (items.length === 0) {
    throw new Error('items must list at least one expense');
  }
  if (items.length > MAX_TRIP_WRITE_TRANSACTIONS) {
    throw new Error(`items lists ${items.length} expenses; send at most ${MAX_TRIP_WRITE_TRANSACTIONS} per call`);
  }

  const seen = new Set<number>();
  items.forEach((item, index) => {
    const hasShare = item.share !== undefined && item.share !== null;
    const hasAmount = item.businessAmount !== undefined && item.businessAmount !== null;
    if (hasShare && hasAmount) {
      throw new Error(`items[${index}]: give share ("business" or "personal") or businessAmount, not both`);
    }
    if (!hasShare && !hasAmount) {
      throw new Error(`items[${index}]: give share or businessAmount`);
    }
    if (hasAmount && !(Number.isFinite(item.businessAmount) && Number(item.businessAmount) >= 0)) {
      throw new Error(`items[${index}]: businessAmount must be 0 or more`);
    }
    if (item.transactionId <= 0) {
      throw new Error(`items[${index}]: transactionId must be a positive transaction id`);
    }
    if (seen.has(item.transactionId)) {
      throw new Error(`items[${index}]: transaction ${item.transactionId} is listed twice. Give each transaction once.`);
    }
    seen.add(item.transactionId);
  });

  const rows = await loadKnownRows(items.map((item) => item.transactionId), context);
  return items.map((item) => {
    const row = rows.get(item.transactionId) as AiTransactionRow;
    if (row.tripId === null || !isExpenseCharge(row.type, row.amount)) {
      throw new Error(`Transaction ${item.transactionId} is not an expense on a trip. Link it first with assign_transactions_to_trip.`);
    }
    const chargeCents = toCents(-row.amount);
    const businessCents = item.share === 'business'
      ? chargeCents
      : item.share === 'personal'
        ? 0
        : toCents(Number(item.businessAmount));
    const denied = row.allocationStatus === 'denied';
    return {
      transactionId: item.transactionId,
      row,
      storedBusinessAmount: fromCents(capBusiness(chargeCents, businessCents)),
      denied,
      ...splitCharge(chargeCents, businessCents, denied),
    };
  });
}

export const TRIP_TOOL_DEFINITIONS: AiToolDefinition[] = [
  listTripsTool,
  getTripTransactionsTool,
  getUnmatchedTripTransactionsTool,
  assignTransactionsToTripTool,
  setTripExpenseSplitTool,
];

export const TRIP_TOOL_EXECUTORS: Record<string, AiToolExecutor> = {
  list_trips: async (args, context) => {
    requireArgs(listTripsTool, args);
    const status = typeof args.status === 'string' ? args.status : null;
    const current = resolveCurrentTrip(context.trips, todayLocalISO());
    // Without the figures the list is still what a tripId is picked from.
    const summaries = context.getTripExpenseSummaries ? await context.getTripExpenseSummaries() : null;
    const trips = context.trips
      .filter((trip) => status === null || trip.status === status)
      .sort(compareNewestFirst)
      .map((trip) => ({
        tripId: trip.id,
        name: trip.name,
        destination: trip.destination ?? null,
        category: trip.trip_category,
        status: trip.status,
        startDate: tripDay(trip.start_date),
        endDate: tripDay(trip.end_date),
        expenseMode: expenseModeOf(trip),
        isCurrent: current !== null && trip.id === current.id,
        ...(summaries ? describeFigures(summaries[trip.id]) : {}),
      }));
    return { result: { currentTripId: current ? current.id : null, trips } };
  },

  get_trip_transactions: async (args, context) => {
    requireArgs(getTripTransactionsTool, args);
    const read = requireCapability(context.getTripExpenseDetail, 'get_trip_transactions');
    const filter: ShareFilter = args.share === 'business' || args.share === 'personal' ? args.share : 'all';
    const trip = resolveTrip(args, context);
    const { rows, summary } = await read(trip.id);
    const matching = [...rows]
      .sort(compareOldestFirst)
      .map(describeTripRow)
      .filter((transaction) => matchesShareFilter(transaction.share, filter));
    const transactions = matching.slice(0, MAX_TRIP_TRANSACTIONS);
    return {
      result: {
        trip: describeTripHeader(trip),
        summary: describeFigures(summary),
        transactions,
        returned: transactions.length,
        omitted: matching.length - transactions.length,
      },
    };
  },

  get_unmatched_trip_transactions: async (args, context) => {
    requireArgs(getUnmatchedTripTransactionsTool, args);
    const find = requireCapability(context.findTripCandidates, 'get_unmatched_trip_transactions');
    const daysBefore = requireSearchDays(args.daysBefore, 'daysBefore', DEFAULT_TRIP_DAYS_BEFORE);
    const daysAfter = requireSearchDays(args.daysAfter, 'daysAfter', DEFAULT_TRIP_DAYS_AFTER);
    const trip = resolveTrip(args, context);
    const start = tripDay(trip.start_date);
    const end = tripDay(trip.end_date);
    if (start === null || end === null) {
      throw new Error(`Trip ${trip.id} has no dates; set them, or use query_transactions with a date range.`);
    }
    const from = addDaysISO(start, -daysBefore);
    const to = addDaysISO(end, daysAfter);
    const candidates = [...(await find(from, to))].sort(compareOldestFirst);
    const transactions = candidates
      .slice(0, MAX_UNMATCHED_TRIP_TRANSACTIONS)
      .map((candidate) => describeCandidate(candidate, start, end));
    return {
      result: {
        trip: describeTripHeader(trip),
        range: { from, to },
        transactions,
        returned: transactions.length,
        omitted: candidates.length - transactions.length,
      },
    };
  },

  assign_transactions_to_trip: async (args, context) => {
    const assign = requireCapability(context.assignTransactionsToTrip, 'assign_transactions_to_trip');
    const { trip, transactionIds } = await planTripAssignment(args, context);
    await assign(transactionIds, trip ? trip.id : null);
    return {
      result: {
        assigned: transactionIds.length,
        tripId: trip ? trip.id : null,
        tripName: trip ? trip.name : null,
        transactionIds,
        ...(trip ? { note: describeAssignmentDefault(trip) } : {}),
      },
    };
  },

  set_trip_expense_split: async (args, context) => {
    const setAllocations = requireCapability(context.setTripAllocations, 'set_trip_expense_split');
    const plan = await planTripSplit(args, context);
    await setAllocations(plan.map(({ transactionId, storedBusinessAmount }) => ({ transactionId, businessAmount: storedBusinessAmount })));
    const deniedIds = plan.filter((item) => item.denied && item.deniedBusinessAmount !== undefined).map((item) => item.transactionId);
    return {
      result: {
        updated: plan.length,
        items: plan.map(({ transactionId, businessAmount, personalAmount, share, deniedBusinessAmount }) => ({
          transactionId,
          businessAmount,
          personalAmount,
          share,
          ...(deniedBusinessAmount !== undefined ? { deniedBusinessAmount } : {}),
        })),
        ...(deniedIds.length > 0
          ? {
              note: `The business part of ${deniedIds.join(', ')} was denied: it is saved, but counts as personal until the user changes its reimbursement status on the Trips page.`,
            }
          : {}),
      },
    };
  },
};

/** What the two writes would do, for the consent card. A call the write would refuse is refused here already. */
export const TRIP_TOOL_PREVIEWERS: Record<string, AiToolPreviewer> = {
  assign_transactions_to_trip: async (args, context) => {
    if (!context.assignTransactionsToTrip) {
      return null;
    }
    const { trip, rows } = await planTripAssignment(args, context);
    return {
      type: 'tripAssignment',
      trip: trip ? { id: trip.id, name: trip.name } : null,
      transactions: rows.map(previewTransaction),
    };
  },

  set_trip_expense_split: async (args, context) => {
    if (!context.setTripAllocations) {
      return null;
    }
    const plan = await planTripSplit(args, context);
    return {
      type: 'tripSplit',
      items: plan.map(({ row, storedBusinessAmount, denied }) => ({
        ...previewTransaction(row),
        businessAmount: storedBusinessAmount,
        previousBusinessAmount: row.businessAmount === null ? null : roundMoney(row.businessAmount),
        ...(denied ? { denied: true } : {}),
      })),
    };
  },
};
