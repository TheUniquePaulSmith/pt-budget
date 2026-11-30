/**
 * Rules for document details (pure: no React, no database). What a save may
 * contain, how the stored JSON is read back, and the check of an item's amount
 * against the charges it is linked to. The messages are for the model that
 * called the save tool: each says which record and which field is wrong, so it
 * can correct the call.
 */
import { isDateOnly } from './dateOnly';
import {
  TRANSACTION_DETAIL_FIELD_TYPES,
  TRANSACTION_DETAIL_KINDS,
  TRANSACTION_DETAIL_LIMITS,
  type TransactionDetailField,
  type TransactionDetailFieldType,
  type TransactionDetailKind,
  type TransactionDetailLink,
  type TransactionDetailSumCheck,
  type TransactionDetailsDocument,
} from '../types/transactionDetails';

export type TransactionDetailsErrorCode = 'INVALID_INPUT' | 'TRANSACTION_NOT_FOUND' | 'NOT_FOUND';

export class TransactionDetailsError extends Error {
  constructor(readonly code: TransactionDetailsErrorCode, message: string) {
    super(message);
    this.name = 'TransactionDetailsError';
  }
}

/**
 * Keys with a translated label (`transactions:documentDetails.field.<key>`).
 * The save tool's description lists them so the model reuses them instead of
 * inventing a new spelling for the same fact.
 */
export const WELL_KNOWN_DETAIL_FIELD_KEYS = [
  'merchant',
  'date',
  'order_number',
  'payment_method',
  'subtotal',
  'tax',
  'tip',
  'fare',
  'fees',
  'discount',
  'total',
  'pickup',
  'dropoff',
  'pickup_time',
  'dropoff_time',
  'distance',
  'duration',
  'driver',
  'vehicle',
  'service',
  'check_in',
  'check_out',
  'nights',
  'location',
  'purpose',
  'attendees',
  'expense_type',
  'report_name',
  'report_id',
  'line_number',
  'note',
] as const;

export interface NormalizedDetailLink {
  transactionId: number;
  role: string | null;
}

export interface NormalizedDetailInput {
  kind: TransactionDetailKind;
  title: string;
  documentName: string | null;
  amount: number | null;
  currency: string | null;
  fields: TransactionDetailField[];
  /** The JSON stored in `details_json`. */
  detailsJson: string;
  transactions: NormalizedDetailLink[];
  comment: string | null;
}

const DATETIME_RE = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;
const NUMERIC_RE = /^-?\d+(?:\.\d+)?$/;

const toCents = (value: number) => Math.round(value * 100);
const fromCents = (cents: number) => cents / 100;

