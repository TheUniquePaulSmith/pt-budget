/**
 * Classification suggestions for the AI Automation tab (pure: no React, no
 * database). The suggest_transaction_classifications tool reads rows with
 * SQL and hands them here; the review panel groups the staged result.
 *
 * Matching order, strongest first, per missing field (a category or company
 * the row already has is never proposed again):
 *   1. history       the user's own classifications of the same merchant
 *   2. merchantRule  merchant_rules: merchant name → company, default category
 *   3. catalog       a category or company name found in the description
 * Rows nothing matched stay staged with no values: the model is asked to
 * propose for them (grouped by merchant), and the user can pick in the panel.
 */

import type { ClassificationSuggestionSource, TransactionClassificationSuggestion } from '@/types/ai';
import type { Category, Company, MerchantRule, TransactionType } from '@/types/database';
import { matchRule, normalizeDescription, sortRules } from './merchantMatchingService';

export interface ClassificationCandidateRow {
  id: number;
  date: string;
  amount: number;
  description: string;
  type: TransactionType;
  category_id: number | null;
  company_id: number | null;
  account_currency?: string;
}

/** Already-classified rows, one per distinct (description, type, category, company). */
export interface ClassifiedHistoryRow {
  description: string;
  type: TransactionType;
  category_id: number | null;
  company_id: number | null;
  occurrences: number;
}

export interface ClassificationCatalog {
  categories: Category[];
  companies: Company[];
  merchantRules?: MerchantRule[];
}

const SOURCE_CONFIDENCE: Record<ClassificationSuggestionSource, number> = {
  history: 0.9,
  merchantRule: 0.8,
  catalog: 0.6,
  model: 0.5,
};

const SOURCE_RANK: ClassificationSuggestionSource[] = ['history', 'merchantRule', 'catalog', 'model'];

