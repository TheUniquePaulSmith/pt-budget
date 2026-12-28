// SQL for income sources (re-exported from the sqlQueries.ts hub). Schema v10
// adds the direct-deposit split, the statement descriptions and the deposits
// received; the matching itself is the pure src/lib/incomeMatching.ts. The
// budget's received-income query is BUDGET_PLAN_QUERIES.ACTUAL_INCOME_LINKED_BY_MONTH.
// `default_amount` is the row in the default currency (NULL while its rate
// is unknown), for totals across accounts; `amount` stays in the account's.

import { rateExpr } from './sqlMoneyExpressions';

/** A deposit counts only while its row is still income and not excluded. */
const LIVE_DEPOSIT = `t.type = 'income' AND t.is_excluded = 0 AND d.match_source != 'excluded'`;

const DEPOSIT_SELECT = `
  SELECT d.transaction_id AS id, d.income_source_id, d.pay_date, d.kind, d.kind_source, d.match_source,
         t.date, t.amount, t.amount * ${rateExpr()} AS default_amount, t.description, t.account_id,
         a.name AS account_name, a.currency AS account_currency,
         COALESCE((SELECT SUM(r.amount) FROM trip_reimbursements r WHERE r.transaction_id = t.id), 0) AS reimbursement_amount
  FROM income_source_deposits d
  JOIN transactions t ON t.id = d.transaction_id
  JOIN accounts a ON a.id = t.account_id
`;

