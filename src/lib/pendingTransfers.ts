/**
 * Transfers whose other side is not imported yet. Pure: no React, no database.
 *
 * Pairing needs both legs. Until the other account's statement is imported,
 * money moved to it would count as spending (and money from it as income). The
 * household's own history says what such a row is: earlier rows of the same
 * account with the same wording were matched with a row in another account.
 * When that account's data does not reach the new row's date yet, the row is a
 * transfer waiting for its other side; when it does, a missing match is
 * evidence against it and nothing is assumed.
 */

import type { ClassifiableTransaction } from '../types/classification';
import { addDaysISO } from './dateOnly';

/** The period an account's data covers. */
export interface AccountDataRange {
  firstDate: string | null;
  /** The data is complete through this day. */
  through: string | null;
}

export interface TransferPartner {
  /** The account the other side is expected in. */
  accountId: number;
  confidence: number;
  /** False once that account's data covers the days the other side could have posted on. */
  waiting: boolean;
}

/** Wording that names a transfer outright, in the languages the app speaks. */
const TRANSFER_WORD_RE =
  /TRANSFER|XFER|\bTFR\b|TRNSFR|TRANSF(?!OR)|UMBUCHUNG|ÜBERTRAG|VIREMENT|TRASPASO|GIROCONTO|振替|振込|이체|转账|轉帳/iu;
export function namesTransfer(description: string): boolean {
  return TRANSFER_WORD_RE.test(description);
}

/** "Transfer to X" and "transfer from X" are the two directions of one arrangement. */
const DIRECTION_WORDS = new Set(['TO', 'FROM', 'FRM']);
const MIN_KEY_LENGTH = 6;
/** Exports repeat the text or cut it off, so one key may be up to about twice as long as the other. */
const MAX_LENGTH_RATIO = 2.4;
const MIN_PAIRED_SHARE = 0.5;

/** The letters of a description without dates, references and the direction. */
export function transferKey(description: string): string {
  const tokens: string[] = description.toUpperCase().match(/[\p{L}\d]+/gu) ?? [];
  return tokens
    .map((token) => token.replace(/^(\p{L}{3,})\d+$/u, '$1'))
    .filter((token) => !/\d/.test(token) && !DIRECTION_WORDS.has(token))
    .join('');
}

function sameKey(a: string, b: string): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= MIN_KEY_LENGTH && long.length <= short.length * MAX_LENGTH_RATIO && long.startsWith(short);
}

/**
 * Learns from `history` which account the other side of a row belongs to.
 * `partnerOf` gives the account a row is matched with (null: not matched).
 */
export function learnTransferPartners(
  history: ClassifiableTransaction[],
  partnerOf: (row: ClassifiableTransaction) => number | null,
  ranges: ReadonlyMap<number, AccountDataRange>,
  windowDays: number
): (row: ClassifiableTransaction) => TransferPartner | null {
  interface Seen {
    row: ClassifiableTransaction;
    partner: number | null;
  }
  const byAccount = new Map<number, Map<string, Seen[]>>();
  const matchedKeys = new Map<number, Set<string>>();
  for (const row of history) {
    if (!row.amount) continue;
    const key = transferKey(row.description);
    if (key.length < MIN_KEY_LENGTH) continue;
    const partner = partnerOf(row);
    const keys = byAccount.get(row.account_id) ?? new Map<string, Seen[]>();
    keys.set(key, [...(keys.get(key) ?? []), { row, partner }]);
    byAccount.set(row.account_id, keys);
    if (partner !== null) {
      matchedKeys.set(row.account_id, (matchedKeys.get(row.account_id) ?? new Set<string>()).add(key));
    }
  }

  /** The account most of the similar rows it could have been matched in were matched with. */
  const partnerAmong = (seen: Seen[], needed: number): { accountId: number; matched: number } | null => {
    const counts = new Map<number, number>();
    for (const { partner } of seen) if (partner !== null) counts.set(partner, (counts.get(partner) ?? 0) + 1);
    const [best] = [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    if (!best || best[1] < needed) return null;
    const [accountId, matched] = best;
    const range = ranges.get(accountId);
    const comparable = seen.filter(
      ({ row, partner }) =>
        partner !== null ||
        // The user said a row like this is no transfer.
        (row.type_locked && row.type !== 'transfer') ||
        (range?.firstDate && range.through && row.date >= range.firstDate && row.date <= range.through)
    ).length;
    return matched / comparable >= MIN_PAIRED_SHARE ? { accountId, matched } : null;
  };

  const learned = new Map<string, { accountId: number; confidence: number } | null>();
  const learn = (accountId: number, key: string, out: boolean, named: boolean) => {
    if (![...(matchedKeys.get(accountId) ?? [])].some((known) => sameKey(known, key))) return null;
    const similar = [...(byAccount.get(accountId) ?? [])].flatMap(([known, seen]) => (sameKey(known, key) ? seen : []));
    const same = similar.filter(({ row }) => row.amount < 0 === out);
    if (same.some(({ partner }) => partner !== null)) {
      // One match is enough for a row that calls itself a transfer; other wording has to repeat.
      const found = partnerAmong(same, named ? 1 : 2);
      return found && { accountId: found.accountId, confidence: found.matched >= 3 ? 0.9 : 0.8 };
    }
    // Money coming back the way it went: "transfer from" after matched "transfer to" rows.
    const found = named ? partnerAmong(similar, 1) : null;
    return found && { accountId: found.accountId, confidence: 0.7 };
  };

  return (row) => {
    if (!row.amount) return null;
    const key = transferKey(row.description);
    if (key.length < MIN_KEY_LENGTH) return null;
    const out = row.amount < 0;
    const cacheKey = `${row.account_id}|${out}|${key}`;
    let found = learned.get(cacheKey);
    if (found === undefined) {
      found = learn(row.account_id, key, out, namesTransfer(row.description));
      learned.set(cacheKey, found);
    }
    if (!found) return null;
    const through = ranges.get(found.accountId)?.through ?? null;
    return { ...found, waiting: through === null || through < addDaysISO(row.date, windowDays) };
  };
}

/** A transfer the app assumed without having seen its other side; the user has not confirmed it. */
export function isAwaitingTransfer(row: {
  type: string;
  type_locked?: boolean | number | null;
  type_source?: string | null;
  transfer_group_id?: string | null;
}): boolean {
  return row.type === 'transfer' && !row.type_locked && row.type_source === 'inferred' && !row.transfer_group_id;
}
