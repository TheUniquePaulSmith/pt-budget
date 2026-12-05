/**
 * Income sources (schema v10) against a real SQLite database (node:sqlite):
 * saving a split and descriptions, matching paychecks across split
 * accounts, keeping the user's choices on a re-match, the cleanup paths and
 * the budget's received income. Skips when node:sqlite is unavailable.
 */
import { beforeEach, describe, expect, it } from 'vitest';

import { CREATE_INDEXES, CREATE_TABLES, DEFAULT_DATA } from '../../public/database-schema.js';
import { DatabaseService, type DatabaseWorkerTransport } from './databaseService';
import { IncomeSourcesService, validateIncomeSourceInput, type IncomeSourceSaveInput } from './databaseServiceIncomeSources';
import { INCOME_SOURCE_QUERIES } from './sqlQueriesIncomeSources';
import { addDaysISO } from './dateOnly';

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

const sqlite: SqliteModule | null = await import(/* @vite-ignore */ ('node:sqlite' as string))
  .then((module) => module as unknown as SqliteModule)
  .catch(() => null);

function bind(parameters: unknown[] = []) {
  return parameters.map((value) => (value === undefined ? null : typeof value === 'boolean' ? (value ? 1 : 0) : value));
}

function createTransport(db: SqliteDatabase): DatabaseWorkerTransport {
  const query = async (sql: string, parameters: unknown[] = []) => db.prepare(sql).all(...bind(parameters)) as any[];
  return { query, queryWithTimeout: query } as unknown as DatabaseWorkerTransport;
}

const CHECKING = 1;
const SAVINGS = 2;
const JOINT = 3;
const OTHER = 4;

let db: SqliteDatabase;
let service: DatabaseService;
let incomeSources: IncomeSourcesService;
let nextTransactionId = 1;

