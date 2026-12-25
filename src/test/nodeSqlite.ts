/**
 * A real SQLite database for service tests (Node's built-in node:sqlite), with
 * the AI change journal installed the way the worker installs it on every
 * open. `sqlite` is null when node:sqlite is unavailable: suites skip then.
 */
import {
  buildJournalSetupStatements,
  isJournaledTable,
  journalScopeStatements,
  quoteIdentifier,
} from '../../public/database-change-journal.js';
import type { DatabaseWorkerTransport } from '../lib/databaseService';

export interface SqliteStatement {
  all(...parameters: unknown[]): unknown[];
  get(...parameters: unknown[]): unknown;
  run(...parameters: unknown[]): unknown;
}
export interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
}
export interface SqliteModule {
  DatabaseSync: new (location: string) => SqliteDatabase;
}

export const sqlite: SqliteModule | null = await import(/* @vite-ignore */ ('node:sqlite' as string))
  .then((module) => module as unknown as SqliteModule)
  .catch(() => null);

function bind(parameters: unknown[] = []) {
  return parameters.map((value) => (value === undefined ? null : typeof value === 'boolean' ? (value ? 1 : 0) : value));
}

export interface TestTransport extends DatabaseWorkerTransport {
  setJournal(changeSetId: number | null): void;
}

/**
 * A transport that behaves like one page's connection to the worker: while a
 * journal id is set, the scope is set around each statement it sends and
 * cleared right after, exactly as the worker does per queued request.
 */
export function createTransport(db: SqliteDatabase): TestTransport {
  let journalId: number | null = null;
  const run = <T>(action: () => T): T => {
    const scope = journalId === null ? null : journalScopeStatements(journalId);
    if (scope) db.exec(scope.begin);
    try {
      return action();
    } finally {
      if (scope) db.exec(scope.end);
    }
  };
  const query = async (sql: string, parameters: unknown[] = []) => run(() => db.prepare(sql).all(...bind(parameters)) as any[]);
  return {
    query,
    queryWithTimeout: query,
    batchQueryReturning: async (sql: string, parameterSets: unknown[][] = []) =>
      run(() => {
        const statement = db.prepare(sql);
        return parameterSets.flatMap((parameters) => statement.all(...bind(parameters)));
      }),
    exec: async (sql: string) => run(() => db.exec(sql)),
    setJournal: (changeSetId: number | null) => {
      journalId = changeSetId;
    },
  } as unknown as TestTransport;
}

/** What the worker's installChangeJournal does on every open. */
export function installJournal(db: SqliteDatabase): void {
  db.exec('PRAGMA recursive_triggers = ON');
  const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>)
    .map((row) => row.name)
    .filter(isJournaledTable);
  const tables = names.map((name) => ({
    name,
    columns: db.prepare(`PRAGMA table_info(${quoteIdentifier(name)})`).all() as Array<{ name: string; type: string; pk: number }>,
  }));
  for (const statement of buildJournalSetupStatements(tables)) {
    db.exec(statement);
  }
}

/** Every user row of the database, so "nothing changed" can be asserted on all of it at once. */
export function dump(db: SqliteDatabase): Record<string, unknown[]> {
  const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>)
    .map((row) => row.name)
    .filter((name) => name !== 'ai_change_sets' && name !== 'ai_change_entries');
  return Object.fromEntries(
    names.map((name) => [name, db.prepare(`SELECT rowid AS __rowid, * FROM ${quoteIdentifier(name)} ORDER BY rowid`).all()])
  );
}
