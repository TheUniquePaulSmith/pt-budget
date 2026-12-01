import { describe, expect, it, vi } from 'vitest';

import type { AiDatabaseToolContext } from '@/lib/aiDatabaseTools';
import type { Trip } from '@/types/database';
import { BUILTIN_TOOL_DEFINITIONS, getBuiltinToolExecutor } from './builtinTools';
import { DOCUMENT_TOOL_DEFINITIONS, MAX_LEFTOVER_CHARGES, buildCandidateQuery } from './documentTools';

const TRIP = { id: 3, name: 'Client Summit', start_date: '2026-03-09', end_date: '2026-03-13' } as unknown as Trip;

/** A charge row as the candidate query returns it. */
function row(id: number, date: string, spend: number, description: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    date,
    amount: -spend,
    description,
    account_id: 2,
    company_id: null,
    trip_id: null,
    account_name: 'Rewards Visa',
    account_currency: 'USD',
    company_name: null,
    ...extra,
  };
}

const SUMMIT_ROWS = [
  row(101, '2026-03-09', 28.12, 'CITYRIDE TRIP', { trip_id: 3 }),
  row(102, '2026-03-10', 6, 'CITYRIDE TIP'),
  row(103, '2026-03-10', 96.4, 'HARBORLIGHT TRATTORIA', { trip_id: 3 }),
  row(104, '2026-03-12', 19.75, 'UNION SQUARE GIFTS'),
];

function createContext(rows: unknown[] = SUMMIT_ROWS) {
  const executeCustomQuery = vi.fn(async (_sql: string, _timeoutMs?: number) => rows);
  const context = { executeCustomQuery, trips: [TRIP] } as unknown as AiDatabaseToolContext;
  return { context, executeCustomQuery };
}

async function run(args: Record<string, unknown>, context: AiDatabaseToolContext) {
  const executor = getBuiltinToolExecutor('match_document_lines');
  if (!executor) {
    throw new Error('no executor');
  }
  return (await executor(args, context)).result as Record<string, any>;
}

const REPORT_LINES = [
  { ref: 'L1', date: '2026-03-09', amount: 34.12, label: 'CityRide: airport to hotel', parts: [{ label: 'Fare', amount: 28.12 }, { label: 'Tip', amount: 6 }] },
  { ref: 'L2', date: '2026-03-10', amount: 96.4, label: 'Client dinner, Harborlight' },
  { ref: 'L3', amount: 130.52, label: 'Report total', kind: 'total' },
];

