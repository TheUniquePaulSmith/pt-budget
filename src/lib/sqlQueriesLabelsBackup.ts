// Transaction labels backup: reads for the export, the rows an import is
// matched against, and the one write per changed row. Lists (categories,
// companies, projects, trips, rules) are created through their own queries.
// Re-exported from the sqlQueries.ts hub.

export const LABELS_BACKUP_QUERIES = {
  ACCOUNTS: `SELECT id, name, institution, type, currency FROM accounts ORDER BY id`,
  CARDS: `SELECT account_id, last_four, full_number FROM account_cards ORDER BY account_id, id`,
  ACCOUNT_NUMBERS: `
    SELECT account_id, value, last_four FROM account_identifiers
    WHERE kind = 'number'
    ORDER BY account_id, id
  `,
  CATEGORIES: `SELECT id, name, type, color FROM categories ORDER BY name COLLATE NOCASE`,
  COMPANIES: `SELECT id, name FROM companies ORDER BY name COLLATE NOCASE`,
  PROJECTS: `
    SELECT p.*, c.name AS budget_category_name
    FROM projects p LEFT JOIN categories c ON c.id = p.budget_category_id
    ORDER BY p.id
  `,
  TRIPS: `
    SELECT t.*, c.name AS budget_category_name
    FROM trips t LEFT JOIN categories c ON c.id = t.budget_category_id
    ORDER BY t.id
  `,
  USER_CLASSIFICATION_RULES: `
    SELECT * FROM classification_rules
    WHERE source = 'user'
    ORDER BY priority, LENGTH(pattern) DESC, rule_key
  `,
  USER_MERCHANT_RULES: `
    SELECT mr.*, c.name AS default_category_name
    FROM merchant_rules mr LEFT JOIN categories c ON c.id = mr.default_category_id
    WHERE mr.source = 'user'
    ORDER BY mr.priority, LENGTH(mr.pattern) DESC, mr.rule_key
  `,
  /** Every row with its names joined; the pure builder keeps the labelled ones. */
  EXPORT_TRANSACTIONS: `
    SELECT t.account_id, t.date, t.amount, t.description, t.hash_variation_seed, t.external_id,
           c.name AS category_name, co.name AS company_name, t.project_id, t.trip_id,
           t.type, t.type_source, t.type_locked, t.type_confidence, t.transfer_group_id,
           t.comment, t.is_excluded, t.is_flagged
    FROM transactions t
    LEFT JOIN categories c ON c.id = t.category_id
    LEFT JOIN companies co ON co.id = t.company_id
    ORDER BY t.account_id, t.date, t.id
  `,
  /** The rows of one account an import is matched against. */
  TARGET_ROWS_FOR_ACCOUNT: `
    SELECT id, account_id, date, amount, description, hash_variation_seed, external_id,
           category_id, company_id, project_id, trip_id, type, type_source, type_locked,
           type_confidence, transfer_group_id, comment, is_excluded, is_flagged
    FROM transactions
    WHERE account_id = ?
  `,
  APPLY_LABELS: `
    UPDATE transactions
    SET category_id = ?, company_id = ?, project_id = ?, trip_id = ?,
        type = ?, type_source = ?, type_locked = ?, type_confidence = ?, transfer_group_id = ?,
        comment = ?, is_excluded = ?, is_flagged = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `,
  INSERT_CATEGORY: `INSERT INTO categories (name, color, type) VALUES (?, ?, ?) RETURNING id`,
  INSERT_COMPANY: `INSERT INTO companies (name) VALUES (?) RETURNING id`,
  INSERT_PROJECT: `
    INSERT INTO projects (name, company_name, contact_details, project_category, status, start_date, end_date,
                          estimated_cost, actual_cost, notes, budget_category_id, monthly_contribution, contribution_start_month)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    RETURNING id
  `,
  INSERT_TRIP: `
    INSERT INTO trips (name, destination, purpose, trip_category, status, start_date, end_date, estimated_cost, actual_cost,
                       notes, budget_category_id, monthly_contribution, contribution_start_month, expense_mode, reimburser)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    RETURNING id
  `,
  INSERT_CLASSIFICATION_RULE: `
    INSERT INTO classification_rules (rule_key, source, pattern, match_type, priority, type, account_id, counterpart_account_id, enabled, notes)
    VALUES (?, 'user', ?, ?, ?, ?, ?, ?, ?, ?)
  `,
  SET_MERCHANT_RULE_CATEGORY: `
    UPDATE merchant_rules SET default_category_id = ?, updated_at = CURRENT_TIMESTAMP
    WHERE rule_key = ? AND source = 'user'
  `,
} as const;