function insertTransaction(date: string, amount: number, description: string, accountId: number, extra: { type?: string; importBatchId?: number } = {}): number {
  const id = nextTransactionId++;
  db.prepare(
    `INSERT INTO transactions (id, date, amount, description, account_id, type, import_batch_id) VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(id, date, amount, description, accountId, extra.type ?? (amount > 0 ? 'income' : 'expense'), extra.importBatchId ?? null);
  return id;
}

/** Three biweekly paychecks split $500 savings, 10 % joint, rest checking, plus a bonus. */
function insertPaychecks() {
  const ids: number[] = [];
  for (let index = 0; index < 3; index++) {
    const date = addDaysISO('2026-03-06', index * 14);
    ids.push(insertTransaction(date, 500, `ACME INC PAYROLL RBR26112064610${index}`, SAVINGS));
    ids.push(insertTransaction(date, 320, `ACME INC PAYROLL RBR26112064610${index}`, JOINT));
    ids.push(insertTransaction(date, 2380, `ACME INC PAYROLL RBR26112064610${index}`, CHECKING));
  }
  ids.push(insertTransaction('2026-03-25', 1500, 'ACME INC PAYROLL BONUS', CHECKING));
  return ids;
}

const acme: IncomeSourceSaveInput = {
  name: 'Paul salary',
  kind: 'recurring_salary',
  user_id: 1,
  account_id: null,
  amount: 3200,
  frequency: 'biweekly',
  start_date: '2026-01-09',
  end_date: null,
  is_active: 1,
  notes: null,
  employer_name: 'Acme',
  splits: [
    { account_id: SAVINGS, allocation: 'fixed', value: 500 },
    { account_id: JOINT, allocation: 'percent', value: 10 },
    { account_id: CHECKING, allocation: 'remainder', value: null },
  ],
  match_rules: [{ pattern: 'Acme Inc Payroll', match_type: 'prefix' }],
};

describe.skipIf(!sqlite)('income sources on SQLite', () => {
  beforeEach(() => {
    db = new sqlite!.DatabaseSync(':memory:');
    for (const createTableSql of Object.values(CREATE_TABLES)) db.exec(createTableSql);
    db.exec(DEFAULT_DATA.CATEGORIES);
    for (const createIndexSql of CREATE_INDEXES) db.exec(createIndexSql);
    db.exec(`INSERT INTO users (id, display_name, is_primary) VALUES (1, 'Paul', 1)`);
    for (const [id, name, type] of [[CHECKING, 'Checking', 'checking'], [SAVINGS, 'Savings', 'savings'], [JOINT, 'Joint', 'checking'], [OTHER, 'Other', 'checking']] as const) {
      db.prepare(`INSERT INTO accounts (id, name, type, owner_user_id) VALUES (?, ?, ?, 1)`).run(id, name, type);
    }
    nextTransactionId = 1;
    service = new DatabaseService(createTransport(db));
    incomeSources = service.incomeSources;
  });

  it('saves the split and the normalized descriptions with the source, and replaces them on update', async () => {
    const id = await service.addIncomeSource(acme);
    let [source] = await service.getIncomeSources();
    expect(source).toMatchObject({ id, employer_name: 'Acme', amount: 3200 });
    expect(source.splits?.map((split) => [split.account_id, split.allocation, split.value, split.sort_order])).toEqual([
      [SAVINGS, 'fixed', 500, 0],
      [JOINT, 'percent', 10, 1],
      [CHECKING, 'remainder', null, 2],
    ]);
    expect(source.match_rules?.map((rule) => [rule.pattern, rule.match_type])).toEqual([['ACME INC PAYROLL', 'prefix']]);

    await service.updateIncomeSource(id, { ...acme, splits: [{ account_id: CHECKING, allocation: 'remainder', value: null }], match_rules: [] });
    [source] = await service.getIncomeSources();
    expect(source.splits).toHaveLength(1);
    expect(source.match_rules).toEqual([]);
  });

  it('rejects a split without exactly one remainder', () => {
    expect(() => validateIncomeSourceInput({ ...acme, splits: [{ account_id: 1, allocation: 'fixed', value: 10 }] })).toThrow(
      'Invalid direct-deposit split: missingRemainder'
    );
  });

  it('matches the deposits of each payday across the split accounts and keeps a bonus apart', async () => {
    const id = await service.addIncomeSource(acme);
    insertPaychecks();
    insertTransaction('2026-03-06', 3200, 'ACME INC PAYROLL', OTHER); // not one of the split accounts
    insertTransaction('2026-03-10', 12, 'INTEREST', CHECKING);

    const summary = await incomeSources.applyMatching();
    expect(summary).toEqual({ linked: 10, bySource: { [id]: 10 }, changed: 10 });

    const [source] = await service.getIncomeSources();
    const paychecks = await incomeSources.getPaychecks(source, '2026-04-04');
    expect(paychecks.map((paycheck) => [paycheck.pay_date, paycheck.kind, paycheck.received, paycheck.status])).toEqual([
      ['2026-04-03', 'regular', 3200, 'as_expected'],
      ['2026-03-25', 'bonus', 1500, 'extra'],
      ['2026-03-20', 'regular', 3200, 'as_expected'],
      ['2026-03-06', 'regular', 3200, 'as_expected'],
    ]);
    expect(paychecks.find((paycheck) => paycheck.pay_date === '2026-03-20')?.deposits.map((deposit) => deposit.account_id).sort()).toEqual(
      [CHECKING, SAVINGS, JOINT].sort()
    );

    const summaries = await incomeSources.getPaycheckSummaries([source], '2026-03-30');
    expect(summaries[id]).toMatchObject({ regularCount: 3, extraCount: 1, extraTotal: 1500, missingCount: 0 });
  });

  it('compares a paycheck with the shares of the accounts whose data reaches the payday', async () => {
    // $200 of the $3,400 net goes to an account not in this app; the rest is split as the deposits are.
    const id = await service.addIncomeSource({
      ...acme,
      amount: 3400,
      splits: [
        { account_id: SAVINGS, allocation: 'fixed', value: 500 },
        { account_id: JOINT, allocation: 'fixed', value: 320 },
        { account_id: null, allocation: 'fixed', value: 200 },
        { account_id: CHECKING, allocation: 'remainder', value: null },
      ],
    });
    insertPaychecks();
    // The last payday is in checking only: savings and joint were last imported two weeks before.
    db.prepare(`DELETE FROM transactions WHERE date = '2026-04-03' AND account_id IN (?, ?)`).run(SAVINGS, JOINT);
    await incomeSources.applyMatching();
    const [source] = await service.getIncomeSources();
    const newest = async () => (await incomeSources.getPaychecks(source, '2026-04-10'))[0];

    const complete = (await incomeSources.getPaychecks(source, '2026-04-10')).find((paycheck) => paycheck.pay_date === '2026-03-20');
    expect(complete).toMatchObject({ received: 3200, expected: 3400, expectedCovered: 3200, untracked: 200, pending: [], status: 'as_expected' });

    expect(await newest()).toMatchObject({
      pay_date: '2026-04-03',
      received: 2380,
      expectedCovered: 2380,
      status: 'as_expected',
      pending: [
        { account_id: SAVINGS, amount: 500, data_through: '2026-03-20' },
        { account_id: JOINT, amount: 320, data_through: '2026-03-20' },
      ],
    });
    const summaries = await incomeSources.getPaycheckSummaries([source], '2026-04-10');
    expect(summaries[id]).toMatchObject({ missingCount: 0, suggestedAmount: null });
    expect(summaries[id].last?.pending).toHaveLength(2);

    // The day a file was imported says nothing about the paydays since...
    const checkpoint = db.prepare(`INSERT INTO account_data_checkpoints (account_id, data_through, through_source) VALUES (?, ?, ?)`);
    checkpoint.run(SAVINGS, '2026-04-09', 'import_date');
    expect((await newest()).pending).toHaveLength(2);
    // ...a statement that ends after the payday does: the savings share is short now.
    checkpoint.run(SAVINGS, '2026-04-08', 'statement_end');
    expect(await newest()).toMatchObject({
      expectedCovered: 2880,
      difference: -500,
      status: 'below',
      pending: [{ account_id: JOINT, amount: 320, data_through: '2026-03-20' }],
    });
  });

  it('keeps a kind and an exclusion the user chose when it matches again', async () => {
    await service.addIncomeSource(acme);
    const ids = insertPaychecks();
    await incomeSources.applyMatching();
    const [source] = await service.getIncomeSources();

    await incomeSources.setPaycheckKind(source.id, '2026-03-25', 'bonus', 'reimbursement');
    await incomeSources.excludeDeposit(ids[0]);
    await incomeSources.applyMatching();

    const paychecks = await incomeSources.getPaychecks(source, '2026-03-30');
    expect(paychecks.find((paycheck) => paycheck.pay_date === '2026-03-25')?.kind).toBe('reimbursement');
    const first = paychecks.find((paycheck) => paycheck.pay_date === '2026-03-06');
    expect(first?.received).toBe(2700);
    expect(first?.deposits.some((deposit) => deposit.id === ids[0])).toBe(false);
  });

  it('drops a deposit whose row stops being income, is deleted or is undone with its import', async () => {
    await service.addIncomeSource(acme);
    const ids = insertPaychecks();
    db.exec(`INSERT INTO import_batches (id, source) VALUES (7, 'csv')`);
    db.prepare('UPDATE transactions SET import_batch_id = 7 WHERE id = ?').run(ids[2]);
    await incomeSources.applyMatching();
    const linked = () => Number((db.prepare('SELECT COUNT(*) AS n FROM income_source_deposits').get() as { n: number }).n);
    expect(linked()).toBe(10);

    db.prepare(`UPDATE transactions SET type = 'transfer' WHERE id = ?`).run(ids[1]);
    const [source] = await service.getIncomeSources();
    expect((await incomeSources.getPaychecks(source, '2026-03-30')).find((p) => p.pay_date === '2026-03-06')?.received).toBe(2880);

    await service.deleteTransaction(ids[0]);
    expect(linked()).toBe(9);
    await incomeSources.cleanupForImportBatch(7);
    db.prepare('DELETE FROM transactions WHERE import_batch_id = 7').run();
    expect(linked()).toBe(8);
    await incomeSources.applyMatching(); // prunes the row that became a transfer
    expect(linked()).toBe(7);
  });

  it('previews the rows a description would claim in the split accounts', async () => {
    insertPaychecks();
    insertTransaction('2026-03-06', 3200, 'ACME INC PAYROLL', OTHER);
    const rows = await incomeSources.previewMatches({ rules: [{ pattern: 'acme inc payroll', match_type: 'prefix' }], accountIds: [CHECKING] });
    expect(rows.map((row) => row.date)).toEqual(['2026-04-03', '2026-03-25', '2026-03-20', '2026-03-06']);
    expect(await incomeSources.previewMatches({ rules: [{ pattern: '  ', match_type: 'prefix' }] })).toEqual([]);
  });

  it('leaves deposits taken off a source out of its preview, as matching does', async () => {
    const id = await service.addIncomeSource(acme);
    const ids = insertPaychecks();
    await incomeSources.applyMatching();
    await incomeSources.excludeDeposit(ids[2]);
    const rows = await incomeSources.previewMatches({ rules: acme.match_rules!, accountIds: [CHECKING, SAVINGS, JOINT], sourceId: id });
    expect(rows.some((row) => row.id === ids[2])).toBe(false);
    expect(rows).toHaveLength(9);
  });

  it('reads rules back normalized, so a pattern copied by the migration still matches', async () => {
    const id = await service.addIncomeSource({ ...acme, match_rules: [] });
    db.prepare("INSERT INTO income_source_match_rules (income_source_id, pattern, match_type) VALUES (?, 'ACME INC PAYROLL RBR2611', 'prefix')").run(id);
    const [source] = await service.getIncomeSources();
    expect(source.match_rules?.[0].pattern).toBe('ACME INC PAYROLL');
    insertPaychecks();
    expect((await incomeSources.applyMatching()).linked).toBe(10);
  });

  it('totals deposits in the default currency', async () => {
    const id = await service.addIncomeSource(acme);
    db.exec("UPDATE accounts SET currency = 'EUR' WHERE id = 2");
    db.exec("INSERT INTO exchange_rates (currency, rate) VALUES ('EUR', 1.1)");
    insertPaychecks();
    await incomeSources.applyMatching();
    const [source] = await service.getIncomeSources();
    const paycheck = (await incomeSources.getPaychecks(source, '2026-03-10')).find((candidate) => candidate.pay_date === '2026-03-06');
    // 500 EUR on savings counts as 550 in the default currency.
    expect(paycheck?.received).toBe(3250);
    expect(paycheck?.deposits.find((deposit) => deposit.account_id === SAVINGS)).toMatchObject({ amount: 500, account_currency: 'EUR' });
    expect(id).toBeGreaterThan(0);
  });

  it('detects a payroll of the last year from the employer name and proposes its split', async () => {
    const recent = addDaysISO(new Date().toISOString().slice(0, 10), -60);
    for (let index = 0; index < 3; index++) {
      const date = addDaysISO(recent, index * 14);
      insertTransaction(date, 2950, 'ACH DEPOSIT EATON CORPORATIO PAYROLL', JOINT);
    }
    const [best] = await incomeSources.detectPayroll({ employerName: 'Eaton Corporation', expectedNet: 2950 });
    expect(best).toMatchObject({ pattern: 'EATON CORPORATIO PAYROLL', match_type: 'contains', frequency: 'biweekly', employerMatched: true });
    expect(best.splits).toEqual([{ account_id: JOINT, allocation: 'remainder', value: null, averageAmount: 2950 }]);
  });

  it('counts a deposit once in received income when a linked account and a salary split overlap', async () => {
    await service.addIncomeSource(acme);
    await service.addIncomeSource({
      name: 'Checking deposits',
      kind: 'linked_account',
      user_id: 1,
      account_id: CHECKING,
      amount: null,
      frequency: null,
      start_date: null,
      end_date: null,
      is_active: 1,
      notes: null,
    });
    insertPaychecks();
    insertTransaction('2026-03-12', 40, 'VENMO FROM SAM', CHECKING);
    await incomeSources.applyMatching();

    const status = await service.getBudgetStatus({ type: 'month', key: '2026-03' });
    // March: 2 × 3200 paychecks + 1500 bonus + 40 on the linked account, each once.
    expect(status.actualLinkedIncome).toBe(6400 + 1500 + 40);
    expect(status.extraIncome).toBe(1500);
  });

  it('writes the deposit links as single atomic batches and nothing when nothing changed', async () => {
    await service.addIncomeSource(acme);
    insertPaychecks();
    const statements: string[] = [];
    const batches: Array<{ sql: string; sets: number; useTransaction?: boolean }> = [];
    const recording = new IncomeSourcesService({
      query: async (sql: string, parameters?: unknown[]) => {
        statements.push(sql);
        return db.prepare(sql).all(...bind(parameters)) as any[];
      },
      batchQueryReturning: async (sql: string, parameterSets: any[][] = [], options?: { useTransaction?: boolean }) => {
        batches.push({ sql, sets: parameterSets.length, useTransaction: options?.useTransaction });
        const statement = db.prepare(sql);
        db.exec('BEGIN');
        for (const parameters of parameterSets) statement.run(...bind(parameters));
        db.exec('COMMIT');
        return [];
      },
    });
    await recording.applyMatching();
    // No transaction is left open between worker messages (another caller's would collide with it).
    expect(statements).not.toContain('BEGIN TRANSACTION');
    expect(batches).toEqual([{ sql: INCOME_SOURCE_QUERIES.UPSERT_LINK, sets: 10, useTransaction: true }]);

    // Nothing new: the next run writes nothing at all.
    batches.length = 0;
    await recording.applyMatching();
    expect(batches).toEqual([]);
  });
});
