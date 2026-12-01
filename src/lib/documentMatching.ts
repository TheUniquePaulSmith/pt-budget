/**
 * Document-line matching behind the AI tool `match_document_lines`. Pure and
 * deterministic: no React, no database, no logging, no clock, no randomness.
 *
 * A language model reads an expense report or receipts and passes the lines it
 * found; `matchDocumentLines` pairs them with card charges.
 *
 *   Rollups   A subtotal / total line is never matched against a charge and is
 *             never dropped: it comes back as status 'rollup' with the item
 *             lines it covers and whether it adds up. A line nobody called a
 *             rollup that equals the sum of the lines before it becomes one
 *             only when no charge answers it.
 *   Singles   One charge of exactly the line's amount, inside the day window;
 *             the label and the day distance choose between several.
 *   Parts     A breakdown printed on the document (fare + tip) where every
 *             part is its own charge at one merchant.
 *   Groups    Two to four charges of one merchant that add up to the line (a
 *             ride and the tip charged a day later).
 *
 * Every comparison of money is made in integer cents. A candidate's "spend" is
 * the stored amount with the sign flipped (an expense is positive, a refund
 * negative), which is the sign a document line uses. Dates are `yyyy-MM-dd`.
 */

import { isDateOnly } from './dateOnly';
import { normalizeDescription } from './merchantMatchingService';

// ---------------------------------------------------------------------------
// Contract
// ---------------------------------------------------------------------------

export type DocumentLineKind = 'item' | 'subtotal' | 'total';

export interface DocumentLinePart { label: string; amount: number }

export interface DocumentLineInput {
  /** The model's own reference for the line ("L7", "receipt-2"), echoed back. Must be unique. */
  ref: string;
  /** YYYY-MM-DD, when the document gives one. */
  date?: string | null;
  /** Positive = money spent; negative = a credit/refund line. */
  amount: number;
  label?: string | null;
  /** The model's reading of the line; rollups are verified here, never trusted blindly. */
  kind?: DocumentLineKind | null;
  /** A breakdown printed on the document, e.g. [{label:'Fare',amount:28.12},{label:'Tip',amount:6}]. */
  parts?: DocumentLinePart[] | null;
}

export interface MatchCandidate {
  id: number;
  /** YYYY-MM-DD */
  date: string;
  /** Signed, in the account's currency: negative = expense, positive = refund/income. */
  amount: number;
  description: string;
  /** ISO 4217 of the account */
  currency: string;
  accountId: number;
  accountName?: string | null;
  companyId?: number | null;
  companyName?: string | null;
}

export interface MatchOptions {
  /** Days a charge may be from the line's date (and group members from each other). Default 4. */
  dayWindow?: number;
  /** Largest number of charges combined for one line. Default 3, max 4. */
  maxGroupSize?: number;
  /** Currency the document is in; candidates in another currency are never matched and are reported. */
  documentCurrency?: string | null;
}

export interface MatchedCharge {
  transactionId: number;
  date: string;
  /** Positive spend (the sign is flipped from the stored amount); negative for a refund. */
  amount: number;
  description: string;
  accountName?: string | null;
  /** "Fare", "Tip", … when the match came from the line's parts. */
  role?: string;
}

export type LineStatus =
  | 'matched'          // one charge
  | 'matched_parts'    // the line's printed parts each found their own charge
  | 'matched_group'    // 2..n charges of one merchant add up to the line
  | 'ambiguous'        // more than one equally good answer; nothing assigned
  | 'unmatched'
  | 'rollup';          // a subtotal/total: not matched against charges

export interface RollupInfo {
  /** refs of the item lines this rollup covers. */
  of: string[];
  /** Sum of those items. */
  itemsSum: number;
  /** rollup amount − itemsSum (0 when it adds up). */
  difference: number;
  matchesSum: boolean;
  /**
   * 'declared+sum' = the model/label said rollup and it adds up; 'declared' =
   * said rollup but does NOT add up; 'sum' = nobody said so, but it equals the
   * sum of the lines before it and no charge matches it.
   */
  basis: 'declared+sum' | 'declared' | 'sum';
  /** The contiguous run of items since the previous rollup, or every item of the document so far. */
  scope: 'run' | 'all';
}

export interface LineResult {
  ref: string;
  label?: string | null;
  date?: string | null;
  amount: number;
  status: LineStatus;
  /** Empty unless the status is one of the matched ones. */
  charges: MatchedCharge[];
  /** Sum of `charges` when matched. */
  chargesTotal?: number;
  /** For 'ambiguous': the competing answers (at most 5), each a list of charges. */
  alternatives?: MatchedCharge[][];
  /** Only for status 'rollup'. */
  rollup?: RollupInfo;
  /** Short machine-written English notes. */
  notes: string[];
}

