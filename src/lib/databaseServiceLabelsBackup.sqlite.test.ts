/**
 * Transaction labels backup against real SQLite (Node's node:sqlite): label
 * a database, export, start a fresh database whose accounts and rows got
 * different ids (the wipe and re-import), import the file, and every label
 * lands on the same transaction. Skips when node:sqlite is unavailable.
 */
import { describe, expect, it } from 'vitest';

import { CREATE_INDEXES, CREATE_TABLES } from '../../public/database-schema.js';
import { createTransport, sqlite, type SqliteDatabase } from '../test/nodeSqlite';
import { DatabaseService } from './databaseService';

function freshDatabase() {
  const db = new sqlite!.DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = OFF');
  for (const sql of Object.values(CREATE_TABLES)) db.exec(sql);
  for (const sql of CREATE_INDEXES) db.exec(sql);
  db.exec(`INSERT INTO users (id, display_name, is_primary) VALUES (1, 'Avery', 1);`);
  const service = new DatabaseService(createTransport(db));
  return { db, service };
}

/** The original database: labelled by hand over months. */
function labelledDatabase() {
  const { db, service } = freshDatabase();
  db.exec(`
    INSERT INTO accounts (id, name, type, owner_user_id, institution, currency) VALUES
      (1, 'Everyday', 'checking', 1, 'First Bank', 'USD'),
      (2, 'Rewards', 'credit', 1, 'Card Co', 'USD');
    INSERT INTO account_cards (account_id, last_four) VALUES (2, '4821');
    INSERT INTO account_identifiers (account_id, kind, value, last_four) VALUES (1, 'number', '000123456789', '6789');
    INSERT INTO categories (id, name, type, color) VALUES (1, 'Groceries', 'expense', '#2e7d32'), (2, 'Home', 'expense', '#795548');
    INSERT INTO companies (id, name) VALUES (1, 'Corner Market'), (2, 'Hardware Hut');
    INSERT INTO projects (id, name, company_name, start_date, budget_category_id) VALUES (1, 'Deck rebuild', 'Hardware Hut', '2026-04-01', 2);
    INSERT INTO trips (id, name, destination, start_date, expense_mode) VALUES (1, 'Lake weekend', 'Tahoe', '2026-05-02', 'personal');
    INSERT INTO classification_rules (rule_key, source, pattern, match_type, priority, type, account_id) VALUES
      ('user:r1', 'user', 'CASH BACK', 'contains', 50, 'refund', 2);
    INSERT INTO merchant_rules (rule_key, source, pattern, match_type, priority, merchant_name, default_kind, default_category_id) VALUES
      ('user:m1', 'user', 'CORNER MARKET', 'prefix', 50, 'Corner Market', 'purchase', 1);
    INSERT INTO transactions (id, date, amount, description, account_id, type, transaction_hash, hash_variation_seed, external_id,
                              category_id, company_id, project_id, trip_id, type_source, type_locked, transfer_group_id, comment, is_excluded, is_flagged) VALUES
      (10, '2026-04-03', -12.5, 'CORNER MARKET #12', 1, 'expense', 'h10', 0, NULL, 1, 1, NULL, NULL, 'sign', 0, NULL, NULL, 0, 0),
      (11, '2026-04-03', -12.5, 'CORNER MARKET #12', 1, 'expense', 'h11', 1, NULL, 1, 1, NULL, NULL, 'sign', 0, NULL, 'second bag', 0, 1),
      (12, '2026-04-05', -230, 'HARDWARE HUT', 2, 'expense', 'h12', 0, 'FIT-77', 2, 2, 1, NULL, 'sign', 0, NULL, NULL, 0, 0),
      (13, '2026-05-03', -48.1, 'TAHOE GAS', 2, 'expense', 'h13', 0, NULL, NULL, NULL, NULL, 1, 'sign', 0, NULL, NULL, 1, 0),
      (14, '2026-05-10', -500, 'PAYMENT THANK YOU', 1, 'transfer', 'h14', 0, NULL, NULL, NULL, NULL, NULL, 'pair', 0, 'grp-1', NULL, 0, 0),
      (15, '2026-05-10', 500, 'PAYMENT RECEIVED', 2, 'transfer', 'h15', 0, NULL, NULL, NULL, NULL, NULL, 'pair', 0, 'grp-1', NULL, 0, 0),
      (16, '2026-05-12', 20, 'VENMO FROM SAM', 1, 'refund', 'h16', 0, NULL, NULL, NULL, NULL, NULL, 'manual', 1, NULL, 'Sam paid me back', 0, 0),
      (17, '2026-05-13', -3.99, 'UNLABELLED THING', 1, 'expense', 'h17', 0, NULL, NULL, NULL, NULL, NULL, 'sign', 0, NULL, NULL, 0, 0),
      (18, '2026-05-20', -9.99, 'GONE FROM NEW STATEMENT', 1, 'expense', 'h18', 0, NULL, 1, NULL, NULL, NULL, 'sign', 0, NULL, NULL, 0, 0);
  `);
  return { db, service };
}

