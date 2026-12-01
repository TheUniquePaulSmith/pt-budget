/**
 * Document details against a real SQLite database (Node's built-in
 * node:sqlite): saving items with their charges, the amount check, updating
 * an item saved before, the cleanup when transactions go away, and undoing a
 * save through the AI change log. Skips when node:sqlite is unavailable.
 */
import { describe, expect, it } from 'vitest';

import { CREATE_INDEXES, CREATE_TABLES } from '../../public/database-schema.js';
import { createTransport, dump, installJournal, sqlite, type SqliteDatabase } from '../test/nodeSqlite';
import { DatabaseService } from './databaseService';
import { TransactionDetailsError } from './transactionDetails';

function setup(options: { foreignKeys?: boolean } = {}) {
  const db = new sqlite!.DatabaseSync(':memory:');
  db.exec(`PRAGMA foreign_keys = ${options.foreignKeys ? 'ON' : 'OFF'}`);
  for (const sql of Object.values(CREATE_TABLES)) db.exec(sql);
  for (const sql of CREATE_INDEXES) db.exec(sql);
  db.exec(`
    INSERT INTO users (id, display_name) VALUES (1, 'Avery');
    INSERT INTO accounts (id, name, type, owner_user_id, currency) VALUES
      (1, 'Rewards Visa', 'credit', 1, 'USD'), (2, 'Travel Card', 'credit', 1, 'EUR');
    INSERT INTO import_batches (id, source, file_name) VALUES (7, 'csv', 'march.csv');
    INSERT INTO transactions (id, date, amount, description, comment, account_id, type, transaction_hash, import_batch_id) VALUES
      (1, '2026-03-09', -28.12, 'CITYRIDE TRIP', NULL, 1, 'expense', 'h1', 7),
      (2, '2026-03-10', -6, 'CITYRIDE TIP', '  ', 1, 'expense', 'h2', 7),
      (3, '2026-03-10', -96.4, 'HARBORLIGHT TRATTORIA', 'Client dinner', 1, 'expense', 'h3', NULL),
      (4, '2026-03-11', -41, 'BISTRO PARIS', NULL, 2, 'expense', 'h4', NULL);
  `);
  installJournal(db);
  const transport = createTransport(db);
  const service = new DatabaseService(transport);
  return { db, transport, service, details: service.transactionDetails };
}

const count = (db: SqliteDatabase, sql: string) => Number((db.prepare(sql).get() as { n: number }).n);
const comment = (db: SqliteDatabase, id: number) => (db.prepare('SELECT comment FROM transactions WHERE id = ?').get(id) as { comment: string | null }).comment;

const rideReceipt = (overrides: Record<string, unknown> = {}) => ({
  kind: 'purchase_receipt',
  title: 'CityRide to the airport',
  documentName: 'ride-receipt.pdf',
  amount: 34.12,
  currency: 'USD',
  fields: [
    { key: 'pickup', value: '500 Howard St' },
    { key: 'dropoff', value: 'SFO Terminal 2' },
    { key: 'fare', value: 28.12, type: 'money' },
    { key: 'tip', value: 6, type: 'money' },
  ],
  transactions: [{ transactionId: 2, role: 'Tip' }, { transactionId: 1, role: 'Fare' }],
  comment: 'CityRide to the airport (fare + tip)',
  ...overrides,
});

const reportLine = (overrides: Record<string, unknown> = {}) => ({
  kind: 'expense_report_line',
  title: 'Ground transport',
  documentName: 'expense-report.pdf',
  amount: 34.12,
  currency: 'USD',
  fields: [{ key: 'report_id', value: 'ER-2291' }, { key: 'line_number', value: 4 }],
  transactions: [{ transactionId: 1 }, { transactionId: 2 }],
  ...overrides,
});

