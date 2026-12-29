// SQL for W-2s (schema v13, re-exported from the sqlQueries.ts hub). The
// comparison itself is the pure src/lib/w2Income.ts.

import { rateExpr } from './sqlMoneyExpressions';

export const W2_QUERIES = {
  GET_ALL: `
    SELECT w.*, u.display_name AS user_display_name, s.name AS income_source_name
    FROM w2_statements w
    LEFT JOIN users u ON u.id = w.user_id
    LEFT JOIN income_sources s ON s.id = w.income_source_id
    ORDER BY w.year DESC, u.display_name, w.employer_name, w.id
  `,
  CREATE: `
    INSERT INTO w2_statements (user_id, income_source_id, year, employer_name, wages, federal_tax, social_security_tax, medicare_tax, state_tax, local_tax, other_deductions)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    RETURNING id
  `,
  UPDATE: `
    UPDATE w2_statements
    SET user_id = ?, income_source_id = ?, year = ?, employer_name = ?, wages = ?, federal_tax = ?, social_security_tax = ?,
        medicare_tax = ?, state_tax = ?, local_tax = ?, other_deductions = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `,
  DELETE: `DELETE FROM w2_statements WHERE id = ?`,
  /** Another W-2 of the year on the same source: its paychecks would count twice. */
  FIND_SAME_SOURCE: `SELECT id FROM w2_statements WHERE income_source_id = ? AND year = ? AND id != ? LIMIT 1`,
  // Foreign keys are off on reopened databases, so ON DELETE SET NULL is done by hand.
  CLEAR_SOURCE: `UPDATE w2_statements SET income_source_id = NULL WHERE income_source_id = ?`,
  CLEAR_USER: `UPDATE w2_statements SET user_id = NULL WHERE user_id = ?`,

  /**
   * Pay per source in a year: regular paychecks and bonuses by payday, less
   * the trip reimbursements they carried (already in the default currency).
   */
  PAY_BY_SOURCE: `
    SELECT d.income_source_id,
           SUM(COALESCE(t.amount * ${rateExpr()}, t.amount)
               - COALESCE((SELECT SUM(r.amount) FROM trip_reimbursements r WHERE r.transaction_id = t.id), 0)) AS received
    FROM income_source_deposits d
    JOIN transactions t ON t.id = d.transaction_id
    JOIN accounts a ON a.id = t.account_id
    WHERE t.type = 'income' AND t.is_excluded = 0 AND d.match_source != 'excluded'
      AND d.kind IN ('regular', 'bonus') AND d.pay_date BETWEEN ? AND ?
    GROUP BY d.income_source_id
  `,
  TOTAL_INCOME: `
    SELECT COALESCE(SUM(COALESCE(t.amount * ${rateExpr()}, t.amount)), 0) AS total
    FROM transactions t
    JOIN accounts a ON a.id = t.account_id
    WHERE t.type = 'income' AND t.is_excluded = 0 AND t.date BETWEEN ? AND ?
  `,
};
