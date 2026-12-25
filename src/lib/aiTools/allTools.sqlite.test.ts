/**
 * Every tool the model can call, built-in and shipped pack alike, run once
 * through the registry against a real SQLite database and the real services.
 * Stubbed tests compare SQL text; only a real database notices SQL that does
 * not parse, a result that says something was changed when nothing was, or a
 * total that differs from the app's own. A new tool without a case here fails
 * the first test. Skips when node:sqlite is unavailable.
 */
import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { CREATE_INDEXES, CREATE_TABLES } from '../../../public/database-schema.js';
import { createTransport, installJournal, sqlite } from '../../test/nodeSqlite';
import type { AiDatabaseToolContext } from '../aiDatabaseTools';
import { DatabaseService } from '../databaseService';
import { addDaysISO, addMonthsISO, todayLocalISO } from '../dateOnly';
import { assertReadOnlySql } from '../sqlText';
import { executeRegistryToolCall } from './executeTool';
import { composeToolRegistry } from './toolRegistry';

const packDir = path.resolve(__dirname, '..', '..', '..', 'public', 'ai-tool-packs');
const packFiles = (JSON.parse(fs.readFileSync(path.join(packDir, 'index.json'), 'utf8')) as { packs: string[] }).packs;

const registry = composeToolRegistry({
  packRows: packFiles.map((file, index) => ({
    id: index + 1,
    pack_key: `shipped:${file}`,
    name: file,
    version: '1',
    source: 'builtin' as const,
    enabled: 1,
    definition_json: fs.readFileSync(path.join(packDir, file), 'utf8'),
    created_at: '',
    updated_at: '',
  })),
});

const today = todayLocalISO();
const thisMonth = today.slice(0, 7);
const monthStart = `${thisMonth}-01`;
const previousMonthStart = addMonthsISO(monthStart, -1);

