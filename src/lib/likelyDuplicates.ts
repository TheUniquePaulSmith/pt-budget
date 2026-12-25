/**
 * Rows of a file that are probably stored already although their text differs.
 * Pure: no React, no database.
 *
 * The duplicate check proper compares a hash of account, date, amount and the
 * exact description. A bank can print one transaction differently in each
 * export it offers: a "history" download repeats the text and adds the date
 * ("ACME PAYROLL" / "ACME PAYROLL ACME PAYROLL 260605"), puts the merchant
 * first, or cuts the text off. Those rows have the same date and amount and
 * say the same thing, so they are reported as likely duplicates: left out
 * unless the user wants them.
 *
 * Every stored row answers for one row of the file only, so two real payments
 * of the same amount on one day are not taken for one.
 */

import { addDaysISO } from './dateOnly';

/** A stored transaction with the date and amount of a staged row, in any account. */
export interface DuplicateCandidate {
  tempId: number;
  stagedAccountId: number;
  stagedDescription: string;
  stagedReference: string | null;
  storedId: number;
  storedAccountId: number;
  storedDescription: string;
  storedReference: string | null;
  date: string;
  /** The exact check already recognises this pair (same hash or bank reference). */
  exact: boolean;
}

export interface LikelyDuplicate {
  tempId: number;
  storedId: number;
  storedDescription: string;
}

/** The account that already holds most of a file that is being imported into another one. */
export interface OtherAccountOverlap {
  accountId: number;
  /** Rows of the file that account already has... */
  count: number;
  /** ...out of this many whose dates it covers. */
  total: number;
}

/** A date printed in a description may be the day of purchase, a few days before posting. */
const PRINTED_DATE_DAYS = 10;
const MIN_OTHER_ACCOUNT_ROWS = 3;

/** The number is the row's date (or one close to it) as banks print it: 260605, 060526, 20260605. */
function isPrintedDate(digits: string, date: string): boolean {
  const readings: string[] = [];
  const iso = (year: string, month: string, day: string) => readings.push(`${year}-${month}-${day}`);
  const [a, b, c] = [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4, 6)];
  if (digits.length === 6) {
    iso(`20${a}`, b, c);
    iso(`20${c}`, a, b);
    iso(`20${c}`, b, a);
  } else if (digits.length === 8) {
    iso(digits.slice(0, 4), digits.slice(4, 6), digits.slice(6, 8));
    iso(digits.slice(4, 8), a, b);
    iso(digits.slice(4, 8), b, a);
  } else {
    return false;
  }
  const from = addDaysISO(date, -PRINTED_DATE_DAYS);
  const to = addDaysISO(date, PRINTED_DATE_DAYS);
  return readings.some((reading) => reading >= from && reading <= to);
}

/**
 * Whether two descriptions of the same date and amount say the same thing: the
 * shorter one's words are all in the longer one (its last word may be cut
 * off), or its letters are, whatever the spacing. Two texts that each carry a
 * number (a cheque, a store, a reference) and share none are different.
 */
export function sameWording(first: string, second: string, date: string): boolean {
  const read = (text: string) => {
    const upper = text.toUpperCase();
    const words: string[] = upper.match(/\p{L}+/gu) ?? [];
    const numbers = (upper.match(/\d+/g) ?? []).filter((digits) => digits.length >= 3 && !isPrintedDate(digits, date));
    return { words, letters: words.join(''), numbers };
  };
  const a = read(first);
  const b = read(second);
  const [short, long] = a.letters.length <= b.letters.length ? [a, b] : [b, a];
  if (short.numbers.length > 0 && long.numbers.length > 0 && !short.numbers.some((digits) => long.numbers.includes(digits))) {
    return false;
  }
  if (short.letters.length < 3) return false;
  if (long.letters.includes(short.letters)) return true;
  const known = new Set(long.words);
  return short.words.every(
    (word, index) =>
      known.has(word) || (index === short.words.length - 1 && long.words.some((candidate) => candidate.startsWith(word)))
  );
}

/** Pairs each staged row with at most one stored row, the closest text first. */
function claim(candidates: DuplicateCandidate[], takenStored: Set<number>): LikelyDuplicate[] {
  const distance = (candidate: DuplicateCandidate) =>
    Math.abs(candidate.stagedDescription.length - candidate.storedDescription.length);
  const takenStaged = new Set<number>();
  const claimed: LikelyDuplicate[] = [];
  const ordered = [...candidates].sort(
    (a, b) => distance(a) - distance(b) || a.tempId - b.tempId || a.storedId - b.storedId
  );
  for (const candidate of ordered) {
    if (takenStaged.has(candidate.tempId) || takenStored.has(candidate.storedId)) continue;
    if (!sameWording(candidate.stagedDescription, candidate.storedDescription, candidate.date)) continue;
    takenStaged.add(candidate.tempId);
    takenStored.add(candidate.storedId);
    claimed.push({ tempId: candidate.tempId, storedId: candidate.storedId, storedDescription: candidate.storedDescription });
  }
  return claimed.sort((a, b) => a.tempId - b.tempId);
}

export function findLikelyDuplicates(candidates: DuplicateCandidate[]): LikelyDuplicate[] {
  const exact = candidates.filter((candidate) => candidate.exact);
  const settled = new Set(exact.map((candidate) => candidate.tempId));
  return claim(
    candidates.filter(
      (candidate) =>
        candidate.stagedAccountId === candidate.storedAccountId &&
        !settled.has(candidate.tempId) &&
        // The bank numbered both rows, and differently: two transactions.
        !(candidate.stagedReference && candidate.storedReference && candidate.stagedReference !== candidate.storedReference)
    ),
    new Set(exact.map((candidate) => candidate.storedId))
  );
}

/**
 * A file that belongs to another account: over the dates that account covers,
 * at least half of the rows are already in it, and more than are in the
 * account the file is being imported into. The two sides of a transfer have
 * opposite signs, so they never count.
 */
export function findOtherAccountOverlap(
  candidates: DuplicateCandidate[],
  staged: ReadonlyArray<{ accountId: number; date: string }>,
  coverage: ReadonlyArray<{ accountId: number; firstDate: string | null; lastDate: string | null }>,
  ownMatches: number
): OtherAccountOverlap | null {
  let best: OtherAccountOverlap | null = null;
  for (const { accountId, firstDate, lastDate } of coverage) {
    if (!firstDate || !lastDate) continue;
    const count = claim(
      candidates.filter((candidate) => candidate.storedAccountId === accountId && candidate.stagedAccountId !== accountId),
      new Set()
    ).length;
    const total = staged.filter((row) => row.accountId !== accountId && row.date >= firstDate && row.date <= lastDate).length;
    if (count < MIN_OTHER_ACCOUNT_ROWS || count * 2 < total || count <= ownMatches) continue;
    if (!best || count > best.count) best = { accountId, count, total };
  }
  return best;
}
