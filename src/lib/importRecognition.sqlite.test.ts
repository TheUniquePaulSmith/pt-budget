/**
 * What an import recognises beyond an exact copy, on real SQLite: rows a bank
 * printed differently in an earlier download, a file that belongs to another
 * account, and transfers whose other side is not imported yet (assumed, then
 * linked, questioned or decided by the user).
 */
import { describe, expect, it } from 'vitest';

import { CREATE_INDEXES, CREATE_TABLES } from '../../public/database-schema.js';
import { createTransport, sqlite } from '../test/nodeSqlite';
import { DatabaseService } from './databaseService';
import type { CommitInput } from './statementImport/types';

const CHECKING = 1;
const SAVINGS = 2;
const CREDIT_UNION = 3;

type Row = [date: string, amount: number, description: string];

function open() {
  const db = new sqlite!.DatabaseSync(':memory:');
  for (const sql of Object.values(CREATE_TABLES)) db.exec(sql);
  for (const sql of CREATE_INDEXES) db.exec(sql);
  db.exec(`
    INSERT INTO users (id, display_name) VALUES (1, 'Alex');
    INSERT INTO accounts (id, name, type, owner_user_id, currency) VALUES
      (1, 'Lakeside Checking', 'checking', 1, 'USD'),
      (2, 'Lakeside Savings', 'savings', 1, 'USD'),
      (3, 'Credit Union Checking', 'checking', 1, 'USD');
  `);
  const service = new DatabaseService(createTransport(db));
  const stage = (accountId: number, rows: Row[]) =>
    service.imports.stageRows(
      rows.map(([date, amount, description], rowIndex) => ({
        rowIndex,
        accountId,
        cardId: null,
        date,
        amount,
        description,
        reference: null,
      }))
    );
  /** Imports the way the wizard does: likely duplicates out, recommended pairs in. */
  const load = async (accountId: number, through: string, rows: Row[]) => {
    const staged = await stage(accountId, rows);
    const excluded = staged.likelyImported.map((row) => staged.tempIds[row.rowIndex]);
    const preview = await service.classification.previewImport(excluded);
    const pairs = service.classification.decisionsForPairs(preview.pairs.filter((pair) => pair.recommended));
    const result = await service.imports.commitStaged({
      fileName: 'statement.csv',
      format: 'delimited',
      profileId: null,
      accountIds: [accountId],
      totalRows: rows.length,
      skippedRows: 0,
      rejectedRows: 0,
      issues: { counts: {}, assumptions: [], fixedRows: 0 },
      likelyDuplicates: excluded.length,
      excludedTempIds: excluded,
      stagedDecisions: [...preview.rowDecisions, ...pairs.filter((decision) => decision.key.startsWith('tmp:'))],
      existingDecisions: pairs.filter((decision) => decision.key.startsWith('tx:')),
      checkpoints: [{ accountId, dataThrough: through, throughSource: 'user', latestTransactionDate: null }],
    } as CommitInput);
    return { staged, preview, result };
  };
  const all = (sql: string) => db.prepare(sql).all() as Array<Record<string, unknown>>;
  const row = (description: string, date: string) =>
    all(
      `SELECT id, type, type_source AS source, transfer_group_id IS NOT NULL AS linked FROM transactions
        WHERE description = '${description}' AND date = '${date}'`
    )[0];
  return { db, service, stage, load, all, row };
}

