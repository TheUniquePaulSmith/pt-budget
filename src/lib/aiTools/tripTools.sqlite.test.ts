/**
 * The trip tools against a real SQLite database (Node's built-in
 * node:sqlite) and the real services: the row lookup behind the previews and
 * the checks, linking, the business / personal split as the trip figures then
 * read it, the search for charges that are on no trip, and undoing a write
 * through the AI change log. Skips when node:sqlite is unavailable.
 */
import { describe, expect, it } from 'vitest';

import { CREATE_INDEXES, CREATE_TABLES } from '../../../public/database-schema.js';
import { createTransport, dump, installJournal, sqlite, type SqliteDatabase } from '../../test/nodeSqlite';
import { loadTransactionRows, type AiDatabaseToolContext } from '../aiDatabaseTools';
import { DatabaseService } from '../databaseService';
import { TRIP_TOOL_EXECUTORS, TRIP_TOOL_PREVIEWERS } from './tripTools';

async function setup() {
  const db = new sqlite!.DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = OFF');
  for (const sql of Object.values(CREATE_TABLES)) db.exec(sql);
  for (const sql of CREATE_INDEXES) db.exec(sql);
  db.exec(`
    INSERT INTO users (id, display_name) VALUES (1, 'Avery');
    INSERT INTO accounts (id, name, type, owner_user_id, currency) VALUES (1, 'Rewards Visa', 'credit', 1, 'USD');
    INSERT INTO categories (id, name, type) VALUES (5, 'Transport', 'expense');
    INSERT INTO projects (id, name) VALUES (8, 'Kitchen');
    INSERT INTO trips (id, name, trip_category, status, start_date, end_date, expense_mode) VALUES
      (3, 'Client Summit', 'business', 'completed', '2026-03-09', '2026-03-12', 'mixed'),
      (4, 'Sales Conference', 'business', 'completed', '2026-01-12', '2026-01-14', 'business');
    INSERT INTO transactions (id, date, amount, description, account_id, type, transaction_hash, category_id, project_id, trip_id) VALUES
      (1, '2026-03-09', -28.12, 'CITYRIDE TRIP', 1, 'expense', 'h1', 5, NULL, NULL),
      (2, '2026-03-14', -6, 'CITYRIDE TIP', 1, 'expense', 'h2', 5, NULL, NULL),
      (3, '2026-03-10', -300, 'LAKESHORE HOTEL', 1, 'expense', 'h3', NULL, 8, NULL),
      (4, '2026-03-11', 20, 'LAKESHORE HOTEL REFUND', 1, 'refund', 'h4', NULL, NULL, NULL),
      (5, '2026-02-01', -50, 'GROCERY', 1, 'expense', 'h5', NULL, NULL, NULL),
      (6, '2026-01-13', -90, 'CONFERENCE DINNER', 1, 'expense', 'h6', NULL, NULL, NULL);
  `);
  installJournal(db);
  const service = new DatabaseService(createTransport(db));
  const context = {
    trips: await service.getTrips(),
    categories: [],
    companies: [],
    projects: [],
    writeMode: 'autoApply',
    executeCustomQuery: (sql: string) => service.executeCustomQuery(sql),
    applyTransactionClassifications: async () => ({ appliedCount: 0, transactionIds: [] }),
    getTripExpenseDetail: (tripId: number) => service.tripExpenses.getDetail(tripId),
    getTripExpenseSummaries: () => service.tripExpenses.getAllSummaries(),
    findTripCandidates: (start: string, end: string) => service.tripExpenses.findCandidates(start, end),
    assignTransactionsToTrip: (ids: number[], tripId: number | null) => service.tripExpenses.assignTransactions(ids, tripId),
    setTripAllocations: (items: Parameters<typeof service.tripExpenses.setAllocations>[0]) => service.tripExpenses.setAllocations(items),
  } as unknown as AiDatabaseToolContext;
  return { db, service, context };
}

