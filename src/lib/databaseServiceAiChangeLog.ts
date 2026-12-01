import type { DatabaseWorkerTransport } from './databaseService';
import { logger } from './logging';
import { AI_CHANGE_LOG_QUERIES } from './sqlQueriesAiChangeLog';
import type {
  AiChangeDependents,
  AiChangeOperation,
  AiChangeSet,
  AiChangeSetMeta,
  AiChangeSetRun,
  AiChangeSetSource,
  AiChangeSetStatus,
  AiChangeSkippedRow,
  AiChangeTableSummary,
  AiChangeUndoOutcome,
  AiChangeUndoResult,
} from '../types/aiChangeLog';

const log = logger.child({ component: 'AiChangeLogService' });

type AiChangeLogTransport = Pick<DatabaseWorkerTransport, 'query' | 'setJournal'>;

/** Change sets are kept this long, and at most this many: the log holds old row values. */
export const AI_CHANGE_LOG_RETENTION_DAYS = 14;
export const AI_CHANGE_LOG_MAX_SETS = 100;
/** The arguments of a call are kept for display only; a long batch is cut. */
export const AI_CHANGE_LOG_MAX_ARGUMENT_CHARS = 4000;
/** An 'open' set older than this belongs to a call that never finished. */
const ABANDONED_AFTER = '-10 minutes';

export type AiChangeLogErrorCode = 'NOT_FOUND' | 'ALREADY_UNDONE' | 'BUSY';

export class AiChangeLogError extends Error {
  constructor(readonly code: AiChangeLogErrorCode, message: string) {
    super(message);
    this.name = 'AiChangeLogError';
  }
}

interface ChangeEntryRow {
  id: number;
  table_name: string;
  op: string;
  row_id: number;
  undo_sql: string;
}

interface ForeignKeyViolation {
  table: string;
  rowid: number | null;
  parent: string;
  fkid: number;
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value !== 'string' || !value) {
    return fallback;
  }
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

/** SQLite's CURRENT_TIMESTAMP ("2026-11-30 17:05:00", UTC) as ISO 8601. */
function toIsoTimestamp(value: unknown): string | null {
  if (typeof value !== 'string' || !value) {
    return null;
  }
  return /[zZ]|[+-]\d{2}:?\d{2}$/.test(value) ? value : `${value.replace(' ', 'T')}Z`;
}

export function mapToAiChangeSet(row: any): AiChangeSet {
  const status = String(row.status) as AiChangeSetStatus;
  return {
    id: Number(row.id),
    source: (row.source === 'automation' ? 'automation' : 'tool') satisfies AiChangeSetSource,
    toolName: String(row.tool_name),
    toolCallId: row.tool_call_id ?? null,
    messageId: row.message_id ?? null,
    argumentsJson: row.arguments_json ?? null,
    summary: parseJson<AiChangeTableSummary[]>(row.summary_json, []),
    entryCount: Number(row.entry_count ?? 0),
    status,
    createdAt: toIsoTimestamp(row.created_at) ?? '',
    undoneAt: toIsoTimestamp(row.undone_at),
    undoResult: parseJson<AiChangeUndoOutcome | null>(row.undo_result_json, null),
  };
}

function toOperation(op: string): AiChangeOperation {
  return op === 'insert' || op === 'delete' ? op : 'update';
}

function violationKey(violation: ForeignKeyViolation): string {
  return `${violation.table}|${violation.rowid ?? ''}|${violation.parent}|${violation.fkid}`;
}

/**
 * The AI assistant's change log (schema v11): records what a tool call wrote
 * and undoes it on request.
 *
 * Recording is the worker's job. `begin` opens a change set and tells the
 * transport to tag every statement this page sends with its id; the worker's
 * TEMP triggers then write one entry, with its inverse statement, per row
 * touched. `finish` stops the tagging and closes the set (a set with no
 * entries is deleted: the call wrote nothing).
 *
 * Undo runs a set's inverse statements newest first, in one transaction. Each
 * is guarded by the row's fingerprint, so a row that was changed again after
 * the set is left as it is. Foreign keys are switched off for the undo (as
 * they are on every reopened database) and checked by hand: when the undo
 * would leave other records pointing at something that no longer exists, it
 * is rolled back and reported instead.
 */