/** After the wipe: the same statements imported again, accounts created in the other order, nothing labelled. */
function reimportedDatabase() {
  const { db, service } = freshDatabase();
  db.exec(`
    INSERT INTO accounts (id, name, type, owner_user_id, institution, currency) VALUES
      (5, 'Rewards', 'credit', 1, 'Card Co', 'USD'),
      (6, 'Everyday', 'checking', 1, 'First Bank', 'USD');
    INSERT INTO account_cards (account_id, last_four) VALUES (5, '4821');
    INSERT INTO account_identifiers (account_id, kind, value, last_four) VALUES (6, 'number', '0001-2345-6789', '6789');
    INSERT INTO categories (id, name, type) VALUES (40, 'groceries', 'expense');
    INSERT INTO transactions (id, date, amount, description, account_id, type, transaction_hash, hash_variation_seed, external_id) VALUES
      (101, '2026-04-03', -12.5, 'CORNER MARKET #12', 6, 'expense', 'n1', 0, NULL),
      -- the duplicate kept with another seed this time
      (102, '2026-04-03', -12.5, 'CORNER MARKET #12', 6, 'expense', 'n2', 3, NULL),
      (103, '2026-04-05', -230, 'HARDWARE HUT', 5, 'expense', 'n3', 0, 'FIT-77'),
      (104, '2026-05-03', -48.1, 'TAHOE GAS', 5, 'expense', 'n4', 0, NULL),
      (105, '2026-05-10', -500, 'PAYMENT THANK YOU', 6, 'expense', 'n5', 0, NULL),
      (106, '2026-05-10', 500, 'PAYMENT RECEIVED', 5, 'income', 'n6', 0, NULL),
      (107, '2026-05-12', 20, 'VENMO FROM SAM', 6, 'income', 'n7', 0, NULL),
      (108, '2026-05-13', -3.99, 'UNLABELLED THING', 6, 'expense', 'n8', 0, NULL);
  `);
  return { db, service };
}

const row = (db: SqliteDatabase, id: number) =>
  db
    .prepare(
      `SELECT t.*, c.name AS category, co.name AS company, p.name AS project, tr.name AS trip
       FROM transactions t
       LEFT JOIN categories c ON c.id = t.category_id
       LEFT JOIN companies co ON co.id = t.company_id
       LEFT JOIN projects p ON p.id = t.project_id
       LEFT JOIN trips tr ON tr.id = t.trip_id
       WHERE t.id = ?`
    )
    .get(id) as Record<string, any>;