async function setup() {
  const db = new sqlite!.DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = OFF');
  for (const sql of Object.values(CREATE_TABLES)) db.exec(sql);
  for (const sql of CREATE_INDEXES) db.exec(sql);
  db.exec(`
    INSERT INTO users (id, display_name) VALUES (1, 'Avery');
    INSERT INTO accounts (id, name, type, owner_user_id, currency) VALUES
      (1, 'Checking', 'checking', 1, 'USD'), (2, 'Euro Card', 'credit', 1, 'EUR'), (3, 'Yen Card', 'credit', 1, 'JPY');
    INSERT INTO exchange_rates (currency, rate) VALUES ('EUR', 2), ('JPY', NULL);
    INSERT INTO categories (id, name, type) VALUES (5, 'Groceries', 'expense'), (6, 'Salary', 'income');
    INSERT INTO companies (id, name) VALUES (7, 'Corner Market');
    INSERT INTO trips (id, name, trip_category, status, start_date, end_date, expense_mode) VALUES
      (3, 'Client Summit', 'business', 'completed', '${previousMonthStart}', '${addDaysISO(previousMonthStart, 3)}', 'mixed');
    INSERT INTO transactions (id, date, amount, description, account_id, type, transaction_hash, category_id, company_id, trip_id, is_excluded) VALUES
      (1, '${monthStart}', -100, 'CORNER MARKET', 1, 'expense', 'h1', 5, 7, NULL, 0),
      (2, '${monthStart}', 30, 'CORNER MARKET RETURN', 1, 'refund', 'h2', 5, 7, NULL, 0),
      (3, '${monthStart}', -10, 'BISTRO', 2, 'expense', 'h3', NULL, NULL, NULL, 0),
      (4, '${monthStart}', -5000, 'NOODLE BAR', 3, 'expense', 'h4', NULL, NULL, NULL, 0),
      (5, '${monthStart}', 1000, 'PAYROLL', 1, 'income', 'h5', 6, NULL, NULL, 0),
      (6, '${monthStart}', -400, 'TO SAVINGS', 1, 'transfer', 'h6', NULL, NULL, NULL, 0),
      (7, '${monthStart}', -70, 'IGNORED', 1, 'expense', 'h7', 5, NULL, NULL, 1),
      (8, '${previousMonthStart}', -40, 'HOTEL', 1, 'expense', 'h8', NULL, NULL, 3, 0),
      (9, '${addDaysISO(previousMonthStart, 1)}', -12, 'TAXI', 1, 'expense', 'h9', NULL, NULL, NULL, 0);
  `);
  installJournal(db);
  const service = new DatabaseService(createTransport(db));
  // The context useAiToolExecutionSlice builds, without the cached-collection refreshes.
  const context: AiDatabaseToolContext = {
    accounts: await service.getAccounts(),
    categories: await service.getCategories(),
    companies: await service.getCompanies(),
    projects: [],
    trips: await service.getTrips(),
    writeMode: 'autoApply',
    executeCustomQuery: async (sql) => {
      assertReadOnlySql(sql);
      return service.executeCustomQuery(sql);
    },
    applyTransactionClassifications: (items) => service.applyTransactionClassifications(items),
    getUnmatchedRecurringClusters: (min) => service.getUnmatchedRecurringClusters(min),
    getBudgetStatus: (period) => service.getBudgetStatus(period),
    addTransaction: async (transaction) => Number(await service.addTransaction(transaction)),
    updateTransaction: (id, patch) => service.updateTransaction(id, patch),
    deleteTransaction: (id) => service.deleteTransaction(id),
    addCategory: (category) => service.addCategory(category),
    setTransactionCategory: (id, categoryId) => service.setTransactionCategory(id, categoryId),
    createNotification: (input) => service.notifications.create(input),
    executeToolPackSql: (sql, params, mode) => service.aiTools.executePackSql(sql, params, mode),
    runInChangeSet: (meta, action) => service.aiChangeLog.run(meta, action),
    getTransactionDetails: (ids) => service.transactionDetails.listForTransactions(ids),
    previewDocumentDetails: (records) => service.transactionDetails.preview(records),
    saveDocumentDetails: (records) => service.transactionDetails.saveMany(records),
    getTripExpenseDetail: (tripId) => service.tripExpenses.getDetail(tripId),
    getTripExpenseSummaries: () => service.tripExpenses.getAllSummaries(),
    findTripCandidates: (from, to) => service.tripExpenses.findCandidates(from, to),
    assignTransactionsToTrip: (ids, tripId) => service.tripExpenses.assignTransactions(ids, tripId),
    setTripAllocations: (items) => service.tripExpenses.setAllocations(items),
  };

  /** One call the way handleToolCall runs it: a write goes through a recorded change set. */
  const call = async (name: string, args: Record<string, unknown>) => {
    const toolCall = { id: 'call', type: 'function' as const, function: { name, arguments: JSON.stringify(args) } };
    const execute = () => executeRegistryToolCall(toolCall, registry, context);
    const outcome = registry.getTool(name)!.crud === 'read'
      ? await execute()
      : (await context.runInChangeSet!({ source: 'tool', toolName: name, toolCallId: 'call', messageId: null, argumentsJson: '{}' }, execute)).value;
    return { status: outcome.toolCall.status, error: outcome.toolCall.error, result: outcome.toolCall.result as any };
  };
  const row = (id: number) => db.prepare('SELECT * FROM transactions WHERE id = ?').get(id) as Record<string, any> | undefined;
  return { db, service, context, call, row };
}

