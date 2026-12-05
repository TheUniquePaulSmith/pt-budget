/**
 * Account balances against a real SQLite database (Node's built-in
 * node:sqlite), so ACCOUNT_QUERIES.GET_BALANCES itself runs: the newest
 * statement per account, the >= / > date boundaries and excluded rows.
 * Skips when node:sqlite is unavailable.
 */
import { describe, expect, it } from 'vitest';

import { CREATE_INDEXES, CREATE_TABLES } from '../../public/database-schema.js';
import { createTransport, sqlite } from '../test/nodeSqlite';
import { DatabaseService } from './databaseService';

function setup() {
  const db = new sqlite!.DatabaseSync(':memory:');
  for (const sql of Object.values(CREATE_TABLES)) db.exec(sql);
  for (const sql of CREATE_INDEXES) db.exec(sql);
  db.exec(`
    INSERT INTO users (id, display_name) VALUES (1, 'Alex');
    INSERT INTO accounts (id, name, type, owner_user_id, opening_balance, opening_balance_date) VALUES
      (1, 'Checking', 'checking', 1, 1000, '2026-01-01'),
      (2, 'Card', 'credit', 1, -100, '2026-01-01'),
      (3, '401k', 'retirement', 1, 0, NULL),
      (4, 'Empty', 'savings', 1, 0, NULL);
    INSERT INTO transactions (date, amount, description, account_id, type, transaction_hash, is_excluded) VALUES
      ('2025-12-31', -999, 'Before the opening date', 1, 'expense', 'h1', 0),
      ('2026-01-01', 2500, 'Payroll on the opening day', 1, 'income', 'h2', 0),
      ('2026-01-05', -400.55, 'Rent', 1, 'expense', 'h3', 0),
      ('2026-01-06', -20, 'Excluded from reports, still spent', 1, 'expense', 'h4', 1),
      ('2026-01-10', -50, 'Groceries', 2, 'expense', 'h5', 0),
      ('2026-01-31', -70, 'On the statement day', 2, 'expense', 'h6', 0),
      ('2026-02-02', -30.1, 'After the statement', 2, 'expense', 'h7', 0),
      ('2026-02-03', 200, 'Contribution', 3, 'transfer', 'h8', 0);
    INSERT INTO account_balance_snapshots (account_id, as_of_date, balance) VALUES
      (2, '2026-01-15', -150),
      (2, '2026-01-31', -220),
      (3, '2026-01-31', 15000);
  `);
  return new DatabaseService(createTransport(db));
}

describe.skipIf(!sqlite)('account balances on SQLite', () => {
  it('works out every account from its opening balance, newest statement and transactions', async () => {
    const balances = await setup().getAccountBalances();
    const byId = new Map(balances.map((balance) => [balance.accountId, balance]));

    expect(byId.get(1)).toMatchObject({
      balance: 3079.45,
      source: 'transactions',
      transactionCount: 3,
      asOf: '2026-01-06',
      startingBalanceMissing: false,
    });
    expect(byId.get(2)).toMatchObject({
      balance: -250.1,
      source: 'statementAndTransactions',
      anchorDate: '2026-01-31',
      transactionCount: 1,
      asOf: '2026-02-02',
    });
    expect(byId.get(3)).toMatchObject({ balance: 15000, source: 'statement', asOf: '2026-01-31' });
    expect(byId.get(4)).toMatchObject({ balance: null, source: 'none' });
  });
});
