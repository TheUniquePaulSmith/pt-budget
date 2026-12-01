/**
 * The AI assistant's change log (schema v11): what a tool call wrote, kept so
 * the user can undo it. See `public/database-change-journal.js` for how the
 * rows are recorded and `databaseServiceAiChangeLog.ts` for the undo.
 */

/** `tool`: a tool the model called. `automation`: staged suggestions the user applied. */
export type AiChangeSetSource = 'tool' | 'automation';

/**
 * `open` while it is being recorded, `applied` once it is closed, `undone` /
 * `partly_undone` after an undo (both final: a set is undone once).
 */
export type AiChangeSetStatus = 'open' | 'applied' | 'undone' | 'partly_undone';

export type AiChangeOperation = 'insert' | 'update' | 'delete';

/** How many distinct rows of one table a change set touched. */
export interface AiChangeTableSummary {
  table: string;
  inserted: number;
  updated: number;
  deleted: number;
}

/** A row an undo left alone: it was changed again after the change set, or its place was taken. */
export interface AiChangeSkippedRow {
  table: string;
  op: AiChangeOperation;
  rowId: number;
}

export interface AiChangeUndoOutcome {
  reverted: number;
  skipped: AiChangeSkippedRow[];
}

export interface AiChangeSet {
  id: number;
  source: AiChangeSetSource;
  toolName: string;
  /** The provider's id of the tool call (ties the set to its badge in the chat). */
  toolCallId: string | null;
  /** The chat message the call belongs to. */
  messageId: string | null;
  argumentsJson: string | null;
  summary: AiChangeTableSummary[];
  entryCount: number;
  status: AiChangeSetStatus;
  /** ISO 8601 (UTC). */
  createdAt: string;
  undoneAt: string | null;
  undoResult: AiChangeUndoOutcome | null;
}

export interface AiChangeSetMeta {
  source: AiChangeSetSource;
  toolName: string;
  toolCallId?: string | null;
  messageId?: string | null;
  argumentsJson?: string | null;
}

/**
 * `undone`: every row is back. `partly_undone`: some rows were left alone
 * (`skipped`). `unchanged`: every row had been changed again, nothing was
 * touched and the set stays as it was. `blocked`: undoing would leave other
 * records pointing at something that no longer exists (`dependents`), so
 * nothing was touched.
 */
export type AiChangeUndoStatus = 'undone' | 'partly_undone' | 'unchanged' | 'blocked';

/** Rows of `table` that still refer to a row of `parent` the undo would remove. */
export interface AiChangeDependents {
  table: string;
  parent: string;
  count: number;
}

export interface AiChangeUndoResult {
  status: AiChangeUndoStatus;
  changeSet: AiChangeSet;
  reverted: number;
  skipped: AiChangeSkippedRow[];
  dependents: AiChangeDependents[];
}

/** What running an action inside a change set gives back. */
export interface AiChangeSetRun<T> {
  value: T;
  /** `null` when the action wrote nothing (or changes cannot be recorded here). */
  changeSet: AiChangeSet | null;
}
