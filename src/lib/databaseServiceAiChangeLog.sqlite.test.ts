/**
 * The AI change log against a real SQLite database (Node's built-in
 * node:sqlite): the journal triggers the worker installs, recording through
 * the real write paths of DatabaseService, and the undo. The central check is
 * a full dump of every table before a change and after its undo: they must be
 * identical. Skips with a reason when node:sqlite is unavailable.
 */
import { describe, expect, it } from 'vitest';

import {
  JOURNAL_EXCLUDED_TABLES,
  buildJournalSetupStatements,
  isJournaledTable,
  journalScopeStatements,
  quoteIdentifier,
} from '../../public/database-change-journal.js';
import { CREATE_INDEXES, CREATE_TABLES } from '../../public/database-schema.js';
import { DatabaseService, type DatabaseWorkerTransport } from './databaseService';
import { AI_CHANGE_LOG_MAX_SETS, AiChangeLogError } from './databaseServiceAiChangeLog';
import type { AiChangeSetMeta } from '../types/aiChangeLog';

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

interface TestTransport extends DatabaseWorkerTransport {
  setJournal(changeSetId: number | null): void;
}

/**
 * A transport that behaves like one page's connection to the worker: while a
 * journal id is set, the scope is set around each statement it sends and
 * cleared right after, exactly as the worker does per queued request.
 */
function createTransport(db: SqliteDatabase): TestTransport {
  let journalId: number | null = null;
  const run = <T>(action: () => T): T => {
    const scope = journalId === null ? null : journalScopeStatements(journalId);
    if (scope) db.exec(scope.begin);
    try {
      return action();
    } finally {
      if (scope) db.exec(scope.end);
    }
  };
  const query = async (sql: string, parameters: unknown[] = []) => run(() => db.prepare(sql).all(...bind(parameters)) as any[]);
  return {
    query,
    queryWithTimeout: query,
    batchQueryReturning: async (sql: string, parameterSets: unknown[][] = []) =>
      run(() => {
        const statement = db.prepare(sql);
        return parameterSets.map((parameters) => statement.all(...bind(parameters)));
      }),
    exec: async (sql: string) => run(() => db.exec(sql)),
    setJournal: (changeSetId: number | null) => {
      journalId = changeSetId;
    },
  } as unknown as TestTransport;
}

/** What the worker's installChangeJournal does on every open. */
function installJournal(db: SqliteDatabase): void {
  db.exec('PRAGMA recursive_triggers = ON');
  const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>)
    .map((row) => row.name)
    .filter(isJournaledTable);
  const tables = names.map((name) => ({
    name,
    columns: db.prepare(`PRAGMA table_info(${quoteIdentifier(name)})`).all() as Array<{ name: string; type: string; pk: number }>,
  }));
  for (const statement of buildJournalSetupStatements(tables)) {
    db.exec(statement);
  }
}

function setup(options: { foreignKeys?: boolean } = {}) {
  const db = new sqlite!.DatabaseSync(':memory:');
  // Reopened databases run with foreign keys off; a database created in this session has them on.
  db.exec(`PRAGMA foreign_keys = ${options.foreignKeys ? 'ON' : 'OFF'}`);
  for (const sql of Object.values(CREATE_TABLES)) db.exec(sql);
  for (const sql of CREATE_INDEXES) db.exec(sql);
  db.exec(`
    INSERT INTO users (id, display_name) VALUES (1, 'Avery');
    INSERT INTO accounts (id, name, type, owner_user_id, currency) VALUES
      (1, 'Rewards Visa', 'credit', 1, 'USD'), (2, 'Checking', 'checking', 1, 'USD');
    INSERT INTO categories (id, name, color, type) VALUES (1, 'Travel', '#111111', 'expense'), (2, 'Dining', '#222222', 'expense');
    INSERT INTO companies (id, name) VALUES (1, 'CityRide');
    INSERT INTO trips (id, name, trip_category, status, start_date, end_date, expense_mode) VALUES
      (1, 'Client Summit', 'business', 'completed', '2026-03-09', '2026-03-13', 'mixed');
    INSERT INTO transactions (id, date, amount, description, comment, account_id, category_id, company_id, trip_id, type, transaction_hash, transfer_group_id) VALUES
      (1, '2026-03-09', -28.12, 'CITYRIDE TRIP', NULL, 1, 1, 1, 1, 'expense', 'h1', NULL),
      (2, '2026-03-10', -6, 'CITYRIDE TIP', NULL, 1, NULL, NULL, NULL, 'expense', 'h2', NULL),
      (3, '2026-03-10', -96.4, 'HARBORLIGHT TRATTORIA', 'Client dinner', 1, 2, NULL, 1, 'expense', 'h3', NULL),
      (4, '2026-03-12', -500, 'CARD PAYMENT', NULL, 2, NULL, NULL, NULL, 'transfer', 'h4', 'pair-1'),
      (5, '2026-03-12', 500, 'PAYMENT THANK YOU', NULL, 1, NULL, NULL, NULL, 'transfer', 'h5', 'pair-1');
    INSERT INTO trip_expense_allocations (transaction_id, trip_id, business_amount, status) VALUES (1, 1, 28.12, 'submitted'), (3, 1, 96.4, 'pending');
    INSERT INTO app_metadata (key, value) VALUES ('notifications.lastScan', '"2026-03-01"');
  `);
  installJournal(db);
  const transport = createTransport(db);
  return { db, transport, service: new DatabaseService(transport) };
}