describe.skipIf(!sqlite)('document details on SQLite', () => {
  it('saves an item with every charge it covers, checks the sum and fills only empty comments', async () => {
    const { db, details } = setup();

    const [saved] = await details.saveMany([rideReceipt()]);
    expect(saved).toMatchObject({
      created: true,
      kind: 'purchase_receipt',
      title: 'CityRide to the airport',
      transactionIds: [2, 1],
      check: { documentAmount: 34.12, linkedTotal: 34.12, linkedCurrency: 'USD', difference: 0, sumMatches: true },
      commentsWritten: [2, 1],
    });
    // A comment of blanks counts as empty.
    expect(comment(db, 1)).toBe('CityRide to the airport (fare + tip)');
    expect(comment(db, 2)).toBe('CityRide to the airport (fare + tip)');

    const stored = await details.get(saved.id);
    expect(stored).toMatchObject({
      id: saved.id,
      kind: 'purchase_receipt',
      title: 'CityRide to the airport',
      documentName: 'ride-receipt.pdf',
      amount: 34.12,
      currency: 'USD',
      source: 'ai',
      fields: [
        { key: 'pickup', value: '500 Howard St' },
        { key: 'dropoff', value: 'SFO Terminal 2' },
        { key: 'fare', value: 28.12, type: 'money' },
        { key: 'tip', value: 6, type: 'money' },
      ],
      // Oldest charge first, whatever order they were given in.
      links: [
        { transactionId: 1, role: 'Fare', date: '2026-03-09', description: 'CITYRIDE TRIP', amount: -28.12, currency: 'USD', accountId: 1 },
        { transactionId: 2, role: 'Tip', date: '2026-03-10', description: 'CITYRIDE TIP', amount: -6, currency: 'USD', accountId: 1 },
      ],
      check: { sumMatches: true },
    });
    expect(stored?.createdAt).toMatch(/^\d{4}-\d{2}-\d{2} /);
  });

  it('never overwrites a comment that is already there', async () => {
    const { db, details } = setup();
    const [saved] = await details.saveMany([{
      kind: 'purchase_receipt',
      title: 'Dinner',
      fields: [],
      transactions: [{ transactionId: 3 }],
      comment: 'Harborlight, 4 guests',
    }]);
    expect(saved.commentsWritten).toEqual([]);
    expect(comment(db, 3)).toBe('Client dinner');
  });

  it('finds an item from any of its charges, and several items on one charge', async () => {
    const { details } = setup();
    await details.saveMany([rideReceipt(), reportLine()]);

    const forTip = await details.listForTransactions([2]);
    expect(forTip.map((detail) => [detail.kind, detail.links.map((link) => link.transactionId)])).toEqual([
      ['purchase_receipt', [1, 2]],
      ['expense_report_line', [1, 2]],
    ]);
    // Asking for both charges does not list an item twice.
    expect(await details.listForTransactions([1, 2, 2])).toHaveLength(2);
    expect(await details.listForTransactions([3])).toEqual([]);
    expect(await details.listForTransactions([])).toEqual([]);
    expect(await details.get(999)).toBeNull();
  });

  it('updates an item saved before instead of adding a second one', async () => {
    const { db, details } = setup();
    // First only the fare was linked: the receipt is 6.00 more than the charge.
    const [first] = await details.saveMany([rideReceipt({ transactions: [{ transactionId: 1, role: 'Fare' }], comment: null })]);
    expect(first.check).toMatchObject({ linkedTotal: 28.12, difference: 6, sumMatches: false });

    const [second] = await details.saveMany([rideReceipt({ fields: [{ key: 'driver', value: 'Sam' }] })]);
    expect(second).toMatchObject({ id: first.id, created: false, check: { sumMatches: true } });
    expect(count(db, 'SELECT COUNT(*) AS n FROM transaction_details')).toBe(1);
    expect(count(db, 'SELECT COUNT(*) AS n FROM transaction_detail_links')).toBe(2);
    expect((await details.get(first.id))?.fields).toEqual([{ key: 'driver', value: 'Sam' }]);

    // The same title on another document, or as another kind, is another item.
    const [otherDocument] = await details.saveMany([rideReceipt({ documentName: 'ride-receipt-copy.pdf', comment: null })]);
    const [otherKind] = await details.saveMany([rideReceipt({ kind: 'other', comment: null })]);
    // And so is the same title on charges it shares nothing with.
    const [otherCharges] = await details.saveMany([rideReceipt({ amount: 96.4, transactions: [{ transactionId: 3 }], comment: null })]);
    expect(new Set([first.id, otherDocument.id, otherKind.id, otherCharges.id]).size).toBe(4);
    expect([otherDocument.created, otherKind.created, otherCharges.created]).toEqual([true, true, true]);
  });

  it('saves nothing when one record of the batch is wrong', async () => {
    const { db, details } = setup();

    await expect(details.saveMany([rideReceipt(), reportLine({ transactions: [{ transactionId: 1 }, { transactionId: 404 }, { transactionId: 99 }] })]))
      .rejects.toMatchObject({ code: 'TRANSACTION_NOT_FOUND', message: expect.stringContaining('No transaction with id 99, 404.') });
    await expect(details.saveMany([rideReceipt(), reportLine({ title: '' })]))
      .rejects.toThrow('records[1]: title is required');
    await expect(details.saveMany([])).rejects.toBeInstanceOf(TransactionDetailsError);

    expect(count(db, 'SELECT COUNT(*) AS n FROM transaction_details')).toBe(0);
    expect(comment(db, 1)).toBeNull();
  });

  it('rolls the whole batch back when a write fails part-way', async () => {
    const { db, transport, service } = setup();
    const query = transport.query.bind(transport);
    let links = 0;
    transport.query = (async (sql: string, parameters?: unknown[]) => {
      if (sql.includes('INSERT INTO transaction_detail_links') && ++links === 3) {
        throw new Error('disk I/O error');
      }
      return query(sql, parameters as never);
    }) as typeof transport.query;

    await expect(service.transactionDetails.saveMany([rideReceipt(), reportLine()])).rejects.toThrow('disk I/O error');
    expect(count(db, 'SELECT COUNT(*) AS n FROM transaction_details')).toBe(0);
    expect(count(db, 'SELECT COUNT(*) AS n FROM transaction_detail_links')).toBe(0);
    expect(comment(db, 1)).toBeNull();
  });

  it('previews a save without writing anything', async () => {
    const { db, details } = setup();
    const [existing] = await details.saveMany([reportLine()]);
    const before = dump(db);

    const previews = await details.preview([
      rideReceipt(),
      reportLine({ amount: 40, fields: [] }),
      { kind: 'other', title: 'Dinner note', fields: [], transactions: [{ transactionId: 3 }, { transactionId: 1 }], comment: 'Second note' },
    ]);

    expect(dump(db)).toEqual(before);
    expect(previews).toHaveLength(3);
    expect(previews[0]).toMatchObject({
      id: 0,
      title: 'CityRide to the airport',
      replacesId: null,
      comment: 'CityRide to the airport (fare + tip)',
      commentTargets: [2, 1],
      links: [{ transactionId: 1, role: 'Fare', amount: -28.12 }, { transactionId: 2, role: 'Tip', amount: -6 }],
      check: { linkedTotal: 34.12, sumMatches: true },
    });
    // The report line was saved before: this would update it, and the new amount no longer adds up.
    expect(previews[1]).toMatchObject({ replacesId: existing.id, comment: null, commentTargets: [], check: { difference: 5.88, sumMatches: false } });
    // Transaction 3 has a comment, and 1 gets the first record's: nothing left for this one.
    expect(previews[2]).toMatchObject({ commentTargets: [] });

    await expect(details.preview([reportLine({ transactions: [{ transactionId: 404 }] })])).rejects.toMatchObject({ code: 'TRANSACTION_NOT_FOUND' });
  });

  it('does not compare an item with charges in another currency', async () => {
    const { details } = setup();
    const [mixed, otherCurrency] = await details.saveMany([
      { kind: 'other', title: 'Two cards', amount: 69.12, currency: 'USD', fields: [], transactions: [{ transactionId: 1 }, { transactionId: 4 }] },
      { kind: 'purchase_receipt', title: 'Bistro', amount: 41, currency: 'USD', fields: [], transactions: [{ transactionId: 4 }] },
    ]);
    expect(mixed.check).toMatchObject({ linkedTotal: null, sumMatches: null });
    expect(otherCurrency.check).toMatchObject({ linkedTotal: 41, linkedCurrency: 'EUR', difference: null, sumMatches: null });
  });

  it('counts the items of a transaction on its row, for the indicator in the grids', async () => {
    const { service, details } = setup();
    expect((await service.getTransactionById(1))?.detail_count).toBe(0);

    await details.saveMany([rideReceipt(), reportLine()]);

    expect((await service.getTransactionById(1))?.detail_count).toBe(2);
    expect((await service.getTransactionById(2))?.detail_count).toBe(2);
    expect((await service.getTransactionById(3))?.detail_count).toBe(0);
    const page = await service.getTransactionsPaginated({ page: 0, pageSize: 10, sortBy: 'date', sortOrder: 'asc' });
    expect(Object.fromEntries(page.data.map((row) => [row.id, row.detail_count]))).toEqual({ 1: 2, 2: 2, 3: 0, 4: 0 });
  });

  it('pages the transactions of a project and of a trip with the same columns as every other list', async () => {
    // These two lists once named columns of tables they did not join, and failed on a real database.
    const { db, service, details } = setup();
    db.exec(`
      INSERT INTO projects (id, name) VALUES (1, 'Client Summit');
      INSERT INTO trips (id, name, trip_category, status, start_date, end_date, expense_mode) VALUES
        (1, 'Client Summit', 'business', 'completed', '2026-03-09', '2026-03-13', 'mixed');
      UPDATE transactions SET project_id = 1, trip_id = 1 WHERE id IN (1, 2);
    `);
    await details.saveMany([rideReceipt({ comment: null })]);

    const byProject = await service.getTransactionsByProjectPaginated(1, 0, 10);
    expect(byProject.total).toBe(2);
    expect(byProject.data.map((row) => [row.id, row.project_name, row.account_name, row.account_owner_name, row.detail_count])).toEqual([
      [2, 'Client Summit', 'Rewards Visa', 'Avery', 1],
      [1, 'Client Summit', 'Rewards Visa', 'Avery', 1],
    ]);

    const byTrip = await service.getTransactionsByTripPaginated(1, 0, 1);
    expect(byTrip.total).toBe(2);
    expect(byTrip.data.map((row) => [row.id, row.trip_name, row.detail_count])).toEqual([[2, 'Client Summit', 1]]);
  });

  it('removes an item and its links, leaving the transactions as they are', async () => {
    const { db, details } = setup();
    const [receipt, line] = await details.saveMany([rideReceipt(), reportLine()]);

    await details.remove(receipt.id);

    expect(await details.get(receipt.id)).toBeNull();
    expect((await details.listForTransactions([1])).map((detail) => detail.id)).toEqual([line.id]);
    expect(count(db, `SELECT COUNT(*) AS n FROM transaction_detail_links WHERE detail_id = ${receipt.id}`)).toBe(0);
    expect(comment(db, 1)).toBe('CityRide to the airport (fare + tip)');
  });
});

