// Change journal: records what the AI assistant changes so each change can be
// undone later. Plain ES module loaded by the SharedWorker (and by the unit
// tests, which run the same SQL on Node's SQLite).
//
// How it works (the technique described at https://www.sqlite.org/undoredo.html):
// every user table gets three TEMP triggers. While a journal scope is set they
// write, for each row a statement touches, the inverse statement into
// ai_change_entries: a DELETE for an inserted row, an UPDATE back to the old
// values for an updated row, an INSERT of the old values for a deleted row.
// Undo runs those inverse statements newest first.
//
// - The triggers are TEMP: they belong to the connection, never to the
//   database file, so exports and other devices never see them. The worker
//   installs them again on every open (an export closes and reopens the
//   connection).
// - The scope is one row of a TEMP table holding the change set id, or NULL.
//   The worker sets it for exactly one queued request and clears it after, so
//   only statements sent by the page that runs the AI tool are recorded.
// - An inverse statement of an insert or an update carries a fingerprint of
//   the row as the change left it and only applies while the row still looks
//   like that. A row that was changed again afterwards is left alone.
// - The log itself lives in real tables (schema v11): it has to survive the
//   reopen that follows every export.

export const JOURNAL_SCOPE_TABLE = 'ai_journal_scope';
export const JOURNAL_ENTRIES_TABLE = 'ai_change_entries';
export const JOURNAL_TRIGGER_PREFIX = 'ai_journal_';

// Tables the journal never records: its own log, the app's bookkeeping
// (settings and stamps the app rewrites on its own, which would make every
// undo look like a conflict) and the import staging table.
export const JOURNAL_EXCLUDED_TABLES = [
  'ai_change_sets',
  'ai_change_entries',
  'app_metadata',
  'ai_tool_settings',
  'ai_tool_packs',
  'temp_import_transactions',
];

export function isJournaledTable(name) {
  return typeof name === 'string'
    && name !== ''
    && !name.startsWith('sqlite_')
    && !JOURNAL_EXCLUDED_TABLES.includes(name);
}

