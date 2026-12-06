/**
 * Labels carried forward after an import (pure: no React, no database).
 *
 * A row with no category, or no company, takes the one the user gave the
 * earlier transactions with the same description, when those agree. A paycheck
 * labelled Salary stays Salary on the next statement without anyone asking.
 *
 *   same description   the normalized description (`normalizeDescription`):
 *                      reference numbers and store numbers at the end do not
 *                      make it a different merchant
 *   agree              at least CARRY_MIN_EVIDENCE labelled rows, and
 *                      CARRY_MIN_AGREEMENT of them carry the same value; a
 *                      merchant the user files case by case is left alone
 *   category           counted per category type (an income row never takes
 *                      an expense category); with no history at all, the
 *                      category of the merchant rule the row matches
 *                      (`merchant_rules.default_category_id`)
 *   company            counted across types (a refund is the same merchant)
 *
 * A label the row already has is never replaced. The company a merchant rule
 * names is not decided here: the subscription scan assigns it afterwards to
 * the rows this left without one, so the user's own choice wins.
 *
 * The Automation tab proposes from the same history
 * (`aiClassificationSuggestions.ts`) with the most frequent value and no
 * threshold, because the user reviews those.
 */

import type { Category, MerchantRule, TransactionType } from '@/types/database';

import { categoryTypeFor, type ClassifiedHistoryRow } from './aiClassificationSuggestions';
import { matchRule, normalizeDescription, sortRules } from './merchantMatchingService';

/** Labelled rows a description needs before its label is carried to a new one. */
export const CARRY_MIN_EVIDENCE = 2;
/** The share of those rows that must carry the same value. */
export const CARRY_MIN_AGREEMENT = 0.9;

/** A transaction that lacks a category or a company. */
export interface LabelCarryCandidate {
  id: number;
  description: string;
  type: TransactionType;
  category_id: number | null;
  company_id: number | null;
}

export interface LabelCarryCatalog {
  categories: ReadonlyArray<Pick<Category, 'id' | 'type'>>;
  /** Ids of the companies that exist (a label pointing at a deleted one is no evidence). */
  companyIds: ReadonlySet<number>;
  /** Enabled merchant rules, in any order. */
  merchantRules: ReadonlyArray<MerchantRule>;
}

export type LabelCarryCategorySource = 'history' | 'merchantRule';

/** What one row gets: at least one of the two ids is set. */
export interface LabelCarry {
  transactionId: number;
  categoryId: number | null;
  companyId: number | null;
  categorySource: LabelCarryCategorySource | null;
}

export interface LabelCarrySummary {
  /** Rows that lacked a category or a company. */
  scanned: number;
  /** Rows that got at least one of them. */
  labelled: number;
  categories: number;
  companies: number;
}

type Tally = Map<number, number>;

function add(tallies: Map<string, Tally>, key: string, id: number, occurrences: number) {
  const tally = tallies.get(key) ?? new Map<number, number>();
  tally.set(id, (tally.get(id) ?? 0) + occurrences);
  tallies.set(key, tally);
}

/** The value the labelled rows agree on, or null when they are too few or too divided. */
function agreed(tally: Tally | undefined): number | null {
  if (!tally) return null;
  let total = 0;
  let best: { id: number; count: number } | null = null;
  for (const [id, count] of tally) {
    total += count;
    if (!best || count > best.count) best = { id, count };
  }
  if (!best || best.count < CARRY_MIN_EVIDENCE || best.count / total < CARRY_MIN_AGREEMENT) return null;
  return best.id;
}

/**
 * The labels to write, one entry per row that gets any. `history` is the
 * labelled rows grouped by description, type, category and company.
 */
export function planLabelCarry(
  candidates: ReadonlyArray<LabelCarryCandidate>,
  history: ReadonlyArray<ClassifiedHistoryRow>,
  catalog: LabelCarryCatalog
): LabelCarry[] {
  const categoryTypes = new Map(catalog.categories.map((category) => [category.id, category.type]));
  const rules = sortRules(catalog.merchantRules.filter((rule) => rule.enabled));

  const categoryTallies = new Map<string, Tally>();
  const companyTallies = new Map<string, Tally>();
  for (const row of history) {
    const merchantKey = normalizeDescription(row.description);
    if (!merchantKey) continue;
    const occurrences = Math.max(1, Number(row.occurrences) || 1);
    const categoryType = categoryTypeFor(row.type);
    // A category whose type no longer fits the row is not evidence.
    if (row.category_id != null && categoryTypes.get(row.category_id) === categoryType) {
      add(categoryTallies, `${categoryType}:${merchantKey}`, row.category_id, occurrences);
    }
    if (row.company_id != null && catalog.companyIds.has(row.company_id)) {
      add(companyTallies, merchantKey, row.company_id, occurrences);
    }
  }

  const plan: LabelCarry[] = [];
  for (const row of candidates) {
    if (row.type === 'transfer') continue;
    const merchantKey = normalizeDescription(row.description);
    if (!merchantKey) continue;
    const categoryType = categoryTypeFor(row.type);

    let categoryId: number | null = null;
    let categorySource: LabelCarryCategorySource | null = null;
    if (row.category_id == null) {
      const tally = categoryTallies.get(`${categoryType}:${merchantKey}`);
      const fromHistory = agreed(tally);
      if (fromHistory != null) {
        categoryId = fromHistory;
        categorySource = 'history';
      } else if (!tally) {
        // The rule's category is for a merchant the user has not filed yet;
        // labels of their own that disagree mean "it depends", not "use the rule".
        const ruleCategory = matchRule(merchantKey, rules)?.default_category_id ?? null;
        if (ruleCategory != null && categoryTypes.get(ruleCategory) === categoryType) {
          categoryId = ruleCategory;
          categorySource = 'merchantRule';
        }
      }
    }

    const companyId = row.company_id == null ? agreed(companyTallies.get(merchantKey)) : null;
    if (categoryId == null && companyId == null) continue;
    plan.push({ transactionId: row.id, categoryId, companyId, categorySource });
  }
  return plan;
}

export function summarizeLabelCarry(scanned: number, plan: ReadonlyArray<LabelCarry>): LabelCarrySummary {
  return {
    scanned,
    labelled: plan.length,
    categories: plan.filter((entry) => entry.categoryId != null).length,
    companies: plan.filter((entry) => entry.companyId != null).length,
  };
}
