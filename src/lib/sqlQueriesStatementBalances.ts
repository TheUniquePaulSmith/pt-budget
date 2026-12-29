// Statement balances (account_balance_snapshots; source and import_batch_id
// since schema v12): what a bank statement says an account held, entered on
// the Accounts page or captured by an import, and the figures the
// reconciliation needs (src/lib/statementReconciliation.ts).
// Owned by the statement balances feature; re-exported from the sqlQueries.ts hub.
// The loan ledger writes its own rows through LOAN_QUERIES.UPSERT_ACCOUNT_SNAPSHOT.

export const STATEMENT_BALANCE_QUERIES = {
  // One account's balances, newest first, each with the sum and number of the
  // account's transactions up to the end of its day: the difference between
  // two rows is what happened between them. Excluded rows are left in:
  // "exclude from reports" does not undo the money. Parameters: account id.
  LIST_FOR_ACCOUNT: `
    SELECT s.id, s.account_id, s.as_of_date, s.balance, s.note, s.created_at, s.source, s.import_batch_id,
           b.file_name AS import_file_name,
           (SELECT COALESCE(SUM(t.amount), 0) FROM transactions t
             WHERE t.account_id = s.account_id AND t.date <= s.as_of_date) AS total_through,
           (SELECT COUNT(*) FROM transactions t
             WHERE t.account_id = s.account_id AND t.date <= s.as_of_date) AS count_through
      FROM account_balance_snapshots s
      LEFT JOIN import_batches b ON b.id = s.import_batch_id
     WHERE s.account_id = ?
     ORDER BY s.as_of_date DESC, s.id DESC`,
  // What the first statement is checked against: the opening balance, and the
  // transactions dated before it (they are not part of it). Parameters: account id.
  ACCOUNT_BASIS: `
    SELECT a.type AS account_type, a.opening_balance, a.opening_balance_date,
           (SELECT COALESCE(SUM(t.amount), 0) FROM transactions t
             WHERE t.account_id = a.id AND a.opening_balance_date IS NOT NULL
               AND t.date < a.opening_balance_date) AS total_before_opening,
           (SELECT COUNT(*) FROM transactions t
             WHERE t.account_id = a.id AND a.opening_balance_date IS NOT NULL
               AND t.date < a.opening_balance_date) AS count_before_opening
      FROM accounts a
     WHERE a.id = ?`,
  // The same for every transacted account at once (the reconciliation
  // overview): the statements, the opening balances, and one row per account
  // and day from which the sums up to any day are counted in one pass.
  LIST_ALL: `
    SELECT s.id, s.account_id, s.as_of_date, s.balance, s.note, s.created_at, s.source, s.import_batch_id,
           b.file_name AS import_file_name
      FROM account_balance_snapshots s
      JOIN accounts a ON a.id = s.account_id
      LEFT JOIN import_batches b ON b.id = s.import_batch_id
     WHERE a.type IN ('checking', 'savings', 'credit')
     ORDER BY s.account_id, s.as_of_date DESC, s.id DESC`,
  ACCOUNTS_BASIS: `
    SELECT a.id AS account_id, a.type AS account_type, a.opening_balance, a.opening_balance_date, a.is_active
      FROM accounts a
     WHERE a.type IN ('checking', 'savings', 'credit')
     ORDER BY a.id`,
  DAILY_TOTALS: `
    SELECT t.account_id, t.date, SUM(t.amount) AS total, COUNT(*) AS count
      FROM transactions t
      JOIN accounts a ON a.id = t.account_id
     WHERE a.type IN ('checking', 'savings', 'credit')
     GROUP BY t.account_id, t.date
     ORDER BY t.account_id, t.date`,
  GET_BY_ID: `SELECT * FROM account_balance_snapshots WHERE id = ?`,
  // A balance the user enters. One per account and day: a second one for the
  // same day is refused by the UNIQUE constraint and reported as such.
  // Parameters: account id, date, balance, note.
  CREATE: `
    INSERT INTO account_balance_snapshots (account_id, as_of_date, balance, note, source)
    VALUES (?, ?, ?, ?, 'manual')
    RETURNING id`,
  // An edit makes the balance the user's own: it no longer goes with the
  // import that captured it. Parameters: date, balance, note, id.
  UPDATE: `
    UPDATE account_balance_snapshots
       SET as_of_date = ?, balance = ?, note = ?, source = 'manual', import_batch_id = NULL
     WHERE id = ?`,
  DELETE: `DELETE FROM account_balance_snapshots WHERE id = ?`,
  // The closing balance of an imported statement replaces whatever the day
  // already had: the file is the bank's own word, confirmed on the Summary.
  // Parameters: account id, date, balance, batch id (NULL when the file
  // brought no new rows and wrote no batch).
  UPSERT_FROM_IMPORT: `
    INSERT INTO account_balance_snapshots (account_id, as_of_date, balance, note, source, import_batch_id)
    VALUES (?, ?, ?, NULL, 'import', ?)
    ON CONFLICT(account_id, as_of_date) DO UPDATE
       SET balance = excluded.balance, note = NULL, source = 'import', import_batch_id = excluded.import_batch_id`,
  // Removed by hand: reopened databases run with foreign keys off.
  DELETE_FOR_BATCH: `DELETE FROM account_balance_snapshots WHERE import_batch_id = ?`,
  DELETE_FOR_ACCOUNT: `DELETE FROM account_balance_snapshots WHERE account_id = ?`,
  // The transactions one check counted, oldest first. Parameters: account id,
  // after (twice; NULL = no bound), from (twice; NULL = no bound), through, limit.
  PERIOD_TRANSACTIONS: `
    SELECT t.id, t.date, t.description, t.amount
      FROM transactions t
     WHERE t.account_id = ?
       AND (? IS NULL OR t.date > ?)
       AND (? IS NULL OR t.date >= ?)
       AND t.date <= ?
     ORDER BY t.date, t.id
     LIMIT ?`,
} as const;
