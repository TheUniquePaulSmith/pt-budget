/**
 * Transfer links and type review against a real SQLite database (Node's
 * built-in node:sqlite), so the SQL itself runs: the candidate lookup reads
 * the row's own date, one confirmation covers both legs of a pair, and
 * "needs review" means the same thing in the banner count and the list filter.
 * Skips with a reason when node:sqlite is unavailable.
 */
import { describe, expect, it } from 'vitest';

import { CREATE_INDEXES, CREATE_TABLES } from '../../public/database-schema.js';
import { createTransport, sqlite } from '../test/nodeSqlite';
import { DatabaseService } from './databaseService';

function setup() {
  const db = new sqlite!.DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  for (const sql of Object.values(CREATE_TABLES)) db.exec(sql);
  for (const sql of CREATE_INDEXES) db.exec(sql);
  db.exec(`
    INSERT INTO users (id, display_name) VALUES (1, 'Alex');
    INSERT INTO accounts (id, name, type, owner_user_id, currency) VALUES
      (1, 'Household Checking', 'checking', 1, 'USD'),
      (2, 'Rewards Visa', 'credit', 1, 'USD'),
      (3, 'Savings', 'savings', 1, 'USD');
    INSERT INTO classification_rules (id, rule_key, pattern, match_type, type, account_id, counterpart_account_id) VALUES
      (1, 'user:zelle', 'ZELLE TO SELF', 'contains', 'transfer', NULL, NULL);
    INSERT INTO transactions
      (id, date, amount, description, account_id, type, transaction_hash, type_locked, type_source, type_confidence, transfer_group_id)
    VALUES
      -- A card payment paired at import with full confidence: both legs on the same day.
      (1, '2026-12-03', -1000, 'INTERNET PMT TO CCD', 1, 'transfer', 'h1', 0, 'pair', 1, 'g1'),
      (2, '2026-12-03', 1000, 'PYMT BY FUNDS TRANSFER', 2, 'transfer', 'h2', 0, 'pair', 1, 'g1'),
      -- Another $1,000 arriving elsewhere two days later, and an ordinary charge.
      (3, '2026-12-05', 1000, 'DEPOSIT', 3, 'income', 'h3', 0, 'sign', NULL, NULL),
      (4, '2026-12-10', -42.5, 'KROGER', 1, 'expense', 'h4', 0, 'sign', NULL, NULL),
      -- A pair the detector is less sure of, and a refund it inferred.
      (5, '2026-12-01', 250, 'MOVE IN', 3, 'transfer', 'h5', 0, 'pair', 0.8, 'g2'),
      (6, '2026-11-30', -250, 'MOVE OUT', 1, 'transfer', 'h6', 0, 'pair', 0.8, 'g2'),
      (7, '2026-12-06', 30, 'STORE CREDIT', 2, 'refund', 'h7', 0, 'inferred', 0.65, NULL),
      (8, '2026-08-01', 1000, 'OLD DEPOSIT', 3, 'income', 'h8', 0, 'sign', NULL, NULL),
      -- Linked by hand, more than two weeks apart.
      (9, '2026-10-01', -77, 'WIRE OUT', 1, 'transfer', 'h9', 1, 'manual', NULL, 'g3'),
      (10, '2026-10-25', 77, 'WIRE IN', 3, 'transfer', 'h10', 1, 'manual', NULL, 'g3'),
      -- Typed by the household's own rule, with no other leg.
      (11, '2026-12-08', -40, 'ZELLE TO SELF 7731', 1, 'transfer', 'h11', 0, 'rule', 1, NULL);
  `);
  const service = new DatabaseService(createTransport(db));
  const typing = (ids: number[]) =>
    db
      .prepare(
        `SELECT id, type, type_locked, type_source, type_confidence, transfer_group_id FROM transactions WHERE id IN (${ids.join(',')}) ORDER BY id`
      )
      .all();
  return { db, service, classification: service.classification, typing };
}