export interface MatchResult {
  /** Same order as the input. */
  lines: LineResult[];
  /** Candidates in scope that no line used, by date then id. */
  leftoverCharges: MatchedCharge[];
  /** Candidates skipped because their currency differs from `documentCurrency`. */
  currencyMismatches: MatchedCharge[];
  summary: {
    itemCount: number; rollupCount: number;
    matched: number; ambiguous: number; unmatched: number;
    itemsTotal: number; matchedChargesTotal: number;
    leftoverCount: number;
  };
  warnings: string[];
}

export class DocumentMatchingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DocumentMatchingError';
  }
}

export const DEFAULT_DAY_WINDOW = 4;
export const DEFAULT_MAX_GROUP_SIZE = 3;
export const MAX_GROUP_SIZE = 4;
/** The group pass tries at most this many charges per line (the closest by date). */
export const GROUP_POOL_LIMIT = 40;
export const MAX_ALTERNATIVES = 5;
export const MAX_DOCUMENT_LINES = 500;
export const MAX_MATCH_CANDIDATES = 5000;

// ---------------------------------------------------------------------------
// Internal model
// ---------------------------------------------------------------------------

type RollupScope = RollupInfo['scope'];
type RollupKind = 'subtotal' | 'total';
type AnswerStatus = 'matched' | 'matched_parts' | 'matched_group' | 'ambiguous';

interface Charge {
  id: number;
  date: string;
  day: number;
  /** Integer cents; positive = money spent. */
  spend: number;
  description: string;
  accountName: string | null;
  /** Merchant key: charges with the same key are the same merchant. */
  key: string;
  tokens: Set<string>;
  used: boolean;
}

interface ChargeUse { charge: Charge; role?: string }

interface Line {
  ref: string;
  label: string | null;
  date: string | null;
  day: number | null;
  cents: number;
  /** Set when the kind or the label says rollup. */
  declared: RollupKind | null;
  parts: { label: string; cents: number }[];
  tokens: string[];
  /** null = no answer (yet). */
  status: AnswerStatus | null;
  uses: ChargeUse[];
  alternatives: ChargeUse[][];
  /** Notes that stay whatever the line ends up as. */
  notes: string[];
  /** Notes about the current answer; dropped when the line is evaluated again. */
  answerNotes: string[];
}

/** A set of charges proposed for one line, ordered by date then id. */
interface Selection { charges: Charge[]; distance: number }

interface Ranked { charge: Charge; similarity: number; distance: number }

const SUBTOTAL_LABEL_RE = /\bsub[-\s]?total\b/i;
/** "grand total" and "report total" are covered by `total`. */
const TOTAL_LABEL_RE = /\b(?:total|amount\s+due|balance\s+due|sum)\b/i;

const NON_WORD_RE = /[^\p{L}\p{N}]+/u;
/**
 * Words that name the kind of charge, not the merchant: "CITYRIDE TRIP" and
 * "CITYRIDE TIP" are one merchant.
 */
const CHARGE_KIND_WORDS = new Set(['FARE', 'GRATUITY', 'RIDE', 'TIP', 'TIPS', 'TRIP']);
/** A web host inside a description ("HELP.UBER.COM"). */
const HOST_RE = /^[A-Z0-9-]+(?:\.[A-Z0-9-]+)*\.(?:COM|NET|ORG|IO|CO|APP)$/;
/**
 * Words that say nothing about which merchant a text names: function words,
 * company suffixes, what a bank puts in front of the merchant, and the kinds
 * of charge above.
 */
const STOP_WORDS = new Set([
  'A', 'AN', 'AND', 'AT', 'BY', 'FOR', 'FROM', 'IN', 'OF', 'ON', 'THE', 'TO', 'WITH',
  'CO', 'COM', 'CORP', 'INC', 'LLC', 'LTD', 'WWW', 'HTTP', 'HTTPS',
  'ACH', 'AUTHORIZED', 'CARD', 'CHECKCARD', 'CREDIT', 'DEBIT', 'PAYMENT', 'PENDING', 'POS', 'PURCHASE', 'RECURRING', 'WITHDRAWAL',
  ...CHARGE_KIND_WORDS,
]);

function fail(message: string): never {
  throw new DocumentMatchingError(message);
}

// `roundCents` (incomeMatching) rounds to dollars with two decimals; the
// matcher needs whole cents so sums of several amounts compare exactly.
function toCents(value: number): number {
  const cents = Math.round(value * 100);
  return cents === 0 ? 0 : cents;
}

function fromCents(cents: number): number {
  return cents === 0 ? 0 : cents / 100;
}

function money(cents: number): string {
  return fromCents(cents).toFixed(2);
}