/** A refund nets out of the spending it reverses, so only income uses income categories. */
export function categoryTypeFor(type: TransactionType | undefined): Category['type'] {
  return type === 'income' ? 'income' : 'expense';
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Longest catalog name that appears as a whole word in the description. */
export function findNameMatch<T extends { name: string }>(description: string, values: T[]): T | null {
  const haystack = description.toLowerCase();
  let best: T | null = null;
  for (const value of values) {
    const name = value.name.trim().toLowerCase();
    if (name.length < 3 || (best && best.name.length >= name.length)) continue;
    const pattern = new RegExp(`(^|[^a-z0-9])${escapeRegExp(name)}([^a-z0-9]|$)`);
    if (pattern.test(haystack)) best = value;
  }
  return best;
}

interface Tally {
  counts: Map<number, number>;
}

function addToTally(tallies: Map<string, Tally>, key: string, id: number | null, occurrences: number) {
  if (id === null || id === undefined) return;
  const tally = tallies.get(key) ?? { counts: new Map<number, number>() };
  tally.counts.set(id, (tally.counts.get(id) ?? 0) + occurrences);
  tallies.set(key, tally);
}

/** Most frequent id and its count; ties go to the lower id so results are stable. */
function topOf(tally: Tally | undefined): { id: number; count: number } | null {
  if (!tally) return null;
  let best: { id: number; count: number } | null = null;
  for (const [id, count] of tally.counts) {
    if (!best || count > best.count || (count === best.count && id < best.id)) best = { id, count };
  }
  return best;
}

interface FieldProposal {
  id?: number;
  name?: string;
  source: ClassificationSuggestionSource;
  evidenceCount?: number;
}

/**
 * Stages one suggestion per candidate row. Rows with a proposal carry a
 * `source`; rows without one have neither values nor `source`.
 */
export function buildClassificationSuggestions(
  rows: ClassificationCandidateRow[],
  history: ClassifiedHistoryRow[],
  catalog: ClassificationCatalog
): TransactionClassificationSuggestion[] {
  const categoriesById = new Map(catalog.categories.map((category) => [category.id, category]));
  const companiesById = new Map(catalog.companies.map((company) => [company.id, company]));
  const companiesByName = new Map(catalog.companies.map((company) => [company.name.trim().toLowerCase(), company]));
  const rules = sortRules(catalog.merchantRules ?? []);

  const categoryTallies = new Map<string, Tally>();
  const companyTallies = new Map<string, Tally>();
  for (const row of history) {
    const merchantKey = normalizeDescription(row.description);
    if (!merchantKey) continue;
    const occurrences = Math.max(1, Number(row.occurrences) || 1);
    const categoryType = categoryTypeFor(row.type);
    const category = row.category_id !== null ? categoriesById.get(row.category_id) : undefined;
    // A category whose type no longer fits the row is not evidence.
    if (category && category.type === categoryType) {
      addToTally(categoryTallies, `${categoryType}:${merchantKey}`, category.id, occurrences);
    }
    if (row.company_id !== null && companiesById.has(row.company_id)) {
      addToTally(companyTallies, merchantKey, row.company_id, occurrences);
    }
  }

  return rows.map((row) => {
    const merchantKey = normalizeDescription(row.description);
    const categoryType = categoryTypeFor(row.type);
    const typedCategories = catalog.categories.filter((candidate) => candidate.type === categoryType);
    const rule = merchantKey ? matchRule(merchantKey, rules) : null;

    let category: FieldProposal | null = null;
    if (row.category_id === null) {
      const fromHistory = topOf(categoryTallies.get(`${categoryType}:${merchantKey}`));
      const ruleCategory = rule?.default_category_id != null ? categoriesById.get(rule.default_category_id) : undefined;
      const fromCatalog = findNameMatch(row.description, typedCategories);
      if (fromHistory) {
        category = { id: fromHistory.id, source: 'history', evidenceCount: fromHistory.count };
      } else if (ruleCategory && ruleCategory.type === categoryType) {
        category = { id: ruleCategory.id, source: 'merchantRule' };
      } else if (fromCatalog) {
        category = { id: fromCatalog.id, source: 'catalog' };
      }
    }

    let company: FieldProposal | null = null;
    if (row.company_id === null) {
      const fromHistory = topOf(companyTallies.get(merchantKey));
      const fromCatalog = findNameMatch(row.description, catalog.companies);
      if (fromHistory) {
        company = { id: fromHistory.id, source: 'history', evidenceCount: fromHistory.count };
      } else if (rule) {
        const existing = companiesByName.get(rule.merchant_name.trim().toLowerCase());
        company = existing
          ? { id: existing.id, source: 'merchantRule' }
          : { name: rule.merchant_name.trim(), source: 'merchantRule' };
      } else if (fromCatalog) {
        company = { id: fromCatalog.id, source: 'catalog' };
      }
    }

    // The suggestion is only as strong as its weakest field: "same as N
    // earlier transactions" must not vouch for a category that was a name guess.
    const proposals = [category, company].filter(Boolean) as FieldProposal[];
    const source = [...SOURCE_RANK].reverse().find((candidate) => proposals.some((proposal) => proposal.source === candidate));
    const evidenceCount = source === 'history'
      ? Math.min(...proposals.map((proposal) => proposal.evidenceCount ?? 0))
      : 0;

    return {
      transactionId: row.id,
      categoryId: category?.id,
      categoryName: category?.id !== undefined ? categoriesById.get(category.id)?.name : undefined,
      categoryType,
      companyId: company?.id,
      companyName: company?.id !== undefined ? companiesById.get(company.id)?.name : company?.name,
      confidence: source ? SOURCE_CONFIDENCE[source] : undefined,
      source,
      evidenceCount: evidenceCount > 0 ? evidenceCount : undefined,
      merchantKey,
      transaction: {
        id: row.id,
        date: row.date,
        amount: row.amount,
        description: row.description,
        type: row.type,
        account_currency: row.account_currency,
      },
    };
  });
}

export function hasProposedValues(suggestion: TransactionClassificationSuggestion): boolean {
  return Boolean(
    suggestion.categoryId != null ||
    suggestion.categoryName ||
    suggestion.companyId != null ||
    suggestion.companyName ||
    suggestion.projectId != null ||
    suggestion.tripId != null
  );
}

/** One model proposal: a category and/or company for a group of transactions. */
export interface ModelClassificationProposal {
  transactionIds: number[];
  categoryName?: string | null;
  companyName?: string | null;
  reason?: string;
}

export function normalizeModelProposals(value: unknown): ModelClassificationProposal[] {
  if (!Array.isArray(value)) {
    throw new Error('proposals must be an array');
  }
  return value.map((item, index) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new Error(`Proposal ${index + 1} must be an object`);
    }
    const record = item as Record<string, unknown>;
    const ids = Array.isArray(record.transactionIds)
      ? record.transactionIds.filter((id): id is number => typeof id === 'number' && Number.isFinite(id))
      : [];
    if (ids.length === 0) {
      throw new Error(`Proposal ${index + 1} needs at least one transactionId`);
    }
    const categoryName = typeof record.categoryName === 'string' && record.categoryName.trim() ? record.categoryName.trim() : null;
    const companyName = typeof record.companyName === 'string' && record.companyName.trim() ? record.companyName.trim() : null;
    if (!categoryName && !companyName) {
      throw new Error(`Proposal ${index + 1} needs a categoryName or a companyName`);
    }
    return {
      transactionIds: ids,
      categoryName,
      companyName,
      reason: typeof record.reason === 'string' && record.reason.trim() ? record.reason.trim() : undefined,
    };
  });
}

