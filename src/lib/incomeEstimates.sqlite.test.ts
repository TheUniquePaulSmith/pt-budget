/**
 * Income totals on a real SQLite database: what arrived, plus an estimate
 * only for the paydays the imported data does not cover.
 * Skips when node:sqlite is unavailable.
 */
import { describe, expect, it } from 'vitest';

import { CREATE_INDEXES, CREATE_TABLES } from '../../public/database-schema.js';
import { createTransport, sqlite } from '../test/nodeSqlite';
import { DatabaseService } from './databaseService';

/** Paid 2000 on the 1st and 16th into checking; the June 16 paycheck never came; data ends July 5. */
function setup() {
  const db = new sqlite!.DatabaseSync(':memory:');
  for (const sql of Object.values(CREATE_TABLES)) db.exec(sql);
  for (const sql of CREATE_INDEXES) db.exec(sql);
  db.exec(`
    INSERT INTO users (id, display_name) VALUES (1, 'Alex'), (2, 'Sam');
    INSERT INTO accounts (id, name, type, owner_user_id) VALUES (1, 'Checking', 'checking', 1), (2, 'Savings', 'savings', 2);
    INSERT INTO income_sources (id, name, kind, user_id, amount, frequency, start_date) VALUES (1, 'ACME payroll', 'recurring_salary', 1, 2000, 'semi_monthly', '2026-01-01');
    INSERT INTO income_source_splits (income_source_id, account_id, allocation, sort_order) VALUES (1, 1, 'remainder', 0);
    INSERT INTO transactions (id, date, amount, description, account_id, type, transaction_hash) VALUES
      (1, '2026-05-01', 2000, 'ACME PAYROLL', 1, 'income', 'h1'),
      (2, '2026-05-16', 2000, 'ACME PAYROLL', 1, 'income', 'h2'),
      (3, '2026-06-01', 2000, 'ACME PAYROLL', 1, 'income', 'h3'),
      (4, '2026-07-01', 2000, 'ACME PAYROLL', 1, 'income', 'h4'),
      (5, '2026-07-05', -100, 'Groceries', 1, 'expense', 'h5');
  `);
  return { db, service: new DatabaseService(createTransport(db)) };
}

describe.skipIf(!sqlite)('income totals on SQLite', () => {
  it('shows a missing paycheck as less income and estimates only after the data ends', async () => {
    const { service } = setup();
    await expect(service.getDashboardSummary('2026-06-01', '2026-06-30')).resolves.toMatchObject({ totalIncome: 2000, estimatedIncome: 0 });
    await expect(service.getDashboardSummary('2026-07-01', '2026-07-31')).resolves.toMatchObject({
      totalIncome: 4000,
      estimatedIncome: 2000,
      totalExpenses: 100,
      netIncome: 3900,
    });
  });

  it('takes the end of the data from the date the user gave at import', async () => {
    const { db, service } = setup();
    db.exec(`INSERT INTO account_data_checkpoints (account_id, data_through, through_source) VALUES (1, '2026-07-31', 'user')`);
    await expect(service.getDashboardSummary('2026-07-01', '2026-07-31')).resolves.toMatchObject({ totalIncome: 2000, estimatedIncome: 0 });
  });

  it('gives the summary, the charts and each filter the same figures', async () => {
    const { service } = setup();
    const charts = await service.getChartData('2026-07-01', '2026-07-31');
    expect(charts.incomeBySource.map((item) => [item.value, item.estimated ?? false])).toEqual([[2000, false], [2000, true]]);
    const income = Object.fromEntries(charts.trends.months.map((month, index) => [month, [charts.trends.income[index], charts.trends.estimatedIncome[index]]]));
    expect(income['2026-06']).toEqual([2000, 0]);
    expect(income['2026-07']).toEqual([4000, 2000]);
    expect(charts.accountAnalysis).toMatchObject({ accountNames: ['Alex'], income: [4000], estimatedIncome: [2000] });

    await expect(service.getDashboardSummary('2026-07-01', '2026-07-31', { accountIds: [2] })).resolves.toMatchObject({ totalIncome: 0, estimatedIncome: 0 });
    await expect(service.getDashboardSummary('2026-07-01', '2026-07-31', { userIds: [2] })).resolves.toMatchObject({ totalIncome: 0, estimatedIncome: 0 });
  });
});