function fail(where: string, message: string): never {
  throw new TransactionDetailsError('INVALID_INPUT', `${where}: ${message}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** One line of text: trimmed, inner whitespace collapsed. */
function oneLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function optionalText(value: unknown, where: string, name: string, max: number): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    fail(where, `${name} must be text`);
  }
  const text = oneLine(value);
  if (!text) {
    return null;
  }
  if (text.length > max) {
    fail(where, `${name} is longer than ${max} characters`);
  }
  return text;
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** `Pickup time` -> `pickup_time`; empty when nothing usable is left. */
export function normalizeFieldKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s\-./]+/g, '_')
    .replace(/[^a-z0-9_]/g, '')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
}

/** `pickup_time` -> `Pickup time`: the label of a key that has no translation and no label of its own. */
export function humanizeFieldKey(key: string): string {
  const text = key.replace(/_+/g, ' ').trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : key;
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string' && NUMERIC_RE.test(value.trim())) {
    return Number(value.trim());
  }
  return null;
}

function normalizeDateTime(value: string): string | null {
  const match = DATETIME_RE.exec(value.trim());
  if (!match || !isDateOnly(match[1])) {
    return null;
  }
  const [, date, hours, minutes, seconds, zone] = match;
  if (Number(hours) > 23 || Number(minutes) > 59 || Number(seconds ?? 0) > 59) {
    return null;
  }
  return `${date}T${hours}:${minutes}${seconds ? `:${seconds}` : ''}${zone ?? ''}`;
}

function normalizeField(raw: unknown, where: string): TransactionDetailField | null {
  if (!isRecord(raw)) {
    fail(where, 'must be an object with key and value');
  }
  if (typeof raw.key !== 'string' || !raw.key.trim()) {
    fail(where, 'key is required');
  }
  const key = normalizeFieldKey(raw.key);
  if (!key) {
    fail(where, `key "${raw.key}" must be a snake_case name in Latin letters; put the display text in label`);
  }
  if (key.length > TRANSACTION_DETAIL_LIMITS.maxKey) {
    fail(where, `key is longer than ${TRANSACTION_DETAIL_LIMITS.maxKey} characters`);
  }
  const label = optionalText(raw.label, where, 'label', TRANSACTION_DETAIL_LIMITS.maxLabel);

  if (raw.type !== undefined && raw.type !== null && !TRANSACTION_DETAIL_FIELD_TYPES.includes(raw.type as TransactionDetailFieldType)) {
    fail(where, `type must be one of ${TRANSACTION_DETAIL_FIELD_TYPES.join(', ')}`);
  }
  // A value nobody gave is no fact: the field is left out rather than refused.
  if (raw.value === undefined || raw.value === null || (typeof raw.value === 'string' && !raw.value.trim())) {
    return null;
  }
  if (typeof raw.value !== 'string' && typeof raw.value !== 'number') {
    fail(where, 'value must be text or a number');
  }
  const type: TransactionDetailFieldType = (raw.type as TransactionDetailFieldType | undefined | null)
    ?? (typeof raw.value === 'number' ? 'number' : 'text');

  let value: string | number;
  if (type === 'money' || type === 'number') {
    const number = toNumber(raw.value);
    if (number === null) {
      fail(where, `a ${type} value must be a plain number such as 28.12, without a currency sign`);
    }
    value = type === 'money' ? fromCents(toCents(number)) : number;
  } else if (type === 'date') {
    if (typeof raw.value !== 'string' || !isDateOnly(raw.value.trim())) {
      fail(where, 'a date value must be YYYY-MM-DD');
    }
    value = raw.value.trim();
  } else if (type === 'datetime') {
    const normalized = typeof raw.value === 'string' ? normalizeDateTime(raw.value) : null;
    if (!normalized) {
      fail(where, 'a datetime value must be YYYY-MM-DDTHH:MM');
    }
    value = normalized;
  } else {
    value = oneLine(String(raw.value));
    if (value.length > TRANSACTION_DETAIL_LIMITS.maxValue) {
      fail(where, `value is longer than ${TRANSACTION_DETAIL_LIMITS.maxValue} characters`);
    }
  }

  return { key, ...(label ? { label } : {}), value, ...(type === 'text' ? {} : { type }) };
}

export function serializeDetailFields(fields: TransactionDetailField[]): string {
  const document: TransactionDetailsDocument = { version: 1, fields };
  return JSON.stringify(document);
}

/** Reads `details_json` back. Anything unreadable is dropped field by field, never thrown. */
export function parseDetailFields(json: unknown): TransactionDetailField[] {
  if (typeof json !== 'string' || !json) {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return [];
  }
  const rawFields = isRecord(parsed) && Array.isArray(parsed.fields) ? parsed.fields : [];
  const fields: TransactionDetailField[] = [];
  for (const raw of rawFields) {
    if (!isRecord(raw) || typeof raw.key !== 'string' || !raw.key) {
      continue;
    }
    if (typeof raw.value !== 'string' && typeof raw.value !== 'number') {
      continue;
    }
    const type = TRANSACTION_DETAIL_FIELD_TYPES.includes(raw.type as TransactionDetailFieldType)
      ? (raw.type as TransactionDetailFieldType)
      : undefined;
    fields.push({
      key: raw.key,
      ...(typeof raw.label === 'string' && raw.label ? { label: raw.label } : {}),
      value: raw.value,
      ...(type && type !== 'text' ? { type } : {}),
    });
  }
  return fields;
}

/** Validates one record of a save. `position` is its 1-based place in the batch, for the message. */
export function normalizeDetailInput(raw: unknown, position = 1): NormalizedDetailInput {
  const where = `records[${position - 1}]`;
  if (!isRecord(raw)) {
    fail(where, 'must be an object');
  }
  if (!TRANSACTION_DETAIL_KINDS.includes(raw.kind as TransactionDetailKind)) {
    fail(where, `kind must be one of ${TRANSACTION_DETAIL_KINDS.join(', ')}`);
  }
  const title = optionalText(raw.title, where, 'title', TRANSACTION_DETAIL_LIMITS.maxTitle);
  if (!title) {
    fail(where, 'title is required');
  }
  const documentName = optionalText(raw.documentName, where, 'documentName', TRANSACTION_DETAIL_LIMITS.maxDocumentName);

  let amount: number | null = null;
  if (raw.amount !== undefined && raw.amount !== null) {
    const number = toNumber(raw.amount);
    if (number === null) {
      fail(where, 'amount must be a plain number such as 34.12');
    }
    amount = fromCents(toCents(number));
  }

  let currency: string | null = null;
  if (raw.currency !== undefined && raw.currency !== null && raw.currency !== '') {
    if (typeof raw.currency !== 'string' || !/^[A-Za-z]{3}$/.test(raw.currency.trim())) {
      fail(where, 'currency must be a three-letter ISO 4217 code such as USD');
    }
    currency = raw.currency.trim().toUpperCase();
  }

  const rawFields = raw.fields === undefined || raw.fields === null ? [] : raw.fields;
  if (!Array.isArray(rawFields)) {
    fail(where, 'fields must be a list');
  }
  if (rawFields.length > TRANSACTION_DETAIL_LIMITS.maxFields) {
    fail(where, `has ${rawFields.length} fields; at most ${TRANSACTION_DETAIL_LIMITS.maxFields} are kept`);
  }
  const fields: TransactionDetailField[] = [];
  const seenKeys = new Set<string>();
  rawFields.forEach((rawField, index) => {
    const field = normalizeField(rawField, `${where}.fields[${index}]`);
    if (!field) {
      return;
    }
    if (seenKeys.has(field.key)) {
      fail(`${where}.fields[${index}]`, `key "${field.key}" is used twice in this record`);
    }
    seenKeys.add(field.key);
    fields.push(field);
  });
  const detailsJson = serializeDetailFields(fields);
  if (byteLength(detailsJson) > TRANSACTION_DETAIL_LIMITS.maxJsonBytes) {
    fail(where, `its fields take more than ${TRANSACTION_DETAIL_LIMITS.maxJsonBytes} bytes; keep the facts and leave out long text`);
  }

  if (!Array.isArray(raw.transactions) || raw.transactions.length === 0) {
    fail(where, 'transactions must list at least one transaction the item covers');
  }
  if (raw.transactions.length > TRANSACTION_DETAIL_LIMITS.maxTransactions) {
    fail(where, `links ${raw.transactions.length} transactions; at most ${TRANSACTION_DETAIL_LIMITS.maxTransactions} per item`);
  }
  const transactions: NormalizedDetailLink[] = [];
  const seenTransactions = new Set<number>();
  raw.transactions.forEach((rawLink, index) => {
    const linkWhere = `${where}.transactions[${index}]`;
    if (!isRecord(rawLink)) {
      fail(linkWhere, 'must be an object with transactionId');
    }
    const transactionId = rawLink.transactionId;
    if (typeof transactionId !== 'number' || !Number.isInteger(transactionId) || transactionId <= 0) {
      fail(linkWhere, 'transactionId must be the id of a transaction');
    }
    if (seenTransactions.has(transactionId)) {
      fail(linkWhere, `transaction ${transactionId} is listed twice in this record`);
    }
    seenTransactions.add(transactionId);
    transactions.push({ transactionId, role: optionalText(rawLink.role, linkWhere, 'role', TRANSACTION_DETAIL_LIMITS.maxRole) });
  });

  return {
    kind: raw.kind as TransactionDetailKind,
    title,
    documentName,
    amount,
    currency,
    fields,
    detailsJson,
    transactions,
    comment: optionalText(raw.comment, where, 'comment', TRANSACTION_DETAIL_LIMITS.maxComment),
  };
}

/** Validates a whole save. All of it is valid, or nothing is saved. */
export function normalizeDetailInputs(raw: unknown): NormalizedDetailInput[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new TransactionDetailsError('INVALID_INPUT', 'records must list at least one item to save');
  }
  if (raw.length > TRANSACTION_DETAIL_LIMITS.maxRecords) {
    throw new TransactionDetailsError(
      'INVALID_INPUT',
      `records has ${raw.length} items; save at most ${TRANSACTION_DETAIL_LIMITS.maxRecords} per call`
    );
  }
  return raw.map((record, index) => normalizeDetailInput(record, index + 1));
}

/**
 * The item's amount against the charges it is linked to. A document says
 * "34.12" for money spent and the charges are stored as -28.12 and -6.00, so
 * the linked total is the charges with the sign turned. Compared in cents.
 */
export function computeSumCheck(
  amount: number | null,
  currency: string | null,
  links: ReadonlyArray<Pick<TransactionDetailLink, 'amount' | 'currency'>>
): TransactionDetailSumCheck {
  const known = links.filter((link) => link.amount !== null && link.amount !== undefined);
  const currencies = new Set(known.map((link) => link.currency ?? ''));
  const complete = links.length > 0 && known.length === links.length && currencies.size === 1;
  const linkedCurrency = currencies.size === 1 ? [...currencies][0] || null : null;
  const linkedCents = complete ? known.reduce((sum, link) => sum - toCents(link.amount as number), 0) : null;
  const comparable = amount !== null
    && linkedCents !== null
    && (!currency || !linkedCurrency || currency === linkedCurrency);
  const differenceCents = comparable ? toCents(amount as number) - (linkedCents as number) : null;

  return {
    documentAmount: amount,
    documentCurrency: currency,
    // `+ 0` turns a -0 from an all-zero sum into 0.
    linkedTotal: linkedCents === null ? null : fromCents(linkedCents) + 0,
    linkedCurrency,
    difference: differenceCents === null ? null : fromCents(differenceCents) + 0,
    sumMatches: differenceCents === null ? null : differenceCents === 0,
  };
}