/**
 * Turns the model's proposals into staged suggestions. Names are resolved to
 * catalog ids when they exist (case-insensitive, category of the row's type);
 * a name that does not exist stays a name and is created on apply.
 */
export function buildModelSuggestions(
  proposals: ModelClassificationProposal[],
  rows: ClassificationCandidateRow[],
  catalog: Pick<ClassificationCatalog, 'categories' | 'companies'>
): { suggestions: TransactionClassificationSuggestion[]; unknownTransactionIds: number[]; alreadyClassifiedIds: number[] } {
  const rowsById = new Map(rows.map((row) => [row.id, row]));
  const companiesByName = new Map(catalog.companies.map((company) => [company.name.trim().toLowerCase(), company]));
  const suggestions: TransactionClassificationSuggestion[] = [];
  const unknownTransactionIds: number[] = [];
  const alreadyClassifiedIds: number[] = [];
  const seen = new Set<number>();

  for (const proposal of proposals) {
    for (const transactionId of proposal.transactionIds) {
      const row = rowsById.get(transactionId);
      if (!row) {
        unknownTransactionIds.push(transactionId);
        continue;
      }
      if (seen.has(transactionId)) continue;
      seen.add(transactionId);

      const categoryType = categoryTypeFor(row.type);
      const category = proposal.categoryName && row.category_id === null
        ? catalog.categories.find(
          (candidate) => candidate.type === categoryType && candidate.name.trim().toLowerCase() === proposal.categoryName!.toLowerCase()
        )
        : undefined;
      const company = proposal.companyName && row.company_id === null
        ? companiesByName.get(proposal.companyName.toLowerCase())
        : undefined;
      const proposesCategory = Boolean(proposal.categoryName) && row.category_id === null;
      const proposesCompany = Boolean(proposal.companyName) && row.company_id === null;
      // A proposal only for fields the row already has would stage an empty
      // placeholder over whatever the app matched for it.
      if (!proposesCategory && !proposesCompany) {
        alreadyClassifiedIds.push(transactionId);
        continue;
      }

      suggestions.push({
        transactionId,
        categoryId: category?.id,
        categoryName: row.category_id === null ? category?.name ?? proposal.categoryName ?? undefined : undefined,
        categoryType,
        companyId: company?.id,
        companyName: row.company_id === null ? company?.name ?? proposal.companyName ?? undefined : undefined,
        confidence: SOURCE_CONFIDENCE.model,
        reason: proposal.reason,
        source: 'model',
        merchantKey: normalizeDescription(row.description),
        transaction: {
          id: row.id,
          date: row.date,
          amount: row.amount,
          description: row.description,
          type: row.type,
          account_currency: row.account_currency,
        },
      });
    }
  }

  return { suggestions, unknownTransactionIds, alreadyClassifiedIds };
}

/** Adds newly staged suggestions; a later suggestion for a transaction replaces the earlier one. */
export function mergeClassificationSuggestions(
  current: TransactionClassificationSuggestion[],
  incoming: TransactionClassificationSuggestion[]
): TransactionClassificationSuggestion[] {
  if (incoming.length === 0) return current;
  const incomingIds = new Set(incoming.map((suggestion) => suggestion.transactionId));
  const latest = new Map<number, TransactionClassificationSuggestion>();
  for (const suggestion of incoming) latest.set(suggestion.transactionId, suggestion);
  return [
    ...current.filter((suggestion) => !incomingIds.has(suggestion.transactionId)),
    ...latest.values(),
  ];
}

export interface ClassificationSuggestionGroup {
  key: string;
  /** Company name when one is proposed, else the merchant key. */
  label: string;
  merchantKey: string;
  matched: boolean;
  categoryType: Category['type'];
  categoryId?: number | null;
  categoryName?: string | null;
  companyId?: number | null;
  companyName?: string | null;
  source?: ClassificationSuggestionSource;
  evidenceCount?: number;
  reason?: string;
  suggestions: TransactionClassificationSuggestion[];
}