describe.skipIf(!sqlite).each([{ foreignKeys: false }, { foreignKeys: true }])(
  'document details when transactions go away (foreign keys $foreignKeys)',
  ({ foreignKeys }) => {
    it('deleting a transaction takes its links, and an item that covered nothing else', async () => {
      const { db, service, details } = setup({ foreignKeys });
      const [receipt] = await details.saveMany([rideReceipt({ comment: null })]);
      const [tipOnly] = await details.saveMany([{ kind: 'other', title: 'Tip note', fields: [], transactions: [{ transactionId: 2 }] }]);

      await service.deleteTransaction(2);

      expect(await details.get(tipOnly.id)).toBeNull();
      expect(count(db, 'SELECT COUNT(*) AS n FROM transaction_details')).toBe(1);
      expect(count(db, 'SELECT COUNT(*) AS n FROM transaction_detail_links')).toBe(1);
      // The receipt still covers the fare; its amount no longer adds up, and says so.
      expect(await details.get(receipt.id)).toMatchObject({
        links: [{ transactionId: 1 }],
        check: { linkedTotal: 28.12, difference: 6, sumMatches: false },
      });
    });

    it('undoing an import takes the links of its rows, and items that covered only them', async () => {
      const { db, service, details } = setup({ foreignKeys });
      // Transactions 1 and 2 came with batch 7; 3 did not.
      const [receipt, dinner, both] = await details.saveMany([
        rideReceipt({ comment: null }),
        { kind: 'purchase_receipt', title: 'Dinner', fields: [], transactions: [{ transactionId: 3 }] },
        { kind: 'expense_report_line', title: 'Day one', fields: [], transactions: [{ transactionId: 1 }, { transactionId: 3 }] },
      ]);

      await service.imports.undoBatch(7);

      expect(count(db, 'SELECT COUNT(*) AS n FROM transactions')).toBe(2);
      expect(await details.get(receipt.id)).toBeNull();
      expect(await details.get(dinner.id)).toMatchObject({ links: [{ transactionId: 3 }] });
      expect(await details.get(both.id)).toMatchObject({ links: [{ transactionId: 3 }] });
      expect(count(db, 'SELECT COUNT(*) AS n FROM transaction_detail_links')).toBe(2);
    });

    it('does not show what a path without cleanup left behind, and sweeps it when an item is removed', async () => {
      const { db, details } = setup({ foreignKeys });
      const [receipt] = await details.saveMany([rideReceipt({ comment: null })]);
      const [dinner] = await details.saveMany([{ kind: 'other', title: 'Dinner', fields: [], transactions: [{ transactionId: 3 }] }]);
      // Rows deleted behind the service's back; with foreign keys on, the links cascade by themselves.
      db.exec('DELETE FROM transactions WHERE id IN (1, 2)');

      expect(await details.get(receipt.id)).toBeNull();
      expect(await details.listForTransactions([1, 2])).toEqual([]);
      expect(count(db, 'SELECT COUNT(*) AS n FROM transaction_details')).toBe(2);

      // A save leaves them alone: recorded as the assistant's change, a sweep would come back with its undo.
      const [bistro] = await details.saveMany([{ kind: 'other', title: 'Bistro', fields: [], transactions: [{ transactionId: 4 }] }]);
      expect(count(db, `SELECT COUNT(*) AS n FROM transaction_details WHERE id = ${receipt.id}`)).toBe(1);

      await details.remove(bistro.id);

      expect(count(db, `SELECT COUNT(*) AS n FROM transaction_details WHERE id = ${receipt.id}`)).toBe(0);
      expect(count(db, 'SELECT COUNT(*) AS n FROM transaction_detail_links WHERE transaction_id IN (1, 2)')).toBe(0);
      expect(await details.get(dinner.id)).not.toBeNull();
    });

    it('a save made by the assistant can be undone as one change, comments included', async () => {
      const { db, service, details } = setup({ foreignKeys });
      const before = dump(db);

      const { value, changeSet } = await service.aiChangeLog.run(
        { source: 'tool', toolName: 'save_document_details', toolCallId: 'call-1', messageId: 'message-1', argumentsJson: '{}' },
        () => details.saveMany([rideReceipt(), reportLine()])
      );
      expect(value).toHaveLength(2);
      expect(changeSet?.summary).toEqual([
        { table: 'transaction_detail_links', inserted: 4, updated: 0, deleted: 0 },
        { table: 'transaction_details', inserted: 2, updated: 0, deleted: 0 },
        { table: 'transactions', inserted: 0, updated: 2, deleted: 0 },
      ]);

      const result = await service.aiChangeLog.undo(changeSet!.id);
      expect(result).toMatchObject({ status: 'undone', skipped: [], dependents: [] });
      expect(dump(db)).toEqual(before);
    });

    it('undoing an update of an item puts the earlier version back', async () => {
      const { db, service, details } = setup({ foreignKeys });
      await details.saveMany([rideReceipt({ transactions: [{ transactionId: 1, role: 'Fare' }], comment: null })]);
      const before = dump(db);

      const { changeSet } = await service.aiChangeLog.run(
        { source: 'tool', toolName: 'save_document_details', toolCallId: 'call-2', messageId: 'message-1', argumentsJson: '{}' },
        () => details.saveMany([rideReceipt({ fields: [{ key: 'driver', value: 'Sam' }] })])
      );
      expect(await details.listForTransactions([2])).toHaveLength(1);

      await service.aiChangeLog.undo(changeSet!.id);
      expect(dump(db)).toEqual(before);
      expect(await details.listForTransactions([2])).toEqual([]);
    });
  }
);
