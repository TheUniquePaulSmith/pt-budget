/**
 * Sample-data validation, Node side.
 *
 * Loads the generated fixtures in public/sample-data/ into Node's built-in
 * SQLite through the exact insert path the browser import uses, runs the
 * real DatabaseService scans on them (classification, loan rules,
 * subscription detection) and compares what the app's own SQL reports with
 * public/sample-data/expectations.json, the manifest the generator wrote.
 *
 * It needs natural fixtures (`node scripts/generate-sample-data.mjs` without
 * --count) and node:sqlite (Node 22.13+ / 24). Without either it skips with
 * a reason instead of failing, so the ordinary unit run stays green on an
 * unprepared checkout; the sample-data skill runs it deliberately.
 */
import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { CREATE_INDEXES, CREATE_TABLES, DEFAULT_DATA } from '../../public/database-schema.js';
import { DatabaseService, type DatabaseWorkerTransport } from './databaseService';
import { COMMUNITY_RULES_URL, seedMerchantRules } from './merchantRulesSeedService';
import { normalizeDescription } from './merchantMatchingService';
import { SampleDataService } from './sampleDataService';
import { SAMPLE_DATA_QUERIES } from './sqlQueries';
import { incomeExpr, spendExpr } from './sqlMoneyExpressions';

// Minimal view of node:sqlite (the installed @types/node predates it).
interface SqliteStatement {
  all(...parameters: unknown[]): unknown[];
  get(...parameters: unknown[]): unknown;
  run(...parameters: unknown[]): unknown;
}
interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
}
interface SqliteModule {
  DatabaseSync: new (location: string) => SqliteDatabase;
}

interface ExpectationsMonth {
  month: string;
  rowCount: number;
  income: number;
  expenses: number;
  refunds: number;
  transferLegCount: number;
  spendByCategory: Record<string, number>;
}

interface Expectations {
  natural: boolean;
  reason?: string;
  window: { referenceDate: string; startDate: string; completeMonths: string[]; lastMonth: string };
  transactions: { total: number; byExpectedType: Record<string, number> };
  months: ExpectationsMonth[];
  accounts: Array<{ id: number; name: string; type: string; openingBalance: number; endingBalance: number; rowCount: number; tracksBalanceBySnapshots: boolean }>;
  transfers: { pairCount: number; expectedTransferRowCount: number; pairs: Array<{ key: string; legs: Array<{ id: number; accountId: number; amount: number }> }> };
  refunds: Array<{ id: number }>;
  loans: Array<{ id: number; name: string; loanType: string; accountId: number | null; originalPrincipal: number; ruleLinked: boolean; expectedPaymentCount: number; expectedTotalPaid: number; paymentDescription: string; paymentRowsInWindow: number }>;
  subscriptions: Array<{ description: string; amount: number; occurrences: number; detectable: boolean; cadence: string }>;
  budget: { plans: Array<{ effectiveMonth: string; totalAmount: number }>; funds: Array<{ kind: string; id: number }> };
  projects: Array<{ id: number; linkedRows: number; linkedSpend: number }>;
  trips: Array<{
    id: number;
    linkedRows: number;
    linkedSpend: number;
    expenseMode?: string;
    businessShare?: number;
    personalShare?: number;
    deniedShare?: number;
    received?: number;
  }>;
  incomeSources?: Array<{
    id: number;
    name: string;
    pattern: string;
    depositRows: number;
    regularPaychecks: number;
    depositAccountIds: number[];
    bonusPaychecks: number;
    bonusTotal: number;
    received: number;
  }>;
  w2s?: Array<{ id: number; userId: number; sourceId: number; year: number; employer: string; wages: number; takeHome: number }>;
}

const repoRoot = path.resolve(__dirname, '..', '..');
const sampleDataDir = path.join(repoRoot, 'public', 'sample-data');
const expectationsPath = path.join(sampleDataDir, 'expectations.json');

const sqlite: SqliteModule | null = await import(/* @vite-ignore */ ('node:sqlite' as string))
  .then((module) => module as unknown as SqliteModule)
  .catch(() => null);
const expectations: Expectations | null = fs.existsSync(expectationsPath)
  ? (JSON.parse(fs.readFileSync(expectationsPath, 'utf8')) as Expectations)
  : null;