/** Index in SOURCE_RANK: higher = weaker; no source counts as weakest. */
function sourceStrength(source: ClassificationSuggestionSource | undefined): number {
  return source ? SOURCE_RANK.indexOf(source) : SOURCE_RANK.length;
}

function groupKeyOf(suggestion: TransactionClassificationSuggestion): string {
  const merchantKey = suggestion.merchantKey ?? normalizeDescription(suggestion.transaction?.description ?? '');
  const categoryType = suggestion.categoryType ?? categoryTypeFor(suggestion.transaction?.type);
  if (!hasProposedValues(suggestion)) {
    return `none|${categoryType}|${merchantKey}`;
  }
  const category = suggestion.categoryId ?? suggestion.categoryName?.toLowerCase() ?? '';
  const company = suggestion.companyId ?? suggestion.companyName?.toLowerCase() ?? '';
  // Without a company, the merchant keeps two different shops with one category apart.
  const merchant = company === '' ? merchantKey : '';
  // The group applies one set of values to every row, so a trip or project is part of it.
  const labels = `${suggestion.projectId ?? ''}|${suggestion.tripId ?? ''}`;
  return `match|${categoryType}|${category}|${company}|${merchant}|${labels}`;
}

/**
 * Groups staged suggestions for review: rows with the same proposal (or, when
 * nothing matched, the same merchant) form one group. Matched groups come
 * first, then larger groups, then by label.
 */
export function groupClassificationSuggestions(
  suggestions: TransactionClassificationSuggestion[]
): ClassificationSuggestionGroup[] {
  const groups = new Map<string, ClassificationSuggestionGroup>();
  for (const suggestion of suggestions) {
    const key = groupKeyOf(suggestion);
    const existing = groups.get(key);
    if (existing) {
      existing.suggestions.push(suggestion);
      // One group, one source line: the weakest source among its rows.
      if (sourceStrength(suggestion.source) > sourceStrength(existing.source)) {
        existing.source = suggestion.source;
        existing.evidenceCount = suggestion.evidenceCount;
      } else if (suggestion.source === existing.source && existing.source === 'history') {
        existing.evidenceCount = Math.min(existing.evidenceCount ?? 0, suggestion.evidenceCount ?? 0) || undefined;
      }
      existing.reason = existing.reason ?? suggestion.reason;
      continue;
    }
    const merchantKey = suggestion.merchantKey ?? normalizeDescription(suggestion.transaction?.description ?? '');
    const matched = hasProposedValues(suggestion);
    groups.set(key, {
      key,
      label: (matched && suggestion.companyName) || merchantKey || suggestion.transaction?.description || `#${suggestion.transactionId}`,
      merchantKey,
      matched,
      categoryType: suggestion.categoryType ?? categoryTypeFor(suggestion.transaction?.type),
      categoryId: suggestion.categoryId,
      categoryName: suggestion.categoryName,
      companyId: suggestion.companyId,
      companyName: suggestion.companyName,
      source: suggestion.source,
      evidenceCount: suggestion.evidenceCount,
      reason: suggestion.reason,
      suggestions: [suggestion],
    });
  }
  return [...groups.values()].sort(
    (left, right) =>
      Number(right.matched) - Number(left.matched) ||
      right.suggestions.length - left.suggestions.length ||
      left.label.localeCompare(right.label)
  );
}

/** Suggests a readable company name from a merchant key ("CAMPFIRE BREWING" → "Campfire Brewing"). */
export function suggestedCompanyName(merchantKey: string): string {
  return merchantKey
    .toLowerCase()
    .split(' ')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/** Compact view of the unmatched groups for the model, which proposes names for them. */
export function describeUnmatchedForModel(
  suggestions: TransactionClassificationSuggestion[],
  maxGroups = 25
) {
  return groupClassificationSuggestions(suggestions)
    .filter((group) => !group.matched)
    .slice(0, maxGroups)
    .map((group) => ({
      merchant: group.merchantKey,
      categoryType: group.categoryType,
      transactionIds: group.suggestions.map((suggestion) => suggestion.transactionId),
      exampleDescription: group.suggestions[0]?.transaction?.description ?? '',
      exampleAmount: group.suggestions[0]?.transaction?.amount,
    }));
}