describe.skipIf(!sqlite)('transaction labels backup on SQLite', () => {
  it('exports only labelled rows, without database ids or full account numbers', async () => {
    const { service } = labelledDatabase();
    const file = await service.labelsBackup.exportFile();

    expect(file.transactions.map((entry) => entry.description)).not.toContain('UNLABELLED THING');
    expect(file.transactions).toHaveLength(8);
    const text = JSON.stringify(file);
    expect(text).not.toContain('123456789');
    expect(file.accounts.find((account) => account.name === 'Everyday')).toMatchObject({
      number_last_fours: ['6789'],
      number_hashes: [expect.stringMatching(/^[0-9a-f]{64}$/)],
    });
    const second = file.transactions.find((entry) => entry.comment === 'second bag');
    expect(second).toMatchObject({ seed: 1, category: 'Groceries', company: 'Corner Market', flagged: true });
    const transfers = file.transactions.filter((entry) => entry.type === 'transfer');
    expect(transfers.map((entry) => entry.transfer_group)).toEqual(['g1', 'g1']);
    expect(file.merchant_rules[0]).toMatchObject({ rule_key: 'user:m1', default_category: 'Groceries' });
    expect(file.classification_rules[0]).toMatchObject({ pattern: 'CASH BACK', type: 'refund', account: 'a2' });
  });

  it('puts every label back on the same transactions after a wipe and re-import', async () => {
    const original = labelledDatabase();
    const file = JSON.parse(JSON.stringify(await original.service.labelsBackup.exportFile()));

    const { db, service } = reimportedDatabase();
    const preview = await service.labelsBackup.preview(file);
    expect(preview.rejected).toBe(0);
    const pairs = Object.fromEntries(preview.accounts.map((proposal) => [proposal.name, [proposal.accountId, proposal.reason]]));
    expect(pairs).toEqual({ Everyday: [6, 'accountNumber'], Rewards: [5, 'lastFour'] });

    const mapping = Object.fromEntries(preview.accounts.map((proposal) => [proposal.ref, proposal.accountId]));
    expect(await service.labelsBackup.countMatches(preview.file, mapping)).toEqual({
      bankId: 1,
      fingerprint: 5,
      loose: 1,
      unmatched: 1,
      accountSkipped: 0,
    });

    const result = await service.labelsBackup.apply(preview.file, mapping);
    expect(result.updated).toBe(7);
    expect(result.created).toEqual({ categories: 1, companies: 2, projects: 1, trips: 1 });
    expect(result.rules).toEqual({ classification: 1, merchant: 1 });
    expect(result.transferGroups).toBe(1);
    expect(result.unmatched.map((entry) => entry.description)).toEqual(['GONE FROM NEW STATEMENT']);

    // The existing 'groceries' is reused (names match without case), 'Home' is created.
    expect(row(db, 101)).toMatchObject({ category_id: 40, company: 'Corner Market', comment: null, is_flagged: 0 });
    expect(row(db, 102)).toMatchObject({ category_id: 40, comment: 'second bag', is_flagged: 1 });
    expect(row(db, 103)).toMatchObject({ category: 'Home', company: 'Hardware Hut', project: 'Deck rebuild' });
    expect(row(db, 104)).toMatchObject({ trip: 'Lake weekend', is_excluded: 1 });
    const [legA, legB] = [row(db, 105), row(db, 106)];
    expect(legA).toMatchObject({ type: 'transfer', type_source: 'pair', type_locked: 0 });
    expect(legB).toMatchObject({ type: 'transfer', type_source: 'pair' });
    expect(legA.transfer_group_id).toBeTruthy();
    expect(legA.transfer_group_id).toBe(legB.transfer_group_id);
    expect(row(db, 107)).toMatchObject({ type: 'refund', type_source: 'manual', type_locked: 1, comment: 'Sam paid me back' });
    expect(row(db, 108)).toMatchObject({ category_id: null, company_id: null, type: 'expense' });

    const project = db.prepare(`SELECT p.*, c.name AS fund FROM projects p LEFT JOIN categories c ON c.id = p.budget_category_id`).get() as any;
    expect(project).toMatchObject({ name: 'Deck rebuild', start_date: '2026-04-01', fund: 'Home' });
    const rule = db.prepare(`SELECT * FROM classification_rules`).get() as any;
    expect(rule).toMatchObject({ pattern: 'CASH BACK', account_id: 5, type: 'refund', source: 'user' });
    const merchant = db.prepare(`SELECT * FROM merchant_rules WHERE rule_key = 'user:m1'`).get() as any;
    expect(merchant.default_category_id).toBe(40);
  });

  it('can be imported twice without duplicating lists or rules', async () => {
    const file = JSON.parse(JSON.stringify(await labelledDatabase().service.labelsBackup.exportFile()));
    const { db, service } = reimportedDatabase();
    const preview = await service.labelsBackup.preview(file);
    const mapping = Object.fromEntries(preview.accounts.map((proposal) => [proposal.ref, proposal.accountId]));
    await service.labelsBackup.apply(preview.file, mapping);
    const second = await service.labelsBackup.apply(preview.file, mapping);

    expect(second.updated).toBe(0);
    expect(second.created).toEqual({ categories: 0, companies: 0, projects: 0, trips: 0 });
    expect(second.rules.classification).toBe(0);
    expect(second.transferGroups).toBe(0);
    const n = (sql: string) => Number((db.prepare(sql).get() as { n: number }).n);
    expect(n('SELECT COUNT(*) AS n FROM projects')).toBe(1);
    expect(n('SELECT COUNT(*) AS n FROM classification_rules')).toBe(1);
    expect(n('SELECT COUNT(*) AS n FROM merchant_rules')).toBe(1);
  });

  it('leaves an account the user chose not to import alone, with its account-scoped rules', async () => {
    const file = JSON.parse(JSON.stringify(await labelledDatabase().service.labelsBackup.exportFile()));
    const { db, service } = reimportedDatabase();
    const preview = await service.labelsBackup.preview(file);
    const mapping = Object.fromEntries(
      preview.accounts.map((proposal) => [proposal.ref, proposal.name === 'Rewards' ? null : proposal.accountId])
    );
    const result = await service.labelsBackup.apply(preview.file, mapping);

    expect(result.matches.accountSkipped).toBe(3);
    expect(result.rules.classification).toBe(0);
    expect(result.transferGroups).toBe(0);
    expect(row(db, 103)).toMatchObject({ category_id: null, project_id: null });
    // One leg of the pair: typed as the file says, but not paired with a row that was never matched.
    expect(row(db, 105)).toMatchObject({ type: 'transfer', transfer_group_id: null });
  });

  it('rejects a file that is not a labels export', async () => {
    const { service } = reimportedDatabase();
    await expect(service.labelsBackup.preview({ table: 'merchant_rules', data: [] })).rejects.toThrow('LABELS_FILE_INVALID');
    await expect(
      service.labelsBackup.preview({ kind: 'ptbudget-transaction-labels', version: 99, transactions: [] })
    ).rejects.toThrow('LABELS_FILE_NEWER');
  });
});