const skipReason = !sqlite
  ? 'node:sqlite is unavailable (needs Node 22.13+ or 24)'
  : !expectations
    ? 'public/sample-data/expectations.json is missing: run `node scripts/generate-sample-data.mjs --months=12 --seed=review`'
    : !expectations.natural
      ? `fixtures are not natural: ${expectations.reason}`
      : null;

// SQLite binds null, numbers, bigints, strings and buffers; the services also
// hand it booleans and undefined.
function bind(parameters: unknown[] = []): Array<null | number | bigint | string | Uint8Array> {
  return parameters.map((value) => {
    if (value === undefined) return null;
    if (typeof value === 'boolean') return value ? 1 : 0;
    return value as null | number | bigint | string | Uint8Array;
  });
}

/** The worker transport, backed by an in-process SQLite database. */
function createNodeTransport(db: SqliteDatabase): DatabaseWorkerTransport {
  const query = async (sql: string, parameters: unknown[] = []) => db.prepare(sql).all(...bind(parameters)) as any[];
  const unsupported = (name: string) => async () => {
    throw new Error(`${name} is not available on the Node sample-data transport`);
  };
  return {
    initialize: async () => undefined,
    createTables: async () => undefined,
    ensureIndexes: async () => undefined,
    query,
    queryWithTimeout: query,
    batchQueryReturning: async (sql: string, parameterSets: unknown[][] = []) => {
      const statement = db.prepare(sql);
      return parameterSets.flatMap((parameters) => statement.all(...bind(parameters)) as any[]);
    },
    exec: async (sql: string) => db.exec(sql),
    exportDatabaseSnapshot: unsupported('exportDatabaseSnapshot'),
    importDatabaseSnapshot: unsupported('importDatabaseSnapshot'),
  } as unknown as DatabaseWorkerTransport;
}

/** Mirrors the worker's createTables(): every table, default categories, indexes. */
function createSchema(db: SqliteDatabase) {
  db.exec('PRAGMA foreign_keys = ON');
  for (const createTableSql of Object.values(CREATE_TABLES)) db.exec(createTableSql);
  db.exec(DEFAULT_DATA.CATEGORIES);
  for (const createIndexSql of CREATE_INDEXES) db.exec(createIndexSql);
}

/** Mirrors SampleDataService.loadAllSampleData(): same files, same order, same parameter mapping. */
function loadFixtures(db: SqliteDatabase) {
  const resetSequence = db.prepare(SAMPLE_DATA_QUERIES.RESET_SEQUENCE);
  for (const fileName of SampleDataService.sampleDataFiles) {
    const filePath = path.join(sampleDataDir, fileName);
    if (!fs.existsSync(filePath)) continue;
    const envelope = JSON.parse(fs.readFileSync(filePath, 'utf8')) as { table: string; data?: any[]; dataFiles?: Array<{ file: string }> };
    const rows: any[] = envelope.data ?? (envelope.dataFiles ?? []).flatMap((chunk) => JSON.parse(fs.readFileSync(path.join(sampleDataDir, chunk.file), 'utf8')).data as any[]);
    const definition = SampleDataService.getImportDefinition(envelope.table);
    const insert = db.prepare(definition.insertQuery);
    let maxId = 0;
    db.exec('BEGIN');
    for (const row of rows) {
      insert.run(...bind(definition.toParameters(row)));
      if (typeof row.id === 'number') maxId = Math.max(maxId, row.id);
    }
    db.exec('COMMIT');
    if (maxId > 0) resetSequence.run(maxId, envelope.table);
  }
}

function monthRange(month: string): [string, string] {
  const [year, monthNumber] = month.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return [`${month}-01`, `${month}-${String(lastDay).padStart(2, '0')}`];
}

function count(db: SqliteDatabase, sql: string, ...parameters: unknown[]): number {
  const row = db.prepare(sql).get(...bind(parameters)) as { n: number } | undefined;
  return Number(row?.n ?? 0);
}

function titleCaseWords(text: string): string {
  return text
    .toLowerCase()
    .split(' ')
    .map((word) => (word ? word[0].toUpperCase() + word.slice(1) : word))
    .join(' ');
}