describe.skipIf(!sqlite)('transfer links and type review on SQLite', () => {
  it('lists the leg a transfer is linked to first, then the other candidates around its date', async () => {
    const { classification } = setup();

    // The card's side of the payment: the checking row it is linked to leads the list.
    const forCard = await classification.getTransferCandidates(2);
    expect(forCard.map((candidate) => candidate.id)).toEqual([1, 6, 11, 4]);
    expect(forCard[0]).toMatchObject({
      account_name: 'Household Checking',
      date: '2026-12-03',
      amount: -1000,
      dateGapDays: 0,
      amountMatches: true,
      transfer_group_id: 'g1',
    });

    // The checking side: its linked leg, then the other $1,000, then the nearest dates. August is out of range.
    const forChecking = await classification.getTransferCandidates(1);
    expect(forChecking.map((candidate) => candidate.id)).toEqual([2, 3, 5, 7]);
    expect(forChecking.map((candidate) => candidate.dateGapDays)).toEqual([0, 2, -2, 3]);

    // A leg linked by hand outside the two weeks is still shown.
    const farApart = await classification.getTransferCandidates(9);
    expect(farApart.map((candidate) => candidate.id)).toEqual([10]);
    expect(farApart[0].dateGapDays).toBe(24);

    // An unlinked row gets plain candidates: the same amount first, then the nearest dates.
    const unlinked = await classification.getTransferCandidates(3);
    expect(unlinked.map((candidate) => candidate.id)).toEqual([1, 11, 6, 4]);
  });

  it('confirms both legs of a pair at once and nothing else', async () => {
    const { classification, typing } = setup();

    await classification.confirmType(6);
    expect(typing([5, 6])).toEqual([
      { id: 5, type: 'transfer', type_locked: 1, type_source: 'manual', type_confidence: null, transfer_group_id: 'g2' },
      { id: 6, type: 'transfer', type_locked: 1, type_source: 'manual', type_confidence: null, transfer_group_id: 'g2' },
    ]);

    // A row without a pair confirms alone: no other ungrouped row is swept along.
    await classification.confirmType(7);
    expect(typing([7])).toEqual([
      { id: 7, type: 'refund', type_locked: 1, type_source: 'manual', type_confidence: null, transfer_group_id: null },
    ]);
    expect(typing([1, 2, 3, 4, 11]).map((row: any) => row.type_locked)).toEqual([0, 0, 0, 0, 0]);
  });

  it('asks only about guesses that are not certain, in the count and in the list', async () => {
    const { service, classification } = setup();

    // Not asked about: the 100% pair (1, 2), the rule-typed row (11), confirmed rows (9, 10), sign defaults.
    expect(await classification.countNeedsReview()).toBe(3);
    const page = await service.getTransactionsPaginated({
      page: 0,
      pageSize: 20,
      sortBy: 'date',
      sortOrder: 'asc',
      needsTypeReview: true,
    });
    expect(page.total).toBe(3);
    expect(page.data.map((row) => row.id).sort((a, b) => a - b)).toEqual([5, 6, 7]);

    await classification.confirmType(5);
    expect(await classification.countNeedsReview()).toBe(1);
  });

  it('lets rules written after the pairing take over on the next scan, then reports nothing new', async () => {
    const { classification, typing } = setup();

    // Before the rules exist a scan has nothing to change, and says what is in place.
    expect(await classification.runScan()).toEqual({
      scanned: 11,
      rulesApplied: 0,
      transfersPaired: 0,
      refundsInferred: 0,
      transfersAwaiting: 0,
      reverted: 0,
      transfersLinked: 3,
      ruleTyped: 1,
    });

    // One rule per statement wording: "Only in account" is the account that shows it.
    await classification.addRule({
      pattern: 'INTERNET PMT TO CCD',
      match_type: 'contains',
      type: 'transfer',
      account_id: 1,
      counterpart_account_id: 2,
    });
    await classification.addRule({
      pattern: 'PYMT BY FUNDS TRANSFER',
      match_type: 'contains',
      type: 'transfer',
      account_id: 2,
      counterpart_account_id: 1,
    });

    const first = await classification.runScan();
    expect(first).toMatchObject({ rulesApplied: 2, transfersPaired: 0, reverted: 0, transfersLinked: 3, ruleTyped: 3 });
    // The rule is now the reason for the type; the pairing is the one made at import.
    expect(typing([1, 2])).toEqual([
      { id: 1, type: 'transfer', type_locked: 0, type_source: 'rule', type_confidence: 1, transfer_group_id: 'g1' },
      { id: 2, type: 'transfer', type_locked: 0, type_source: 'rule', type_confidence: 1, transfer_group_id: 'g1' },
    ]);

    expect(await classification.runScan()).toMatchObject({ rulesApplied: 0, transfersPaired: 0, transfersLinked: 3, ruleTyped: 3 });
  });
});
