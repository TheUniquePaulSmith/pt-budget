// SQL for document details (schema v11): an item read from a receipt or an
// expense report (`transaction_details`) and the transactions it covers
// (`transaction_detail_links`). Rows that go away are cleaned up by hand:
// reopened databases run with foreign keys off, so ON DELETE is never relied on.

const placeholders = (count: number) => Array.from({ length: count }, () => '?').join(', ');

const DETAIL_COLUMNS = `d.id, d.kind, d.title, d.document_name, d.amount, d.currency, d.details_json,
  d.source, d.created_at, d.updated_at`;

export const TRANSACTION_DETAIL_QUERIES = {
  INSERT: `
    INSERT INTO transaction_details (kind, title, document_name, amount, currency, details_json, source)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    RETURNING id
  `,
  UPDATE: `
    UPDATE transaction_details
    SET amount = ?, currency = ?, details_json = ?, source = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `,
  DELETE: `DELETE FROM transaction_details WHERE id = ?`,
  INSERT_LINK: `INSERT INTO transaction_detail_links (detail_id, transaction_id, role) VALUES (?, ?, ?)`,
  DELETE_LINKS_FOR_DETAIL: `DELETE FROM transaction_detail_links WHERE detail_id = ?`,

  /**
   * The same item saved before: same kind, title and document, sharing at
   * least one transaction. Saving it again (with a corrected set of charges,
   * say) updates it instead of leaving two.
   */
  findSameItem: (transactionCount: number) => `
    SELECT d.id
    FROM transaction_details d
    WHERE d.kind = ? AND d.title = ? AND COALESCE(d.document_name, '') = ?
      AND EXISTS (
        SELECT 1 FROM transaction_detail_links l
        WHERE l.detail_id = d.id AND l.transaction_id IN (${placeholders(transactionCount)})
      )
    ORDER BY d.id
    LIMIT 1
  `,

  detailsByIds: (count: number) => `
    SELECT ${DETAIL_COLUMNS}
    FROM transaction_details d
    WHERE d.id IN (${placeholders(count)})
    ORDER BY d.id
  `,
  /** Items that cover any of these transactions (only links whose transaction still exists count). */
  detailIdsForTransactions: (count: number) => `
    SELECT DISTINCT l.detail_id
    FROM transaction_detail_links l
    JOIN transactions t ON t.id = l.transaction_id
    WHERE l.transaction_id IN (${placeholders(count)})
  `,
  /** Every link of these items with what is needed to show its transaction, oldest charge first. */
  linksForDetails: (count: number) => `
    SELECT l.detail_id, l.transaction_id, l.role, t.date, t.description, t.amount, t.account_id,
           a.currency AS account_currency
    FROM transaction_detail_links l
    JOIN transactions t ON t.id = l.transaction_id
    LEFT JOIN accounts a ON a.id = t.account_id
    WHERE l.detail_id IN (${placeholders(count)})
    ORDER BY l.detail_id, t.date, l.transaction_id
  `,
  transactionsByIds: (count: number) => `
    SELECT t.id, t.date, t.description, t.amount, t.comment, t.account_id, a.currency AS account_currency
    FROM transactions t
    LEFT JOIN accounts a ON a.id = t.account_id
    WHERE t.id IN (${placeholders(count)})
  `,

  // A comment the user (or an earlier save) wrote is never overwritten.
  SET_COMMENT_WHERE_EMPTY: `
    UPDATE transactions
    SET comment = ?, updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND (comment IS NULL OR TRIM(comment) = '')
    RETURNING id
  `,

  // Before a transaction is deleted: an item that covers nothing else goes with it.
  DELETE_DETAILS_ONLY_FOR_TRANSACTION: `
    DELETE FROM transaction_details
    WHERE id IN (SELECT detail_id FROM transaction_detail_links WHERE transaction_id = ?)
      AND NOT EXISTS (
        SELECT 1 FROM transaction_detail_links other
        JOIN transactions t ON t.id = other.transaction_id
        WHERE other.detail_id = transaction_details.id AND other.transaction_id != ?
      )
  `,
  DELETE_LINKS_FOR_TRANSACTION: `DELETE FROM transaction_detail_links WHERE transaction_id = ?`,

  // Before an import batch's rows are deleted (undo): the same, for all of its rows.
  DELETE_DETAILS_ONLY_FOR_BATCH: `
    DELETE FROM transaction_details
    WHERE id IN (
        SELECT l.detail_id FROM transaction_detail_links l
        JOIN transactions t ON t.id = l.transaction_id
        WHERE t.import_batch_id = ?
      )
      AND NOT EXISTS (
        SELECT 1 FROM transaction_detail_links other
        JOIN transactions t ON t.id = other.transaction_id
        WHERE other.detail_id = transaction_details.id AND COALESCE(t.import_batch_id, -1) != ?
      )
  `,
  DELETE_LINKS_FOR_BATCH: `
    DELETE FROM transaction_detail_links
    WHERE transaction_id IN (SELECT id FROM transactions WHERE import_batch_id = ?)
  `,

  // Orphan sweep, for rows that went away by a path that did no cleanup.
  DELETE_LINKS_WITHOUT_TRANSACTION: `
    DELETE FROM transaction_detail_links WHERE transaction_id NOT IN (SELECT id FROM transactions)
  `,
  DELETE_LINKS_WITHOUT_DETAIL: `
    DELETE FROM transaction_detail_links WHERE detail_id NOT IN (SELECT id FROM transaction_details)
  `,
  DELETE_DETAILS_WITHOUT_LINKS: `
    DELETE FROM transaction_details WHERE id NOT IN (SELECT detail_id FROM transaction_detail_links)
  `,
};