export const INCOME_SOURCE_QUERIES = {
  GET_ALL: `
    SELECT src.*, a.name as account_name, source_user.display_name as user_display_name, owner_user.display_name as owner_display_name
    FROM income_sources src
    LEFT JOIN accounts a ON src.account_id = a.id
    LEFT JOIN users source_user ON src.user_id = source_user.id
    LEFT JOIN users owner_user ON a.owner_user_id = owner_user.id
    ORDER BY src.is_active DESC, src.name
  `,
  GET_ALL_SPLITS: `SELECT * FROM income_source_splits ORDER BY income_source_id, sort_order, id`,
  GET_ALL_RULES: `SELECT * FROM income_source_match_rules ORDER BY income_source_id, LENGTH(pattern) DESC, id`,
  CREATE: `
    INSERT INTO income_sources (name, kind, user_id, account_id, amount, frequency, start_date, end_date, is_active, notes, employer_name)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    RETURNING id
  `,
  UPDATE: `
    UPDATE income_sources
    SET name = ?, kind = ?, user_id = ?, account_id = ?, amount = ?, frequency = ?, start_date = ?, end_date = ?, is_active = ?, notes = ?, employer_name = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `,
  UPDATE_AMOUNT: `UPDATE income_sources SET amount = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
  DELETE: `DELETE FROM income_sources WHERE id = ?`,
  SET_ACTIVE: `UPDATE income_sources SET is_active = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,

  // Splits and rules are replaced as a whole on every save.
  DELETE_SPLITS_FOR_SOURCE: `DELETE FROM income_source_splits WHERE income_source_id = ?`,
  INSERT_SPLIT: `
    INSERT INTO income_source_splits (income_source_id, account_id, allocation, value, sort_order)
    VALUES (?, ?, ?, ?, ?)
  `,
  DELETE_RULES_FOR_SOURCE: `DELETE FROM income_source_match_rules WHERE income_source_id = ?`,
  INSERT_RULE: `
    INSERT INTO income_source_match_rules (income_source_id, pattern, match_type, enabled)
    VALUES (?, ?, ?, ?)
  `,
  DELETE_DEPOSITS_FOR_SOURCE: `DELETE FROM income_source_deposits WHERE income_source_id = ?`,

  // --- matching ---

  /** Every income row that could be a deposit, oldest first. */
  GET_INCOME_ROWS: `
    SELECT t.id, t.date, t.amount, t.amount * ${rateExpr()} AS default_amount, t.description, t.account_id, a.name AS account_name, a.currency AS account_currency
    FROM transactions t
    JOIN accounts a ON a.id = t.account_id
    WHERE t.type = 'income' AND t.is_excluded = 0 AND t.amount > 0
    ORDER BY t.date, t.id
  `,
  /** Income rows since a date, for payroll detection. */
  GET_INCOME_ROWS_SINCE: `
    SELECT t.id, t.date, t.amount, t.amount * ${rateExpr()} AS default_amount, t.description, t.account_id, a.name AS account_name, a.currency AS account_currency
    FROM transactions t
    JOIN accounts a ON a.id = t.account_id
    WHERE t.type = 'income' AND t.is_excluded = 0 AND t.amount > 0 AND t.date >= ?
    ORDER BY t.date, t.id
  `,
  GET_ALL_LINKS: `SELECT transaction_id, income_source_id, pay_date, kind, kind_source, match_source FROM income_source_deposits`,
  /** Links whose row is gone, no longer income, or whose source is gone (foreign keys are off on reopened databases). */
  PRUNE_LINKS: `
    DELETE FROM income_source_deposits
    WHERE transaction_id NOT IN (SELECT id FROM transactions WHERE type = 'income')
       OR income_source_id NOT IN (SELECT id FROM income_sources)
  `,
  UPSERT_LINK: `
    INSERT INTO income_source_deposits (transaction_id, income_source_id, pay_date, kind, kind_source, match_source)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(transaction_id) DO UPDATE SET
      income_source_id = excluded.income_source_id,
      pay_date = excluded.pay_date,
      kind = excluded.kind,
      kind_source = excluded.kind_source,
      match_source = excluded.match_source
  `,
  /**
   * How far each account's data is known to reach: its newest transaction,
   * and the latest date a statement's own end date or the user gave at
   * import. The import day of a file is left out on purpose: importing an
   * old statement today says nothing about the paydays since.
   */
  ACCOUNT_DATA_THROUGH: `
    SELECT a.id AS account_id, a.type AS account_type,
           (SELECT MIN(t.date) FROM transactions t WHERE t.account_id = a.id) AS first_date,
           (SELECT MAX(t.date) FROM transactions t WHERE t.account_id = a.id) AS latest_transaction_date,
           (SELECT MAX(c.data_through) FROM account_data_checkpoints c
             WHERE c.account_id = a.id AND c.through_source IN ('statement_end', 'user')) AS stated_through
    FROM accounts a
  `,
  /** Income by account and day, for telling whether a payday's deposit arrived (src/lib/incomeEstimates.ts). */
  INCOME_BY_ACCOUNT_DAY: `
    SELECT t.account_id, t.date, SUM(COALESCE(t.amount * ${rateExpr()}, t.amount)) AS amount
    FROM transactions t
    JOIN accounts a ON a.id = t.account_id
    WHERE t.type = 'income' AND t.is_excluded = 0 AND t.amount > 0 AND t.date BETWEEN ? AND ?
    GROUP BY t.account_id, t.date
  `,
  GET_DEPOSITS_FOR_SOURCE: `${DEPOSIT_SELECT} WHERE d.income_source_id = ? AND ${LIVE_DEPOSIT} ORDER BY t.date DESC, t.id DESC`,
  GET_ALL_DEPOSITS: `${DEPOSIT_SELECT} WHERE ${LIVE_DEPOSIT} ORDER BY d.income_source_id, t.date DESC, t.id DESC`,
  /** The user's kind for one paycheck (its deposits of one payday and kind). */
  SET_PAYCHECK_KIND: `
    UPDATE income_source_deposits SET kind = ?, kind_source = 'manual'
    WHERE income_source_id = ? AND pay_date = ? AND kind = ? AND match_source != 'excluded'
  `,
  /** The user says the row is not this source's deposit. */
  EXCLUDE_DEPOSIT: `UPDATE income_source_deposits SET match_source = 'excluded', kind_source = 'manual' WHERE transaction_id = ?`,
  DELETE_FOR_TRANSACTION: `DELETE FROM income_source_deposits WHERE transaction_id = ?`,
  DELETE_FOR_IMPORT_BATCH: `
    DELETE FROM income_source_deposits
    WHERE transaction_id IN (SELECT id FROM transactions WHERE import_batch_id = ?)
  `,
};
