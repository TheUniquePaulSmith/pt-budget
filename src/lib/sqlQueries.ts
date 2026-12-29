/**
 * SQL Query Definitions
 *
 * This file contains all raw SQL strings used throughout the application.
 * Keeping them centralized helps with debugging and maintenance.
 */

// Money expressions live in sqlMoneyExpressions.ts (see the rules there:
// never ABS(amount)); they are re-exported here so existing imports keep working.
import { incomeExpr, spendExpr, spendingRowsPredicate } from './sqlMoneyExpressions';
export { incomeExpr, spendExpr, spendingRowsPredicate };

// Feature-owned query groups (schema v3). This file is the hub: feature
// agents add SQL in their own module and it is re-exported from here.
export { APP_METADATA_QUERIES } from './sqlQueriesAppMetadata';
export { NOTIFICATION_QUERIES } from './sqlQueriesNotifications';
export { AI_TOOL_QUERIES } from './sqlQueriesAiTools';
export { BUDGET_FUND_QUERIES } from './sqlQueriesBudgetFunds';
export { CLASSIFICATION_QUERIES } from './sqlQueriesClassification';
export { LOAN_QUERIES } from './sqlQueriesLoans';
export { EXCHANGE_RATE_QUERIES } from './sqlQueriesPreferences';
export { IMPORT_QUERIES } from './sqlQueriesImports';
export { TRIP_EXPENSE_QUERIES } from './sqlQueriesTripExpenses';
export { INCOME_SOURCE_QUERIES } from './sqlQueriesIncomeSources';
export { W2_QUERIES } from './sqlQueriesW2';
export { AI_CHANGE_LOG_QUERIES } from './sqlQueriesAiChangeLog';
export { TRANSACTION_DETAIL_QUERIES } from './sqlQueriesTransactionDetails';
export { LABELS_BACKUP_QUERIES } from './sqlQueriesLabelsBackup';
export { STATEMENT_BALANCE_QUERIES } from './sqlQueriesStatementBalances';

