/**
 * Statement balances against a real SQLite database (Node's built-in
 * node:sqlite), so the statements themselves run: the cumulative sums a check
 * is built from, the date boundaries of a period, the one-per-day rule, the
 * loan ledger's own rows and the upgrade of an older database.
 * Skips when node:sqlite is unavailable.
 */
import { describe, expect, it } from 'vitest';

import { CREATE_INDEXES, CREATE_TABLES, MIGRATIONS } from '../../public/database-schema.js';
import { createTransport, sqlite, type SqliteDatabase } from '../test/nodeSqlite';
import { DatabaseService } from './databaseService';
import { STATEMENT_BALANCE_ERRORS } from './databaseServiceStatementBalances';
import { LOAN_QUERIES } from './sqlQueriesLoans';

const CHECKING = 1;
const CARD = 2;
const RETIREMENT = 3;
const TODAY = '2026-12-05';

function setup() {
  const db = new sqlite!.DatabaseSync(':memory:');
  for (const sql of Object.values(CREATE_TABLES)) db.exec(sql);
  for (const sql of CREATE_INDEXES) db.exec(sql);
  db.exec(`
    INSERT INTO users (id, display_name) VALUES (1, 'Alex');
    INSERT INTO accounts (id, name, type, owner_user_id, opening_balance, opening_balance_date) VALUES
      (${CHECKING}, 'Checking', 'checking', 1, 0, NULL),
      (${CARD}, 'Card', 'credit', 1, 0, NULL),
      (${RETIREMENT}, '401k', 'retirement', 1, 0, NULL);
    INSERT INTO transactions (id, date, amount, description, account_id, type, transaction_hash, is_excluded) VALUES
      (1, '2026-08-15', -900, 'Years of history the app only partly holds', ${CHECKING}, 'expense', 'h1', 0),
      (2, '2026-09-30', 2500, 'Payroll on the statement day', ${CHECKING}, 'income', 'h2', 0),
      (3, '2026-10-01', -1200, 'Rent', ${CHECKING}, 'expense', 'h3', 0),
      (4, '2026-10-14', -89.45, 'Groceries', ${CHECKING}, 'expense', 'h4', 0),
      (5, '2026-10-31', 2500, 'Payroll', ${CHECKING}, 'income', 'h5', 0),
      (6, '2026-10-31', -20, 'Excluded from reports, still spent', ${CHECKING}, 'expense', 'h6', 1),
      (7, '2026-11-03', -64.1, 'After the October statement', ${CHECKING}, 'expense', 'h7', 0),
      (8, '2026-10-10', -50, 'Dinner', ${CARD}, 'expense', 'h8', 0);
  `);
  const transport = createTransport(db);
  const service = new DatabaseService(transport);
  const all = (sql: string, ...parameters: unknown[]) => db.prepare(sql).all(...parameters) as any[];
  return { db, transport, service, statements: service.statementBalances, all };
}