describe.skipIf(skipReason !== null)(`sample-data expectations${skipReason ? ` (skipped: ${skipReason})` : ''}`, () => {
  const manifest = expectations as Expectations;
  const db: SqliteDatabase = sqlite ? new sqlite.DatabaseSync(':memory:') : (null as unknown as SqliteDatabase);
  const service = sqlite ? new DatabaseService(createNodeTransport(db)) : (null as unknown as DatabaseService);
  const completeMonths = manifest?.window.completeMonths ?? [];

  // The suite is one story: load, then scan, then read back. Tests run in
  // file order and each later step depends on the earlier ones.
  it('loads every fixture through the import path with foreign keys on', () => {
    createSchema(db);
    loadFixtures(db);
    expect(count(db, 'SELECT COUNT(*) AS n FROM transactions')).toBe(manifest.transactions.total);
    expect(count(db, 'PRAGMA foreign_key_check')).toBe(0);
    // Raw import state: typed by sign, nothing paired yet.
    expect(count(db, "SELECT COUNT(*) AS n FROM transactions WHERE type IN ('transfer', 'refund')")).toBe(0);
    expect(count(db, 'SELECT COUNT(*) AS n FROM loans')).toBe(manifest.loans.length);
    expect(count(db, 'SELECT COUNT(*) AS n FROM classification_rules')).toBeGreaterThan(0);
    expect(count(db, 'SELECT COUNT(*) AS n FROM account_balance_snapshots')).toBeGreaterThan(0);
  });

  it('reads every account with its cards and cardholders, and never a full card number', async () => {
    const accounts = await service.getAccounts();
    expect(accounts).toHaveLength(count(db, 'SELECT COUNT(*) AS n FROM accounts'));
    expect(accounts.flatMap((account) => account.cards ?? [])).toHaveLength(count(db, 'SELECT COUNT(*) AS n FROM account_cards'));

    // Rewards Visa: three cards, one of them held by someone other than the owner.
    const rewards = accounts.find((account) => account.id === 3);
    expect(rewards?.cards?.map((card) => card.last_four).sort()).toEqual(['4821', '5519', '9034']);
    expect(rewards?.cards?.find((card) => card.last_four === '5519')?.user_display_name).not.toBe(rewards?.owner_display_name);
    expect(rewards?.cards?.every((card) => card.account_id === 3 && !('full_number' in card))).toBe(true);
    // An account without a card still has the (empty) list.
    expect(accounts.find((account) => account.id === 7)?.cards).toEqual([]);
  });

  it('seeds the bundled community merchant rules like app start does', async () => {
    const result = await seedMerchantRules({
      query: (sql, parameters) => service['workerService'].query(sql, parameters as any[]),
      fetchRulesFile: async () => JSON.parse(fs.readFileSync(path.join(repoRoot, 'public', COMMUNITY_RULES_URL), 'utf8')),
    });
    expect(result).toBeDefined();
    expect(count(db, "SELECT COUNT(*) AS n FROM merchant_rules WHERE source = 'community'")).toBeGreaterThan(0);
  });

  it('classification scan pairs every transfer and infers every refund the manifest lists', async () => {
    const summary = await service.classification.runInitialScanIfNeeded();
    expect(summary).not.toBeNull();
    expect(summary!.transfersPaired).toBe(manifest.transfers.pairCount);
    expect(count(db, "SELECT COUNT(*) AS n FROM transactions WHERE type = 'transfer'")).toBe(manifest.transfers.expectedTransferRowCount);
    expect(count(db, "SELECT COUNT(*) AS n FROM transactions WHERE type = 'refund'")).toBe(manifest.refunds.length);
    for (const refund of manifest.refunds) {
      expect(count(db, "SELECT COUNT(*) AS n FROM transactions WHERE id = ? AND type = 'refund'", refund.id)).toBe(1);
    }
    // Both legs of each pair share a group and sit in different accounts.
    const groupOf = db.prepare('SELECT transfer_group_id AS g, account_id AS a, type AS t FROM transactions WHERE id = ?');
    for (const pair of manifest.transfers.pairs) {
      const [first, second] = pair.legs.map((leg) => groupOf.get(leg.id) as { g: string | null; a: number; t: string });
      expect(first.t, pair.key).toBe('transfer');
      expect(second.t, pair.key).toBe('transfer');
      expect(first.g, pair.key).not.toBeNull();
      expect(first.g, pair.key).toBe(second.g);
      expect(first.a).not.toBe(second.a);
    }
    // Nothing else became a transfer or refund.
    expect(count(db, "SELECT COUNT(*) AS n FROM transactions WHERE type = 'income'")).toBe(manifest.transactions.byExpectedType.income);
    expect(count(db, "SELECT COUNT(*) AS n FROM transactions WHERE type = 'expense'")).toBe(manifest.transactions.byExpectedType.expense);
    // A second open is a no-op.
    expect(await service.classification.runInitialScanIfNeeded()).toBeNull();
  });

  it('monthly income and spending match the manifest through the app money expressions', () => {
    const totals = db.prepare(
      `SELECT COALESCE(SUM(${incomeExpr()}), 0) AS income, COALESCE(SUM(${spendExpr()}), 0) AS expenses,
              SUM(CASE WHEN t.is_excluded = 0 THEN 1 ELSE 0 END) AS rows
       FROM transactions t WHERE t.date BETWEEN ? AND ?`
    );
    for (const month of manifest.months) {
      const [start, end] = monthRange(month.month);
      const row = totals.get(start, end) as { income: number; expenses: number; rows: number };
      expect(row.rows, month.month).toBe(month.rowCount);
      expect(row.income, `${month.month} income`).toBeCloseTo(month.income, 2);
      expect(row.expenses, `${month.month} expenses`).toBeCloseTo(month.expenses, 2);
    }
  });

  it('dashboard summary and budget status agree with the manifest for every complete month', async () => {
    expect(completeMonths.length).toBeGreaterThan(0);
    for (const monthKey of completeMonths) {
      const month = manifest.months.find((candidate) => candidate.month === monthKey)!;
      const [start, end] = monthRange(monthKey);
      const dashboard = await service.getDashboardSummary(start, end);
      expect(dashboard.totalExpenses, `${monthKey} dashboard expenses`).toBeCloseTo(month.expenses, 2);
      // The household's data covers every complete month, so nothing is estimated.
      expect(dashboard.totalIncome, `${monthKey} dashboard income`).toBeCloseTo(month.income, 2);
      expect(dashboard.estimatedIncome, `${monthKey} estimated income`).toBe(0);
      expect(dashboard.transactionCount, `${monthKey} dashboard rows`).toBe(month.rowCount);

      const status = await service.getBudgetStatus({ type: 'month', key: monthKey });
      expect(status.actualExpenses, `${monthKey} budget actual`).toBeCloseTo(month.expenses, 2);
      for (const line of status.categories) {
        const expected = month.spendByCategory[String(line.category_id)] ?? 0;
        expect(line.actualExpenses, `${monthKey} category ${line.category_id}`).toBeCloseTo(expected, 2);
      }
    }
    const plans = await service.getBudgetPlans();
    expect(plans.map((plan) => plan.effective_month).sort()).toEqual(manifest.budget.plans.map((plan) => plan.effectiveMonth).sort());
  });

  it('running balances of the tracked accounts end where the manifest says', () => {
    const balance = db.prepare(
      `SELECT a.opening_balance + COALESCE((SELECT SUM(t.amount) FROM transactions t WHERE t.account_id = a.id AND (a.opening_balance_date IS NULL OR t.date >= a.opening_balance_date)), 0) AS balance,
              (SELECT COUNT(*) FROM transactions t WHERE t.account_id = a.id) AS rows
       FROM accounts a WHERE a.id = ?`
    );
    for (const account of manifest.accounts) {
      const row = balance.get(account.id) as { balance: number; rows: number };
      expect(row.rows, account.name).toBe(account.rowCount);
      if (account.tracksBalanceBySnapshots) {
        expect(row.rows, `${account.name} has no transaction legs`).toBe(0);
        expect(count(db, 'SELECT COUNT(*) AS n FROM account_balance_snapshots WHERE account_id = ?', account.id), `${account.name} snapshots`).toBeGreaterThan(0);
      } else {
        expect(row.balance, account.name).toBeCloseTo(account.endingBalance, 2);
      }
    }
  });

  it('the checking account reconciles with its monthly statements, and its balance stands on the newest one', async () => {
    const checking = manifest.accounts.find((account) => account.name === 'Household Checking')!;
    const statements = await service.statementBalances.listForAccount(checking.id);
    expect(statements.length).toBeGreaterThan(0);
    // Each statement adds up with the one before it (the oldest with the opening balance) and the rows between them.
    expect(statements.map((entry) => `${entry.as_of_date} ${entry.check.status}`)).toEqual(
      statements.map((entry) => `${entry.as_of_date} reconciled`)
    );
    expect(statements.every((entry) => entry.source === 'manual')).toBe(true);
    const balance = (await service.getAccountBalances()).find((row) => row.accountId === checking.id)!;
    expect(balance.anchorDate).toBe(statements[0].as_of_date);
    expect(balance.balance).toBeCloseTo(checking.endingBalance, 2);
  });

  it('loan rules claim exactly the payments the manifest expects and the ledgers compute', async () => {
    const summary = await service.loans.applyRules();
    for (const loan of manifest.loans) {
      const payments = await service.loans.listPayments(loan.id);
      expect(payments.length, loan.name).toBe(loan.expectedPaymentCount);
      expect(summary.byLoan[loan.id] ?? 0, loan.name).toBe(loan.expectedPaymentCount);
      // Every payment row of the window exists, linked or not.
      expect(count(db, 'SELECT COUNT(*) AS n FROM transactions WHERE description = ? AND amount < 0', loan.paymentDescription), `${loan.name} rows`).toBe(loan.paymentRowsInWindow);

      const ledger = await service.loans.getSummary(loan.id, manifest.window.referenceDate);
      expect(ledger).not.toBeNull();
      expect(ledger!.totalPaid, `${loan.name} total paid`).toBeCloseTo(loan.expectedTotalPaid, 2);
      expect(ledger!.paymentCount).toBe(loan.expectedPaymentCount);
      if (loan.expectedPaymentCount > 0) {
        expect(ledger!.balance, `${loan.name} balance`).toBeLessThan(loan.originalPrincipal);
        expect(ledger!.balance).toBeGreaterThan(0);
      } else {
        expect(ledger!.balance).toBeCloseTo(loan.originalPrincipal, 2);
      }
      if (loan.loanType === 'deferred_interest') expect(ledger!.deferred).not.toBeNull();
      // A linked loan account gets its statement balance written after the scan.
      if (loan.accountId && loan.expectedPaymentCount > 0) {
        expect(count(db, 'SELECT COUNT(*) AS n FROM account_balance_snapshots WHERE account_id = ? AND balance < 0', loan.accountId), `${loan.name} snapshot`).toBeGreaterThan(0);
      }
    }
    // Idempotent: a second pass links nothing new.
    expect((await service.loans.applyRules()).linked).toBe(0);
  });

  it('subscription scan detects every fixed series and leaves loan payments alone', async () => {
    const summary = await service.runSubscriptionScan();
    expect(summary.seriesCreated).toBeGreaterThan(0);
    const series = await service.getRecurringSeriesWithStats();
    const byMatchKey = new Map(series.map((entry) => [entry.match_key, entry]));
    for (const expected of manifest.subscriptions.filter((entry) => entry.detectable)) {
      const normalized = normalizeDescription(expected.description);
      const match = byMatchKey.get(`desc:${normalized}`) ?? series.find((entry) => entry.name === titleCaseWords(normalized));
      expect(match, `${expected.description} detected`).toBeDefined();
      expect(match!.cadence, expected.description).toBe(expected.cadence);
      expect(Number(match!.expected_amount), expected.description).toBeCloseTo(expected.amount, 2);
      expect(Number(match!.transaction_count), expected.description).toBe(expected.occurrences);
    }
    // Rule-linked loan payments never become a series.
    for (const loan of manifest.loans.filter((entry) => entry.ruleLinked)) {
      expect(series.some((entry) => entry.match_key === `desc:${normalizeDescription(loan.paymentDescription)}`), loan.name).toBe(false);
    }
    // Not even a one-off membership qualifies.
    for (const expected of manifest.subscriptions.filter((entry) => !entry.detectable)) {
      expect(byMatchKey.has(`desc:${normalizeDescription(expected.description)}`), expected.description).toBe(false);
    }
  });

  it('projects, trips and savings funds carry their linked spend', async () => {
    const linked = db.prepare('SELECT COUNT(*) AS rows, COALESCE(SUM(-amount), 0) AS spend FROM transactions WHERE project_id = ?');
    for (const project of manifest.projects) {
      const row = linked.get(project.id) as { rows: number; spend: number };
      expect(row.rows, `project ${project.id}`).toBe(project.linkedRows);
      expect(row.spend, `project ${project.id}`).toBeCloseTo(project.linkedSpend, 2);
    }
    const tripLinked = db.prepare('SELECT COUNT(*) AS rows, COALESCE(SUM(-amount), 0) AS spend FROM transactions WHERE trip_id = ?');
    for (const trip of manifest.trips) {
      const row = tripLinked.get(trip.id) as { rows: number; spend: number };
      expect(row.rows, `trip ${trip.id}`).toBe(trip.linkedRows);
      expect(row.spend, `trip ${trip.id}`).toBeCloseTo(trip.linkedSpend, 2);
    }
    // Trip business expenses (schema v9): the figures each trip's Overview shows.
    const summaries = await service.tripExpenses.getAllSummaries();
    for (const trip of manifest.trips) {
      const summary = summaries[trip.id];
      const trips = await service.getTrips();
      expect(trips.find((candidate) => candidate.id === trip.id)?.expense_mode, `trip ${trip.id} mode`).toBe(trip.expenseMode ?? 'personal');
      if (trip.linkedRows === 0) continue;
      expect(summary?.gross_spend, `trip ${trip.id} gross`).toBeCloseTo(trip.linkedSpend, 2);
      expect(summary?.business_share, `trip ${trip.id} business`).toBeCloseTo(trip.businessShare ?? 0, 2);
      expect(summary?.personal_share, `trip ${trip.id} personal`).toBeCloseTo(trip.personalShare ?? trip.linkedSpend, 2);
      expect(summary?.denied_share, `trip ${trip.id} denied`).toBeCloseTo(trip.deniedShare ?? 0, 2);
      expect(summary?.received, `trip ${trip.id} received`).toBeCloseTo(trip.received ?? 0, 2);
    }
    // The mixed trip shows the whole feature: business, personal, denied and a reimbursement short of the claim.
    const mixed = manifest.trips.find((trip) => trip.expenseMode === 'mixed');
    expect(mixed?.businessShare).toBeGreaterThan(0);
    expect(mixed?.deniedShare).toBeGreaterThan(0);
    expect(summaries[mixed!.id].outstanding).toBeGreaterThan(0);

    // The Transactions page's Business / Personal sub-filter of the trip filter: its totals are the Overview's
    // business and personal shares, and the two views together list every row (a split charge is in both).
    const page = { page: 0, pageSize: 500, sortBy: 'date', sortOrder: 'desc' as const };
    for (const trip of manifest.trips) {
      if (trip.linkedRows === 0) continue;
      const combined = await service.getTransactionsPaginated({ ...page, tripIds: [trip.id] });
      const business = await service.getTransactionsPaginated({ ...page, tripIds: [trip.id], tripShare: 'business' });
      const personal = await service.getTransactionsPaginated({ ...page, tripIds: [trip.id], tripShare: 'personal' });
      expect(combined.totalExpenses, `trip ${trip.id} combined`).toBeCloseTo(trip.linkedSpend, 2);
      expect(business.totalExpenses, `trip ${trip.id} business view`).toBeCloseTo(trip.businessShare ?? 0, 2);
      expect(personal.totalExpenses, `trip ${trip.id} personal view`).toBeCloseTo(trip.personalShare ?? trip.linkedSpend, 2);
      const listed = new Set([...business.data, ...personal.data].map((row) => row.id));
      expect([...listed].sort(), `trip ${trip.id} rows in either view`).toEqual(combined.data.map((row) => row.id).sort());
      if ((trip.businessShare ?? 0) === 0) expect(business.total, `trip ${trip.id} business rows`).toBe(0);
    }
    const mixedBusiness = await service.getTransactionsPaginated({ ...page, tripIds: [mixed!.id], tripShare: 'business' });
    expect(mixedBusiness.total).toBeGreaterThan(0);
    expect(mixedBusiness.data.every((row) => row.trip_id === mixed!.id && row.type === 'expense')).toBe(true);

    const funds = await service.budgetFunds.listLinkedFunds();
    expect(funds.map((fund) => `${fund.entity_type}:${fund.entity_id}`).sort()).toEqual(
      manifest.budget.funds.map((fund) => `${fund.kind}:${fund.id}`).sort()
    );
  });

  it('income matching links every paycheck deposit across the split accounts and keeps the bonus apart', async () => {
    const expected = manifest.incomeSources ?? [];
    expect(expected.length).toBeGreaterThan(0);
    await service.incomeSources.applyMatching();
    const sources = await service.getIncomeSources();
    const summaries = await service.incomeSources.getPaycheckSummaries(sources, manifest.window.referenceDate);
    for (const source of expected) {
      const linked = count(db, "SELECT COUNT(*) AS n FROM income_source_deposits WHERE income_source_id = ? AND match_source = 'rule'", source.id);
      expect(linked, `${source.name} deposits`).toBe(source.depositRows);
      const paychecks = await service.incomeSources.getPaychecks(sources.find((candidate) => candidate.id === source.id)!, manifest.window.referenceDate);
      const received = paychecks.filter((paycheck) => paycheck.status !== 'missing');
      expect(received.filter((paycheck) => paycheck.kind === 'regular').length, `${source.name} paychecks`).toBe(source.regularPaychecks);
      expect(received.filter((paycheck) => paycheck.kind === 'bonus').length, `${source.name} bonuses`).toBe(source.bonusPaychecks);
      const total = received.reduce((sum, paycheck) => sum + paycheck.received, 0);
      expect(total, `${source.name} received`).toBeCloseTo(source.received, 2);
      const accounts = [...new Set(received.filter((paycheck) => paycheck.kind === 'regular').flatMap((paycheck) => paycheck.deposits.map((deposit) => deposit.account_id)))].sort((a, b) => a - b);
      expect(accounts, `${source.name} accounts`).toEqual(source.depositAccountIds);
      // No payday is missed: the household is paid on schedule.
      expect(summaries[source.id]?.missingCount, `${source.name} missed paydays`).toBe(0);
    }
    // The split salary: three deposits a payday, each regular paycheck as expected
    // (the one carrying the trip reimbursement too, once that is taken out).
    const split = expected.find((source) => source.depositAccountIds.length > 1)!;
    const splitPaychecks = await service.incomeSources.getPaychecks(sources.find((candidate) => candidate.id === split.id)!, manifest.window.referenceDate);
    const reimbursed = splitPaychecks.filter((paycheck) => paycheck.reimbursement > 0);
    expect(reimbursed.length).toBe(manifest.trips.some((trip) => (trip.received ?? 0) > 0) ? 1 : 0);
    for (const paycheck of reimbursed) expect(paycheck.status, `${paycheck.pay_date} with the reimbursement`).toBe('as_expected');
    for (const paycheck of splitPaychecks.filter((candidate) => candidate.kind === 'regular' && candidate.status !== 'missing')) {
      expect(paycheck.deposits.length, `${paycheck.pay_date} deposits`).toBe(3);
    }
  });

  it('every W-2 lines up to the cent with the paychecks of its year', async () => {
    const expected = manifest.w2s ?? [];
    const year = expected[0]?.year ?? 0;
    // One per salary, for the last year paid in full, once the window holds two weeks of it.
    if (manifest.window.startDate <= `${year}-12-14`) expect(expected.length).toBe(3);
    if (expected.length === 0) return;
    await service.incomeSources.applyMatching();
    const overview = await service.w2s.getOverview(year, manifest.window.referenceDate);
    expect(overview.rows.length).toBe(expected.length);
    for (const w2 of expected) {
      const row = overview.rows.find((candidate) => candidate.w2.id === w2.id)!;
      expect(row.takeHome, w2.employer).toBeCloseTo(w2.takeHome, 2);
      expect(row, w2.employer).toMatchObject({ received: row.takeHome, estimated: 0, difference: 0, status: 'matches' });
      expect(row.w2, w2.employer).toMatchObject({ user_id: w2.userId, income_source_id: w2.sourceId, wages: w2.wages });
    }
  });
});