// Transaction Queries
export const TRANSACTION_QUERIES = {
  GET_ALL: `
    SELECT 
      t.*,
      c.name as category_name,
      c.color as category_color,
      c.type as category_type,
      comp.name as company_name,
      a.name as account_name,
      a.type as account_type,
      p.name as project_name,
      tr.name as trip_name
    FROM transactions t
    LEFT JOIN categories c ON t.category_id = c.id
    LEFT JOIN companies comp ON t.company_id = comp.id
    LEFT JOIN accounts a ON t.account_id = a.id
    LEFT JOIN projects p ON t.project_id = p.id
    LEFT JOIN trips tr ON t.trip_id = tr.id
    ORDER BY t.date DESC, t.id DESC
  `,

  CREATE: `
    INSERT INTO transactions (date, amount, description, comment, account_id, card_id, category_id, company_id, project_id, trip_id, type, transaction_hash)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    RETURNING id
  `,

  SET_CATEGORY: `
    UPDATE transactions
    SET category_id = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `,

  SET_COMPANY: `
    UPDATE transactions
    SET company_id = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `,

  SET_COMMENT: `
    UPDATE transactions
    SET comment = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `,

  GET_RAW_BY_ID: `SELECT * FROM transactions WHERE id = ?`,

  CHECK_HASH_EXISTS_EXCLUDING: `
    SELECT COUNT(*) as count FROM transactions WHERE transaction_hash = ? AND id != ?
  `,

  // Full edit. The hash is recomputed by the service when a key field changed;
  // type_locked / type_source record that the user chose the type by hand.
  UPDATE_FULL: `
    UPDATE transactions
    SET date = ?, amount = ?, description = ?, comment = ?, account_id = ?, card_id = ?,
        category_id = ?, company_id = ?, project_id = ?, trip_id = ?, type = ?, type_locked = ?, type_source = ?,
        transaction_hash = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `,

  DELETE: `DELETE FROM transactions WHERE id = ?`,

  SET_FLAG: `UPDATE transactions SET is_flagged = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,

  SET_EXCLUDED: `UPDATE transactions SET is_excluded = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,

  // A manual type change locks the type so later automatic classification never undoes it.
  SET_TYPE: `
    UPDATE transactions
    SET type = ?, type_locked = 1, type_source = 'manual', type_confidence = NULL, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `,

  UPDATE_PROJECT_TRIP: `
    UPDATE transactions 
    SET project_id = ?, trip_id = ?, updated_at = CURRENT_TIMESTAMP 
    WHERE id = ?
  `,

  UPDATE_CLASSIFICATION: `
    UPDATE transactions
    SET category_id = ?, company_id = ?, project_id = ?, trip_id = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `,

  GET_BY_PROJECT: `
    SELECT 
      t.*,
      c.name as category_name,
      c.color as category_color,
      c.type as category_type,
      comp.name as company_name,
      a.name as account_name,
      a.type as account_type
    FROM transactions t
    LEFT JOIN categories c ON t.category_id = c.id
    LEFT JOIN companies comp ON t.company_id = comp.id
    LEFT JOIN accounts a ON t.account_id = a.id
    WHERE t.project_id = ?
    ORDER BY t.date DESC, t.id DESC
  `,

  GET_BY_TRIP: `
    SELECT 
      t.*,
      c.name as category_name,
      c.color as category_color,
      c.type as category_type,
      comp.name as company_name,
      a.name as account_name,
      a.type as account_type
    FROM transactions t
    LEFT JOIN categories c ON t.category_id = c.id
    LEFT JOIN companies comp ON t.company_id = comp.id
    LEFT JOIN accounts a ON t.account_id = a.id
    WHERE t.trip_id = ?
    ORDER BY t.date DESC, t.id DESC
  `,

  GET_BY_DATE_RANGE: `
    SELECT 
      t.*,
      c.name as category_name,
      c.color as category_color,
      c.type as category_type,
      comp.name as company_name,
      a.name as account_name,
      a.type as account_type,
      p.name as project_name,
      tr.name as trip_name
    FROM transactions t
    LEFT JOIN categories c ON t.category_id = c.id
    LEFT JOIN companies comp ON t.company_id = comp.id
    LEFT JOIN accounts a ON t.account_id = a.id
    LEFT JOIN projects p ON t.project_id = p.id
    LEFT JOIN trips tr ON t.trip_id = tr.id
    WHERE t.date BETWEEN ? AND ?
    ORDER BY t.date DESC, t.id DESC
  `,

  GET_BY_DATE_RANGE_AND_TYPE: `
    SELECT 
      t.*,
      c.name as category_name,
      c.color as category_color,
      c.type as category_type,
      comp.name as company_name,
      a.name as account_name,
      a.type as account_type,
      p.name as project_name,
      tr.name as trip_name
    FROM transactions t
    LEFT JOIN categories c ON t.category_id = c.id
    LEFT JOIN companies comp ON t.company_id = comp.id
    LEFT JOIN accounts a ON t.account_id = a.id
    LEFT JOIN projects p ON t.project_id = p.id
    LEFT JOIN trips tr ON t.trip_id = tr.id
    WHERE t.date BETWEEN ? AND ? AND c.type = ?
    ORDER BY t.date DESC, t.id DESC
  `,

  CHECK_HASH_EXISTS: `
    SELECT COUNT(*) as count FROM transactions WHERE transaction_hash = ?
    `,
  
  GET_RECENT: `
    SELECT
      t.*,
      c.name as category_name,
      c.color as category_color,
      c.type as category_type,
      comp.name as company_name,
      a.name as account_name,
      a.type as account_type,
      p.name as project_name,
      tr.name as trip_name
    FROM transactions t
    LEFT JOIN categories c ON t.category_id = c.id
    LEFT JOIN companies comp ON t.company_id = comp.id
    LEFT JOIN accounts a ON t.account_id = a.id
    LEFT JOIN projects p ON t.project_id = p.id
    LEFT JOIN trips tr ON t.trip_id = tr.id
    ORDER BY t.date DESC, t.id DESC
    LIMIT ?
  `,

  GET_COUNT_BY_PROJECT: `
    SELECT COUNT(*) as total FROM transactions WHERE project_id = ?
  `,

  GET_COUNT_BY_TRIP: `
    SELECT COUNT(*) as total FROM transactions WHERE trip_id = ?
  `,

  GET_ALL_HASHES: `
    SELECT transaction_hash FROM transactions
  `,

  TRUNCATE_IMPORT_TABLE: `
    DELETE FROM temp_import_transactions
  `,

  // Batched temp-table load: a single transaction inserts every row and
  // RETURNING gives each new id in order (requires SQLite >= 3.35; bundled
  // wa-sqlite is 3.50.x). Callers rely on the returned ids being positionally
  // aligned with the input rows. Classification columns start at their
  // defaults and are filled by the import's detection step.
  INSERT_TEMP_TRANSACTION_RETURNING_ID: `
    INSERT INTO temp_import_transactions (date, amount, description, comment, account_id, card_id, category_id, company_id, project_id, trip_id, type, transaction_hash, external_id, hash_variation_seed)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    RETURNING id
  `,

  // A staged row is a duplicate when its content hash already exists, or when
  // the bank's own reference number already exists for the same account and
  // amount (a second dedup key that survives description reformatting).
  // Returns one row per staged row BULK_INSERT_FROM_TEMP would skip (same two
  // tests). Counted from the staged side: one CSV row can match many stored
  // rows, so counting stored rows made "unique to import" negative. Staged
  // hashes are distinct (repeats in a file carry their own variation seed).
  CHECK_DUPLICATES_IN_TEMP: `
    SELECT tmp.transaction_hash
    FROM temp_import_transactions tmp
    WHERE EXISTS (
      SELECT 1 FROM transactions t WHERE t.transaction_hash = tmp.transaction_hash
    )
    OR (
      tmp.external_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM transactions t
        WHERE t.external_id = tmp.external_id
          AND t.account_id = tmp.account_id
          AND t.amount = tmp.amount
      )
    )
  `,

  // The single parameter is the import_batches id stamped on every inserted row
  // (or NULL). The classification decided at analysis time travels with the row.
  BULK_INSERT_FROM_TEMP: `
    INSERT INTO transactions (date, amount, description, comment, account_id, card_id, category_id, company_id, project_id, trip_id, type, transaction_hash, hash_variation_seed, external_id, transfer_group_id, type_source, type_confidence, import_batch_id)
    SELECT date, amount, description, comment, account_id, card_id, category_id, company_id, project_id, trip_id, type, transaction_hash, hash_variation_seed, external_id, transfer_group_id, type_source, type_confidence, ?
    FROM temp_import_transactions
    WHERE NOT EXISTS (
      SELECT 1 FROM transactions t WHERE t.transaction_hash = temp_import_transactions.transaction_hash
    )
    AND NOT EXISTS (
      SELECT 1 FROM transactions t
      WHERE temp_import_transactions.external_id IS NOT NULL
        AND t.external_id = temp_import_transactions.external_id
        AND t.account_id = temp_import_transactions.account_id
        AND t.amount = temp_import_transactions.amount
    )
  `,

  COUNT_TEMP_TRANSACTIONS: `
    SELECT COUNT(*) as count FROM temp_import_transactions
  `,

  DELETE_TEMP_TRANSACTIONS_BY_IDS: `
    DELETE FROM temp_import_transactions WHERE id IN (__IDS__)
  `,
};

// Category Queries
export const CATEGORY_QUERIES = {
  GET_ALL: `SELECT * FROM categories ORDER BY type, name`,
  CREATE: `INSERT INTO categories (name, color, type) VALUES (?, ?, ?) RETURNING id`,
  FIND_BY_NAME: `SELECT * FROM categories WHERE LOWER(name) = LOWER(?) LIMIT 1`,
  GET_BY_ID: `SELECT * FROM categories WHERE id = ?`,
  UPDATE: `UPDATE categories SET name = ?, color = ?, type = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
  DELETE: `DELETE FROM categories WHERE id = ?`,
};

// Company Queries
export const COMPANY_QUERIES = {
  GET_ALL: `SELECT * FROM companies ORDER BY name`,
  CREATE: `INSERT INTO companies (name) VALUES (?) RETURNING id`,
  FIND_BY_NAME: `SELECT * FROM companies WHERE LOWER(name) = LOWER(?) LIMIT 1`,
  GET_BY_ID: `SELECT * FROM companies WHERE id = ?`,
  UPDATE: `UPDATE companies SET name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
  DELETE: `DELETE FROM companies WHERE id = ?`,
};