describe.skipIf(!sqlite)('statement balances on SQLite', () => {
  it('gives the overview the same checks as each account on its own, with the months of its transactions', async () => {
    const { db, statements } = setup();
    db.exec(`
      UPDATE accounts SET opening_balance = 100, opening_balance_date = '2026-09-01' WHERE id = ${CHECKING};
      UPDATE accounts SET is_active = 0 WHERE id = ${CARD};
    `);
    for (const [account_id, as_of_date, balance] of [
      [CHECKING, '2026-09-30', 2600], [CHECKING, '2026-10-31', 3790.55], [CHECKING, '2026-11-30', 1], [CARD, '2026-10-31', -50], [RETIREMENT, '2026-10-31', 9000],
    ] as const) await statements.add({ account_id, as_of_date, balance }, TODAY);

    const data = await statements.getReconciliationData();
    // Valued accounts have nothing to reconcile.
    expect(data.map((account) => account.account_id)).toEqual([CHECKING, CARD]);
    for (const account of data) expect(account.entries).toEqual(await statements.listForAccount(account.account_id));
    expect(data[0].entries.map((entry) => entry.check.status)).toEqual(['difference', 'reconciled', 'reconciled']);
    expect(data[0]).toMatchObject({ hasOpening: true, opening_balance_date: '2026-09-01', is_active: true });
    expect(data[1]).toMatchObject({ hasOpening: false, is_active: false });
    expect(data[0].activity).toEqual([
      { month: '2026-08', count: 1, first_date: '2026-08-15', last_date: '2026-08-15' },
      { month: '2026-09', count: 1, first_date: '2026-09-30', last_date: '2026-09-30' },
      { month: '2026-10', count: 4, first_date: '2026-10-01', last_date: '2026-10-31' },
      { month: '2026-11', count: 1, first_date: '2026-11-03', last_date: '2026-11-03' },
    ]);
  });

  it('checks each statement against the one before it and the transactions between them', async () => {
    const { service, statements } = setup();
    await statements.add({ account_id: CHECKING, as_of_date: '2026-09-30', balance: 4210.55 }, TODAY);
    // September 30 + (-1200 - 89.45 + 2500 - 20) = 5401.10
    await statements.add({ account_id: CHECKING, as_of_date: '2026-10-31', balance: 5401.1, note: ' October statement ' }, TODAY);
    // 5401.10 - 64.10 = 5337.00, but the statement says 5300: 37 less than the rows explain.
    await statements.add({ account_id: CHECKING, as_of_date: '2026-11-30', balance: 5300 }, TODAY);

    const entries = await statements.listForAccount(CHECKING);
    expect(entries.map((entry) => [entry.as_of_date, entry.check.status])).toEqual([
      ['2026-11-30', 'difference'],
      ['2026-10-31', 'reconciled'],
      ['2026-09-30', 'baseline'],
    ]);
    expect(entries[0].check).toMatchObject({ expected: 5337, difference: -37, transactionCount: 1 });
    expect(entries[1]).toMatchObject({ source: 'manual', note: 'October statement', import_batch_id: null });
    expect(entries[1].check).toEqual({
      status: 'reconciled',
      expected: 5401.1,
      difference: 0,
      from: { kind: 'statement', date: '2026-09-30', balance: 4210.55 },
      // The statement-day payroll of September belongs to September; the excluded row counts.
      transactionCount: 4,
    });

    // The newest statement is also where the current balance counts from, whatever the checks say.
    const balance = (await service.getAccountBalances()).find((row) => row.accountId === CHECKING);
    expect(balance).toMatchObject({ balance: 5300, source: 'statement', anchorDate: '2026-11-30', startingBalanceMissing: false });
  });

  it('lists the transactions of a period with the balance after each', async () => {
    const { statements } = setup();
    await statements.add({ account_id: CHECKING, as_of_date: '2026-09-30', balance: 4210.55 }, TODAY);
    await statements.add({ account_id: CHECKING, as_of_date: '2026-10-31', balance: 5401.1 }, TODAY);
    const [october, september] = await statements.listForAccount(CHECKING);

    const period = await statements.getPeriodTransactions(october);
    expect(period.truncated).toBe(false);
    expect(period.rows.map((row) => [row.id, row.runningBalance])).toEqual([
      [3, 3010.55],
      [4, 2921.1],
      [5, 5421.1],
      [6, 5401.1],
    ]);
    // A starting point was compared with nothing.
    expect(await statements.getPeriodTransactions(september)).toEqual({ rows: [], truncated: false });
  });

  it('counts a period from the opening balance date when that is the nearer starting point', async () => {
    const { db, statements } = setup();
    db.exec(`UPDATE accounts SET opening_balance = 1000, opening_balance_date = '2026-10-01' WHERE id = ${CHECKING}`);
    await statements.add({ account_id: CHECKING, as_of_date: '2026-10-31', balance: 2190.55 }, TODAY);

    const [entry] = await statements.listForAccount(CHECKING);
    expect(entry.check).toMatchObject({
      status: 'reconciled',
      from: { kind: 'opening', date: '2026-10-01', balance: 1000 },
      transactionCount: 4,
    });
    const period = await statements.getPeriodTransactions(entry);
    // Rows on the opening day count; rows before it do not.
    expect(period.rows.map((row) => row.id)).toEqual([3, 4, 5, 6]);
    expect(period.rows.at(-1)?.runningBalance).toBe(2190.55);
  });

  it('keeps one balance per account and day, and refuses what is not a real balance', async () => {
    const { statements, all } = setup();
    const id = await statements.add({ account_id: CHECKING, as_of_date: '2026-10-31', balance: 100 }, TODAY);

    await expect(statements.add({ account_id: CHECKING, as_of_date: '2026-10-31', balance: 200 }, TODAY)).rejects.toThrow(
      STATEMENT_BALANCE_ERRORS.dateTaken
    );
    await expect(statements.add({ account_id: CHECKING, as_of_date: '2026-12-06', balance: 1 }, TODAY)).rejects.toThrow(
      STATEMENT_BALANCE_ERRORS.dateInFuture
    );
    await expect(statements.add({ account_id: CHECKING, as_of_date: '2026-02-30', balance: 1 }, TODAY)).rejects.toThrow(
      STATEMENT_BALANCE_ERRORS.dateInvalid
    );
    await expect(statements.add({ account_id: CHECKING, as_of_date: '2026-10-01', balance: Number.NaN }, TODAY)).rejects.toThrow(
      STATEMENT_BALANCE_ERRORS.amountInvalid
    );
    await expect(statements.add({ account_id: Number.NaN, as_of_date: '2026-10-01', balance: 1 }, TODAY)).rejects.toThrow(
      STATEMENT_BALANCE_ERRORS.accountRequired
    );
    // The same day on another account is fine.
    await statements.add({ account_id: CARD, as_of_date: '2026-10-31', balance: -50 }, TODAY);

    const other = await statements.add({ account_id: CHECKING, as_of_date: '2026-11-30', balance: 300 }, TODAY);
    await expect(statements.update(other, { as_of_date: '2026-10-31', balance: 300 }, TODAY)).rejects.toThrow(
      STATEMENT_BALANCE_ERRORS.dateTaken
    );
    await expect(statements.update(9999, { as_of_date: '2026-10-30', balance: 1 }, TODAY)).rejects.toThrow(
      STATEMENT_BALANCE_ERRORS.notFound
    );

    await statements.update(id, { as_of_date: '2026-10-30', balance: 123.456, note: 'fixed' }, TODAY);
    expect(all('SELECT as_of_date, balance, note, source FROM account_balance_snapshots WHERE id = ?', id)).toEqual([
      { as_of_date: '2026-10-30', balance: 123.46, note: 'fixed', source: 'manual' },
    ]);

    await statements.remove(id);
    expect((await statements.listForAccount(CHECKING)).map((entry) => entry.id)).toEqual([other]);
  });

  it('makes an edited import balance the user’s own', async () => {
    const { db, statements, all } = setup();
    db.exec(`INSERT INTO import_batches (id, source, file_name, total_rows) VALUES (7, 'csv', 'october.qfx', 4)`);
    db.exec(
      `INSERT INTO account_balance_snapshots (id, account_id, as_of_date, balance, source, import_batch_id) VALUES (40, ${CHECKING}, '2026-10-31', 5401.1, 'import', 7)`
    );
    expect(await statements.listForAccount(CHECKING)).toMatchObject([
      { id: 40, source: 'import', import_batch_id: 7, import_file_name: 'october.qfx' },
    ]);

    await statements.update(40, { as_of_date: '2026-10-31', balance: 5400 }, TODAY);
    expect(all('SELECT source, import_batch_id FROM account_balance_snapshots WHERE id = 40')).toEqual([
      { source: 'manual', import_batch_id: null },
    ]);
    // Undoing that import no longer takes it.
    await statements.cleanupForImportBatch(7);
    expect(await statements.listForAccount(CHECKING)).toHaveLength(1);
  });

  it('does not check a valued account, and answers nothing for an account that does not exist', async () => {
    const { statements } = setup();
    await statements.add({ account_id: RETIREMENT, as_of_date: '2026-09-30', balance: 86000 }, TODAY);
    await statements.add({ account_id: RETIREMENT, as_of_date: '2026-10-31', balance: 87400 }, TODAY);

    expect((await statements.listForAccount(RETIREMENT)).map((entry) => entry.check.status)).toEqual(['notChecked', 'notChecked']);
    expect(await statements.listForAccount(999)).toEqual([]);
    expect(await statements.listForAccount(Number.NaN)).toEqual([]);
  });

  it('keeps the loan ledger’s balances apart from statements', async () => {
    const { transport, statements, all } = setup();
    await statements.add({ account_id: CARD, as_of_date: '2026-09-30', balance: 0 }, TODAY);
    // The ledger writes its figure for a day, and again later that day.
    await transport.query(LOAN_QUERIES.UPSERT_ACCOUNT_SNAPSHOT, [CARD, '2026-10-20', -4000, 'Loan: Furnace']);
    await transport.query(LOAN_QUERIES.UPSERT_ACCOUNT_SNAPSHOT, [CARD, '2026-10-20', -3800, 'Loan: Furnace']);
    await statements.add({ account_id: CARD, as_of_date: '2026-10-31', balance: -50 }, TODAY);
    // A statement the user entered for a day is not overwritten by the ledger.
    await transport.query(LOAN_QUERIES.UPSERT_ACCOUNT_SNAPSHOT, [CARD, '2026-10-31', -3700, 'Loan: Furnace']);

    expect(all(`SELECT as_of_date, balance, source FROM account_balance_snapshots WHERE account_id = ${CARD} ORDER BY as_of_date`)).toEqual([
      { as_of_date: '2026-09-30', balance: 0, source: 'manual' },
      { as_of_date: '2026-10-20', balance: -3800, source: 'loan' },
      { as_of_date: '2026-10-31', balance: -50, source: 'manual' },
    ]);
    const byDate = new Map((await statements.listForAccount(CARD)).map((entry) => [entry.as_of_date, entry.check]));
    expect(byDate.get('2026-10-20')?.status).toBe('notChecked');
    // October is checked against September, straight past the ledger's row.
    expect(byDate.get('2026-10-31')).toMatchObject({ status: 'reconciled', from: { kind: 'statement', date: '2026-09-30' } });
  });

  it('removes an account’s balances with the account, foreign keys or not', async () => {
    const { db, service, statements, all } = setup();
    db.exec('PRAGMA foreign_keys = OFF');
    await statements.add({ account_id: CARD, as_of_date: '2026-10-31', balance: -50 }, TODAY);
    await statements.add({ account_id: CHECKING, as_of_date: '2026-10-31', balance: 10 }, TODAY);
    db.exec(`DELETE FROM transactions WHERE account_id = ${CARD}`);

    await service.deleteAccount(CARD);
    expect(all('SELECT account_id FROM account_balance_snapshots')).toEqual([{ account_id: CHECKING }]);
  });
  it('keeps the balances of an account whose delete the database refuses', async () => {
    const { db, service, statements, all } = setup();
    // A new database enforces foreign keys: an account with transactions cannot go.
    db.exec('PRAGMA foreign_keys = ON');
    await statements.add({ account_id: CARD, as_of_date: '2026-10-31', balance: -50 }, TODAY);

    await expect(service.deleteAccount(CARD)).rejects.toThrow();
    expect(all('SELECT account_id FROM account_balance_snapshots')).toEqual([{ account_id: CARD }]);
  });
});