describe.skipIf(!sqlite)('rows printed differently in another download', () => {
  const recent: Row[] = [
    ['2026-06-05', 1200, 'ACME PAYROLL'],
    ['2026-06-06', -40, 'PURCHASE CORNER MARKET #7'],
    ['2026-06-07', 25, 'VENMO CASHOUT'],
  ];
  const history: Row[] = [
    ['2026-05-22', 1200, 'ACME PAYROLL ACME PAYROLL 260522'],
    ['2026-06-05', 1200, 'ACME PAYROLL ACME PAYROLL 260605'],
    ['2026-06-06', -40, 'CORNER MARKET #7 PURCHASE CORNER MAR'],
    ['2026-06-06', -40, 'HARBOR COFFEE PURCHASE HARBOR'],
    ['2026-06-07', 25, 'VENMO CASHOUT VENMO CASHOUT 260607'],
    ['2026-06-07', 25, 'VENMO CASHOUT VENMO CASHOUT 260607'],
  ];

  it('imports only what the account does not have, and counts the rest as duplicates', async () => {
    const { load, all } = open();
    await load(CHECKING, '2026-06-08', recent);
    const { staged, result } = await load(CHECKING, '2026-06-08', history);

    expect(staged.alreadyImported).toEqual([]);
    expect(staged.likelyImported).toEqual([
      { rowIndex: 1, storedDescription: 'ACME PAYROLL' },
      { rowIndex: 2, storedDescription: 'PURCHASE CORNER MARKET #7' },
      { rowIndex: 4, storedDescription: 'VENMO CASHOUT' },
    ]);
    // The older pay day, the other shop and the second cashout are new.
    expect(result).toMatchObject({ inserted: 3, duplicates: 3 });
    expect(all('SELECT duplicate_count FROM import_batches ORDER BY id DESC LIMIT 1')).toEqual([{ duplicate_count: 3 }]);
  });

  it('warns when another account already has the rows', async () => {
    const { load, stage } = open();
    await load(CHECKING, '2026-06-08', recent);
    const staged = await stage(SAVINGS, history);
    expect(staged.likelyImported).toEqual([]);
    expect(staged.otherAccount).toEqual({ accountId: CHECKING, count: 3, total: 5 });
    expect((await stage(CHECKING, history)).otherAccount).toBeNull();
  });
});

describe.skipIf(!sqlite)('pairs an earlier version matched by amount alone', () => {
  it('are corrected by Auto-classify, with the totals', async () => {
    const { db, service, row } = open();
    db.exec(`
      INSERT INTO accounts (id, name, type, owner_user_id, currency) VALUES (4, 'Lakeside Card', 'credit', 1, 'USD');
      INSERT INTO transactions (date, amount, description, account_id, type, type_source, type_confidence, transfer_group_id, transaction_hash) VALUES
        ('2026-02-20',  310, 'ACME PAYROLL', 2, 'transfer', 'pair', 0.82, 'a', 'h1'),
        ('2026-02-23', -310, 'VENMO PAYMENT', 1, 'transfer', 'pair', 0.82, 'a', 'h2'),
        ('2026-03-10',  415, 'INTERNET TFR FRM CHECKING', 2, 'transfer', 'pair', 0.65, 'b', 'h3'),
        ('2026-03-11', -415, 'LAKESIDE PLUMBING', 4, 'transfer', 'pair', 0.65, 'b', 'h4'),
        ('2026-03-10', -415, 'INTERNET TFR TO SAVINGS', 1, 'expense', 'sign', NULL, NULL, 'h5');
    `);
    const summary = await service.classification.runScan();
    expect(summary).toMatchObject({ transfersPaired: 1, transfersLinked: 1, reverted: 3 });
    expect(row('ACME PAYROLL', '2026-02-20')).toMatchObject({ type: 'income', linked: 0 });
    expect(row('VENMO PAYMENT', '2026-02-23')).toMatchObject({ type: 'expense', linked: 0 });
    expect(row('LAKESIDE PLUMBING', '2026-03-11')).toMatchObject({ type: 'expense', linked: 0 });
    expect(row('INTERNET TFR FRM CHECKING', '2026-03-10')).toMatchObject({ type: 'transfer', linked: 1 });
    expect(row('INTERNET TFR TO SAVINGS', '2026-03-10')).toMatchObject({ type: 'transfer', linked: 1 });
    expect(await service.classification.runScan()).toMatchObject({ transfersPaired: 0, reverted: 0, transfersLinked: 1 });
  });
});

