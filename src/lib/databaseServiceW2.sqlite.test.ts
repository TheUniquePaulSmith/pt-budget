/** W-2s on a real SQLite database (node:sqlite): saving, the year's pay per source, and what deletes leave behind. */
import { describe, expect, it } from 'vitest';

import { CREATE_INDEXES, CREATE_TABLES, MIGRATIONS } from '../../public/database-schema.js';
import { createTransport, sqlite } from '../test/nodeSqlite';
import type { W2Input } from '../types/database';
import { DatabaseService } from './databaseService';
import { W2_ERRORS } from './w2Income';

const TODAY = '2026-12-28';
const input = (overrides: Partial<W2Input> = {}): W2Input => ({
  user_id: 2, income_source_id: 7, year: 2025, employer_name: ' ACME ', wages: 30000,
  federal_tax: 3000, social_security_tax: 1860, medicare_tax: 435, state_tax: 700, local_tax: 5, other_deductions: 0, ...overrides,
});

/** Monthly pay of 2,000 from ACME; the account's data starts in March 2025. */
function setup(source: { is_active?: number; end_date?: string | null } = {}) {
  const db = new sqlite!.DatabaseSync(':memory:');
  for (const sql of Object.values(CREATE_TABLES)) db.exec(sql);
  for (const sql of CREATE_INDEXES) db.exec(sql);
  db.exec(`
    INSERT INTO users (id, display_name, is_primary) VALUES (1, 'Alex', 1), (2, 'Sam', 0);
    INSERT INTO accounts (id, name, type, owner_user_id) VALUES (1, 'Checking', 'checking', 1);
    INSERT INTO income_sources (id, name, kind, user_id, amount, frequency, start_date) VALUES (7, 'Sam pay', 'recurring_salary', 2, 2000, 'monthly', '2025-01-15');
    INSERT INTO income_source_splits (income_source_id, account_id, allocation) VALUES (7, 1, 'remainder');
    INSERT INTO transactions (id, date, amount, description, account_id, type) VALUES (900, '2025-03-01', -5, 'Coffee', 1, 'expense'), (901, '2026-02-01', -5, 'Coffee', 1, 'expense');
  `);
  db.prepare('UPDATE income_sources SET is_active = ?, end_date = ?').run(source.is_active ?? 1, source.end_date ?? null);
  const add = (id: number, date: string, amount: number, kind: string | null, matchSource = 'rule') => {
    db.prepare(`INSERT INTO transactions (id, date, amount, description, account_id, type) VALUES (?, ?, ?, 'ACME PAYROLL', 1, 'income')`).run(id, date, amount);
    if (kind) db.prepare('INSERT INTO income_source_deposits (transaction_id, income_source_id, pay_date, kind, match_source) VALUES (?, 7, ?, ?, ?)').run(id, date, kind, matchSource);
  };
  for (let month = 3; month <= 12; month += 1) add(month, `2025-${String(month).padStart(2, '0')}-15`, 2000, 'regular');
  add(20, '2025-12-20', 500, 'bonus');
  add(21, '2025-06-20', 80, 'reimbursement');
  add(22, '2025-07-01', 40, null);
  add(23, '2025-08-01', 60, 'regular', 'excluded');
  add(24, '2026-01-15', 2000, 'regular');
  const service = new DatabaseService(createTransport(db));
  return { db, service, w2s: service.w2s };
}

describe.skipIf(!sqlite)('W-2s on SQLite', () => {
  it('saves, changes and removes a W-2 and refuses a second one on the same paychecks', async () => {
    const { w2s } = setup();
    const id = await w2s.save(input(), null, TODAY);
    expect(await w2s.list()).toEqual([
      expect.objectContaining({ id, employer_name: 'ACME', wages: 30000, medicare_tax: 435, user_display_name: 'Sam', income_source_name: 'Sam pay' }),
    ]);
    await expect(w2s.save(input({ employer_name: 'Other' }), null, TODAY)).rejects.toThrow(W2_ERRORS.sourceTaken);
    await expect(w2s.save(input({ wages: 0 }), null, TODAY)).rejects.toThrow(W2_ERRORS.wagesInvalid);
    // Another year or no source is another matter, and it may be saved again as itself.
    await w2s.save(input({ year: 2024 }), null, TODAY);
    await w2s.save(input({ income_source_id: null }), null, TODAY);
    expect(await w2s.save(input({ wages: 31000 }), id, TODAY)).toBe(id);
    expect((await w2s.list()).map((w2) => [w2.year, w2.wages])).toEqual([[2025, 31000], [2025, 30000], [2024, 30000]]);
    await w2s.delete(id);
    expect(await w2s.list()).toHaveLength(2);
  });

  it('compares it with the pay of its year: regular and bonus deposits, and the months before the imports as an estimate', async () => {
    const { w2s } = setup();
    await w2s.save(input(), null, TODAY);
    const overview = await w2s.getOverview(2025, TODAY);
    expect(overview.rows[0]).toMatchObject({ takeHome: 24000, received: 20500, estimated: 4000, difference: 500, status: 'above' });
    // The reimbursement, the unmatched deposit and the excluded one.
    expect(overview.otherIncome).toBe(180);
    expect((await w2s.getOverview(2024, TODAY)).rows).toEqual([]);
  });

  it('takes a trip reimbursement out of the paycheck that carried it', async () => {
    const { db, w2s } = setup();
    db.exec(`
      INSERT INTO trips (id, name) VALUES (1, 'Conference');
      INSERT INTO trip_reimbursements (trip_id, transaction_id, amount, received_date) VALUES (1, 12, 500, '2025-12-15');
    `);
    await w2s.save(input(), null, TODAY);
    expect((await w2s.getOverview(2025, TODAY)).rows[0]).toMatchObject({ received: 20000, status: 'matches' });
  });

  it('estimates the uncovered pay of a job that has ended, only up to its end', async () => {
    const ended = setup({ is_active: 0, end_date: '2025-02-01' });
    await ended.w2s.save(input(), null, TODAY);
    expect((await ended.w2s.getOverview(2025, TODAY)).rows[0].estimated).toBe(2000);
    // The income totals leave inactive sources out as before.
    expect(await ended.service.incomeSources.estimateUncovered('2025-01-01', '2025-12-31')).toEqual([]);
    // Without an end date nobody knows how long it paid.
    const unknown = setup({ is_active: 0 });
    await unknown.w2s.save(input(), null, TODAY);
    expect((await unknown.w2s.getOverview(2025, TODAY)).rows[0].estimated).toBe(0);
  });

  it('keeps the W-2 when its income source or person is deleted', async () => {
    const { db, service, w2s } = setup();
    db.exec('PRAGMA foreign_keys = OFF');
    await w2s.save(input(), null, TODAY);
    await service.deleteIncomeSource(7);
    await service.deleteUser(2);
    expect(await w2s.list()).toEqual([expect.objectContaining({ user_id: null, income_source_id: null, employer_name: 'ACME' })]);
    expect((await w2s.getOverview(2025, TODAY)).rows[0].status).toBe('unlinked');
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('is added to a version 12 database by the upgrade', () => {
    const { db } = setup();
    db.exec('DROP TABLE w2_statements');
    const v13 = MIGRATIONS.find((migration: { version: number }) => migration.version === 13)!;
    for (const run of [1, 2]) for (const statement of v13.statements) { expect(run).toBeTruthy(); db.exec(statement as string); }
    expect(db.prepare('SELECT COUNT(*) AS n FROM w2_statements').all()).toEqual([expect.objectContaining({ n: 0 })]);
  });
});