// User Queries
export const USER_QUERIES = {
  GET_ALL: `SELECT * FROM users ORDER BY is_primary DESC, display_name`,
  CREATE: `INSERT INTO users (display_name, is_primary) VALUES (?, ?) RETURNING id`,
  GET_PRIMARY: `SELECT * FROM users WHERE is_primary = 1 ORDER BY id LIMIT 1`,
  RENAME_PRIMARY: `UPDATE users SET display_name = ?, updated_at = CURRENT_TIMESTAMP WHERE is_primary = 1`,
  GET_BY_ID: `SELECT * FROM users WHERE id = ?`,
  UPDATE: `UPDATE users SET display_name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
  DELETE: `DELETE FROM users WHERE id = ?`,
};

// Account Queries
export const ACCOUNT_QUERIES = {
  // Everything resolveAccountBalance needs per account: the starting balance,
  // the newest statement balance and the transactions after each. A
  // statement's date is the end of that day, so later rows are date > as_of;
  // the starting balance is the start of its day, so rows count from date >=.
  // Excluded rows are left in: "exclude from reports" does not undo the money.
  GET_BALANCES: `
    SELECT
      a.id AS account_id,
      a.type AS account_type,
      a.opening_balance,
      a.opening_balance_date,
      s.as_of_date AS snapshot_date,
      s.balance AS snapshot_balance,
      (SELECT COALESCE(SUM(t.amount), 0) FROM transactions t
        WHERE t.account_id = a.id AND (a.opening_balance_date IS NULL OR t.date >= a.opening_balance_date)) AS total_since_opening,
      (SELECT COUNT(*) FROM transactions t
        WHERE t.account_id = a.id AND (a.opening_balance_date IS NULL OR t.date >= a.opening_balance_date)) AS count_since_opening,
      (SELECT COALESCE(SUM(t.amount), 0) FROM transactions t
        WHERE t.account_id = a.id AND s.as_of_date IS NOT NULL AND t.date > s.as_of_date) AS total_after_snapshot,
      (SELECT COUNT(*) FROM transactions t
        WHERE t.account_id = a.id AND s.as_of_date IS NOT NULL AND t.date > s.as_of_date) AS count_after_snapshot,
      (SELECT MAX(t.date) FROM transactions t WHERE t.account_id = a.id) AS latest_transaction_date
    FROM accounts a
    LEFT JOIN account_balance_snapshots s ON s.id = (
      SELECT s2.id FROM account_balance_snapshots s2
      WHERE s2.account_id = a.id
      ORDER BY s2.as_of_date DESC, s2.id DESC
      LIMIT 1
    )
    ORDER BY a.id
  `,
  GET_ALL: `
    SELECT 
      a.*, 
      u.display_name as owner_display_name
    FROM accounts a
    LEFT JOIN users u ON a.owner_user_id = u.id
    ORDER BY a.name, a.id
  `,
  CREATE: `
    INSERT INTO accounts (name, type, ownership, owner_user_id, institution, opening_balance, opening_balance_date, credit_limit, is_active, currency)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    RETURNING id
  `,
  GET_BY_ID: `
    SELECT 
      a.*, 
      u.display_name as owner_display_name
    FROM accounts a
    LEFT JOIN users u ON a.owner_user_id = u.id
    WHERE a.id = ?
  `,
  GET_BY_USER_ID: `
    SELECT a.*, u.display_name as owner_display_name
    FROM accounts a
    LEFT JOIN users u ON a.owner_user_id = u.id
    WHERE a.owner_user_id = ?
    ORDER BY a.name
  `,
  UPDATE: `
    UPDATE accounts
    SET name = ?, type = ?, ownership = ?, institution = ?, opening_balance = ?, opening_balance_date = ?,
        credit_limit = ?, is_active = ?, currency = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `,
  DELETE: `DELETE FROM accounts WHERE id = ?`,
};

// Import Batch Queries — one row per import run (see import_batches)
export const IMPORT_BATCH_QUERIES = {
  CREATE: `
    INSERT INTO import_batches (source, file_name, account_ids_json, total_rows)
    VALUES (?, ?, ?, ?)
    RETURNING id
  `,
  // Date bounds come from the rows the batch actually inserted.
  FINALIZE: `
    UPDATE import_batches
    SET inserted_count = ?, duplicate_count = ?, skipped_count = ?, rejected_count = ?,
        min_date = (SELECT MIN(t.date) FROM transactions t WHERE t.import_batch_id = import_batches.id),
        max_date = (SELECT MAX(t.date) FROM transactions t WHERE t.import_batch_id = import_batches.id)
    WHERE id = ?
  `,
  GET_RECENT: `SELECT * FROM import_batches ORDER BY imported_at DESC, id DESC LIMIT ?`,
  DELETE: `DELETE FROM import_batches WHERE id = ?`,
};

// Account Card Queries
export const ACCOUNT_CARD_QUERIES = {
  // Every card with its cardholder, for the account labels (`Account.cards`).
  // No `full_number`: the cached accounts list reaches every page and the AI tools.
  GET_ALL: `
    SELECT
      ac.id, ac.account_id, ac.last_four, ac.nickname, ac.user_id, ac.created_at,
      u.display_name as user_display_name
    FROM account_cards ac
    LEFT JOIN users u ON ac.user_id = u.id
    ORDER BY ac.account_id, ac.created_at, ac.id
  `,
  GET_BY_ACCOUNT_ID: `
    SELECT 
      ac.*,
      u.display_name as user_display_name
    FROM account_cards ac
    LEFT JOIN users u ON ac.user_id = u.id
    WHERE ac.account_id = ?
    ORDER BY ac.created_at
  `,
  GET_BY_LAST_FOUR: `
    SELECT
      ac.*,
      a.name as account_name,
      a.type as account_type
    FROM account_cards ac
    JOIN accounts a ON ac.account_id = a.id
    WHERE ac.last_four = ?
  `,
  CREATE: `INSERT INTO account_cards (account_id, last_four, full_number, nickname, user_id) VALUES (?, ?, ?, ?, ?) RETURNING id`,
  UPDATE: `UPDATE account_cards SET last_four = ?, full_number = ?, nickname = ?, user_id = ? WHERE id = ?`,
  DELETE: `DELETE FROM account_cards WHERE id = ?`,
  FIND_ACCOUNT_BY_LAST_FOUR: `
    SELECT DISTINCT
      a.*, u.display_name as owner_display_name
    FROM account_cards ac
    JOIN accounts a ON ac.account_id = a.id
    LEFT JOIN users u ON a.owner_user_id = u.id
    WHERE ac.last_four = ?
  `,
  FIND_ACCOUNT_BY_FULL_NUMBER: `
    SELECT DISTINCT
      a.*, u.display_name as owner_display_name
    FROM account_cards ac
    JOIN accounts a ON ac.account_id = a.id
    LEFT JOIN users u ON a.owner_user_id = u.id
    WHERE ac.full_number = ?
  `,
};

// Account-User junction removed; ownership is via accounts.owner_user_id

// Budget Plan Queries
export const BUDGET_PLAN_QUERIES = {
  GET_ALL_PLANS: `SELECT * FROM budget_plans ORDER BY effective_month DESC`,
  GET_PLAN_BY_MONTH: `SELECT * FROM budget_plans WHERE effective_month = ?`,
  GET_EFFECTIVE_PLAN_FOR_MONTH: `
    SELECT * FROM budget_plans
    WHERE effective_month <= ?
    ORDER BY effective_month DESC
    LIMIT 1
  `,
  UPSERT_PLAN: `
    INSERT INTO budget_plans (effective_month, total_amount, notes)
    VALUES (?, ?, ?)
    ON CONFLICT(effective_month) DO UPDATE SET
      total_amount = excluded.total_amount,
      notes = excluded.notes,
      updated_at = CURRENT_TIMESTAMP
    RETURNING id
  `,
  DELETE_PLAN: `DELETE FROM budget_plans WHERE id = ?`,
  GET_ALL_PLAN_CATEGORIES: `
    SELECT
      bpc.*,
      c.name as category_name,
      c.color as category_color
    FROM budget_plan_categories bpc
    LEFT JOIN categories c ON bpc.category_id = c.id
    ORDER BY bpc.plan_id, c.name
  `,
  DELETE_PLAN_CATEGORIES: `DELETE FROM budget_plan_categories WHERE plan_id = ?`,
  INSERT_PLAN_CATEGORY: `
    INSERT INTO budget_plan_categories (plan_id, category_id, amount, carry_mode, carry_reset)
    VALUES (?, ?, ?, ?, ?)
  `,
  ACTUAL_EXPENSES_BY_MONTH_CATEGORY: `
    SELECT
      strftime('%Y-%m', t.date) as month,
      t.category_id,
      SUM(${spendExpr()}) as total
    FROM transactions t
    WHERE ${spendingRowsPredicate()} AND t.date BETWEEN ? AND ?
    GROUP BY strftime('%Y-%m', t.date), t.category_id
  `,
  /**
   * Income received from the active income sources by month (schema v10):
   * deposits linked to a salary source plus income rows on a linked account,
   * each row once. `extra` is the part that is not regular pay.
   */
  ACTUAL_INCOME_LINKED_BY_MONTH: `
    SELECT
      strftime('%Y-%m', t.date) AS month,
      SUM(${incomeExpr()}) AS total,
      SUM(CASE WHEN d.kind IS NOT NULL AND d.kind != 'regular' THEN ${incomeExpr()} ELSE 0 END) AS extra
    FROM transactions t
    LEFT JOIN income_source_deposits d
      ON d.transaction_id = t.id
     AND d.match_source != 'excluded'
     AND EXISTS (SELECT 1 FROM income_sources s WHERE s.id = d.income_source_id AND s.is_active = 1)
    WHERE t.type = 'income' AND t.is_excluded = 0 AND t.date BETWEEN ? AND ?
      AND (
        d.transaction_id IS NOT NULL
        OR EXISTS (
          SELECT 1 FROM income_sources src
          WHERE src.kind = 'linked_account' AND src.account_id = t.account_id AND src.is_active = 1
        )
      )
    GROUP BY strftime('%Y-%m', t.date)
  `,
};

// Project Queries
export const PROJECT_QUERIES = {
  GET_ALL: `SELECT * FROM projects ORDER BY created_at DESC`,
  CREATE: `INSERT INTO projects (name, company_name, contact_details, project_category, status, start_date, end_date, estimated_cost, actual_cost, notes, budget_category_id, monthly_contribution, contribution_start_month) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
  GET_BY_ID: `SELECT * FROM projects WHERE id = ?`,
  UPDATE: `UPDATE projects SET name = ?, company_name = ?, contact_details = ?, project_category = ?, status = ?, start_date = ?, end_date = ?, estimated_cost = ?, actual_cost = ?, notes = ?, budget_category_id = ?, monthly_contribution = ?, contribution_start_month = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
  DELETE: `DELETE FROM projects WHERE id = ?`,
  GET_COSTS: `
    SELECT
      p.estimated_cost,
      p.actual_cost,
      COALESCE(SUM(${spendExpr()}), 0) as transactions_total
    FROM projects p
    LEFT JOIN transactions t ON p.id = t.project_id
    WHERE p.id = ?
    GROUP BY p.id, p.estimated_cost, p.actual_cost
  `,

  GET_ALL_COSTS: `
    SELECT
      p.id as project_id,
      COALESCE(p.estimated_cost, 0) as estimated,
      COALESCE(p.actual_cost, 0) as actual,
      COALESCE(SUM(${spendExpr()}), 0) as transactions_total
    FROM projects p
    LEFT JOIN transactions t ON p.id = t.project_id
    GROUP BY p.id, p.estimated_cost, p.actual_cost
  `,
};

// Trip Queries
export const TRIP_QUERIES = {
  GET_ALL: `
    SELECT * FROM trips 
    ORDER BY name ASC
  `,

  CREATE: `
    INSERT INTO trips (name, destination, purpose, trip_category, status, start_date, end_date, estimated_cost, actual_cost, notes, budget_category_id, monthly_contribution, contribution_start_month, expense_mode, reimburser)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    RETURNING id
  `,

  GET_BY_ID: `
    SELECT * FROM trips WHERE id = ?
  `,

  UPDATE: `
    UPDATE trips 
    SET name = ?, destination = ?, purpose = ?, trip_category = ?, status = ?, start_date = ?, end_date = ?, estimated_cost = ?, actual_cost = ?, notes = ?, budget_category_id = ?, monthly_contribution = ?, contribution_start_month = ?, expense_mode = ?, reimburser = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `,

  DELETE: `
    DELETE FROM trips WHERE id = ?
  `,

  GET_COSTS: `
    SELECT 
      COALESCE(t.estimated_cost, 0) as estimated,
      COALESCE(t.actual_cost, 0) as actual,
      COALESCE(SUM(${spendExpr('tr')}), 0) as transactions_total
    FROM trips t
    LEFT JOIN transactions tr ON tr.trip_id = t.id
    WHERE t.id = ?
    GROUP BY t.id
  `
};

// Analytics Queries
export const ANALYTICS_QUERIES = {
  // Income/expense is decided by transactions.type everywhere; categories.type is a
  // display default only. Uncategorized spend is a real bucket, not a dropped row,
  // so the category pie sums to the same total as the dashboard summary card.
  SPENDING_BY_CATEGORY: `
    SELECT
      COALESCE(c.id, 'uncategorized') as category_id,
      COALESCE(c.name, 'Uncategorized') as category_name,
      COALESCE(c.color, '#9e9e9e') as color,
      SUM(${spendExpr()}) as total
    FROM transactions t
    LEFT JOIN categories c ON t.category_id = c.id
    /*__FILTER_JOINS__*/
    WHERE ${spendingRowsPredicate()} AND t.date BETWEEN ? AND ?
    /*__FILTERS__*/
    GROUP BY c.id
    HAVING total > 0
    ORDER BY total DESC
  `,

  SPENDING_BY_COMPANY_SERVICE: `
    SELECT
      COALESCE(comp.id, 'unassigned') as company_id,
      COALESCE(comp.name, 'No Company') as company_name,
      mr.service_name as service_name,
      SUM(${spendExpr()}) as total
    FROM transactions t
    LEFT JOIN companies comp ON t.company_id = comp.id
    LEFT JOIN transaction_series_links tsl ON tsl.transaction_id = t.id
    LEFT JOIN recurring_series rs ON rs.id = tsl.series_id
    LEFT JOIN merchant_rules mr ON mr.id = rs.rule_id
    LEFT JOIN accounts a ON t.account_id = a.id
    /*__FILTER_JOINS__*/
    WHERE ${spendingRowsPredicate()} AND t.date BETWEEN ? AND ?
    /*__FILTERS__*/
    GROUP BY comp.id, comp.name, mr.service_name
    HAVING total > 0
    ORDER BY total DESC
  `,

  SPENDING_BY_RECURRING_SERIES: `
    SELECT
      rs.id as series_id,
      rs.name as series_name,
      rs.kind,
      SUM(${spendExpr()}) as total
    FROM transaction_series_links tsl
    JOIN recurring_series rs ON rs.id = tsl.series_id
    JOIN transactions t ON t.id = tsl.transaction_id
    LEFT JOIN accounts a ON t.account_id = a.id
    /*__FILTER_JOINS__*/
    WHERE ${spendingRowsPredicate()} AND t.date BETWEEN ? AND ?
    /*__FILTERS__*/
    GROUP BY rs.id, rs.name, rs.kind
    HAVING total > 0
    ORDER BY total DESC
  `,

  INCOME_BY_CATEGORY: `
    SELECT
      COALESCE(c.id, 'uncategorized') as category_id,
      COALESCE(c.name, 'Uncategorized') as category_name,
      COALESCE(c.color, '#9e9e9e') as color,
      SUM(${incomeExpr()}) as total
    FROM transactions t
    LEFT JOIN categories c ON t.category_id = c.id
    LEFT JOIN accounts a ON t.account_id = a.id
    /*__FILTER_JOINS__*/
    WHERE t.type = 'income' AND t.is_excluded = 0 AND t.date BETWEEN ? AND ?
    /*__FILTERS__*/
    GROUP BY c.id
    HAVING total > 0
    ORDER BY total DESC
  `,

  MONTHLY_TRENDS: `
    SELECT
      strftime('%Y-%m', t.date) as month,
      SUM(${incomeExpr()}) as income,
      SUM(${spendExpr()}) as expense
    FROM transactions t
    LEFT JOIN accounts a ON t.account_id = a.id
    /*__FILTER_JOINS__*/
    WHERE t.date >= date('now', ? || ' months')
    /*__FILTERS__*/
    GROUP BY strftime('%Y-%m', t.date)
    ORDER BY month DESC
  `,

  DASHBOARD_SUMMARY: `
    SELECT
      SUM(CASE WHEN t.is_excluded = 0 THEN 1 ELSE 0 END) as transaction_count,
      SUM(${incomeExpr()}) as total_income,
      SUM(${spendExpr()}) as total_expenses
    FROM transactions t
    LEFT JOIN accounts a ON t.account_id = a.id
    /*__FILTER_JOINS__*/
    WHERE t.date BETWEEN ? AND ?
    /*__FILTERS__*/
  `,

  INCOME_BY_SOURCE: `
    SELECT
      a.id as account_id,
      a.name as account_name,
      u.display_name as user_display_name,
      c.id as category_id,
      c.name as category_name,
      c.color as category_color,
      SUM(${incomeExpr()}) as total
    FROM transactions t
    JOIN accounts a ON t.account_id = a.id
    LEFT JOIN users u ON a.owner_user_id = u.id
    LEFT JOIN categories c ON t.category_id = c.id
    /*__FILTER_JOINS__*/
    WHERE t.type = 'income' AND t.is_excluded = 0 AND t.date BETWEEN ? AND ?
    /*__FILTERS__*/
    GROUP BY a.id, c.id
    HAVING total > 0
    ORDER BY total DESC
  `,

  TRENDS_BY_DATE_RANGE: `
    SELECT
      strftime('%Y-%m', t.date) as month,
      SUM(${incomeExpr()}) as income,
      SUM(${spendExpr()}) as expense
    FROM transactions t
    LEFT JOIN accounts a ON t.account_id = a.id
    /*__FILTER_JOINS__*/
    WHERE t.date BETWEEN ? AND ?
    /*__FILTERS__*/
    GROUP BY strftime('%Y-%m', t.date)
    ORDER BY month ASC
  `,

  // Month x category expense matrix, for the stacked "what drove the spike" chart.
  // Shaped like BUDGET_PLAN_QUERIES.ACTUAL_EXPENSES_BY_MONTH_CATEGORY, but scopeable
  // and carrying category name/color so series match the category pie.
  SPENDING_BY_MONTH_CATEGORY: `
    SELECT
      strftime('%Y-%m', t.date) as month,
      COALESCE(c.id, 'uncategorized') as category_id,
      COALESCE(c.name, 'Uncategorized') as category_name,
      COALESCE(c.color, '#9e9e9e') as color,
      SUM(${spendExpr()}) as total
    FROM transactions t
    LEFT JOIN categories c ON t.category_id = c.id
    /*__FILTER_JOINS__*/
    WHERE ${spendingRowsPredicate()} AND t.date BETWEEN ? AND ?
    /*__FILTERS__*/
    GROUP BY strftime('%Y-%m', t.date), c.id
    HAVING total > 0
    ORDER BY month ASC
  `,

  // Splits monthly expenses into "committed" (linked to a recurring series) vs
  // discretionary — how much of a month is spoken for before any choice is made.
  SPENDING_COMMITTED_BY_MONTH: `
    SELECT
      strftime('%Y-%m', t.date) as month,
      SUM(CASE WHEN tsl.transaction_id IS NOT NULL THEN ${spendExpr()} ELSE 0 END) as committed,
      SUM(CASE WHEN tsl.transaction_id IS NULL THEN ${spendExpr()} ELSE 0 END) as discretionary
    FROM transactions t
    LEFT JOIN transaction_series_links tsl ON tsl.transaction_id = t.id
    /*__FILTER_JOINS__*/
    WHERE ${spendingRowsPredicate()} AND t.date BETWEEN ? AND ?
    /*__FILTERS__*/
    GROUP BY strftime('%Y-%m', t.date)
    ORDER BY month ASC
  `,

  // Attributes each row to the person who actually spent it: the card holder when
  // the row carries a card, otherwise the account owner. A spouse's card on a
  // shared credit account therefore shows under the spouse, not the owner.
  ACCOUNT_ANALYSIS: `
    SELECT
      COALESCE(card.user_id, a.owner_user_id) as user_id,
      COALESCE(card_user.display_name, owner_user.display_name) as user_display_name,
      SUM(${incomeExpr()}) as income,
      SUM(${spendExpr()}) as expenses
    FROM transactions t
    JOIN accounts a ON t.account_id = a.id
    LEFT JOIN account_cards card ON t.card_id = card.id
    LEFT JOIN users card_user ON card.user_id = card_user.id
    LEFT JOIN users owner_user ON a.owner_user_id = owner_user.id
    /*__FILTER_JOINS__*/
    WHERE t.date BETWEEN ? AND ?
    /*__FILTERS__*/
    GROUP BY COALESCE(card.user_id, a.owner_user_id)
    ORDER BY (income + expenses) DESC
  `,
};

// Subscription / Merchant Rule Queries
export const SUBSCRIPTION_QUERIES = {
  // --- merchant_rules ---
  GET_ALL_RULES: `SELECT * FROM merchant_rules ORDER BY priority, LENGTH(pattern) DESC, rule_key`,
  GET_ENABLED_RULES: `SELECT * FROM merchant_rules WHERE enabled = 1 ORDER BY priority, LENGTH(pattern) DESC, rule_key`,
  GET_RULE_BY_ID: `SELECT * FROM merchant_rules WHERE id = ?`,
  CREATE_RULE: `
    INSERT INTO merchant_rules (rule_key, source, pattern, match_type, priority, merchant_name, service_name, default_kind, enabled, user_modified, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id
  `,
  UPDATE_RULE: `
    UPDATE merchant_rules
    SET pattern = ?, match_type = ?, priority = ?, merchant_name = ?, service_name = ?, default_kind = ?, enabled = ?, notes = ?,
        user_modified = CASE WHEN source = 'community' THEN 1 ELSE user_modified END,
        updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `,
  DELETE_RULE: `DELETE FROM merchant_rules WHERE id = ? AND source = 'user'`,
  DISABLE_RULE: `UPDATE merchant_rules SET enabled = 0, user_modified = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
  // Community reseed upsert: respects user edits via the user_modified guard
  UPSERT_COMMUNITY_RULE: `
    INSERT INTO merchant_rules (rule_key, source, pattern, match_type, priority, merchant_name, service_name, default_kind, enabled)
    VALUES (?, 'community', ?, ?, ?, ?, ?, ?, 1)
    ON CONFLICT(rule_key) DO UPDATE SET
      pattern = excluded.pattern,
      match_type = excluded.match_type,
      priority = excluded.priority,
      merchant_name = excluded.merchant_name,
      service_name = excluded.service_name,
      default_kind = excluded.default_kind,
      updated_at = CURRENT_TIMESTAMP
    WHERE merchant_rules.user_modified = 0
  `,
  COUNT_RULES_BY_SOURCE: `SELECT source, COUNT(*) as count FROM merchant_rules GROUP BY source`,
  // Restore-from-export upsert: re-importing the same file updates the matching
  // user rule in place (by rule_key) instead of duplicating it.
  IMPORT_USER_RULE: `
    INSERT INTO merchant_rules (rule_key, source, pattern, match_type, priority, merchant_name, service_name, default_kind, enabled, user_modified, notes)
    VALUES (?, 'user', ?, ?, ?, ?, ?, ?, ?, 1, ?)
    ON CONFLICT(rule_key) DO UPDATE SET
      pattern = excluded.pattern,
      match_type = excluded.match_type,
      priority = excluded.priority,
      merchant_name = excluded.merchant_name,
      service_name = excluded.service_name,
      default_kind = excluded.default_kind,
      enabled = excluded.enabled,
      notes = excluded.notes,
      updated_at = CURRENT_TIMESTAMP
    WHERE merchant_rules.source = 'user'
  `,

  // --- recurring_series ---
  GET_SERIES_WITH_STATS: `
    SELECT
      rs.*,
      comp.name as company_name,
      COUNT(t.id) as transaction_count,
      COALESCE(SUM(${spendExpr()}), 0) as total_spent,
      latest_card.last_four as card_last_four,
      latest_card.nickname as card_nickname,
      (
        -- Account of the most recent linked transaction (any date): whose imports
        -- tell whether the next payment arrived (schema v8 overdue confirmation).
        SELECT t3.account_id
        FROM transaction_series_links tsl3
        JOIN transactions t3 ON t3.id = tsl3.transaction_id
        WHERE tsl3.series_id = rs.id
        ORDER BY t3.date DESC, t3.id DESC
        LIMIT 1
      ) as latest_account_id
    FROM recurring_series rs
    LEFT JOIN companies comp ON rs.company_id = comp.id
    LEFT JOIN transaction_series_links tsl ON tsl.series_id = rs.id
    LEFT JOIN transactions t ON t.id = tsl.transaction_id
      AND (? IS NULL OR t.date >= ?)
      AND (? IS NULL OR t.date <= ?)
      /*__SCOPE__*/
    LEFT JOIN account_cards latest_card ON latest_card.id = (
      -- Card of the most recent transaction linked to this series, regardless of the
      -- stats date range above: the card column reflects "what charges it today", not the filter.
      SELECT t2.card_id
      FROM transaction_series_links tsl2
      JOIN transactions t2 ON t2.id = tsl2.transaction_id
      WHERE tsl2.series_id = rs.id AND t2.card_id IS NOT NULL
      ORDER BY t2.date DESC, t2.id DESC
      LIMIT 1
    )
    GROUP BY rs.id
    ORDER BY rs.status, rs.kind, rs.name
  `,
  // Series with at least one linked transaction (any date) in the account/user
  // scope; /*__SCOPE__*/ takes the same conditions as GET_SERIES_WITH_STATS.
  GET_SERIES_IDS_IN_SCOPE: `
    SELECT DISTINCT tsl.series_id
    FROM transaction_series_links tsl
    JOIN transactions t ON t.id = tsl.transaction_id
    WHERE 1 = 1
      /*__SCOPE__*/
  `,
  // Lightweight active-series read for the upcoming-commitments forecast. Deliberately
  // avoids the transaction joins in GET_SERIES_WITH_STATS — the forecast only needs cadence.
  GET_ACTIVE_SERIES: `
    SELECT id, name, kind, cadence, expected_amount, next_expected_date
    FROM recurring_series
    WHERE status = 'active'
  `,
  GET_SERIES_BY_ID: `SELECT * FROM recurring_series WHERE id = ?`,
  GET_SERIES_BY_MATCH_KEY: `SELECT * FROM recurring_series WHERE match_key = ?`,
  CREATE_SERIES: `
    INSERT INTO recurring_series (name, company_id, rule_id, kind, cadence, expected_amount, amount_is_variable, status, match_key, last_seen_date, next_expected_date, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id
  `,
  // Scan refresh: updates detection-derived fields only; never touches user-owned name/kind/status/notes
  UPDATE_SERIES_DETECTION: `
    UPDATE recurring_series
    SET cadence = ?, expected_amount = ?, amount_is_variable = ?, last_seen_date = ?, next_expected_date = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `,
  // is_autopay / due_day are optional in the update: NULL keeps is_autopay,
  // and due_day only changes when the "set due_day" flag parameter is 1.
  UPDATE_SERIES: `
    UPDATE recurring_series
    SET name = ?, kind = ?, cadence = ?, expected_amount = ?, status = ?, notes = ?,
        is_autopay = COALESCE(?, is_autopay),
        due_day = CASE WHEN ? = 1 THEN ? ELSE due_day END,
        updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `,
  UPDATE_SERIES_STATUS: `UPDATE recurring_series SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
  UPDATE_SERIES_COMPANY: `UPDATE recurring_series SET company_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
  DELETE_SERIES: `DELETE FROM recurring_series WHERE id = ?`,

  // --- transaction_series_links ---
  LINK_TRANSACTION: `INSERT OR IGNORE INTO transaction_series_links (transaction_id, series_id, match_source) VALUES (?, ?, ?)`,
  LINK_TRANSACTION_MANUAL: `
    INSERT INTO transaction_series_links (transaction_id, series_id, match_source)
    VALUES (?, ?, 'manual')
    ON CONFLICT(transaction_id) DO UPDATE SET series_id = excluded.series_id, match_source = 'manual'
  `,
  DELETE_LINKS_FOR_SERIES: `DELETE FROM transaction_series_links WHERE series_id = ?`,
  DELETE_LINK_FOR_TRANSACTION: `DELETE FROM transaction_series_links WHERE transaction_id = ?`,
  GET_SERIES_TRANSACTIONS: `
    SELECT t.*, comp.name as company_name, a.name as account_name,
      card.last_four AS card_last_four,
      card.nickname AS card_nickname,
      COALESCE(card.user_id, a.owner_user_id) AS effective_user_id,
      COALESCE(card_user.display_name, owner_user.display_name) AS effective_user_name,
      owner_user.display_name AS account_owner_name
    FROM transaction_series_links tsl
    JOIN transactions t ON t.id = tsl.transaction_id
    LEFT JOIN companies comp ON t.company_id = comp.id
    LEFT JOIN accounts a ON t.account_id = a.id
    LEFT JOIN account_cards card ON t.card_id = card.id
    LEFT JOIN users card_user ON card.user_id = card_user.id
    LEFT JOIN users owner_user ON a.owner_user_id = owner_user.id
    WHERE tsl.series_id = ?
    ORDER BY t.date DESC
  `,
  GET_ALL_LINKED_TRANSACTION_IDS: `SELECT transaction_id, series_id FROM transaction_series_links`,

  // --- scan inputs ---
  GET_UNMATCHED_TRANSACTIONS: `SELECT id, description FROM transactions WHERE company_id IS NULL`,
  GET_EXPENSE_TRANSACTIONS_FOR_SCAN: `
    SELECT t.id, t.date, t.amount, t.description, t.company_id
    FROM transactions t
    WHERE t.type = 'expense' AND t.is_excluded = 0
      /*__SCOPE__*/
    ORDER BY t.date ASC
  `,
  UPDATE_TRANSACTION_COMPANY: `
    UPDATE transactions SET company_id = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND company_id IS NULL
  `,

  // --- app_metadata ---
  GET_METADATA: `SELECT value FROM app_metadata WHERE key = ?`,
  SET_METADATA: `
    INSERT INTO app_metadata (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP
  `,
};

// Utility Queries
export const UTILITY_QUERIES = {
  GET_TABLE_INFO: `PRAGMA table_info(?)`,
  VACUUM: `VACUUM`,
  ANALYZE: `ANALYZE`,
};

// Sample Data Loading Queries
export const SAMPLE_DATA_QUERIES = {
  // Insert with explicit ID using REPLACE to handle conflicts (SQLite allows this when AUTOINCREMENT is used)
  INSERT_USER: `INSERT OR REPLACE INTO users (id, display_name, is_primary, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
  INSERT_ACCOUNT: `INSERT OR REPLACE INTO accounts (id, name, type, ownership, owner_user_id, institution, opening_balance, opening_balance_date, credit_limit, is_active, include_in_net_worth, currency, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  INSERT_ACCOUNT_CARD: `INSERT OR REPLACE INTO account_cards (id, account_id, last_four, full_number, nickname, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  INSERT_CATEGORY: `INSERT OR REPLACE INTO categories (id, name, color, type, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
  INSERT_COMPANY: `INSERT OR REPLACE INTO companies (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)`,
  INSERT_TRANSACTION: `INSERT OR REPLACE INTO transactions (id, date, amount, description, comment, account_id, card_id, category_id, company_id, project_id, trip_id, type, transaction_hash, hash_variation_seed, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  INSERT_PROJECT: `INSERT OR REPLACE INTO projects (id, name, company_name, contact_details, project_category, status, start_date, end_date, estimated_cost, actual_cost, notes, budget_category_id, monthly_contribution, contribution_start_month, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  INSERT_TRIP: `INSERT OR REPLACE INTO trips (id, name, destination, purpose, trip_category, status, start_date, end_date, estimated_cost, actual_cost, notes, budget_category_id, monthly_contribution, contribution_start_month, created_at, updated_at, expense_mode, reimburser) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  // Schema v9: trip business parts and the reimbursements received (they
  // point at transaction ids, so they load after transactions).
  INSERT_TRIP_EXPENSE_ALLOCATION: `INSERT OR REPLACE INTO trip_expense_allocations (transaction_id, trip_id, business_amount, status, note, created_at, updated_at, reimbursement_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  INSERT_TRIP_REIMBURSEMENT: `INSERT OR REPLACE INTO trip_reimbursements (id, trip_id, amount, received_date, transaction_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  INSERT_BUDGET_PLAN: `INSERT OR REPLACE INTO budget_plans (id, effective_month, total_amount, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
  INSERT_BUDGET_PLAN_CATEGORY: `INSERT OR REPLACE INTO budget_plan_categories (id, plan_id, category_id, amount, carry_mode, carry_reset, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  INSERT_INCOME_SOURCE: `INSERT OR REPLACE INTO income_sources (id, name, kind, user_id, account_id, amount, frequency, start_date, end_date, is_active, notes, deposit_account_id, match_pattern, employer_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  INSERT_INCOME_SOURCE_SPLIT: `INSERT OR REPLACE INTO income_source_splits (id, income_source_id, account_id, allocation, value, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  INSERT_INCOME_SOURCE_MATCH_RULE: `INSERT OR REPLACE INTO income_source_match_rules (id, income_source_id, pattern, match_type, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  INSERT_W2_STATEMENT: `INSERT OR REPLACE INTO w2_statements (id, user_id, income_source_id, year, employer_name, wages, federal_tax, social_security_tax, medicare_tax, state_tax, local_tax, other_deductions, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  // Schema v4/v5 feature tables: the scans derive the rest (loan_payments,
  // recurring_series, transfer pairing) from these seeds and the transactions.
  INSERT_LOAN: `INSERT OR REPLACE INTO loans (id, name, loan_type, status, owner_user_id, project_id, account_id, lender, opened_date, original_principal, interest_rate, term_months, expected_payment, payment_due_day, first_payment_date, allows_full_payoff, prepayment_terms, promo_end_date, deferred_interest_rate, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  INSERT_LOAN_MATCH_RULE: `INSERT OR REPLACE INTO loan_match_rules (id, loan_id, pattern, match_type, account_id, enabled, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  INSERT_CLASSIFICATION_RULE: `INSERT OR REPLACE INTO classification_rules (id, rule_key, source, pattern, match_type, priority, type, account_id, counterpart_account_id, enabled, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  INSERT_ACCOUNT_BALANCE_SNAPSHOT: `INSERT OR REPLACE INTO account_balance_snapshots (id, account_id, as_of_date, balance, note, created_at, source) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  
  // Reset auto-increment sequences after bulk insert
  RESET_SEQUENCE: `UPDATE sqlite_sequence SET seq = ? WHERE name = ?`,
};
