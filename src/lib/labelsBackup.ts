/**
 * Transaction labels backup (pure: no React, no database).
 *
 * Builds the labels file from rows the service read, checks a file being
 * imported, pairs the file's accounts with this database's accounts and finds
 * the row each labelled transaction of the file belongs to:
 *
 *   1. bankId       same account and the bank's own id (OFX FITID)
 *   2. fingerprint  same account, date, signed amount, raw description and
 *                   duplicate seed: exactly what the duplicate-check hash is
 *                   computed from, so a statement imported again finds the
 *                   same rows, identical charges on one day included
 *   3. loose        same account, date, amount and description, the seed
 *                   ignored: the n-th such charge of the file takes the n-th
 *                   unclaimed row (a statement whose duplicates were ticked
 *                   differently the second time)
 *
 * Each row is claimed once, by the strongest pass first. Nothing is matched
 * on a description alone.
 */

import type { TransactionType, TransactionTypeSource } from '../types/database';
import {
  LABELS_FILE_KIND,
  LABELS_FILE_VERSION,
  type LabelsAccountMapping,
  type LabelsAccountMatchReason,
  type LabelsAccountProposal,
  type LabelsFile,
  type LabelsFileAccount,
  type LabelsFileTransaction,
  type LabelsMatchCounts,
  type LabelsMatchMethod,
} from '../types/labelsBackup';

const TRANSACTION_TYPES: readonly TransactionType[] = ['income', 'expense', 'refund', 'transfer'];
const TYPE_SOURCES: readonly TransactionTypeSource[] = ['sign', 'rule', 'pair', 'inferred', 'manual'];

// --- export ---------------------------------------------------------------

/** A transaction row as the export reads it (names already joined). */
export interface LabelsSourceTransactionRow {
  account_id: number;
  date: string;
  amount: number;
  description: string;
  hash_variation_seed: number | null;
  external_id: string | null;
  category_name: string | null;
  company_name: string | null;
  project_id: number | null;
  trip_id: number | null;
  type: TransactionType;
  type_source: TransactionTypeSource | null;
  type_locked: number | null;
  type_confidence: number | null;
  transfer_group_id: string | null;
  comment: string | null;
  is_excluded: number | null;
  is_flagged: number | null;
}

export const accountRef = (accountId: number): string => `a${accountId}`;
export const projectRef = (projectId: number): string => `p${projectId}`;
export const tripRef = (tripId: number): string => `t${tripId}`;

/**
 * The labels of one row, or null when it has none worth keeping (every value
 * is what a fresh import would give it).
 */
export function toLabelsFileTransaction(
  row: LabelsSourceTransactionRow,
  groupRef: (groupId: string) => string
): LabelsFileTransaction | null {
  const entry: LabelsFileTransaction = {
    account: accountRef(row.account_id),
    date: row.date,
    amount: Number(row.amount),
    description: row.description,
  };
  let labelled = false;
  if (row.category_name) {
    entry.category = row.category_name;
    labelled = true;
  }
  if (row.company_name) {
    entry.company = row.company_name;
    labelled = true;
  }
  if (row.project_id != null) {
    entry.project = projectRef(row.project_id);
    labelled = true;
  }
  if (row.trip_id != null) {
    entry.trip = tripRef(row.trip_id);
    labelled = true;
  }
  const locked = Boolean(row.type_locked);
  const source = row.type_source ?? 'sign';
  if (locked || source !== 'sign') {
    entry.type = row.type;
    entry.type_source = source;
    if (locked) entry.type_locked = true;
    if (row.type_confidence != null) entry.type_confidence = Number(row.type_confidence);
    if (row.transfer_group_id) entry.transfer_group = groupRef(row.transfer_group_id);
    labelled = true;
  }
  if (row.comment && row.comment.trim()) {
    entry.comment = row.comment;
    labelled = true;
  }
  if (row.is_excluded) {
    entry.excluded = true;
    labelled = true;
  }
  if (row.is_flagged) {
    entry.flagged = true;
    labelled = true;
  }
  if (!labelled) return null;
  const seed = Number(row.hash_variation_seed ?? 0);
  if (seed > 0) entry.seed = seed;
  if (row.external_id) entry.bank_id = row.external_id;
  return entry;
}

/** The labelled rows, transfer groups renumbered g1, g2, … in file order. */
export function buildLabelsTransactions(rows: readonly LabelsSourceTransactionRow[]): LabelsFileTransaction[] {
  const groups = new Map<string, string>();
  const groupRef = (groupId: string) => {
    let ref = groups.get(groupId);
    if (!ref) {
      ref = `g${groups.size + 1}`;
      groups.set(groupId, ref);
    }
    return ref;
  };
  const entries: LabelsFileTransaction[] = [];
  for (const row of rows) {
    const entry = toLabelsFileTransaction(row, groupRef);
    if (entry) entries.push(entry);
  }
  return entries;
}