/** Every user row of the database, so "nothing changed" can be asserted on all of it at once. */
function dump(db: SqliteDatabase): Record<string, unknown[]> {
  const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>)
    .map((row) => row.name)
    .filter((name) => name !== 'ai_change_sets' && name !== 'ai_change_entries');
  return Object.fromEntries(
    names.map((name) => [name, db.prepare(`SELECT rowid AS __rowid, * FROM ${quoteIdentifier(name)} ORDER BY rowid`).all()])
  );
}

const meta = (toolName: string): AiChangeSetMeta => ({ source: 'tool', toolName, toolCallId: `call-${toolName}`, messageId: 'message-1', argumentsJson: '{}' });

const count = (db: SqliteDatabase, sql: string) => Number((db.prepare(sql).get() as { n: number }).n);

describe.skipIf(!sqlite).each([{ foreignKeys: false }, { foreignKeys: true }])(
  'AI change log on SQLite (foreign keys $foreignKeys)',
  ({ foreignKeys }) => {
    /** Runs `action` as an AI tool would, undoes it, and requires the database to be exactly as before. */
    async function expectUndoRestores(
      context: ReturnType<typeof setup>,
      toolName: string,
      action: () => Promise<unknown>
    ) {
      const { db, service } = context;
      const before = dump(db);
      const { changeSet } = await service.aiChangeLog.run(meta(toolName), action);
      expect(changeSet, `${toolName} recorded nothing`).not.toBeNull();
      expect(dump(db), `${toolName} changed nothing`).not.toEqual(before);

      const result = await service.aiChangeLog.undo(changeSet!.id);
      expect(result).toMatchObject({ status: 'undone', skipped: [], dependents: [] });
      expect(dump(db)).toEqual(before);
      // The entries are gone, the set stays as a record of what happened.
      expect(count(db, `SELECT COUNT(*) AS n FROM ai_change_entries WHERE change_set_id = ${changeSet!.id}`)).toBe(0);
      expect(result.changeSet).toMatchObject({ status: 'undone', undoResult: { reverted: changeSet!.entryCount, skipped: [] } });
      return changeSet!;
    }

    it('undoes a created transaction', async () => {
      const context = setup({ foreignKeys });
      const changeSet = await expectUndoRestores(context, 'create_transaction', () =>
        context.service.addTransaction({
          date: '2026-03-11', amount: -19.75, description: 'UNION SQUARE GIFTS', comment: null, account_id: 1,
          card_id: null, category_id: null, company_id: null, project_id: null, trip_id: null, type: 'expense',
        })
      );
      expect(changeSet).toMatchObject({
        source: 'tool',
        toolName: 'create_transaction',
        toolCallId: 'call-create_transaction',
        messageId: 'message-1',
        status: 'applied',
        summary: [{ table: 'transactions', inserted: 1, updated: 0, deleted: 0 }],
      });
    });

    it('undoes an updated transaction, the other leg of its transfer and its trip split included', async () => {
      const context = setup({ foreignKeys });
      // Changing the type away from transfer clears the pair on both legs.
      const transfer = await expectUndoRestores(context, 'update_transaction', () =>
        context.service.updateTransaction(4, { type: 'expense', description: 'CARD PAYMENT (fee)', amount: -505 })
      );
      expect(transfer.summary).toEqual([{ table: 'transactions', inserted: 0, updated: 2, deleted: 0 }]);

      // Taking a row off its trip prunes its business split.
      const offTrip = await expectUndoRestores(context, 'update_transaction', () => context.service.updateTransaction(3, { trip_id: null }));
      expect(offTrip.summary).toEqual([
        { table: 'transactions', inserted: 0, updated: 1, deleted: 0 },
        { table: 'trip_expense_allocations', inserted: 0, updated: 0, deleted: 1 },
      ]);
    });

    it('undoes a deleted transaction together with everything that went with it', async () => {
      const context = setup({ foreignKeys });
      const changeSet = await expectUndoRestores(context, 'delete_transaction', () => context.service.deleteTransaction(1));
      expect(changeSet.summary).toContainEqual({ table: 'transactions', inserted: 0, updated: 0, deleted: 1 });
      expect(changeSet.summary).toContainEqual({ table: 'trip_expense_allocations', inserted: 0, updated: 0, deleted: 1 });
      // The transaction is back under its own id.
      expect(context.db.prepare('SELECT id, description FROM transactions WHERE id = 1').get()).toEqual({ id: 1, description: 'CITYRIDE TRIP' });
    });

    it('undoes applied classifications, the category and company they created included', async () => {
      const context = setup({ foreignKeys });
      const changeSet = await expectUndoRestores(context, 'apply_transaction_classifications', () =>
        context.service.applyTransactionClassifications([
          { transactionId: 2, categoryName: 'Tips', categoryType: 'expense', companyName: 'CityRide Tips' },
          { transactionId: 3, categoryId: 1 },
        ])
      );
      expect(changeSet.summary).toEqual([
        { table: 'categories', inserted: 1, updated: 0, deleted: 0 },
        { table: 'companies', inserted: 1, updated: 0, deleted: 0 },
        { table: 'transactions', inserted: 0, updated: 2, deleted: 0 },
      ]);
    });

    it('undoes several changes to the same row made by one call', async () => {
      const context = setup({ foreignKeys });
      const changeSet = await expectUndoRestores(context, 'set_transaction_note', async () => {
        await context.service.setTransactionComment(2, 'first');
        await context.service.setTransactionComment(2, 'second');
        await context.service.setTransactionCategory(2, 1);
      });
      // Three entries, one distinct row.
      expect(changeSet.entryCount).toBe(3);
      expect(changeSet.summary).toEqual([{ table: 'transactions', inserted: 0, updated: 1, deleted: 0 }]);
    });

    it('undoes what a tool pack statement did, a row displaced by REPLACE included', async () => {
      const context = setup({ foreignKeys });
      await expectUndoRestores(context, 'pack_tool', async () => {
        await context.transport.query("INSERT OR REPLACE INTO companies (id, name) VALUES (1, 'CityRide Inc.')");
        await context.transport.query('UPDATE transactions SET is_flagged = CASE WHEN ? THEN 1 ELSE 0 END WHERE id = ?', [true, 2]);
        await context.transport.query('DELETE FROM transactions WHERE id = ?', [5]);
      });
    });

    it('undoes rows of a table whose key is not a rowid alias', async () => {
      const context = setup({ foreignKeys });
      context.db.exec(`
        INSERT INTO transaction_details (id, kind, title, details_json) VALUES (1, 'purchase_receipt', 'Ride receipt', '{"version":1,"fields":[]}');
        INSERT INTO transaction_detail_links (detail_id, transaction_id, role) VALUES (1, 1, 'Fare'), (1, 2, 'Tip');
      `);
      await expectUndoRestores(context, 'pack_tool', async () => {
        await context.transport.query('DELETE FROM transaction_detail_links WHERE transaction_id = ?', [2]);
        await context.transport.query("UPDATE transaction_detail_links SET role = 'Trip fare' WHERE transaction_id = 1");
        await context.transport.query("INSERT INTO transaction_detail_links (detail_id, transaction_id, role) VALUES (1, 3, 'Other')");
      });
    });

    it('leaves a row alone that was changed again afterwards, and puts the rest back', async () => {
      const { db, service } = setup({ foreignKeys });
      const { changeSet } = await service.aiChangeLog.run(meta('set_transaction_note'), async () => {
        await service.setTransactionComment(2, 'Tip for the airport ride');
        await service.setTransactionCategory(3, 1);
      });

      // The user edits one of the two rows after the assistant did.
      await service.setTransactionComment(2, 'Tip - reimbursed');

      const result = await service.aiChangeLog.undo(changeSet!.id);
      expect(result.status).toBe('partly_undone');
      expect(result.reverted).toBe(1);
      expect(result.skipped).toEqual([{ table: 'transactions', op: 'update', rowId: 2 }]);
      // The user's edit stands; the other row is back.
      expect(db.prepare('SELECT comment FROM transactions WHERE id = 2').get()).toEqual({ comment: 'Tip - reimbursed' });
      expect(db.prepare('SELECT category_id FROM transactions WHERE id = 3').get()).toEqual({ category_id: 2 });
      expect(result.changeSet.status).toBe('partly_undone');
      // A set is undone once.
      await expect(service.aiChangeLog.undo(changeSet!.id)).rejects.toMatchObject({ code: 'ALREADY_UNDONE' });
    });

    it('touches nothing when every row was changed again', async () => {
      const { db, service } = setup({ foreignKeys });
      const { changeSet } = await service.aiChangeLog.run(meta('set_transaction_note'), () => service.setTransactionComment(2, 'from the assistant'));
      await service.setTransactionComment(2, 'from the user');
      const before = dump(db);

      const result = await service.aiChangeLog.undo(changeSet!.id);
      expect(result).toMatchObject({ status: 'unchanged', reverted: 0, skipped: [{ table: 'transactions', op: 'update', rowId: 2 }] });
      expect(dump(db)).toEqual(before);
      expect((await service.aiChangeLog.get(changeSet!.id))?.status).toBe('applied');
    });

    it('keeps a created row the user has edited since', async () => {
      const { db, service } = setup({ foreignKeys });
      const { changeSet } = await service.aiChangeLog.run(meta('create_category'), () =>
        service.addCategory({ name: 'Rideshare', type: 'expense', color: '#333333' })
      );
      db.exec("UPDATE categories SET color = '#abcdef' WHERE name = 'Rideshare'");

      const result = await service.aiChangeLog.undo(changeSet!.id);
      expect(result.status).toBe('unchanged');
      expect(count(db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'Rideshare'")).toBe(1);
    });

    it('refuses an undo that would leave other records pointing at something removed', async () => {
      const { db, service } = setup({ foreignKeys });
      const { changeSet } = await service.aiChangeLog.run(meta('create_category'), () =>
        service.addCategory({ name: 'Rideshare', type: 'expense', color: '#333333' })
      );
      const categoryId = Number((db.prepare("SELECT id FROM categories WHERE name = 'Rideshare'").get() as { id: number }).id);
      // The user files two charges under the category the assistant created.
      await service.setTransactionCategory(1, categoryId);
      await service.setTransactionCategory(2, categoryId);
      const before = dump(db);

      const blocked = await service.aiChangeLog.undo(changeSet!.id);
      expect(blocked.status).toBe('blocked');
      expect(blocked.dependents).toEqual([{ table: 'transactions', parent: 'categories', count: 2 }]);
      expect(dump(db)).toEqual(before);
      expect((await service.aiChangeLog.get(changeSet!.id))?.status).toBe('applied');
      // Foreign-key enforcement is as it was.
      expect(db.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: foreignKeys ? 1 : 0 });

      // Once nothing depends on it any more, the same undo goes through.
      await service.setTransactionCategory(1, 1);
      await service.setTransactionCategory(2, null);
      expect((await service.aiChangeLog.undo(changeSet!.id)).status).toBe('undone');
      expect(count(db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'Rideshare'")).toBe(0);
    });

    it('does not bring back a deleted row whose place was taken', async () => {
      const { db, service } = setup({ foreignKeys });
      const { changeSet } = await service.aiChangeLog.run(meta('delete_transaction'), () => service.deleteTransaction(2));
      // The same charge is imported again: same hash, new id.
      db.exec("INSERT INTO transactions (date, amount, description, account_id, type, transaction_hash) VALUES ('2026-03-10', -6, 'CITYRIDE TIP', 1, 'expense', 'h2')");

      const result = await service.aiChangeLog.undo(changeSet!.id);
      expect(result.skipped).toContainEqual({ table: 'transactions', op: 'delete', rowId: 2 });
      expect(count(db, "SELECT COUNT(*) AS n FROM transactions WHERE transaction_hash = 'h2'")).toBe(1);
    });

    it('records only what the recording page writes while a set is open', async () => {
      const { db, service, transport } = setup({ foreignKeys });
      const otherWindow = createTransport(db);

      const { changeSet } = await service.aiChangeLog.run(meta('set_transaction_note'), async () => {
        await service.setTransactionComment(2, 'from the assistant');
        // Another window writes at the same moment: its statements carry no journal id.
        await otherWindow.query("UPDATE transactions SET comment = 'from the other window' WHERE id = 3");
        // The app's own bookkeeping is never recorded, whoever writes it.
        await transport.query("UPDATE app_metadata SET value = '\"2026-03-10\"' WHERE key = 'notifications.lastScan'");
      });
      // And nothing written after the set was closed.
      await service.setTransactionComment(1, 'after the fact');

      expect(changeSet!.summary).toEqual([{ table: 'transactions', inserted: 0, updated: 1, deleted: 0 }]);
      expect(changeSet!.entryCount).toBe(1);

      await service.aiChangeLog.undo(changeSet!.id);
      expect(db.prepare('SELECT comment FROM transactions WHERE id = 2').get()).toEqual({ comment: null });
      expect(db.prepare('SELECT comment FROM transactions WHERE id = 3').get()).toEqual({ comment: 'from the other window' });
      expect(db.prepare('SELECT comment FROM transactions WHERE id = 1').get()).toEqual({ comment: 'after the fact' });
      expect(db.prepare("SELECT value FROM app_metadata WHERE key = 'notifications.lastScan'").get()).toEqual({ value: '"2026-03-10"' });
    });

    it('keeps no change set for a call that wrote nothing', async () => {
      const { db, service } = setup({ foreignKeys });
      const { value, changeSet } = await service.aiChangeLog.run(meta('apply_transaction_classifications'), async () => 'staged only');
      expect(value).toBe('staged only');
      expect(changeSet).toBeNull();
      expect(count(db, 'SELECT COUNT(*) AS n FROM ai_change_sets')).toBe(0);
    });

    it('keeps what a call wrote before it failed, so that can be undone too', async () => {
      const { db, service } = setup({ foreignKeys });
      const before = dump(db);
      await expect(
        service.aiChangeLog.run(meta('pack_tool'), async () => {
          await service.setTransactionComment(2, 'half done');
          throw new Error('second statement failed');
        })
      ).rejects.toThrow('second statement failed');

      expect(service.aiChangeLog.isRecording).toBe(false);
      const [recorded] = await service.aiChangeLog.list();
      expect(recorded).toMatchObject({ toolName: 'pack_tool', status: 'applied', entryCount: 1 });
      expect((await service.aiChangeLog.undo(recorded.id)).status).toBe('undone');
      expect(dump(db)).toEqual(before);
    });

    it('lists closed sets newest first and never the one being recorded', async () => {
      const { service } = setup({ foreignKeys });
      await service.aiChangeLog.run(meta('first'), () => service.setTransactionComment(1, 'a'));
      await service.aiChangeLog.run({ source: 'automation', toolName: 'second' }, () => service.setTransactionComment(2, 'b'));

      const openId = await service.aiChangeLog.begin(meta('third'));
      expect((await service.aiChangeLog.list()).map((changeSet) => [changeSet.toolName, changeSet.source])).toEqual([
        ['second', 'automation'],
        ['first', 'tool'],
      ]);
      // One recording at a time per page, and no undo while one runs.
      await expect(service.aiChangeLog.begin(meta('fourth'))).rejects.toBeInstanceOf(AiChangeLogError);
      await expect(service.aiChangeLog.undo(1)).rejects.toMatchObject({ code: 'BUSY' });
      expect(await service.aiChangeLog.finish(openId!)).toBeNull();
      await expect(service.aiChangeLog.undo(999)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });

    it('prunes sets past the retention window and beyond the newest hundred, with their entries', async () => {
      const { db, service } = setup({ foreignKeys });
      for (let index = 0; index < AI_CHANGE_LOG_MAX_SETS + 3; index += 1) {
        db.exec(`INSERT INTO ai_change_sets (tool_name, status, entry_count) VALUES ('old-${index}', 'applied', 1)`);
      }
      db.exec("INSERT INTO ai_change_entries (change_set_id, table_name, op, row_id, undo_sql) VALUES (1, 'transactions', 'update', 1, 'SELECT 1')");
      db.exec("UPDATE ai_change_sets SET created_at = datetime('now', '-30 days') WHERE id = 50");

      await service.aiChangeLog.run(meta('newest'), () => service.setTransactionComment(1, 'x'));

      const listed = await service.aiChangeLog.list(500);
      expect(listed).toHaveLength(AI_CHANGE_LOG_MAX_SETS - 1);
      expect(listed[0].toolName).toBe('newest');
      expect(listed.some((changeSet) => changeSet.toolName === 'old-49')).toBe(false);
      expect(count(db, 'SELECT COUNT(*) AS n FROM ai_change_entries WHERE change_set_id = 1')).toBe(0);
    });

    it('closes a set a finished-never call left open, keeping what it wrote', async () => {
      const { db, service } = setup({ foreignKeys });
      const abandoned = await service.aiChangeLog.begin(meta('interrupted'));
      await service.setTransactionComment(2, 'written, then the tab closed');
      // The tab is gone: no finish. A fresh page later starts the next call.
      db.exec(`UPDATE ai_change_sets SET created_at = datetime('now', '-1 hour') WHERE id = ${abandoned}`);
      const laterPage = new DatabaseService(createTransport(db));

      await laterPage.aiChangeLog.run(meta('next'), () => laterPage.setTransactionComment(1, 'next call'));

      const sets = await laterPage.aiChangeLog.list();
      expect(sets.map((changeSet) => [changeSet.toolName, changeSet.status, changeSet.entryCount])).toEqual([
        ['next', 'applied', 1],
        ['interrupted', 'applied', 1],
      ]);
    });
  }
);

describe.skipIf(!sqlite)('change journal installation', () => {
  it('puts triggers on every user table except the log and the app\'s bookkeeping', () => {
    const { db } = setup();
    const triggered = new Set(
      (db.prepare("SELECT tbl_name FROM sqlite_temp_master WHERE type = 'trigger'").all() as Array<{ tbl_name: string }>).map((row) => row.tbl_name)
    );
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>).map((row) => row.name);

    for (const table of tables) {
      expect(triggered.has(table), table).toBe(!JOURNAL_EXCLUDED_TABLES.includes(table));
    }
    expect(count(db, "SELECT COUNT(*) AS n FROM sqlite_temp_master WHERE type = 'trigger'")).toBe((tables.length - JOURNAL_EXCLUDED_TABLES.length) * 3);
    // Nothing of the journal is part of the database file.
    expect(count(db, "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger'")).toBe(0);
  });

  it('can be installed again on the same connection and starts with no scope set', () => {
    const { db } = setup();
    db.exec('UPDATE temp.ai_journal_scope SET change_set_id = 7');
    installJournal(db);
    expect(db.prepare('SELECT change_set_id FROM temp.ai_journal_scope').all()).toEqual([{ change_set_id: null }]);
  });

  it('writes nothing while no scope is set', () => {
    const { db } = setup();
    db.exec("UPDATE transactions SET comment = 'no scope' WHERE id = 1");
    expect(count(db, 'SELECT COUNT(*) AS n FROM ai_change_entries')).toBe(0);
  });
});
