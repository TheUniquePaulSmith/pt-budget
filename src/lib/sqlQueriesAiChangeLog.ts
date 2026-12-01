// SQL for the AI assistant's change log (schema v11). The entries themselves
// are written by the worker's TEMP triggers (public/database-change-journal.js);
// this module only opens, closes, lists, prunes and undoes change sets.

const SET_COLUMNS = `id, source, tool_name, tool_call_id, message_id, arguments_json, summary_json,
  entry_count, status, undo_result_json, created_at, undone_at`;

export const AI_CHANGE_LOG_QUERIES = {
  INSERT_SET: `
    INSERT INTO ai_change_sets (source, tool_name, tool_call_id, message_id, arguments_json, status)
    VALUES (?, ?, ?, ?, ?, 'open')
    RETURNING id
  `,
  GET_SET: `SELECT ${SET_COLUMNS} FROM ai_change_sets WHERE id = ?`,
  // 'open' sets are still being recorded (or were left by an interrupted call) and are not listed.
  LIST_SETS: `SELECT ${SET_COLUMNS} FROM ai_change_sets WHERE status != 'open' ORDER BY id DESC LIMIT ?`,
  // Distinct rows: a row a tool updated twice is still one changed row.
  SUMMARIZE_ENTRIES: `
    SELECT table_name, op, COUNT(DISTINCT row_id) AS row_count
    FROM ai_change_entries
    WHERE change_set_id = ?
    GROUP BY table_name, op
    ORDER BY table_name, op
  `,
  COUNT_ENTRIES: `SELECT COUNT(*) AS entry_count FROM ai_change_entries WHERE change_set_id = ?`,
  MARK_APPLIED: `UPDATE ai_change_sets SET status = 'applied', entry_count = ?, summary_json = ? WHERE id = ?`,
  DELETE_SET: `DELETE FROM ai_change_sets WHERE id = ?`,
  DELETE_ENTRIES: `DELETE FROM ai_change_entries WHERE change_set_id = ?`,
  // Undo runs the inverse statements newest first.
  LIST_ENTRIES_NEWEST_FIRST: `
    SELECT id, table_name, op, row_id, undo_sql
    FROM ai_change_entries
    WHERE change_set_id = ?
    ORDER BY id DESC
  `,
  MARK_UNDONE: `
    UPDATE ai_change_sets
    SET status = ?, undone_at = CURRENT_TIMESTAMP, undo_result_json = ?
    WHERE id = ?
  `,
  // A set still 'open' after this long was left by a call that never finished.
  LIST_ABANDONED_OPEN_SETS: `
    SELECT id FROM ai_change_sets
    WHERE status = 'open' AND created_at < datetime('now', ?)
  `,
  // Retention: sets older than the window, and everything beyond the newest N.
  PRUNE_ENTRIES: `
    DELETE FROM ai_change_entries
    WHERE change_set_id IN (
      SELECT id FROM ai_change_sets
      WHERE status != 'open'
        AND (created_at < datetime('now', ?)
          OR id NOT IN (SELECT id FROM ai_change_sets ORDER BY id DESC LIMIT ?))
    )
  `,
  PRUNE_SETS: `
    DELETE FROM ai_change_sets
    WHERE status != 'open'
      AND (created_at < datetime('now', ?)
        OR id NOT IN (SELECT id FROM ai_change_sets ORDER BY id DESC LIMIT ?))
  `,
  FOREIGN_KEYS_STATE: 'PRAGMA foreign_keys',
  FOREIGN_KEYS_OFF: 'PRAGMA foreign_keys = OFF',
  FOREIGN_KEYS_ON: 'PRAGMA foreign_keys = ON',
  FOREIGN_KEY_CHECK: 'PRAGMA foreign_key_check',
} as const;