export function quoteIdentifier(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

/** A value as a SQL string literal (for text that is embedded in a trigger body). */
export function quoteLiteral(text) {
  return `'${String(text).replace(/'/g, "''")}'`;
}

/**
 * The single column that is an alias of the rowid (`id INTEGER PRIMARY KEY`),
 * or null. Such a table's inverse INSERT sets that column; any other table's
 * sets `rowid` itself, so a restored row gets its old rowid back either way.
 */
export function rowidAliasColumn(columns) {
  const primaryKey = columns.filter((column) => Number(column.pk) > 0);
  if (primaryKey.length !== 1) {
    return null;
  }
  return String(primaryKey[0].type ?? '').trim().toUpperCase() === 'INTEGER' ? primaryKey[0].name : null;
}

/**
 * SQL text of a row's fingerprint: every column through quote(), joined with
 * '|'. `prefix` is 'NEW.' inside a trigger and '' for the row as it is now.
 */
export function fingerprintExpression(columns, prefix = '') {
  return columns.map((column) => `quote(${prefix}${quoteIdentifier(column.name)})`).join(" || '|' || ");
}

function scopeIsSet() {
  return `(SELECT change_set_id FROM ${JOURNAL_SCOPE_TABLE}) IS NOT NULL`;
}

function logInsert(table, op, rowidExpression, undoSqlExpression) {
  return `INSERT INTO ${JOURNAL_ENTRIES_TABLE} (change_set_id, table_name, op, row_id, undo_sql)
    VALUES ((SELECT change_set_id FROM ${JOURNAL_SCOPE_TABLE}), ${quoteLiteral(table)}, ${quoteLiteral(op)}, ${rowidExpression}, ${undoSqlExpression});`;
}

/**
 * The three CREATE TEMP TRIGGER statements for one table. `columns` are rows
 * of `PRAGMA table_info` ({ name, type, pk }).
 */
export function buildJournalTriggers(table, columns) {
  if (!Array.isArray(columns) || columns.length === 0) {
    return [];
  }
  const tableSql = quoteIdentifier(table);
  // The guard that goes into an inverse statement: "... AND (<the row now>) = '<the row then>'".
  const guard = (rowPrefix) =>
    `${quoteLiteral(` AND (${fingerprintExpression(columns)}) = `)} || quote(${fingerprintExpression(columns, rowPrefix)})`;

  // Inserted row -> delete it again, unless it was changed since.
  const undoInsert = `${quoteLiteral(`DELETE FROM ${tableSql} WHERE rowid = `)} || NEW.rowid || ${guard('NEW.')}`;

  // Updated row -> put every column back, unless it was changed again since.
  const assignments = columns
    .map((column) => `${quoteLiteral(`${quoteIdentifier(column.name)} = `)} || quote(OLD.${quoteIdentifier(column.name)})`)
    .join(" || ', ' || ");
  const undoUpdate = `${quoteLiteral(`UPDATE ${tableSql} SET `)} || ${assignments} || ${quoteLiteral(' WHERE rowid = ')} || NEW.rowid || ${guard('NEW.')}`;

  // Deleted row -> insert it again with its old rowid. OR IGNORE: when the
  // rowid or a unique value was taken meanwhile, the row stays gone.
  const alias = rowidAliasColumn(columns);
  const insertColumns = [...(alias ? [] : ['rowid']), ...columns.map((column) => quoteIdentifier(column.name))].join(', ');
  const insertValues = [
    ...(alias ? [] : ['OLD.rowid']),
    ...columns.map((column) => `quote(OLD.${quoteIdentifier(column.name)})`),
  ].join(" || ', ' || ");
  const undoDelete = `${quoteLiteral(`INSERT OR IGNORE INTO ${tableSql} (${insertColumns}) VALUES (`)} || ${insertValues} || ')'`;

  const name = (suffix) => quoteIdentifier(`${JOURNAL_TRIGGER_PREFIX}${table}_${suffix}`);
  return [
    `CREATE TEMP TRIGGER IF NOT EXISTS ${name('insert')} AFTER INSERT ON ${tableSql}
  WHEN ${scopeIsSet()}
  BEGIN
    ${logInsert(table, 'insert', 'NEW.rowid', undoInsert)}
  END`,
    `CREATE TEMP TRIGGER IF NOT EXISTS ${name('update')} AFTER UPDATE ON ${tableSql}
  WHEN ${scopeIsSet()}
  BEGIN
    ${logInsert(table, 'update', 'NEW.rowid', undoUpdate)}
  END`,
    `CREATE TEMP TRIGGER IF NOT EXISTS ${name('delete')} BEFORE DELETE ON ${tableSql}
  WHEN ${scopeIsSet()}
  BEGIN
    ${logInsert(table, 'delete', 'OLD.rowid', undoDelete)}
  END`,
  ];
}

/**
 * Everything a connection needs before it can journal, as a list of
 * statements: the scope table (with its one row, unset) and the triggers of
 * every journaled table. `tables` is [{ name, columns }]. Safe to run again.
 */
export function buildJournalSetupStatements(tables) {
  const statements = [
    `CREATE TEMP TABLE IF NOT EXISTS ${JOURNAL_SCOPE_TABLE} (change_set_id INTEGER)`,
    `INSERT INTO ${JOURNAL_SCOPE_TABLE} (change_set_id) SELECT NULL WHERE NOT EXISTS (SELECT 1 FROM ${JOURNAL_SCOPE_TABLE})`,
    // A connection that still holds a scope from an interrupted request starts clean.
    `UPDATE ${JOURNAL_SCOPE_TABLE} SET change_set_id = NULL`,
  ];
  for (const table of tables) {
    if (isJournaledTable(table.name)) {
      statements.push(...buildJournalTriggers(table.name, table.columns));
    }
  }
  return statements;
}

/** The change set id as a safe integer, or null for anything else. */
export function normalizeJournalId(value) {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

/** Statements that set and clear the scope around one request. */
export function journalScopeStatements(changeSetId) {
  const id = normalizeJournalId(changeSetId);
  if (id === null) {
    return null;
  }
  return {
    begin: `UPDATE temp.${JOURNAL_SCOPE_TABLE} SET change_set_id = ${id}`,
    end: `UPDATE temp.${JOURNAL_SCOPE_TABLE} SET change_set_id = NULL`,
  };
}
