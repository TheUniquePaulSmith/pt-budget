/** Looking at SQL text without being misled by what its strings and comments contain. */

/**
 * The statement with string literals, quoted names and comments blanked out.
 * The result has the same length as the input, so a position found in it is
 * the same position in the original: callers cut the original text with it.
 */
export function maskSqlLiterals(sql: string): string {
  let out = '';
  let index = 0;

  while (index < sql.length) {
    const char = sql[index];
    const next = sql[index + 1];

    if ((char === '-' && next === '-') || (char === '/' && next === '*')) {
      const close = char === '-' ? sql.indexOf('\n', index) : sql.indexOf('*/', index + 2);
      const end = close === -1 ? sql.length : close + (char === '-' ? 1 : 2);
      out += ' '.repeat(end - index);
      index = end;
      continue;
    }

    if (char === "'" || char === '"' || char === '`' || char === '[') {
      const closing = char === '[' ? ']' : char;
      let cursor = index + 1;
      while (cursor < sql.length) {
        if (sql[cursor] === closing) {
          if (closing !== ']' && sql[cursor + 1] === closing) {
            cursor += 2;
            continue;
          }
          break;
        }
        cursor += 1;
      }
      const end = Math.min(cursor + 1, sql.length);
      out += end - index < 2 ? ' ' : `'${' '.repeat(end - index - 2)}'`;
      index = end;
      continue;
    }

    out += char;
    index += 1;
  }

  return out;
}

/** The statement without its closing semicolon and whatever comment follows it, ready to be embedded or extended. */
export function trimSqlStatement(sql: string): string {
  const end = maskSqlLiterals(sql).replace(/[\s;]+$/, '').length;
  return sql.slice(0, end).trimStart();
}

const WRITE_KEYWORDS = ['drop', 'delete', 'update', 'insert', 'alter', 'truncate'];

/** Refuses SQL that names a write statement. A word inside a string or a comment is not one. */
export function assertReadOnlySql(sql: string): void {
  const masked = maskSqlLiterals(sql).trim().toLowerCase();
  if (WRITE_KEYWORDS.some((keyword) => masked.includes(`${keyword} `) || masked.startsWith(keyword))) {
    throw new Error('Only SELECT queries are allowed for security reasons');
  }
}