describe('match_document_lines', () => {
  it('is a built-in read tool that runs without asking', () => {
    expect(DOCUMENT_TOOL_DEFINITIONS.map((tool) => tool.name)).toEqual(['match_document_lines']);
    expect(DOCUMENT_TOOL_DEFINITIONS[0]).toMatchObject({ crud: 'read', consentDefault: 'always', enabled: true });
    expect(BUILTIN_TOOL_DEFINITIONS).toContain(DOCUMENT_TOOL_DEFINITIONS[0]);
  });

  it('pairs a ride with its fare and tip charges, matches the dinner and keeps the total out of the charges', async () => {
    const { context, executeCustomQuery } = createContext();
    const result = await run({ lines: REPORT_LINES, tripId: 3, currency: 'usd' }, context);

    const [ride, dinner, total] = result.lines;
    expect(ride).toMatchObject({ ref: 'L1', status: 'matched_parts', chargesTotal: 34.12 });
    expect(ride.charges).toEqual([
      expect.objectContaining({ transactionId: 101, role: 'Fare', amount: 28.12, onTrip: true }),
      // The tip posted a day later and is not assigned to the trip yet: it is still found.
      expect.objectContaining({ transactionId: 102, role: 'Tip', amount: 6, onTrip: false }),
    ]);
    expect(dinner).toMatchObject({ ref: 'L2', status: 'matched' });
    expect(dinner.charges[0]).toMatchObject({ transactionId: 103 });
    expect(total).toMatchObject({ ref: 'L3', status: 'rollup', charges: [] });
    expect(total.rollup).toMatchObject({ of: ['L1', 'L2'], itemsSum: 130.52, matchesSum: true });

    expect(result.leftoverCharges).toEqual([expect.objectContaining({ transactionId: 104, onTrip: false })]);
    expect(result.summary).toMatchObject({ itemCount: 2, rollupCount: 1, matched: 2, unmatched: 0, leftoverCount: 1 });
    expect(result.scope).toMatchObject({ tripId: 3, dateFrom: '2026-03-05', dateTo: '2026-03-17', chargesSearched: 4 });

    // The trip's own charges, plus anything dated around the trip.
    const sql = executeCustomQuery.mock.calls[0][0];
    expect(sql).toContain("t.type IN ('expense', 'refund')");
    expect(sql).toContain("(t.trip_id = 3 OR t.date BETWEEN '2026-03-05' AND '2026-03-17')");
  });

  it('takes the date range from the lines when no scope is given', async () => {
    const { context, executeCustomQuery } = createContext();
    const result = await run({ lines: REPORT_LINES, dayWindow: 2 }, context);

    expect(result.scope).toMatchObject({ tripId: null, dateFrom: '2026-03-07', dateTo: '2026-03-12', dayWindow: 2 });
    expect(executeCustomQuery.mock.calls[0][0]).toContain("t.date BETWEEN '2026-03-07' AND '2026-03-12'");
    // Without a trip nothing says which charges belong to one.
    expect(result.lines[0].charges[0]).not.toHaveProperty('onTrip');
  });

  it('uses the given range and account', async () => {
    const { context, executeCustomQuery } = createContext([]);
    await run({ lines: [{ ref: 'A', amount: 5 }], dateFrom: '2026-01-01', dateTo: '2026-01-31', accountId: 2 }, context);
    const sql = executeCustomQuery.mock.calls[0][0];
    expect(sql).toContain("t.date BETWEEN '2026-01-01' AND '2026-01-31'");
    expect(sql).toContain('t.account_id = 2');
  });

  it('lists charges in another currency apart instead of matching them', async () => {
    const { context } = createContext([row(1, '2026-03-09', 34.12, 'CITYRIDE TRIP', { account_currency: 'EUR' })]);
    const result = await run({ lines: [{ ref: 'A', date: '2026-03-09', amount: 34.12 }], currency: 'USD' }, context);

    expect(result.lines[0].status).toBe('unmatched');
    expect(result.currencyMismatches).toEqual([expect.objectContaining({ transactionId: 1 })]);
  });

  it('lists at most fifty leftover charges and says how many were left out', async () => {
    const many = Array.from({ length: MAX_LEFTOVER_CHARGES + 7 }, (_, index) => row(index + 1, '2026-03-10', 1 + index, `SHOP ${index}`));
    const { context } = createContext(many);
    const result = await run({ lines: [{ ref: 'A', date: '2026-03-10', amount: 9999 }] }, context);

    expect(result.leftoverCharges).toHaveLength(MAX_LEFTOVER_CHARGES);
    expect(result.leftoverChargesOmitted).toBe(7);
    expect(result.summary.leftoverCount).toBe(MAX_LEFTOVER_CHARGES + 7);
  });

  it('refuses a scope it cannot search and input it cannot read', async () => {
    const { context, executeCustomQuery } = createContext();

    await expect(run({ lines: [{ ref: 'A', amount: 5 }] }, context)).rejects.toThrow(/Give tripId, or dateFrom and dateTo/);
    await expect(run({ lines: REPORT_LINES, tripId: 99 }, context)).rejects.toThrow('Unknown tripId 99');
    await expect(run({ lines: REPORT_LINES, dateFrom: '03/09/2026', dateTo: '2026-03-13' }, context)).rejects.toThrow(/dateFrom must be a date in YYYY-MM-DD format/);
    await expect(run({ lines: REPORT_LINES, dateFrom: '2026-03-13', dateTo: '2026-03-09' }, context)).rejects.toThrow(/must not be after/);
    await expect(run({ lines: [{ ref: 'A' }] }, context)).rejects.toThrow(/Invalid arguments for match_document_lines.*amount is required/);
    await expect(run({ lines: [{ ref: 'A', amount: 5, kind: 'fee' }], tripId: 3 }, context)).rejects.toThrow(/must be one of/);
    // Nothing above was allowed to reach the database.
    expect(executeCustomQuery).not.toHaveBeenCalled();

    // What the matcher itself rejects comes back as a plain error for the model.
    await expect(run({ lines: [{ ref: 'A', amount: 5 }, { ref: 'A', amount: 6 }], tripId: 3 }, context)).rejects.toThrow(/A/);
  });
});

describe('buildCandidateQuery', () => {
  it('searches expenses and refunds only, in date order', () => {
    const sql = buildCandidateQuery({ tripId: null, dateFrom: '2026-03-01', dateTo: '2026-03-31', accountId: null });
    expect(sql).toContain("WHERE t.type IN ('expense', 'refund') AND t.date BETWEEN '2026-03-01' AND '2026-03-31'");
    expect(sql).toContain('ORDER BY t.date, t.id');
    expect(sql).not.toContain('t.account_id =');
  });

  it('searches a trip without dates by its assigned charges alone', () => {
    const sql = buildCandidateQuery({ tripId: 7, dateFrom: null, dateTo: null, accountId: 4 });
    expect(sql).toContain("WHERE t.type IN ('expense', 'refund') AND t.trip_id = 7 AND t.account_id = 4");
  });
});