const run = async (name: string, args: Record<string, unknown>, context: AiDatabaseToolContext) =>
  (await TRIP_TOOL_EXECUTORS[name](args, context)).result as Record<string, any>;

const tripOf = (db: SqliteDatabase, id: number) =>
  (db.prepare('SELECT trip_id FROM transactions WHERE id = ?').get(id) as { trip_id: number | null }).trip_id;

describe.skipIf(!sqlite)('trip tools on SQLite', () => {
  it('reads the rows a write names with their trip and business part, and nothing for an id that does not exist', async () => {
    const { db, context } = await setup();
    db.exec(`
      UPDATE transactions SET trip_id = 3 WHERE id = 3;
      INSERT INTO trip_expense_allocations (transaction_id, trip_id, business_amount) VALUES (3, 3, 120);
    `);

    const rows = await loadTransactionRows([3, 1, 999, 3], context);

    expect([...rows.keys()].sort()).toEqual([1, 3]);
    expect(rows.get(3)).toMatchObject({
      id: 3,
      date: '2026-03-10',
      amount: -300,
      description: 'LAKESHORE HOTEL',
      type: 'expense',
      accountCurrency: 'USD',
      projectName: 'Kitchen',
      tripId: 3,
      tripName: 'Client Summit',
      businessAmount: 120,
    });
    expect(rows.get(1)).toMatchObject({ categoryName: 'Transport', tripId: null, businessAmount: null });
    expect(rows.get(1)?.tripName).toBeUndefined();
  });

  it('finds the charges around a trip that are on no trip, the late tip included', async () => {
    const { context } = await setup();

    const result = await run('get_unmatched_trip_transactions', { tripId: 3 }, context);

    expect(result.range).toEqual({ from: '2026-03-08', to: '2026-03-15' });
    expect(result.transactions.map((row: any) => [row.transactionId, row.withinTripDates])).toEqual([
      [1, true],
      [3, true],
      [4, true],
      [2, false],
    ]);

    // A tighter window leaves the tip out, and a linked charge is no candidate any more.
    await run('assign_transactions_to_trip', { tripId: 3, transactionIds: [1] }, context);
    const tight = await run('get_unmatched_trip_transactions', { tripId: 3, daysBefore: 0, daysAfter: 0 }, context);
    expect(tight.transactions.map((row: any) => row.transactionId)).toEqual([3, 4]);
  });

  it('links charges to a mixed trip as personal, then splits them, and the trip figures follow', async () => {
    const { db, context } = await setup();

    const preview = await TRIP_TOOL_PREVIEWERS.assign_transactions_to_trip({ tripId: 3, transactionIds: [1, 2, 3] }, context);
    expect(preview).toMatchObject({
      type: 'tripAssignment',
      trip: { id: 3, name: 'Client Summit' },
      transactions: [
        { transactionId: 1, description: 'CITYRIDE TRIP', amount: -28.12, currency: 'USD', currentTripName: null },
        { transactionId: 2 },
        { transactionId: 3, currentProjectName: 'Kitchen' },
      ],
    });
    // The preview writes nothing.
    expect(tripOf(db, 1)).toBeNull();

    const assigned = await run('assign_transactions_to_trip', { tripId: 3, transactionIds: [1, 2, 3] }, context);
    expect(assigned).toMatchObject({ assigned: 3, tripId: 3, tripName: 'Client Summit' });
    expect([1, 2, 3].map((id) => tripOf(db, id))).toEqual([3, 3, 3]);
    // A transaction is on a trip or on a project, not both.
    expect((db.prepare('SELECT project_id FROM transactions WHERE id = 3').get() as { project_id: number | null }).project_id).toBeNull();

    const before = await run('get_trip_transactions', { tripId: 3 }, context);
    expect(before.summary).toMatchObject({ transactionCount: 3, grossSpend: 334.12, businessShare: 0, personalShare: 334.12 });
    expect(before.transactions.map((row: any) => row.share)).toEqual(['personal', 'personal', 'personal']);

    const splitPreview = await TRIP_TOOL_PREVIEWERS.set_trip_expense_split(
      { items: [{ transactionId: 3, share: 'business' }, { transactionId: 1, businessAmount: 20 }] },
      context
    );
    expect(splitPreview).toMatchObject({
      type: 'tripSplit',
      items: [
        { transactionId: 3, businessAmount: 300, previousBusinessAmount: null },
        { transactionId: 1, businessAmount: 20, previousBusinessAmount: null },
      ],
    });

    const split = await run(
      'set_trip_expense_split',
      { items: [{ transactionId: 3, share: 'business' }, { transactionId: 1, businessAmount: 20 }] },
      context
    );
    expect(split.items).toEqual([
      { transactionId: 3, businessAmount: 300, personalAmount: 0, share: 'business' },
      { transactionId: 1, businessAmount: 20, personalAmount: 8.12, share: 'split' },
    ]);

    const after = await run('get_trip_transactions', { tripId: 3 }, context);
    expect(after.summary).toMatchObject({ grossSpend: 334.12, businessShare: 320, personalShare: 14.12, outstanding: 320 });
    expect(after.transactions.map((row: any) => [row.transactionId, row.share, row.businessAmount, row.personalAmount])).toEqual([
      [1, 'split', 20, 8.12],
      [3, 'business', 300, 0],
      [2, 'personal', 0, 6],
    ]);
    const business = await run('get_trip_transactions', { tripId: 3, share: 'business' }, context);
    expect(business.transactions.map((row: any) => row.transactionId)).toEqual([1, 3]);

    // The next preview shows what was set before.
    const again = await TRIP_TOOL_PREVIEWERS.set_trip_expense_split({ items: [{ transactionId: 1, share: 'personal' }] }, context);
    expect(again).toMatchObject({ items: [{ transactionId: 1, businessAmount: 0, previousBusinessAmount: 20 }] });

    const listed = await run('list_trips', {}, context);
    expect(listed.trips.find((trip: any) => trip.tripId === 3)).toMatchObject({ transactionCount: 3, businessShare: 320 });
  });

  it('counts a charge linked to a business trip fully as business', async () => {
    const { context } = await setup();

    const assigned = await run('assign_transactions_to_trip', { tripId: 4, transactionIds: [6] }, context);
    expect(assigned.note).toContain('business trip');

    const detail = await run('get_trip_transactions', { tripId: 4 }, context);
    expect(detail.transactions).toMatchObject([{ transactionId: 6, share: 'business', businessAmount: 90, personalAmount: 0 }]);
  });

  it('refuses a split for a transaction that is not an expense on a trip, and writes nothing', async () => {
    const { db, context } = await setup();
    await run('assign_transactions_to_trip', { tripId: 3, transactionIds: [3, 4] }, context);
    const before = dump(db);

    // 1 is on no trip; 4 is on the trip but is a refund.
    for (const transactionId of [1, 4]) {
      const args = { items: [{ transactionId: 3, share: 'business' }, { transactionId, share: 'business' }] };
      await expect(TRIP_TOOL_PREVIEWERS.set_trip_expense_split(args, context)).rejects.toThrow(`Transaction ${transactionId} is not an expense on a trip`);
      await expect(TRIP_TOOL_EXECUTORS.set_trip_expense_split(args, context)).rejects.toThrow(`Transaction ${transactionId} is not an expense on a trip`);
    }
    await expect(TRIP_TOOL_EXECUTORS.assign_transactions_to_trip({ tripId: 3, transactionIds: [1, 999] }, context)).rejects.toThrow(
      'No transaction with id 999'
    );
    expect(dump(db)).toEqual(before);
  });

  it('keeps a denied business part counted as personal when the split is set again', async () => {
    const { db, context } = await setup();
    await run('assign_transactions_to_trip', { tripId: 3, transactionIds: [3] }, context);
    db.exec("INSERT OR REPLACE INTO trip_expense_allocations (transaction_id, trip_id, business_amount, status) VALUES (3, 3, 300, 'denied')");

    const preview = await TRIP_TOOL_PREVIEWERS.set_trip_expense_split({ items: [{ transactionId: 3, businessAmount: 150 }] }, context);
    expect(preview).toMatchObject({ items: [{ transactionId: 3, businessAmount: 150, previousBusinessAmount: 300, denied: true }] });

    const split = await run('set_trip_expense_split', { items: [{ transactionId: 3, businessAmount: 150 }] }, context);
    expect(split.items).toEqual([{ transactionId: 3, businessAmount: 0, personalAmount: 300, share: 'personal', deniedBusinessAmount: 150 }]);
    expect(db.prepare('SELECT business_amount, status FROM trip_expense_allocations WHERE transaction_id = 3').get()).toEqual({ business_amount: 150, status: 'denied' });

    // The trip's figures and the rows agree.
    const detail = await run('get_trip_transactions', { tripId: 3 }, context);
    expect(detail.summary).toMatchObject({ businessShare: 0, personalShare: 300 });
    expect(detail.transactions).toMatchObject([{ transactionId: 3, share: 'personal', businessAmount: 0, personalAmount: 300, deniedBusinessAmount: 150 }]);
  });

  it('takes transactions off their trip, and their split goes with them', async () => {
    const { db, context } = await setup();
    await run('assign_transactions_to_trip', { tripId: 3, transactionIds: [1, 3] }, context);
    await run('set_trip_expense_split', { items: [{ transactionId: 3, share: 'business' }] }, context);

    const preview = await TRIP_TOOL_PREVIEWERS.assign_transactions_to_trip({ tripId: null, transactionIds: [3] }, context);
    expect(preview).toMatchObject({ type: 'tripAssignment', trip: null, transactions: [{ transactionId: 3, currentTripName: 'Client Summit' }] });

    const removed = await run('assign_transactions_to_trip', { tripId: null, transactionIds: [3] }, context);
    expect(removed).toMatchObject({ assigned: 1, tripId: null, tripName: null });
    expect(tripOf(db, 3)).toBeNull();
    expect(db.prepare('SELECT COUNT(*) AS n FROM trip_expense_allocations WHERE transaction_id = 3').get()).toEqual({ n: 0 });
  });

  it('undoes a link and a split through the AI change log, back to the row for row state before', async () => {
    const { db, service, context } = await setup();
    const start = dump(db);

    const linked = await service.aiChangeLog.run(
      { source: 'tool', toolName: 'assign_transactions_to_trip', toolCallId: 'call-1', messageId: 'message-1', argumentsJson: '{}' },
      () => TRIP_TOOL_EXECUTORS.assign_transactions_to_trip({ tripId: 3, transactionIds: [1, 3] }, context)
    );
    const afterLink = dump(db);
    const split = await service.aiChangeLog.run(
      { source: 'tool', toolName: 'set_trip_expense_split', toolCallId: 'call-2', messageId: 'message-1', argumentsJson: '{}' },
      () => TRIP_TOOL_EXECUTORS.set_trip_expense_split({ items: [{ transactionId: 3, share: 'business' }] }, context)
    );
    expect(split.changeSet?.summary).toEqual([{ table: 'trip_expense_allocations', inserted: 1, updated: 0, deleted: 0 }]);

    expect(await service.aiChangeLog.undo(split.changeSet!.id)).toMatchObject({ status: 'undone', skipped: [] });
    expect(dump(db)).toEqual(afterLink);
    expect(await service.aiChangeLog.undo(linked.changeSet!.id)).toMatchObject({ status: 'undone', skipped: [] });
    expect(dump(db)).toEqual(start);
  });
});
