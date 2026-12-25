import { describe, expect, it } from 'vitest';

import { assertReadOnlySql, maskSqlLiterals, trimSqlStatement } from './sqlText';

describe('maskSqlLiterals', () => {
  it('keeps the length, so a position in the copy is a position in the original', () => {
    const statements = [
      "SELECT date('now', 'start of month', '-' || :months || ' months')",
      `SELECT "a;b", [c:d], \`e\` FROM t -- :note\nWHERE x = :x /* :y */ AND z = 'it''s'`,
      "SELECT 'never closed",
      "'",
      '/* never closed',
      'SELECT [] FROM t',
    ];
    for (const sql of statements) {
      expect(maskSqlLiterals(sql), sql).toHaveLength(sql.length);
    }
    expect(maskSqlLiterals(statements[0]).indexOf(':months')).toBe(statements[0].indexOf(':months'));
    expect(maskSqlLiterals(statements[1])).not.toMatch(/;|:note|:y|:d/);
  });
});

describe('trimSqlStatement', () => {
  it('drops the closing semicolon and the comment after it, and nothing else', () => {
    expect(trimSqlStatement("  SELECT ';' ; -- done\n")).toBe("SELECT ';'");
    expect(trimSqlStatement('SELECT 1')).toBe('SELECT 1');
    expect(trimSqlStatement('SELECT 1; SELECT 2;')).toBe('SELECT 1; SELECT 2');
  });
});

describe('assertReadOnlySql', () => {
  it('refuses write statements and accepts their words inside strings', () => {
    expect(() => assertReadOnlySql('DELETE FROM transactions')).toThrow(/Only SELECT/);
    expect(() => assertReadOnlySql("SELECT 'x'; drop table t")).toThrow(/Only SELECT/);
    expect(() => assertReadOnlySql("SELECT updated_at FROM t WHERE d LIKE '%insert %'")).not.toThrow();
  });
});