describe.skipIf(!sqlite)('transfers whose other side is not imported yet', () => {
  /** One matched transfer to the credit union, whose data ends on 12 September. */
  async function household() {
    const app = open();
    await app.load(CREDIT_UNION, '2026-09-12', [
      ['2026-03-01', -5, 'SERVICE FEE'],
      ['2026-08-12', 1310, 'WEB TRANSFER 5C1D-2E07 081226'],
    ]);
    await app.load(CHECKING, '2026-08-31', [['2026-08-11', -1310, 'Outside Transfer from Lakeside Ban']]);
    expect(app.row('Outside Transfer from Lakeside Ban', '2026-08-11')).toMatchObject({ type: 'transfer', linked: 1 });
    return app;
  }
  const december: Row[] = [
    ['2026-11-17', 875, 'Outside Transfer to Lakeside Bank'],
    ['2026-12-14', -3450, 'Outside Transfer from Lakeside Bank'],
    ['2026-12-19', -60, 'CORNER MARKET'],
  ];

  it('assumes them in both directions, leaves them out of the totals and says where the other side is', async () => {
    const { load, row, service } = await household();
    const { preview } = await load(CHECKING, '2026-12-24', december);
    expect(preview.summary).toMatchObject({ transfersAwaiting: 2, refundsInferred: 0 });
    const out = row('Outside Transfer from Lakeside Bank', '2026-12-14');
    const back = row('Outside Transfer to Lakeside Bank', '2026-11-17');
    expect(out).toMatchObject({ type: 'transfer', source: 'inferred', linked: 0 });
    expect(back).toMatchObject({ type: 'transfer', source: 'inferred', linked: 0 });
    expect(row('CORNER MARKET', '2026-12-19')).toMatchObject({ type: 'expense' });
    expect(await service.classification.countNeedsReview()).toBeGreaterThanOrEqual(2);
    expect(await service.classification.getAwaitingTransfers()).toEqual([
      { transactionId: back.id, accountId: CREDIT_UNION, state: 'waiting', dataThrough: '2026-09-12' },
      { transactionId: out.id, accountId: CREDIT_UNION, state: 'waiting', dataThrough: '2026-09-12' },
    ]);
  });

  it('links the two sides when the other account is imported, and asks about one it does not have', async () => {
    const { load, row, service } = await household();
    await load(CHECKING, '2026-12-24', december);
    await load(CREDIT_UNION, '2026-12-31', [['2026-12-17', 3450, 'WEB TRANSFER 9A44-6F20 121726']]);
    expect(row('Outside Transfer from Lakeside Bank', '2026-12-14')).toMatchObject({ type: 'transfer', source: 'pair', linked: 1 });

    const back = row('Outside Transfer to Lakeside Bank', '2026-11-17');
    const unmatched = [{ transactionId: back.id, accountId: CREDIT_UNION, state: 'unmatched', dataThrough: '2026-12-31' }];
    expect(await service.classification.getAwaitingTransfers()).toEqual(unmatched);
    // A scan does not quietly turn the open question into income.
    await service.classification.runScan();
    expect(await service.classification.getAwaitingTransfers()).toEqual(unmatched);
  });

  it('keeps what the user decides', async () => {
    const { load, row, service } = await household();
    await load(CHECKING, '2026-12-24', december);
    await service.classification.confirmType(Number(row('Outside Transfer from Lakeside Bank', '2026-12-14').id));
    await service.setTransactionType(Number(row('Outside Transfer to Lakeside Bank', '2026-11-17').id), 'income');
    await service.classification.runScan();
    expect(row('Outside Transfer from Lakeside Bank', '2026-12-14')).toMatchObject({ type: 'transfer', source: 'manual' });
    expect(row('Outside Transfer to Lakeside Bank', '2026-11-17')).toMatchObject({ type: 'income', source: 'manual' });
    expect(await service.classification.getAwaitingTransfers()).toEqual([]);
  });

  it('finds rows imported before the first match on a scan, and none in an account that is imported that far', async () => {
    const { db, row, service } = await household();
    db.exec(`
      INSERT INTO transactions (date, amount, description, account_id, type, transaction_hash) VALUES
        ('2026-10-20', 640, 'Outside Transfer to Lakeside Bank', 1, 'income', 'late'),
        ('2026-07-08', -720, 'Outside Transfer from Lakeside Bank', 1, 'expense', 'covered');
    `);
    const summary = await service.classification.runScan();
    expect(summary.transfersAwaiting).toBe(1);
    expect(row('Outside Transfer to Lakeside Bank', '2026-10-20')).toMatchObject({ type: 'transfer', source: 'inferred' });
    // The credit union's data covers July and has no such row.
    expect(row('Outside Transfer from Lakeside Bank', '2026-07-08')).toMatchObject({ type: 'expense' });
  });
});