/** One plain, valid call per tool. */
const CASES: Record<string, Record<string, unknown>> = {
  query_transactions: { sql: 'SELECT id, amount FROM transactions ORDER BY id' },
  find_recurring_subscriptions: { minOccurrences: 1 },
  suggest_transaction_classifications: {},
  get_unmatched_merchant_clusters: { minOccurrences: 1 },
  propose_merchant_rules: { rules: [{ pattern: 'BISTRO', match_type: 'exact', merchant_name: 'Bistro', default_kind: 'purchase' }] },
  apply_transaction_classifications: { classifications: [{ transactionId: 3, categoryId: 5 }] },
  list_accounts: {},
  list_categories: { type: 'expense' },
  get_budget_status: { period: thisMonth },
  create_transaction: { accountId: 1, date: today, amount: -4.5, description: 'COFFEE' },
  update_transaction: { transactionId: 3, comment: 'Lunch' },
  delete_transaction: { transactionId: 9 },
  create_category: { name: 'Fuel', type: 'expense' },
  set_transaction_category: { transactionId: 3, categoryId: 5 },
  create_reminder: { title: 'Renew passport', dueDate: today },
  calculate: { expression: '1 + 2' },
  sum_amounts: { amounts: [1, 2], expectedTotal: 3 },
  match_document_lines: { lines: [{ ref: 'L1', amount: 10, date: monthStart }] },
  save_document_details: { records: [{ kind: 'purchase_receipt', title: 'Hotel', amount: 40, fields: [{ key: 'city', value: 'Oslo' }], transactions: [{ transactionId: 8 }] }] },
  get_transaction_details: { transactionIds: [8] },
  list_trips: {},
  get_trip_transactions: { tripId: 3 },
  get_unmatched_trip_transactions: { tripId: 3 },
  assign_transactions_to_trip: { transactionIds: [9], tripId: 3 },
  set_trip_expense_split: { items: [{ transactionId: 8, share: 'business' }] },
  spend_by_category: { startDate: monthStart, endDate: addMonthsISO(monthStart, 1) },
  top_merchants: { startDate: monthStart, endDate: addMonthsISO(monthStart, 1) },
  monthly_totals: { months: 6 },
  set_transaction_note: { transactionId: 3, note: "Avery's lunch; 1:1" },
  flag_transaction: { transactionId: 3, flagged: true },
};