describe.skipIf(!sqlite)('schema v12 upgrade on SQLite', () => {
  /** The table as version 11 had it, with what an older build could have written. */
  function version11(): SqliteDatabase {
    const db = new sqlite!.DatabaseSync(':memory:');
    db.exec(`
      CREATE TABLE account_balance_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id INTEGER NOT NULL,
        as_of_date DATE NOT NULL,
        balance REAL NOT NULL,
        note TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (account_id, as_of_date)
      );
      INSERT INTO account_balance_snapshots (account_id, as_of_date, balance, note) VALUES
        (1, '2026-01-31', 15000, 'Statement balance'),
        (2, '2026-02-10', -18250.5, 'Loan: Auto loan'),
        (2, '2026-01-01', -20000, 'Opening principal'),
        (3, '2026-03-01', 10, NULL);
    `);
    return db;
  }

  it('adds the two columns and marks what the loan ledger wrote, once', () => {
    const db = version11();
    const v12 = MIGRATIONS.find((migration: { version: number }) => migration.version === 12)!;
    const run = () => {
      for (const statement of v12.statements as Array<string | { op: string; table: string; column: string; ddl: string }>) {
        if (typeof statement === 'string') {
          db.exec(statement);
          continue;
        }
        // What the worker's addColumn does: skipped when the column exists.
        const columns = db.prepare(`PRAGMA table_info(${statement.table})`).all() as Array<{ name: string }>;
        if (!columns.some((column) => column.name === statement.column)) {
          db.exec(`ALTER TABLE ${statement.table} ADD COLUMN ${statement.ddl}`);
        }
      }
    };
    run();
    run(); // idempotent

    expect(db.prepare('SELECT account_id, as_of_date, source, import_batch_id FROM account_balance_snapshots ORDER BY id').all()).toEqual([
      { account_id: 1, as_of_date: '2026-01-31', source: 'manual', import_batch_id: null },
      { account_id: 2, as_of_date: '2026-02-10', source: 'loan', import_batch_id: null },
      { account_id: 2, as_of_date: '2026-01-01', source: 'manual', import_batch_id: null },
      { account_id: 3, as_of_date: '2026-03-01', source: 'manual', import_batch_id: null },
    ]);

    // An upgraded database and a fresh one have the same columns.
    const fresh = new sqlite!.DatabaseSync(':memory:');
    fresh.exec(CREATE_TABLES.ACCOUNT_BALANCE_SNAPSHOTS);
    const names = (database: SqliteDatabase) =>
      (database.prepare('PRAGMA table_info(account_balance_snapshots)').all() as Array<{ name: string }>).map((column) => column.name);
    expect(names(db)).toEqual(names(fresh));
    // The CHECK holds on the upgraded table too.
    expect(() => db.exec(`INSERT INTO account_balance_snapshots (account_id, as_of_date, balance, source) VALUES (9, '2026-01-01', 1, 'bank')`)).toThrow();
  });
});