function dayNumber(iso: string): number {
  const [year, month, day] = iso.split('-').map(Number);
  return Date.UTC(year, month - 1, day) / 86_400_000;
}

/** The distinct merchant words of a label, description or company name, in order. */
function wordTokens(text: string | null | undefined): string[] {
  const tokens: string[] = [];
  for (const token of normalizeDescription(text ?? '').split(NON_WORD_RE)) {
    if (token.length < 2 || /^\d+$/.test(token) || STOP_WORDS.has(token)) continue;
    if (!tokens.includes(token)) tokens.push(token);
  }
  return tokens;
}

/**
 * The merchant a statement description names: the normalized description
 * without web hosts and without the kind-of-charge words at its end. Two
 * charges are the same merchant when their keys are equal, so "RIVER CITY
 * CINEMA" and "RIVER COUNTY FOOD BANK" stay apart while a ride and its tip
 * ("UBER *TRIP HELP.UBER.COM", "CITYRIDE TIP") come together.
 */
function merchantKey(description: string): string {
  const words = normalizeDescription(description)
    .split(' ')
    .filter((word, index) => word !== '' && (index === 0 || !HOST_RE.test(word)));
  while (words.length > 1 && CHARGE_KIND_WORDS.has(words[words.length - 1])) words.pop();
  return words.join(' ');
}

function byDateThenId(a: Charge, b: Charge): number {
  return a.day - b.day || a.id - b.id;
}

function inWindow(line: Line, charge: Charge, dayWindow: number): boolean {
  return line.day === null || Math.abs(charge.day - line.day) <= dayWindow;
}

function distance(line: Line, charge: Charge): number {
  return line.day === null ? 0 : Math.abs(charge.day - line.day);
}

function similarity(line: Line, charge: Charge): number {
  let shared = 0;
  for (const token of line.tokens) {
    if (charge.tokens.has(token)) shared += 1;
  }
  return shared;
}

function byClosenessToLine(line: Line): (a: Charge, b: Charge) => number {
  return (a, b) => distance(line, a) - distance(line, b) || byDateThenId(a, b);
}

function toSelection(line: Line, charges: Charge[]): Selection {
  const sorted = [...charges].sort(byDateThenId);
  return { charges: sorted, distance: sorted.reduce((sum, charge) => sum + distance(line, charge), 0) };
}

/** Closest to the line's date first, then the earliest dates, then the lowest ids. */
function compareSelections(a: Selection, b: Selection): number {
  if (a.distance !== b.distance) return a.distance - b.distance;
  const shared = Math.min(a.charges.length, b.charges.length);
  for (let index = 0; index < shared; index += 1) {
    const order = byDateThenId(a.charges[index], b.charges[index]);
    if (order !== 0) return order;
  }
  return a.charges.length - b.charges.length;
}

function pushInto<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