describe.skipIf(!sqlite)('every AI tool on SQLite', () => {
  it('has a case for every tool, and no pack failed to load', () => {
    expect(registry.failedPacks).toEqual([]);
    expect(Object.keys(CASES).sort()).toEqual(registry.tools.map((tool) => tool.name).sort());
  });

  it.each(Object.entries(CASES))('%s completes', async (name, args) => {
    const { call } = await setup();
    const outcome = await call(name, args);
    expect(outcome.error).toBeUndefined();
    expect(outcome.status).toBe('completed');
  });

  it('spending insights agree with the dashboard: refunds netted, currencies converted, transfers and excluded rows out', async () => {
    const { service, call } = await setup();
    const range = { startDate: monthStart, endDate: addMonthsISO(monthStart, 1) };

    const categories = (await call('spend_by_category', range)).result.rows;
    const dashboard = await service.getSpendingByCategory(range.startDate, range.endDate);
    expect(categories.map((entry: any) => [entry.category, entry.spent])).toEqual(dashboard.map((entry) => [entry.category_name, entry.total]));
    // 100 - 30 refunded; 10 EUR at 2. The yen charge has no rate and is left out, as on the dashboard.
    expect(categories.map((entry: any) => [entry.category, entry.spent])).toEqual([['Groceries', 70], ['Uncategorized', 20]]);

    const merchants = (await call('top_merchants', { ...range, limit: 1 })).result.rows;
    expect(merchants).toEqual([{ merchant: 'Corner Market', transactions: 2, spent: 70 }]);

    const months = (await call('monthly_totals', { months: 2 })).result.rows;
    expect(months).toEqual([
      { month: thisMonth, income: 1000, expenses: 90, net: 910 },
      { month: previousMonthStart.slice(0, 7), income: 0, expenses: 52, net: -52 },
    ]);
    expect((await call('monthly_totals', {})).result.rows).toHaveLength(2);
    expect((await call('monthly_totals', { months: 1 })).result.rows).toHaveLength(1);
    expect((await call('monthly_totals', { months: 0 })).result.rows).toHaveLength(1);
  });

  it('pack writes say how many rows really changed, inside a recorded change set', async () => {
    const { call, row } = await setup();
    expect((await call('set_transaction_note', CASES.set_transaction_note)).result).toEqual({ changes: 1 });
    expect(row(3)?.comment).toBe("Avery's lunch; 1:1");
    expect((await call('flag_transaction', { transactionId: 3, flagged: true })).result).toEqual({ changes: 1 });
    expect(row(3)?.is_flagged).toBe(1);

    for (const [name, args] of [['set_transaction_note', { note: 'x' }], ['flag_transaction', { flagged: true }]] as const) {
      const missing = await call(name, { transactionId: 999, ...args });
      expect(missing.result.changes, name).toBe(0);
      expect(missing.result.note, name).toMatch(/nothing was changed/i);
    }
  });

  it('never reports a write to a transaction or category that does not exist as done', async () => {
    const { call } = await setup();
    expect((await call('delete_transaction', { transactionId: 999 })).error).toMatch(/No transaction with id 999/);
    expect((await call('set_transaction_category', { transactionId: 999, categoryId: 5 })).error).toMatch(/No transaction with id 999/);
    expect((await call('set_transaction_category', { transactionId: 999, categoryId: null })).error).toMatch(/No transaction with id 999/);
    expect((await call('update_transaction', { transactionId: 999, comment: 'x' })).error).toMatch(/999 was not found/);
    expect((await call('update_transaction', { transactionId: 3, categoryId: 99 })).error).toMatch(/Unknown categoryId 99/);
    expect((await call('create_transaction', { ...CASES.create_transaction, categoryId: 99 })).error).toMatch(/Unknown categoryId 99/);
  });

  it('categorizes a refund with an expense category, and refuses a transfer or the wrong kind', async () => {
    const { call, row } = await setup();
    await call('set_transaction_category', { transactionId: 2, categoryId: null });
    expect(row(2)?.category_id).toBeNull();
    expect((await call('set_transaction_category', { transactionId: 2, categoryId: 5 })).status).toBe('completed');
    expect(row(2)?.category_id).toBe(5);
    expect((await call('set_transaction_category', { transactionId: 6, categoryId: 5 })).error).toMatch(/transfer/i);
    expect((await call('set_transaction_category', { transactionId: 3, categoryId: 6 })).error).toMatch(/income/);
    expect((await call('update_transaction', { transactionId: 3, categoryId: 6 })).error).toMatch(/income/);
  });

  it('creates a transaction the app can total, and returns its id', async () => {
    const { call, row } = await setup();
    const created = (await call('create_transaction', CASES.create_transaction)).result;
    expect(row(created.transactionId)).toMatchObject({ description: 'COFFEE', amount: -4.5, type: 'expense' });

    // A positive "expense" would count as negative spending everywhere.
    expect((await call('create_transaction', { ...CASES.create_transaction, amount: 4.5, type: 'expense' })).error).toMatch(/negative/);
    expect((await call('create_transaction', { ...CASES.create_transaction, amount: -4.5, type: 'refund' })).error).toMatch(/positive/);
    expect((await call('create_transaction', { ...CASES.create_transaction, date: '2026-02-31' })).error).toMatch(/YYYY-MM-DD/);
  });

  it('reads the budget period from its key and refuses one that is not a period', async () => {
    const { call } = await setup();
    const year = thisMonth.slice(0, 4);
    expect((await call('get_budget_status', { period: `${year}-Q4` })).result.months).toHaveLength(3);
    expect((await call('get_budget_status', { period: year })).result.months).toHaveLength(12);
    expect((await call('get_budget_status', { period: 'December' })).error).toMatch(/YYYY-MM/);
    expect((await call('get_budget_status', { period: `${year}-13` })).error).toMatch(/YYYY-MM/);
    expect((await call('get_budget_status', { period: thisMonth, periodType: 'year' })).error).toMatch(/periodType/);
  });

  it('runs the SELECTs a model writes, and still refuses anything else', async () => {
    const { call } = await setup();
    const accepted = [
      "SELECT id FROM transactions WHERE description <> 'a;b' -- all of them",
      '-- newest first\nSELECT id FROM transactions ORDER BY date DESC;',
      "SELECT id FROM transactions WHERE description NOT LIKE '%update %'",
      'WITH x AS (SELECT id FROM transactions) SELECT * FROM x; -- done',
    ];
    for (const sql of accepted) {
      const outcome = await call('query_transactions', { sql });
      expect(outcome.error, sql).toBeUndefined();
      expect(outcome.result.returnedRows, sql).toBe(9);
      expect(outcome.result.note, sql).toBeUndefined();
    }
    for (const sql of ['DELETE FROM transactions', 'SELECT 1; DELETE FROM transactions', 'WITH x AS (SELECT 1) DELETE FROM transactions', '-- x\nUPDATE transactions SET amount = 0']) {
      expect((await call('query_transactions', { sql })).status, sql).toBe('failed');
    }
    // A cut-off list must not be mistaken for the whole.
    expect((await call('query_transactions', { sql: 'SELECT id FROM transactions', maxRows: 3 })).result.note).toMatch(/more rows/);
  });
});