/** SHA-256 hex of an account number, digits only, so formatting never matters. */
export async function hashAccountNumber(value: string): Promise<string | null> {
  const digits = String(value ?? '').replace(/[^0-9A-Za-z]/g, '').toUpperCase();
  if (digits.length < 5) return null;
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('SubtleCrypto is not available');
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(digits));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

// --- reading a file -------------------------------------------------------

export class LabelsFileError extends Error {
  constructor(readonly code: 'LABELS_FILE_INVALID' | 'LABELS_FILE_NEWER') {
    super(code);
    this.name = 'LabelsFileError';
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const optionalString = (value: unknown) => value === undefined || value === null || typeof value === 'string';
const arrayOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const stringList = (value: unknown): string[] => arrayOf(value).filter((item): item is string => typeof item === 'string');

function isValidTransaction(value: unknown): value is LabelsFileTransaction {
  if (!isRecord(value)) return false;
  return (
    typeof value.account === 'string' &&
    typeof value.date === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(value.date) &&
    typeof value.amount === 'number' &&
    Number.isFinite(value.amount) &&
    typeof value.description === 'string' &&
    (value.seed === undefined || (typeof value.seed === 'number' && Number.isInteger(value.seed) && value.seed >= 0)) &&
    optionalString(value.bank_id) &&
    optionalString(value.category) &&
    optionalString(value.company) &&
    optionalString(value.project) &&
    optionalString(value.trip) &&
    (value.type === undefined || TRANSACTION_TYPES.includes(value.type as TransactionType)) &&
    (value.type_source === undefined || TYPE_SOURCES.includes(value.type_source as TransactionTypeSource)) &&
    optionalString(value.transfer_group) &&
    optionalString(value.comment)
  );
}

function isValidAccount(value: unknown): value is LabelsFileAccount {
  return isRecord(value) && typeof value.ref === 'string' && typeof value.name === 'string' && typeof value.type === 'string';
}

/**
 * Checks a parsed file. Throws `LabelsFileError` when it is not a labels
 * file (or one written by a newer version of the app); otherwise returns it
 * with every malformed entry left out and their count.
 */
export function readLabelsFile(input: unknown): { file: LabelsFile; rejected: number } {
  if (!isRecord(input) || input.kind !== LABELS_FILE_KIND || !Array.isArray(input.transactions)) {
    throw new LabelsFileError('LABELS_FILE_INVALID');
  }
  if (typeof input.version !== 'number' || input.version > LABELS_FILE_VERSION) {
    throw new LabelsFileError('LABELS_FILE_NEWER');
  }
  let rejected = 0;
  const keep = <T>(items: unknown, check: (item: unknown) => boolean): T[] =>
    arrayOf(items).filter((item) => {
      const ok = check(item);
      if (!ok) rejected += 1;
      return ok;
    }) as T[];

  const accounts = keep<LabelsFileAccount>(input.accounts, isValidAccount).map((account) => ({
    ...account,
    institution: typeof account.institution === 'string' ? account.institution : null,
    currency: typeof account.currency === 'string' ? account.currency : null,
    card_last_fours: stringList(account.card_last_fours),
    number_last_fours: stringList(account.number_last_fours),
    number_hashes: stringList(account.number_hashes),
  }));

  const file: LabelsFile = {
    kind: LABELS_FILE_KIND,
    version: input.version,
    exported_at: typeof input.exported_at === 'string' ? input.exported_at : '',
    note: typeof input.note === 'string' ? input.note : '',
    accounts,
    categories: keep(input.categories, (item) => isRecord(item) && typeof item.name === 'string' && item.name.trim() !== ''),
    companies: keep(input.companies, (item) => isRecord(item) && typeof item.name === 'string' && item.name.trim() !== ''),
    projects: keep(input.projects, (item) => isRecord(item) && typeof item.ref === 'string' && typeof item.name === 'string'),
    trips: keep(input.trips, (item) => isRecord(item) && typeof item.ref === 'string' && typeof item.name === 'string'),
    classification_rules: keep(
      input.classification_rules,
      (item) =>
        isRecord(item) &&
        typeof item.pattern === 'string' &&
        typeof item.match_type === 'string' &&
        TRANSACTION_TYPES.includes(item.type as TransactionType)
    ),
    merchant_rules: keep(
      input.merchant_rules,
      (item) => isRecord(item) && typeof item.pattern === 'string' && typeof item.merchant_name === 'string'
    ),
    transactions: keep(input.transactions, isValidTransaction),
  };
  return { file, rejected };
}

// --- accounts -------------------------------------------------------------

/** An account of this database, described the way the file describes its own. */
export interface LabelsTargetAccount {
  id: number;
  name: string;
  institution: string | null;
  type: string;
  card_last_fours: string[];
  number_last_fours: string[];
  number_hashes: string[];
}

const REASON_RANK: Record<LabelsAccountMatchReason, number> = {
  accountNumber: 4,
  lastFour: 3,
  nameAndBank: 2,
  name: 1,
  none: 0,
};

const sameText = (left: string | null | undefined, right: string | null | undefined) =>
  (left ?? '').trim().toLowerCase() === (right ?? '').trim().toLowerCase();
const intersects = (left: readonly string[], right: readonly string[]) => left.some((value) => right.includes(value));

function pairReason(source: LabelsFileAccount, target: LabelsTargetAccount): LabelsAccountMatchReason {
  if (intersects(source.number_hashes, target.number_hashes)) return 'accountNumber';
  const sourceFours = [...source.card_last_fours, ...source.number_last_fours];
  const targetFours = [...target.card_last_fours, ...target.number_last_fours];
  if (source.type === target.type && intersects(sourceFours, targetFours)) return 'lastFour';
  if (source.type === target.type && sameText(source.name, target.name)) {
    return source.institution && sameText(source.institution, target.institution) ? 'nameAndBank' : 'name';
  }
  return 'none';
}

/**
 * Proposes an account here for each account of the file: the strongest
 * reason wins, a tie between two accounts here is left for the user, and an
 * account here is proposed for one account of the file at most.
 */
export function proposeAccountPairs(
  file: Pick<LabelsFile, 'accounts' | 'transactions'>,
  targets: readonly LabelsTargetAccount[]
): LabelsAccountProposal[] {
  const counts = new Map<string, number>();
  for (const entry of file.transactions) counts.set(entry.account, (counts.get(entry.account) ?? 0) + 1);

  const candidates = file.accounts.map((source) => {
    const scored = targets
      .map((target) => {
        const reason = pairReason(source, target);
        // A same name breaks a tie between two accounts sharing a last four.
        const bonus = reason !== 'none' && sameText(source.name, target.name) ? 0.5 : 0;
        return { target, reason, score: REASON_RANK[reason] + bonus };
      })
      .filter((candidate) => candidate.reason !== 'none')
      .sort((left, right) => right.score - left.score);
    const best = scored[0];
    const tied = best ? scored.filter((candidate) => candidate.score === best.score).length > 1 : false;
    return { source, best: best && !tied ? best : null };
  });

  const taken = new Set<number>();
  const chosen = new Map<string, { accountId: number; reason: LabelsAccountMatchReason }>();
  [...candidates]
    .filter((candidate) => candidate.best)
    .sort((left, right) => right.best!.score - left.best!.score)
    .forEach(({ source, best }) => {
      if (!best || taken.has(best.target.id)) return;
      taken.add(best.target.id);
      chosen.set(source.ref, { accountId: best.target.id, reason: best.reason });
    });

  return file.accounts.map((source) => {
    const pick = chosen.get(source.ref);
    return {
      ref: source.ref,
      name: source.name,
      institution: source.institution,
      type: source.type,
      lastFours: Array.from(new Set([...source.card_last_fours, ...source.number_last_fours])),
      transactionCount: counts.get(source.ref) ?? 0,
      accountId: pick?.accountId ?? null,
      reason: pick?.reason ?? 'none',
    };
  });
}

// --- transactions ---------------------------------------------------------

/** A transaction row of this database, as matching and planning need it. */
export interface LabelsTargetRow {
  id: number;
  account_id: number;
  date: string;
  amount: number;
  description: string;
  hash_variation_seed: number | null;
  external_id: string | null;
  category_id: number | null;
  company_id: number | null;
  project_id: number | null;
  trip_id: number | null;
  type: TransactionType;
  type_source: TransactionTypeSource;
  type_locked: number;
  type_confidence: number | null;
  transfer_group_id: string | null;
  comment: string | null;
  is_excluded: number;
  is_flagged: number;
}

export interface LabelsMatch {
  /** Index of the transaction in `file.transactions`. */
  index: number;
  rowId: number;
  method: LabelsMatchMethod;
}

export interface LabelsMatchResult {
  matches: LabelsMatch[];
  unmatched: number[];
  accountSkipped: number[];
  counts: LabelsMatchCounts;
}

/** Same pre-image as the duplicate-check hash, minus the account (rows are grouped by account). */
const looseKey = (date: string, amount: number, description: string) => `${date}\u0000${Number(amount)}\u0000${description}`;
const fingerprintKey = (date: string, amount: number, description: string, seed: number) =>
  `${looseKey(date, amount, description)}\u0000${seed}`;

export function matchLabelsTransactions(
  entries: readonly LabelsFileTransaction[],
  mapping: LabelsAccountMapping,
  rows: readonly LabelsTargetRow[]
): LabelsMatchResult {
  interface AccountIndex {
    byBankId: Map<string, LabelsTargetRow>;
    byFingerprint: Map<string, LabelsTargetRow>;
    byLoose: Map<string, LabelsTargetRow[]>;
  }
  const indexes = new Map<number, AccountIndex>();
  const indexFor = (accountId: number) => {
    let index = indexes.get(accountId);
    if (!index) {
      index = { byBankId: new Map(), byFingerprint: new Map(), byLoose: new Map() };
      indexes.set(accountId, index);
    }
    return index;
  };
  const ordered = [...rows].sort(
    (left, right) => Number(left.hash_variation_seed ?? 0) - Number(right.hash_variation_seed ?? 0) || left.id - right.id
  );
  for (const row of ordered) {
    const index = indexFor(row.account_id);
    if (row.external_id && !index.byBankId.has(row.external_id)) index.byBankId.set(row.external_id, row);
    const fingerprint = fingerprintKey(row.date, row.amount, row.description, Number(row.hash_variation_seed ?? 0));
    if (!index.byFingerprint.has(fingerprint)) index.byFingerprint.set(fingerprint, row);
    const loose = looseKey(row.date, row.amount, row.description);
    const list = index.byLoose.get(loose) ?? [];
    list.push(row);
    index.byLoose.set(loose, list);
  }

  const claimed = new Set<number>();
  const found = new Map<number, LabelsMatch>();
  const accountSkipped: number[] = [];
  const pending: number[] = [];
  entries.forEach((entry, entryIndex) => {
    const accountId = mapping[entry.account];
    if (accountId == null) accountSkipped.push(entryIndex);
    else pending.push(entryIndex);
  });

  const runPass = (method: LabelsMatchMethod, pick: (entry: LabelsFileTransaction, index: AccountIndex) => LabelsTargetRow | undefined) => {
    for (const entryIndex of pending) {
      if (found.has(entryIndex)) continue;
      const entry = entries[entryIndex];
      const index = indexes.get(mapping[entry.account]!);
      if (!index) continue;
      const row = pick(entry, index);
      if (!row || claimed.has(row.id)) continue;
      claimed.add(row.id);
      found.set(entryIndex, { index: entryIndex, rowId: row.id, method });
    }
  };

  runPass('bankId', (entry, index) => (entry.bank_id ? index.byBankId.get(entry.bank_id) : undefined));
  runPass('fingerprint', (entry, index) =>
    index.byFingerprint.get(fingerprintKey(entry.date, entry.amount, entry.description, entry.seed ?? 0))
  );
  runPass('loose', (entry, index) =>
    index.byLoose.get(looseKey(entry.date, entry.amount, entry.description))?.find((row) => !claimed.has(row.id))
  );

  const matches = pending.filter((entryIndex) => found.has(entryIndex)).map((entryIndex) => found.get(entryIndex)!);
  const unmatched = pending.filter((entryIndex) => !found.has(entryIndex));
  const counts: LabelsMatchCounts = { bankId: 0, fingerprint: 0, loose: 0, unmatched: unmatched.length, accountSkipped: accountSkipped.length };
  for (const match of matches) counts[match.method] += 1;
  return { matches, unmatched, accountSkipped, counts };
}

// --- planning the writes --------------------------------------------------

export interface LabelsRowUpdate {
  id: number;
  category_id: number | null;
  company_id: number | null;
  project_id: number | null;
  trip_id: number | null;
  type: TransactionType;
  type_source: TransactionTypeSource;
  type_locked: number;
  type_confidence: number | null;
  transfer_group_id: string | null;
  comment: string | null;
  is_excluded: number;
  is_flagged: number;
  /** For the trip-expense sync. */
  previousTripId: number | null;
  typeChanged: boolean;
}

export interface LabelsResolvers {
  category: (name: string) => number | null;
  company: (name: string) => number | null;
  project: (ref: string) => number | null;
  trip: (ref: string) => number | null;
  newGroupId: () => string;
}

const UPDATE_FIELDS = [
  'category_id',
  'company_id',
  'project_id',
  'trip_id',
  'type',
  'type_source',
  'type_locked',
  'type_confidence',
  'transfer_group_id',
  'comment',
  'is_excluded',
  'is_flagged',
] as const;

/**
 * What each matched row becomes. A label the file has replaces the row's; a
 * label the file does not have leaves the row's value alone (the file never
 * clears anything). The file's type is applied unless the row's type is
 * locked here and the file's is not: a decision made after the import wins
 * over an automatic one. A transfer pair is restored only when every leg the
 * file lists found its row. Rows that would not change are left out.
 */
export function planLabelUpdates(
  entries: readonly LabelsFileTransaction[],
  matches: readonly LabelsMatch[],
  rows: ReadonlyMap<number, LabelsTargetRow>,
  resolve: LabelsResolvers
): { updates: LabelsRowUpdate[]; /** Pairs that got a new group (pairs already intact are not counted). */ transferGroups: number } {
  const legs = new Map<string, number>();
  for (const entry of entries) {
    if (entry.transfer_group) legs.set(entry.transfer_group, (legs.get(entry.transfer_group) ?? 0) + 1);
  }
  const matchedLegs = new Map<string, number>();
  // The group ids the matched rows already carry: when every leg is already
  // in one group (an import run twice), that group is kept.
  const currentGroups = new Map<string, Set<string | null>>();
  for (const match of matches) {
    const group = entries[match.index].transfer_group;
    if (!group) continue;
    matchedLegs.set(group, (matchedLegs.get(group) ?? 0) + 1);
    const ids = currentGroups.get(group) ?? new Set<string | null>();
    ids.add(rows.get(match.rowId)?.transfer_group_id ?? null);
    currentGroups.set(group, ids);
  }
  const newGroups = new Map<string, string>();
  let rebuiltGroups = 0;
  const groupFor = (ref: string): string | null => {
    const total = legs.get(ref) ?? 0;
    if (total < 2 || matchedLegs.get(ref) !== total) return null;
    let id = newGroups.get(ref);
    if (!id) {
      const current = Array.from(currentGroups.get(ref) ?? []);
      if (current.length === 1 && current[0]) {
        id = current[0];
      } else {
        id = resolve.newGroupId();
        rebuiltGroups += 1;
      }
      newGroups.set(ref, id);
    }
    return id;
  };

  const updates: LabelsRowUpdate[] = [];
  for (const match of matches) {
    const entry = entries[match.index];
    const row = rows.get(match.rowId);
    if (!row) continue;
    const next: LabelsRowUpdate = {
      id: row.id,
      category_id: row.category_id,
      company_id: row.company_id,
      project_id: row.project_id,
      trip_id: row.trip_id,
      type: row.type,
      type_source: row.type_source,
      type_locked: Number(row.type_locked) ? 1 : 0,
      type_confidence: row.type_confidence,
      transfer_group_id: row.transfer_group_id,
      comment: row.comment,
      is_excluded: Number(row.is_excluded) ? 1 : 0,
      is_flagged: Number(row.is_flagged) ? 1 : 0,
      previousTripId: row.trip_id,
      typeChanged: false,
    };
    if (entry.category) next.category_id = resolve.category(entry.category) ?? next.category_id;
    if (entry.company) next.company_id = resolve.company(entry.company) ?? next.company_id;
    if (entry.project) next.project_id = resolve.project(entry.project) ?? next.project_id;
    if (entry.trip) next.trip_id = resolve.trip(entry.trip) ?? next.trip_id;
    if (entry.comment) next.comment = entry.comment;
    if (entry.excluded) next.is_excluded = 1;
    if (entry.flagged) next.is_flagged = 1;
    if (entry.type && (entry.type_locked || !next.type_locked)) {
      next.type = entry.type;
      next.type_locked = entry.type_locked ? 1 : 0;
      next.type_source = entry.type_source ?? (entry.type_locked ? 'manual' : 'rule');
      next.type_confidence = entry.type_confidence ?? null;
      if (entry.type !== 'transfer') {
        next.transfer_group_id = null;
      } else if (entry.transfer_group) {
        next.transfer_group_id = groupFor(entry.transfer_group) ?? next.transfer_group_id;
      }
    }
    next.typeChanged = next.type !== row.type;
    const changed = UPDATE_FIELDS.some((field) => {
      const before = field === 'type_locked' || field === 'is_excluded' || field === 'is_flagged' ? (Number(row[field]) ? 1 : 0) : row[field];
      return (before ?? null) !== (next[field] ?? null);
    });
    if (changed) updates.push(next);
  }
  return { updates, transferGroups: rebuiltGroups };
}