function addNote(line: Line, note: string): void {
  if (!line.notes.includes(note)) line.notes.push(note);
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

function declaredKind(kind: DocumentLineKind | null, label: string | null): RollupKind | null {
  if (kind === 'subtotal' || kind === 'total') return kind;
  // An explicit 'item' wins over the label ("Total Wine & More").
  if (kind === 'item' || !label) return null;
  if (SUBTOTAL_LABEL_RE.test(label)) return 'subtotal';
  if (TOTAL_LABEL_RE.test(label)) return 'total';
  return null;
}

function readDate(value: unknown, where: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  if (typeof value !== 'string' || !isDateOnly(value)) fail(`${where}: the date "${String(value)}" is not a YYYY-MM-DD date.`);
  return value;
}

function prepareLines(input: readonly DocumentLineInput[]): Line[] {
  if (!Array.isArray(input) || input.length === 0) fail('No document lines were given.');
  if (input.length > MAX_DOCUMENT_LINES) fail(`Too many document lines: ${input.length} (the limit is ${MAX_DOCUMENT_LINES}).`);

  const seen = new Set<string>();
  return input.map((raw, index) => {
    if (raw === null || typeof raw !== 'object') fail(`Line ${index + 1} is not an object.`);
    if (typeof raw.ref !== 'string' || raw.ref.trim() === '') fail(`Line ${index + 1} has no ref.`);
    const where = `Line ${index + 1} ("${raw.ref}")`;
    if (seen.has(raw.ref)) fail(`The ref "${raw.ref}" is used by more than one line.`);
    seen.add(raw.ref);
    if (typeof raw.amount !== 'number' || !Number.isFinite(raw.amount)) fail(`${where}: the amount is not a finite number.`);

    const kind = raw.kind ?? null;
    if (kind !== null && kind !== 'item' && kind !== 'subtotal' && kind !== 'total') {
      fail(`${where}: kind must be item, subtotal or total.`);
    }
    const rawParts = raw.parts ?? [];
    if (!Array.isArray(rawParts)) fail(`${where}: parts is not a list.`);
    const parts = rawParts.map((part) => {
      if (part === null || typeof part !== 'object' || typeof part.amount !== 'number' || !Number.isFinite(part.amount)) {
        fail(`${where}: a part has no finite amount.`);
      }
      return { label: typeof part.label === 'string' ? part.label.trim() : '', cents: toCents(part.amount) };
    });

    const date = readDate(raw.date, where);
    const label = typeof raw.label === 'string' ? raw.label : null;
    const cleanLabel = label !== null && label.trim() !== '' ? label.trim() : null;
    return {
      ref: raw.ref,
      label,
      date,
      day: date === null ? null : dayNumber(date),
      cents: toCents(raw.amount),
      declared: declaredKind(kind, cleanLabel),
      parts,
      tokens: wordTokens(cleanLabel),
      status: null,
      uses: [],
      alternatives: [],
      notes: [],
      answerNotes: [],
    };
  });
}

interface PreparedCharges {
  charges: Charge[];
  mismatches: Charge[];
  mismatchCurrencies: string[];
}

function prepareCharges(input: readonly MatchCandidate[], documentCurrency: string | null): PreparedCharges {
  if (!Array.isArray(input)) fail('The candidates are not a list.');
  if (input.length > MAX_MATCH_CANDIDATES) fail(`Too many candidate charges: ${input.length} (the limit is ${MAX_MATCH_CANDIDATES}).`);

  const seen = new Set<number>();
  const charges: Charge[] = [];
  const mismatches: Charge[] = [];
  const mismatchCurrencies: string[] = [];
  // Charges the user filed under one company are one merchant, whatever their
  // statement texts say ("LYFT *RIDE SUN 10PM" and "LYFT *TIP"). Keys that
  // share a company are merged into the first one seen.
  const keyOfCompany = new Map<number, string>();
  const mergedInto = new Map<string, string>();
  const rootKey = (key: string): string => {
    let root = key;
    while (mergedInto.has(root)) root = mergedInto.get(root) as string;
    return root;
  };
  input.forEach((raw, index) => {
    if (raw === null || typeof raw !== 'object') fail(`Candidate ${index + 1} is not an object.`);
    if (typeof raw.id !== 'number' || !Number.isFinite(raw.id)) fail(`Candidate ${index + 1} has no numeric id.`);
    const where = `Candidate ${raw.id}`;
    if (seen.has(raw.id)) fail(`The candidate id ${raw.id} is given more than once.`);
    seen.add(raw.id);
    if (typeof raw.amount !== 'number' || !Number.isFinite(raw.amount)) fail(`${where}: the amount is not a finite number.`);
    if (typeof raw.date !== 'string' || !isDateOnly(raw.date)) fail(`${where}: the date "${String(raw.date)}" is not a YYYY-MM-DD date.`);

    const description = typeof raw.description === 'string' ? raw.description : '';
    const charge: Charge = {
      id: raw.id,
      date: raw.date,
      day: dayNumber(raw.date),
      // toCents again: the negation of 0 must not come out as -0.
      spend: toCents(-raw.amount),
      description,
      accountName: raw.accountName ?? null,
      // A charge without a description is a merchant of its own.
      key: merchantKey(description) || `#${raw.id}`,
      tokens: new Set([...wordTokens(description), ...wordTokens(raw.companyName)]),
      used: false,
    };
    if (typeof raw.companyId === 'number' && Number.isFinite(raw.companyId)) {
      const own = rootKey(charge.key);
      const known = keyOfCompany.get(raw.companyId);
      if (known === undefined) {
        keyOfCompany.set(raw.companyId, own);
      } else if (rootKey(known) !== own) {
        mergedInto.set(own, rootKey(known));
      }
    }
    const currency = typeof raw.currency === 'string' ? raw.currency.trim().toUpperCase() : '';
    if (documentCurrency !== null && currency !== documentCurrency) {
      mismatches.push(charge);
      const shown = currency || 'unknown';
      if (!mismatchCurrencies.includes(shown)) mismatchCurrencies.push(shown);
    } else {
      charges.push(charge);
    }
  });
  for (const charge of charges) {
    charge.key = rootKey(charge.key);
  }
  return { charges, mismatches, mismatchCurrencies };
}

interface ResolvedOptions { dayWindow: number; maxGroupSize: number; documentCurrency: string | null }

function resolveOptions(options: MatchOptions | undefined): ResolvedOptions {
  const dayWindow = options?.dayWindow ?? DEFAULT_DAY_WINDOW;
  if (typeof dayWindow !== 'number' || !Number.isFinite(dayWindow) || dayWindow < 0) {
    fail('dayWindow must be zero or a positive number of days.');
  }
  const maxGroupSize = options?.maxGroupSize ?? DEFAULT_MAX_GROUP_SIZE;
  if (typeof maxGroupSize !== 'number' || !Number.isFinite(maxGroupSize)) fail('maxGroupSize must be a number.');
  const documentCurrency = typeof options?.documentCurrency === 'string' ? options.documentCurrency.trim().toUpperCase() : '';
  return {
    dayWindow: Math.floor(dayWindow),
    maxGroupSize: Math.min(MAX_GROUP_SIZE, Math.max(1, Math.floor(maxGroupSize))),
    documentCurrency: documentCurrency || null,
  };
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

function assign(line: Line, status: Exclude<AnswerStatus, 'ambiguous'>, uses: ChargeUse[]): void {
  line.status = status;
  line.uses = uses;
  line.alternatives = [];
  line.answerNotes = [];
  for (const use of uses) use.charge.used = true;
  if (line.tokens.length > 0 && uses.every((use) => similarity(line, use.charge) === 0)) {
    line.answerNotes.push(
      `matched on amount${line.day === null ? '' : ' and date'} only; no word of the line label appears in the charge description`
    );
  }
}

function markAmbiguous(line: Line, alternatives: ChargeUse[][], note: string): void {
  line.status = 'ambiguous';
  line.uses = [];
  line.alternatives = alternatives;
  line.answerNotes = [note];
}

/** A line in the single-charge pass with its possible charges, best first. */
interface Contender {
  line: Line;
  ranked: Ranked[];
  /** Everything before this index is used. */
  head: number;
  /** How many of `ranked` are still unused. */
  open: number;
}

/** The best charge still unused; the contender has at least one. */
function firstOpen(contender: Contender): Ranked {
  while (contender.ranked[contender.head].charge.used) contender.head += 1;
  return contender.ranked[contender.head];
}

/** The unused charges that share the best similarity and day distance. */
function topTie(contender: Contender): Ranked[] {
  const best = firstOpen(contender);
  const tied: Ranked[] = [];
  for (let index = contender.head; index < contender.ranked.length; index += 1) {
    const entry = contender.ranked[index];
    if (entry.similarity !== best.similarity || entry.distance !== best.distance) break;
    if (!entry.charge.used) tied.push(entry);
  }
  return tied;
}

/**
 * Pass 1: one charge of exactly the line's amount. Only lines of the same
 * amount compete for a charge, so each amount is settled by itself: a line
 * with a single possible charge goes first, then a line whose best charge is
 * clear, and the choices are looked at again after every assignment. What is
 * left with several equally good charges is ambiguous.
 */
function matchSingles(lines: Line[], chargesBySpend: Map<number, Charge[]>, dayWindow: number): void {
  const linesByAmount = new Map<number, Line[]>();
  for (const line of lines) {
    if (line.status === null) pushInto(linesByAmount, line.cents, line);
  }

  for (const [cents, group] of linesByAmount) {
    const charges = chargesBySpend.get(cents);
    if (!charges) continue;
    let pending = group
      .map((line): Contender => {
        const ranked = charges
          .filter((charge) => !charge.used && inWindow(line, charge, dayWindow))
          .map((charge): Ranked => ({ charge, similarity: similarity(line, charge), distance: distance(line, charge) }))
          .sort((a, b) => b.similarity - a.similarity || a.distance - b.distance || byDateThenId(a.charge, b.charge));
        return { line, ranked, head: 0, open: ranked.length };
      })
      .filter((contender) => contender.open > 0);

    while (pending.length > 0) {
      let settled = pending.find((contender) => contender.open === 1);
      let tie: Ranked[] = settled ? [firstOpen(settled)] : [];
      if (!settled) {
        for (const contender of pending) {
          const tied = topTie(contender);
          // Charges of one merchant and one amount are interchangeable: the
          // ranking already put the earliest date and lowest id first.
          if (tied.length === 1 || tied.every((entry) => entry.charge.key === tied[0].charge.key)) {
            settled = contender;
            tie = tied;
            break;
          }
        }
      }
      if (!settled) {
        for (const contender of pending) {
          const tied = topTie(contender);
          markAmbiguous(
            contender.line,
            tied.map((entry) => [{ charge: entry.charge }]),
            `${tied.length} charges of ${money(cents)} fit equally well`
          );
        }
        break;
      }

      const winner = settled;
      const taken = tie[0].charge;
      assign(winner.line, 'matched', [{ charge: taken }]);
      if (tie.length > 1) {
        winner.line.answerNotes.push(`${tie.length} identical charges (same merchant and amount) fit; the earliest was taken`);
      }
      // Every list was built from the charges unused when this amount began,
      // so the taken charge is on a contender's list exactly when it is in
      // that line's window.
      pending = pending.filter((contender) => {
        if (contender === winner) return false;
        if (inWindow(contender.line, taken, dayWindow)) contender.open -= 1;
        return contender.open > 0;
      });
    }
  }
}

/**
 * The best way one merchant's charges answer the parts: every part amount as
 * many times as the parts need it, all within `dayWindow` days of each other.
 * Charges of one merchant and one amount are interchangeable, so a merchant
 * has at most one answer; the charges closest to the line's date are taken.
 */
function bestPartsSelection(line: Line, members: Charge[], needed: Map<number, number>, dayWindow: number): Selection | null {
  const sorted = [...members].sort(byDateThenId);
  let best: Selection | null = null;
  for (let start = 0; start < sorted.length; start += 1) {
    if (start > 0 && sorted[start].day === sorted[start - 1].day) continue;
    const from = sorted[start].day;
    const windowed = sorted.filter((charge) => charge.day >= from && charge.day - from <= dayWindow);
    const picked: Charge[] = [];
    let feasible = true;
    for (const [cents, count] of needed) {
      const fits = windowed.filter((charge) => charge.spend === cents).sort(byClosenessToLine(line));
      if (fits.length < count) {
        feasible = false;
        break;
      }
      picked.push(...fits.slice(0, count));
    }
    if (!feasible) continue;
    const selection = toSelection(line, picked);
    if (!best || compareSelections(selection, best) < 0) best = selection;
  }
  return best;
}

/** Pass 2: the parts printed on the document, each as its own charge at one merchant. */
function matchParts(lines: Line[], charges: Charge[], dayWindow: number): void {
  for (const line of lines) {
    if (line.status !== null || line.parts.length < 2) continue;
    const partsSum = line.parts.reduce((sum, part) => sum + part.cents, 0);
    if (partsSum !== line.cents) {
      addNote(line, `the parts add up to ${money(partsSum)}, not the line amount ${money(line.cents)}; the breakdown was not used`);
      continue;
    }
    // A part of 0.00 has no charge of its own.
    const parts = line.parts.filter((part) => part.cents !== 0);
    if (parts.length < 2) continue;

    const needed = new Map<number, number>();
    for (const part of parts) needed.set(part.cents, (needed.get(part.cents) ?? 0) + 1);
    const byMerchant = new Map<string, Charge[]>();
    for (const charge of charges) {
      if (!charge.used && needed.has(charge.spend) && inWindow(line, charge, dayWindow)) pushInto(byMerchant, charge.key, charge);
    }

    const answers: Selection[] = [];
    for (const members of byMerchant.values()) {
      const selection = bestPartsSelection(line, members, needed, dayWindow);
      if (selection) answers.push(selection);
    }
    if (answers.length === 0) continue;
    answers.sort(compareSelections);

    // Charges in the order of the parts; equal parts take their charges by date then id.
    const withRoles = (selection: Selection): ChargeUse[] => {
      const free = [...selection.charges];
      return parts.map((part) => {
        const [charge] = free.splice(free.findIndex((candidate) => candidate.spend === part.cents), 1);
        return part.label ? { charge, role: part.label } : { charge };
      });
    };
    if (answers.length === 1) {
      assign(line, 'matched_parts', withRoles(answers[0]));
    } else {
      markAmbiguous(line, answers.map(withRoles), `the parts fit the charges of ${answers.length} different merchants`);
    }
  }
}

/**
 * Every set of 2..maxGroupSize charges of one merchant (`members`, ordered by
 * date then id) that lies within `dayWindow` days and adds up to the line.
 * Sets that differ only in which of several interchangeable charges they use
 * are one answer; the set closest to the line's date represents it.
 */
function collectSums(line: Line, members: Charge[], dayWindow: number, maxGroupSize: number, answers: Map<string, Selection>): void {
  const chosen: Charge[] = [];
  const visit = (start: number, sum: number): void => {
    if (chosen.length >= 2 && sum === line.cents) {
      const selection = toSelection(line, chosen);
      const signature = JSON.stringify([chosen[0].key, ...chosen.map((charge) => charge.spend).sort((a, b) => a - b)]);
      const known = answers.get(signature);
      if (!known || compareSelections(selection, known) < 0) answers.set(signature, selection);
    }
    if (chosen.length === maxGroupSize) return;
    for (let index = start; index < members.length; index += 1) {
      const charge = members[index];
      // Ordered by date: the first chosen is the earliest, this one the latest.
      if (chosen.length > 0 && charge.day - chosen[0].day > dayWindow) break;
      chosen.push(charge);
      visit(index + 1, sum + charge.spend);
      chosen.pop();
    }
  };
  visit(0, 0);
}

/** Pass 3: several charges of one merchant that add up to the line. */
function matchGroups(lines: Line[], charges: Charge[], dayWindow: number, maxGroupSize: number): void {
  if (maxGroupSize < 2) return;
  for (const line of lines) {
    if (line.status !== null) continue;
    let pool = charges.filter((charge) => !charge.used && charge.spend !== 0 && inWindow(line, charge, dayWindow));
    if (pool.length > GROUP_POOL_LIMIT) {
      pool = pool.sort(byClosenessToLine(line)).slice(0, GROUP_POOL_LIMIT);
      addNote(line, `more than ${GROUP_POOL_LIMIT} charges are in range; only the ${GROUP_POOL_LIMIT} closest by date were tried as a sum`);
    }

    const byMerchant = new Map<string, Charge[]>();
    for (const charge of pool) pushInto(byMerchant, charge.key, charge);
    let merchants = [...byMerchant.values()];
    if (line.tokens.length > 0) {
      const named = merchants.filter((members) => members.some((charge) => similarity(line, charge) > 0));
      if (named.length > 0) merchants = named;
    }

    const answers = new Map<string, Selection>();
    for (const members of merchants) {
      if (members.length >= 2) collectSums(line, [...members].sort(byDateThenId), dayWindow, maxGroupSize, answers);
    }
    const found = [...answers.values()].sort(compareSelections);
    if (found.length === 0) continue;

    const plain = (selection: Selection): ChargeUse[] => selection.charges.map((charge) => ({ charge }));
    if (found.length === 1) {
      assign(line, 'matched_group', plain(found[0]));
    } else {
      markAmbiguous(line, found.map(plain), `${found.length} different sets of charges add up to ${money(line.cents)}`);
    }
  }
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

function toMatchedCharge({ charge, role }: ChargeUse): MatchedCharge {
  const matched: MatchedCharge = {
    transactionId: charge.id,
    date: charge.date,
    amount: fromCents(charge.spend),
    description: charge.description,
    accountName: charge.accountName,
  };
  if (role) matched.role = role;
  return matched;
}

function describeRefs(refs: string[], scope: RollupScope): string {
  if (refs.length === 1) return refs[0];
  if (refs.length === 2) return `${refs[0]} and ${refs[1]}`;
  return scope === 'run' ? `${refs[0]}–${refs[refs.length - 1]}` : `all ${refs.length} item lines so far`;
}

function sumOf(items: Line[]): number {
  return items.reduce((sum, item) => sum + item.cents, 0);
}

/**
 * Pairs the lines of a document with card charges. Subtotals and totals come
 * back as 'rollup' (verified against the item lines, never matched); every
 * other line is answered by one charge, by one charge per printed part, or by
 * several charges of one merchant that add up to it. Each charge is used at
 * most once. Throws `DocumentMatchingError` for input it cannot work with.
 */
export function matchDocumentLines(
  lines: readonly DocumentLineInput[],
  candidates: readonly MatchCandidate[],
  options?: MatchOptions
): MatchResult {
  const { dayWindow, maxGroupSize, documentCurrency } = resolveOptions(options);
  const prepared = prepareLines(lines);
  const { charges, mismatches, mismatchCurrencies } = prepareCharges(candidates, documentCurrency);

  const chargesBySpend = new Map<number, Charge[]>();
  for (const charge of charges) pushInto(chargesBySpend, charge.spend, charge);

  // Declared rollups never meet a charge; a line of 0.00 has nothing to match.
  const matchable = prepared.filter((line) => line.declared === null && line.cents !== 0);
  for (;;) {
    matchSingles(matchable, chargesBySpend, dayWindow);
    matchParts(matchable, charges, dayWindow);
    matchGroups(matchable, charges, dayWindow, maxGroupSize);

    // An ambiguous line whose alternative went to another line in a later
    // pass is looked at again: fewer charges are left, so it may now be clear.
    let reopened = false;
    for (const line of matchable) {
      if (line.status === 'ambiguous' && line.alternatives.some((uses) => uses.some((use) => use.charge.used))) {
        line.status = null;
        line.alternatives = [];
        line.answerNotes = [];
        reopened = true;
      }
    }
    if (!reopened) break;
  }

  // Rollups, in document order. This runs after the matching because a line
  // nobody declared is a rollup only when no charge answered it, and the runs
  // of the rollups after it depend on that.
  const warnings: string[] = [];
  const results: LineResult[] = [];
  const allItems: Line[] = [];
  let runItems: Line[] = [];
  let matchedChargesCents = 0;

  for (const line of prepared) {
    const notes = [...line.notes, ...line.answerNotes];
    const base = { ref: line.ref, label: line.label, date: line.date, amount: fromCents(line.cents) };
    const sums: Record<RollupScope, number> = { run: sumOf(runItems), all: sumOf(allItems) };
    const itemsOf = (scope: RollupScope): Line[] => (scope === 'run' ? runItems : allItems);

    if (line.declared !== null) {
      const order: RollupScope[] = line.declared === 'total' ? ['all', 'run'] : ['run', 'all'];
      const hit = order.find((scope) => sums[scope] === line.cents);
      const scope = hit ?? order[0];
      const refs = itemsOf(scope).map((item) => item.ref);
      const difference = line.cents - sums[scope];
      if (hit) {
        notes.push(refs.length === 0 ? 'no item lines come before it' : `equals the sum of ${describeRefs(refs, scope)}`);
      } else {
        notes.push(
          refs.length === 0
            ? `said to be a ${line.declared} but no item lines come before it`
            : `said to be a ${line.declared} but does not equal the sum of ${describeRefs(refs, scope)} (${money(sums[scope])}); the difference is ${money(difference)}`
        );
        warnings.push(
          `the ${line.declared === 'total' ? 'report total' : 'subtotal'} (${line.ref}) does not equal the sum of its items (difference ${money(difference)})`
        );
      }
      results.push({
        ...base,
        status: 'rollup',
        charges: [],
        rollup: {
          of: refs,
          itemsSum: fromCents(sums[scope]),
          difference: fromCents(difference),
          matchesSum: hit !== undefined,
          basis: hit ? 'declared+sum' : 'declared',
          scope,
        },
        notes,
      });
      runItems = [];
      continue;
    }

    // Not declared: does it equal the run since the last rollup, or everything so far?
    let suspect: RollupScope | null = null;
    if (runItems.length >= 2 && sums.run === line.cents) suspect = 'run';
    else if (allItems.length >= 2 && allItems.length !== runItems.length && sums.all === line.cents) suspect = 'all';

    if (suspect !== null && line.status === null) {
      const refs = itemsOf(suspect).map((item) => item.ref);
      const reading = suspect === 'run' ? 'subtotal' : 'total';
      notes.push(`equals the sum of ${describeRefs(refs, suspect)} but no label says ${reading}, and no charge matches it`);
      warnings.push(
        `${line.ref} is not labelled as a rollup but equals the sum of ${describeRefs(refs, suspect)} and no charge matches it; it was treated as a ${reading}`
      );
      results.push({
        ...base,
        status: 'rollup',
        charges: [],
        rollup: { of: refs, itemsSum: fromCents(sums[suspect]), difference: 0, matchesSum: true, basis: 'sum', scope: suspect },
        notes,
      });
      runItems = [];
      continue;
    }

    if (suspect !== null) {
      const refs = itemsOf(suspect).map((item) => item.ref);
      notes.push(
        `also equals the sum of ${describeRefs(refs, suspect)}; kept as an item because ${line.uses.length === 1 ? 'a charge matches' : 'charges match'} it`
      );
    }
    if (line.cents === 0) notes.push('a line of 0.00 is not matched against charges');

    if (line.status === null) {
      results.push({ ...base, status: 'unmatched', charges: [], notes });
    } else if (line.status === 'ambiguous') {
      results.push({
        ...base,
        status: 'ambiguous',
        charges: [],
        alternatives: line.alternatives.slice(0, MAX_ALTERNATIVES).map((uses) => uses.map(toMatchedCharge)),
        notes,
      });
    } else {
      const chargesCents = line.uses.reduce((sum, use) => sum + use.charge.spend, 0);
      matchedChargesCents += chargesCents;
      results.push({
        ...base,
        status: line.status,
        charges: line.uses.map(toMatchedCharge),
        chargesTotal: fromCents(chargesCents),
        notes,
      });
    }
    runItems.push(line);
    allItems.push(line);
  }

  if (mismatches.length > 0) {
    warnings.push(
      `${mismatches.length} ${mismatches.length === 1 ? 'charge was' : 'charges were'} left out because the account currency (${mismatchCurrencies.join(', ')}) is not the document currency ${documentCurrency}`
    );
  }

  const asList = (list: Charge[]): MatchedCharge[] => [...list].sort(byDateThenId).map((charge) => toMatchedCharge({ charge }));
  const leftoverCharges = asList(charges.filter((charge) => !charge.used));
  const count = (...statuses: LineStatus[]): number => results.filter((result) => statuses.includes(result.status)).length;
  const rollupCount = count('rollup');

  return {
    lines: results,
    leftoverCharges,
    currencyMismatches: asList(mismatches),
    summary: {
      itemCount: results.length - rollupCount,
      rollupCount,
      matched: count('matched', 'matched_parts', 'matched_group'),
      ambiguous: count('ambiguous'),
      unmatched: count('unmatched'),
      itemsTotal: fromCents(sumOf(allItems)),
      matchedChargesTotal: fromCents(matchedChargesCents),
      leftoverCount: leftoverCharges.length,
    },
    warnings,
  };
}