export class AiChangeLogService {
  /** The change set this page is recording into right now. */
  private activeId: number | null = null;
  /** Recordings and undos of this page, one after the other (see `exclusive`). */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly worker: AiChangeLogTransport) {}

  /**
   * Runs `task` once everything queued before it has finished. A recording and
   * an undo must never overlap: both send several statements over the one
   * connection, and an undo's transaction that a tool's statements land in is
   * neither the undo nor the tool's change any more. So an undo asked for
   * while a tool writes waits for it, and a tool that starts during an undo
   * waits for the undo.
   */
  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task, task);
    this.queue = result.catch(() => undefined);
    return result;
  }

  get isRecording(): boolean {
    return this.activeId !== null;
  }

  /**
   * Opens a change set and starts recording this page's statements into it.
   * Returns `null` when the transport cannot record (nothing is opened then).
   */
  async begin(meta: AiChangeSetMeta): Promise<number | null> {
    if (!this.worker.setJournal) {
      return null;
    }
    if (this.activeId !== null) {
      throw new AiChangeLogError('BUSY', 'Another change is being recorded');
    }
    await this.closeAbandonedSets();

    const argumentsJson = meta.argumentsJson
      ? meta.argumentsJson.slice(0, AI_CHANGE_LOG_MAX_ARGUMENT_CHARS)
      : null;
    const rows = await this.worker.query(AI_CHANGE_LOG_QUERIES.INSERT_SET, [
      meta.source,
      meta.toolName,
      meta.toolCallId ?? null,
      meta.messageId ?? null,
      argumentsJson,
    ]);
    const id = Number(rows[0]?.id);
    if (!Number.isInteger(id) || id <= 0) {
      throw new Error('The change set could not be opened');
    }
    this.activeId = id;
    this.worker.setJournal(id);
    return id;
  }

  /** Stops recording and closes the set. `null` when nothing was written (the set is deleted). */
  async finish(id: number): Promise<AiChangeSet | null> {
    if (this.activeId === id) {
      this.worker.setJournal?.(null);
      this.activeId = null;
    }
    const changeSet = await this.close(id);
    if (changeSet) {
      await this.prune();
    }
    return changeSet;
  }

  /**
   * Runs `action` with its writes recorded. The set is closed whether the
   * action succeeds or throws. Waits for a recording or an undo that is still
   * running; `action` must not record or undo itself.
   */
  run<T>(meta: AiChangeSetMeta, action: () => Promise<T>): Promise<AiChangeSetRun<T>> {
    return this.exclusive(() => this.record(meta, action));
  }

  private async record<T>(meta: AiChangeSetMeta, action: () => Promise<T>): Promise<AiChangeSetRun<T>> {
    const id = await this.begin(meta);
    if (id === null) {
      return { value: await action(), changeSet: null };
    }
    let value: T;
    try {
      value = await action();
    } catch (error) {
      // What was written before the failure stays recorded, so it can still be undone.
      await this.finish(id).catch((finishError) => {
        log.error('Failed to close a change set after an error', { operation: 'run', error: finishError });
      });
      throw error;
    }
    return { value, changeSet: await this.finish(id) };
  }

  async get(id: number): Promise<AiChangeSet | null> {
    const rows = await this.worker.query(AI_CHANGE_LOG_QUERIES.GET_SET, [id]);
    return rows.length > 0 ? mapToAiChangeSet(rows[0]) : null;
  }

  /** Closed change sets, newest first. */
  async list(limit = AI_CHANGE_LOG_MAX_SETS): Promise<AiChangeSet[]> {
    const rows = await this.worker.query(AI_CHANGE_LOG_QUERIES.LIST_SETS, [limit]);
    return rows.map(mapToAiChangeSet);
  }

  /** Undoes a change set. Waits for a recording that is still running. */
  undo(id: number): Promise<AiChangeUndoResult> {
    return this.exclusive(() => this.revert(id));
  }

  private async revert(id: number): Promise<AiChangeUndoResult> {
    if (this.activeId !== null) {
      throw new AiChangeLogError('BUSY', 'A change is being recorded; undo it once the assistant has finished');
    }
    const changeSet = await this.get(id);
    if (!changeSet) {
      throw new AiChangeLogError('NOT_FOUND', 'This change is no longer in the log');
    }
    if (changeSet.status !== 'applied') {
      throw new AiChangeLogError('ALREADY_UNDONE', 'This change was already undone');
    }

    const entries = (await this.worker.query(AI_CHANGE_LOG_QUERIES.LIST_ENTRIES_NEWEST_FIRST, [id])) as ChangeEntryRow[];
    const foreignKeysOn = Number((await this.worker.query(AI_CHANGE_LOG_QUERIES.FOREIGN_KEYS_STATE))[0]?.foreign_keys ?? 0) === 1;
    // Enforcement would cascade a restored-then-deleted row's children away. The check below does the job instead.
    if (foreignKeysOn) {
      await this.worker.query(AI_CHANGE_LOG_QUERIES.FOREIGN_KEYS_OFF);
    }

    try {
      await this.worker.query('BEGIN IMMEDIATE');
      try {
        const before = new Set((await this.foreignKeyViolations()).map(violationKey));
        let reverted = 0;
        const skipped: AiChangeSkippedRow[] = [];

        for (const entry of entries) {
          // Every inverse statement is an INSERT, UPDATE or DELETE: a returned row means it applied.
          const rows = await this.worker.query(`${entry.undo_sql} RETURNING rowid`);
          if (rows.length > 0) {
            reverted += 1;
          } else {
            skipped.push({ table: entry.table_name, op: toOperation(entry.op), rowId: Number(entry.row_id) });
          }
        }

        const fresh = (await this.foreignKeyViolations()).filter((violation) => !before.has(violationKey(violation)));
        if (fresh.length > 0) {
          await this.worker.query('ROLLBACK');
          return { status: 'blocked', changeSet, reverted: 0, skipped: [], dependents: summarizeDependents(fresh) };
        }
        if (reverted === 0) {
          await this.worker.query('ROLLBACK');
          return { status: 'unchanged', changeSet, reverted: 0, skipped, dependents: [] };
        }

        const status: AiChangeSetStatus = skipped.length === 0 ? 'undone' : 'partly_undone';
        const outcome: AiChangeUndoOutcome = { reverted, skipped };
        await this.worker.query(AI_CHANGE_LOG_QUERIES.DELETE_ENTRIES, [id]);
        await this.worker.query(AI_CHANGE_LOG_QUERIES.MARK_UNDONE, [status, JSON.stringify(outcome), id]);
        await this.worker.query('COMMIT');

        log.info('Undid an AI change set', { operation: 'undo', changeSetId: id, status, reverted, skipped: skipped.length });
        return {
          status,
          changeSet: (await this.get(id)) ?? { ...changeSet, status, undoResult: outcome },
          reverted,
          skipped,
          dependents: [],
        };
      } catch (error) {
        await this.worker.query('ROLLBACK').catch(() => undefined);
        throw error;
      }
    } finally {
      if (foreignKeysOn) {
        await this.worker.query(AI_CHANGE_LOG_QUERIES.FOREIGN_KEYS_ON);
      }
    }
  }

  /** Drops sets past the retention window or beyond the newest ones, with their entries. */
  async prune(): Promise<void> {
    const window = `-${AI_CHANGE_LOG_RETENTION_DAYS} days`;
    await this.worker.query(AI_CHANGE_LOG_QUERIES.PRUNE_ENTRIES, [window, AI_CHANGE_LOG_MAX_SETS]);
    await this.worker.query(AI_CHANGE_LOG_QUERIES.PRUNE_SETS, [window, AI_CHANGE_LOG_MAX_SETS]);
  }

  private async close(id: number): Promise<AiChangeSet | null> {
    const rows = await this.worker.query(AI_CHANGE_LOG_QUERIES.SUMMARIZE_ENTRIES, [id]);
    if (rows.length === 0) {
      await this.worker.query(AI_CHANGE_LOG_QUERIES.DELETE_SET, [id]);
      return null;
    }

    const byTable = new Map<string, AiChangeTableSummary>();
    for (const row of rows) {
      const table = String(row.table_name);
      const summary = byTable.get(table) ?? { table, inserted: 0, updated: 0, deleted: 0 };
      const count = Number(row.row_count ?? 0);
      const op = toOperation(String(row.op));
      if (op === 'insert') summary.inserted += count;
      else if (op === 'delete') summary.deleted += count;
      else summary.updated += count;
      byTable.set(table, summary);
    }
    const counted = await this.worker.query(AI_CHANGE_LOG_QUERIES.COUNT_ENTRIES, [id]);
    await this.worker.query(AI_CHANGE_LOG_QUERIES.MARK_APPLIED, [
      Number(counted[0]?.entry_count ?? 0),
      JSON.stringify(Array.from(byTable.values())),
      id,
    ]);
    return this.get(id);
  }

  /** A call that never finished (a closed tab) leaves its set open: close it, keeping what it wrote. */
  private async closeAbandonedSets(): Promise<void> {
    const rows = await this.worker.query(AI_CHANGE_LOG_QUERIES.LIST_ABANDONED_OPEN_SETS, [ABANDONED_AFTER]);
    for (const row of rows) {
      await this.close(Number(row.id));
    }
  }

  private async foreignKeyViolations(): Promise<ForeignKeyViolation[]> {
    const rows = await this.worker.query(AI_CHANGE_LOG_QUERIES.FOREIGN_KEY_CHECK);
    return rows.map((row) => ({
      table: String(row.table),
      rowid: row.rowid === null || row.rowid === undefined ? null : Number(row.rowid),
      parent: String(row.parent),
      fkid: Number(row.fkid),
    }));
  }
}

function summarizeDependents(violations: ForeignKeyViolation[]): AiChangeDependents[] {
  const counts = new Map<string, AiChangeDependents>();
  for (const violation of violations) {
    const key = `${violation.table}|${violation.parent}`;
    const entry = counts.get(key) ?? { table: violation.table, parent: violation.parent, count: 0 };
    entry.count += 1;
    counts.set(key, entry);
  }
  return Array.from(counts.values());
}
