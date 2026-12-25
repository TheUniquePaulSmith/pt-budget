import type {
  ChatCompletionTool,
  ChatCompletionToolCall,
} from '@wllama/wllama/esm';

import type {
  AiToolCallRecord,
  AiWriteMode,
  ApplyTransactionClassificationInput,
  MerchantRuleSuggestion,
  TransactionClassificationSuggestion,
} from '@/types/ai';
import type {
  Account,
  AppNotificationInput,
  BudgetPeriod,
  BudgetStatus,
  Category,
  Company,
  MerchantRule,
  MerchantRuleKind,
  MerchantRuleMatchType,
  Project,
  Transaction,
  TransactionType,
  TransactionUpdateInput,
  Trip,
  UnmatchedCluster,
} from '@/types/database';
import type { AiChangeSetMeta, AiChangeSetRun } from '@/types/aiChangeLog';
import type { AiConsentPreview, AiToolPackResultMode } from '@/types/aiTools';
import type { TransactionDetail, TransactionDetailPreview, TransactionDetailSaveResult } from '@/types/transactionDetails';
import type {
  TripAllocationInput,
  TripCandidateTransaction,
  TripExpenseSummary,
  TripInsightRow,
  TripReimbursementStatus,
} from '@/types/tripExpenses';
import { logger } from '@/lib/logging';
import {
  buildClassificationSuggestions,
  buildModelSuggestions,
  categoryTypeFor,
  describeUnmatchedForModel,
  hasProposedValues,
  normalizeModelProposals,
  type ClassificationCandidateRow,
} from '@/lib/aiClassificationSuggestions';
import { normalizeDescription } from '@/lib/merchantMatchingService';
import { maskSqlLiterals, trimSqlStatement } from '@/lib/sqlText';

const log = logger.child({ component: 'AiDatabaseTools' });

const DEFAULT_QUERY_LIMIT = 100;
const MAX_QUERY_LIMIT = 500;

export interface AiDatabaseToolContext {
  executeCustomQuery: (sql: string, timeoutMs?: number) => Promise<any[]>;
  applyTransactionClassifications: (
    classifications: ApplyTransactionClassificationInput[]
  ) => Promise<{ appliedCount: number; transactionIds: number[] }>;
  getUnmatchedRecurringClusters?: (minOccurrences?: number) => Promise<UnmatchedCluster[]>;
  categories: Category[];
  companies: Company[];
  projects: Project[];
  trips: Trip[];
  writeMode: AiWriteMode;
  // Optional capabilities used by the extended built-in tools (src/lib/aiTools/builtinTools.ts)
  // and by JSON tool packs. A tool whose capability is missing reports an error to the model.
  accounts?: Account[];
  getBudgetStatus?: (period: BudgetPeriod) => Promise<BudgetStatus>;
  addTransaction?: (
    transaction: Omit<Transaction, 'id' | 'created_at' | 'updated_at' | 'card_id'> & { card_id?: number | null }
  ) => Promise<number>;
  updateTransaction?: (id: number, patch: TransactionUpdateInput) => Promise<void>;
  deleteTransaction?: (id: number) => Promise<void>;
  addCategory?: (category: Omit<Category, 'id' | 'created_at' | 'updated_at'>) => Promise<number>;
  setTransactionCategory?: (txId: number, categoryId: number | null) => Promise<void>;
  createNotification?: (input: AppNotificationInput) => Promise<number>;
  executeToolPackSql?: (
    sql: string,
    params: Array<string | number | boolean | null>,
    resultMode: AiToolPackResultMode
  ) => Promise<unknown>;
  /**
   * Runs a write tool with everything it writes recorded as one change set of
   * the AI change log, so the user can undo it. Without it writes still
   * happen, they just cannot be undone from the Changes tab.
   */
  runInChangeSet?: <T>(meta: AiChangeSetMeta, action: () => Promise<T>) => Promise<AiChangeSetRun<T>>;
  /** Document details (src/lib/aiTools/detailTools.ts): what was saved from receipts and reports for these transactions. */
  getTransactionDetails?: (transactionIds: number[]) => Promise<TransactionDetail[]>;
  /** What a save would do, worked out without writing; throws what the save would throw. */
  previewDocumentDetails?: (records: unknown) => Promise<TransactionDetailPreview[]>;
  saveDocumentDetails?: (records: unknown) => Promise<TransactionDetailSaveResult[]>;
  // Trips (src/lib/aiTools/tripTools.ts): a trip's transactions with their
  // business / personal split, charges near a trip that are on no trip yet,
  // and the two writes (link, split).
  getTripExpenseDetail?: (tripId: number) => Promise<{ rows: TripInsightRow[]; summary: TripExpenseSummary }>;
  getTripExpenseSummaries?: () => Promise<Record<number, TripExpenseSummary>>;
  /** Expenses and refunds between two dates (inclusive) that are on no trip. */
  findTripCandidates?: (startDate: string, endDate: string) => Promise<TripCandidateTransaction[]>;
  /** Puts rows on a trip; `null` takes them off theirs. */
  assignTransactionsToTrip?: (transactionIds: number[], tripId: number | null) => Promise<void>;
  /** Sets the business part of trip expenses (0 = all personal). */
  setTripAllocations?: (items: TripAllocationInput[]) => Promise<void>;
}

/** Output of one tool executor before it is wrapped into a tool-call record. */
export interface AiToolExecutionOutcome {
  result: unknown;
  classificationSuggestions?: TransactionClassificationSuggestion[];
  merchantRuleSuggestions?: MerchantRuleSuggestion[];
}

export type AiToolExecutor = (
  args: Record<string, unknown>,
  context: AiDatabaseToolContext
) => Promise<AiToolExecutionOutcome>;

/**
 * Works out what a call would do before the user is asked, for the consent
 * card. It must not write. Throwing means the call cannot succeed as given:
 * the model gets the message and the user is not asked at all.
 */
export type AiToolPreviewer = (
  args: Record<string, unknown>,
  context: AiDatabaseToolContext
) => Promise<AiConsentPreview | null>;

export interface AiDatabaseToolResult {
  content: string;
  toolCall: AiToolCallRecord;
  classificationSuggestions: TransactionClassificationSuggestion[];
  merchantRuleSuggestions: MerchantRuleSuggestion[];
}

export const AI_DATABASE_TOOLS: ChatCompletionTool[] = [
  {
    type: 'function',
    function: {
      name: 'query_transactions',
      description: 'Run a bounded read-only SELECT query against the local budget database. This is the catch-all for a question no other tool answers. When a tool exists for the question, use that tool instead: it applies the app\'s rules, which a query of the raw tables does not. For a trip that is list_trips (trips and their totals), get_trip_transactions (what is on a trip and how each expense is split between business and personal) and get_unmatched_trip_transactions (charges around a trip that are on no trip yet). When you total money yourself, count it as the app does: spending is SUM(-amount) over type IN (\'expense\', \'refund\') (a refund is positive and lowers it), income is SUM(amount) over type = \'income\', both only where is_excluded = 0, and transfers count as neither. Let SQL do the totals with SUM and GROUP BY instead of listing rows.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          sql: {
            type: 'string',
            description: 'A single SELECT or WITH query. Mutation statements are not allowed.',
          },
          maxRows: {
            type: 'number',
            description: 'Maximum rows to return, capped by the application.',
          },
        },
        required: ['sql'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'find_recurring_subscriptions',
      description: 'Find repeated expense descriptions that may be recurring subscriptions.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          minOccurrences: {
            type: 'number',
            description: 'Minimum number of matching transactions required.',
          },
          maxRows: {
            type: 'number',
            description: 'Maximum recurring groups to return.',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'suggest_transaction_classifications',
      description:
        'Stage category and company suggestions for recent uncategorized transactions in the Automation tab; never writes to the database. ' +
        'Call it without proposals first: the app matches what it can (the user\'s earlier classifications of the same merchant, merchant rules, catalog names) and returns needsCategory groups it could not match plus the available categories. ' +
        'Then call it again with proposals for those groups: an existing category name of the right categoryType and a clean company name. Leave out a group you are not reasonably sure about; the user picks for it.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          limit: {
            type: 'number',
            description: 'Maximum uncategorized transactions to inspect (first call only).',
          },
          proposals: {
            type: 'array',
            description: 'Your choices for needsCategory groups. Omit on the first call.',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                transactionIds: {
                  type: 'array',
                  items: { type: 'number' },
                  description: 'Every transactionId of the group.',
                },
                categoryName: {
                  type: ['string', 'null'] as unknown as string,
                  description: 'An existing category name from availableCategories for the group\'s categoryType.',
                },
                companyName: {
                  type: ['string', 'null'] as unknown as string,
                  description: 'Clean merchant or employer name, e.g. "Campfire Brewing" for "TST* CAMPFIRE BREWING".',
                },
                reason: { type: 'string', description: 'A few words on why.' },
              },
              required: ['transactionIds'],
            },
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_unmatched_merchant_clusters',
      description:
        'List repeated expense descriptions that match no merchant rule yet. Use before propose_merchant_rules to see which charges need a merchant name.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          minOccurrences: {
            type: 'number',
            description: 'Minimum number of matching transactions required (default 3).',
          },
          maxRows: {
            type: 'number',
            description: 'Maximum clusters to return.',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'propose_merchant_rules',
      description:
        'Stage merchant-rule suggestions (pattern -> merchant/service/kind) for user review. Rules are never created automatically; the user approves them in the review panel.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          rules: {
            type: 'array',
            description: 'Merchant rules to stage for the user to review.',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                pattern: {
                  type: 'string',
                  description: 'Normalized description pattern, e.g. "HIGH BANK DISTILL".',
                },
                match_type: { type: 'string', enum: ['exact', 'prefix', 'contains'] },
                merchant_name: {
                  type: 'string',
                  description: 'Clean merchant/brand name, e.g. "High Bank Distillery".',
                },
                service_name: {
                  type: ['string', 'null'] as unknown as string,
                  description: 'Specific product/service under the merchant, if any.',
                },
                default_kind: {
                  type: 'string',
                  enum: ['subscription', 'bill', 'purchase', 'unknown'],
                },
                confidence: { type: 'number' },
                reason: { type: 'string' },
              },
              required: ['pattern', 'match_type', 'merchant_name', 'default_kind'],
            },
          },
        },
        required: ['rules'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'apply_transaction_classifications',
      description: 'Apply or stage transaction category/company/project/trip classifications. Review mode stages suggestions for the user. When the user only wants transactions put on a trip or taken off one, call assign_transactions_to_trip instead: it shows the user the transactions and writes once they allow it, without the review step.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          classifications: {
            type: 'array',
            description: 'Classification changes to apply or stage for review.',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                transactionId: { type: 'number' },
                categoryId: { type: ['number', 'null'] as unknown as string },
                categoryName: { type: ['string', 'null'] as unknown as string },
                categoryType: { type: 'string', enum: ['income', 'expense'] },
                companyId: { type: ['number', 'null'] as unknown as string },
                companyName: { type: ['string', 'null'] as unknown as string },
                projectId: { type: ['number', 'null'] as unknown as string },
                tripId: { type: ['number', 'null'] as unknown as string },
                confidence: { type: 'number' },
                reason: { type: 'string' },
              },
              required: ['transactionId'],
            },
          },
        },
        required: ['classifications'],
      },
    },
  },
];

export function parseToolArguments(toolCall: ChatCompletionToolCall): Record<string, unknown> {
  if (!toolCall.function.arguments.trim()) {
    return {};
  }

  const parsed = JSON.parse(toolCall.function.arguments) as unknown;
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Tool arguments must be a JSON object');
  }

  return parsed as Record<string, unknown>;
}

export function boundedLimit(value: unknown, fallback = DEFAULT_QUERY_LIMIT): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }

  return Math.max(1, Math.min(Math.trunc(value), MAX_QUERY_LIMIT));
}

export function buildBoundedSelect(sql: string, maxRows: number): string {
  const trimmed = trimSqlStatement(sql);
  // Judged without its strings and comments: a ';' in a description is no second statement.
  const normalized = maskSqlLiterals(trimmed).trim().toLowerCase();

  if (!normalized.startsWith('select') && !normalized.startsWith('with')) {
    throw new Error('AI database tools only allow SELECT queries');
  }

  if (normalized.includes(';')) {
    throw new Error('AI database tools only allow one SQL statement at a time');
  }

  return `SELECT * FROM (${trimmed}) LIMIT ${maxRows}`;
}

/** Tells the model that a result may be cut off, so it never totals part of the rows as if they were all. */
export function rowLimitNote(returnedRows: number, maxRows: number): { note?: string } {
  return returnedRows >= maxRows
    ? { note: `The limit of ${maxRows} rows was reached; there may be more rows. Aggregate in SQL or narrow the question before drawing a total from them.` }
    : {};
}

const TRANSACTION_TYPES: readonly TransactionType[] = ['income', 'expense', 'refund', 'transfer'];

function normalizeClassifications(value: unknown): TransactionClassificationSuggestion[] {
  if (!Array.isArray(value)) {
    throw new Error('classifications must be an array');
  }

  return value.map((item, index) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new Error(`Classification ${index + 1} must be an object`);
    }

    const record = item as Record<string, unknown>;
    if (typeof record.transactionId !== 'number') {
      throw new Error(`Classification ${index + 1} is missing transactionId`);
    }

    return {
      transactionId: record.transactionId,
      categoryId: typeof record.categoryId === 'number' || record.categoryId === null ? record.categoryId : undefined,
      categoryName: typeof record.categoryName === 'string' || record.categoryName === null ? record.categoryName : undefined,
      categoryType: record.categoryType === 'income' || record.categoryType === 'expense' ? record.categoryType : undefined,
      companyId: typeof record.companyId === 'number' || record.companyId === null ? record.companyId : undefined,
      companyName: typeof record.companyName === 'string' || record.companyName === null ? record.companyName : undefined,
      projectId: typeof record.projectId === 'number' || record.projectId === null ? record.projectId : undefined,
      tripId: typeof record.tripId === 'number' || record.tripId === null ? record.tripId : undefined,
      confidence: typeof record.confidence === 'number' ? record.confidence : undefined,
      reason: typeof record.reason === 'string' ? record.reason : undefined,
    };
  });
}

const VALID_RULE_MATCH_TYPES: MerchantRuleMatchType[] = ['exact', 'prefix', 'contains'];
const VALID_RULE_KINDS: MerchantRuleKind[] = ['subscription', 'bill', 'purchase', 'unknown'];

function normalizeMerchantRuleSuggestions(value: unknown): MerchantRuleSuggestion[] {
  if (!Array.isArray(value)) {
    throw new Error('rules must be an array');
  }

  return value.map((item, index) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      throw new Error(`Rule ${index + 1} must be an object`);
    }

    const record = item as Record<string, unknown>;
    if (typeof record.pattern !== 'string' || !record.pattern.trim()) {
      throw new Error(`Rule ${index + 1} is missing a pattern`);
    }
    if (!VALID_RULE_MATCH_TYPES.includes(record.match_type as MerchantRuleMatchType)) {
      throw new Error(`Rule ${index + 1} has an invalid match_type`);
    }
    if (typeof record.merchant_name !== 'string' || !record.merchant_name.trim()) {
      throw new Error(`Rule ${index + 1} is missing a merchant_name`);
    }
    if (!VALID_RULE_KINDS.includes(record.default_kind as MerchantRuleKind)) {
      throw new Error(`Rule ${index + 1} has an invalid default_kind`);
    }

    return {
      pattern: record.pattern.trim(),
      match_type: record.match_type as MerchantRuleMatchType,
      merchant_name: record.merchant_name.trim(),
      service_name: typeof record.service_name === 'string' ? record.service_name.trim() : null,
      default_kind: record.default_kind as MerchantRuleKind,
      confidence: typeof record.confidence === 'number' ? record.confidence : undefined,
      reason: typeof record.reason === 'string' ? record.reason : undefined,
    };
  });
}

async function queryTransactions(
  args: Record<string, unknown>,
  context: AiDatabaseToolContext
) {
  if (typeof args.sql !== 'string') {
    throw new Error('query_transactions requires a SQL string');
  }

  const maxRows = boundedLimit(args.maxRows);
  const rows = await context.executeCustomQuery(buildBoundedSelect(args.sql, maxRows), 10000);

  return {
    rows,
    returnedRows: rows.length,
    maxRows,
    ...rowLimitNote(rows.length, maxRows),
  };
}

async function findRecurringSubscriptions(
  args: Record<string, unknown>,
  context: AiDatabaseToolContext
) {
  const minOccurrences = boundedLimit(args.minOccurrences, 2);
  const maxRows = boundedLimit(args.maxRows, 50);
  const sql = `
    SELECT
      LOWER(TRIM(COALESCE(comp.name, t.description))) AS merchant_or_description,
      COUNT(*) AS occurrences,
      ROUND(AVG(ABS(t.amount)), 2) AS average_amount,
      ROUND(MIN(ABS(t.amount)), 2) AS min_amount,
      ROUND(MAX(ABS(t.amount)), 2) AS max_amount,
      MIN(t.date) AS first_seen,
      MAX(t.date) AS last_seen,
      GROUP_CONCAT(t.id) AS transaction_ids
    FROM transactions t
    LEFT JOIN companies comp ON t.company_id = comp.id
    WHERE t.type = 'expense'
    GROUP BY merchant_or_description
    HAVING COUNT(*) >= ${minOccurrences}
    ORDER BY occurrences DESC, average_amount DESC
  `;

  const rows = await context.executeCustomQuery(buildBoundedSelect(sql, maxRows), 10000);

  return {
    recurringCandidates: rows,
    returnedRows: rows.length,
    minOccurrences,
    maxRows,
  };
}

const CLASSIFICATION_CANDIDATE_COLUMNS = `
  t.id, t.date, t.amount, t.description, t.type, t.category_id, t.company_id,
  a.currency AS account_currency
`;

// Distinct classified descriptions are the evidence for "same merchant as before".
const CLASSIFIED_HISTORY_SQL = `
  SELECT description, type, category_id, company_id, COUNT(*) AS occurrences
  FROM transactions
  WHERE (category_id IS NOT NULL OR company_id IS NOT NULL)
    AND type IN ('income', 'expense', 'refund')
  GROUP BY description, type, category_id, company_id
  ORDER BY MAX(date) DESC
`;
const MAX_HISTORY_ROWS = 5000;

const MERCHANT_RULES_SQL = `
  SELECT id, rule_key, source, pattern, match_type, priority, merchant_name, service_name,
         default_kind, enabled, user_modified, default_category_id, created_at, updated_at
  FROM merchant_rules
  WHERE enabled = 1
`;

function asCandidateRow(row: any): ClassificationCandidateRow {
  return {
    id: Number(row.id),
    date: String(row.date),
    amount: Number(row.amount),
    description: String(row.description ?? ''),
    type: TRANSACTION_TYPES.includes(row.type) ? (row.type as TransactionType) : 'expense',
    category_id: row.category_id === null || row.category_id === undefined ? null : Number(row.category_id),
    company_id: row.company_id === null || row.company_id === undefined ? null : Number(row.company_id),
    account_currency: typeof row.account_currency === 'string' ? row.account_currency : undefined,
  };
}

async function loadMerchantRules(context: AiDatabaseToolContext): Promise<MerchantRule[]> {
  try {
    return (await context.executeCustomQuery(MERCHANT_RULES_SQL, 10000)) as MerchantRule[];
  } catch (error) {
    // A failed read only loses this one signal; say so in the Developer Console.
    log.warn('Could not read merchant rules for classification suggestions', { operation: 'loadMerchantRules', error });
    return [];
  }
}

function availableCategoriesForModel(categories: Category[]) {
  const names = (type: Category['type']) =>
    categories.filter((category) => category.type === type).map((category) => category.name);
  return { expense: names('expense'), income: names('income') };
}

async function suggestTransactionClassifications(
  args: Record<string, unknown>,
  context: AiDatabaseToolContext
): Promise<AiToolExecutionOutcome> {
  if (args.proposals !== undefined) {
    return stageModelProposals(args.proposals, context);
  }

  const limit = boundedLimit(args.limit, 50);
  const [candidateRows, historyRows, merchantRules] = await Promise.all([
    context.executeCustomQuery(
      buildBoundedSelect(
        `
          SELECT ${CLASSIFICATION_CANDIDATE_COLUMNS}
          FROM transactions t
          LEFT JOIN accounts a ON a.id = t.account_id
          WHERE (t.category_id IS NULL OR t.company_id IS NULL)
            AND t.type IN ('income', 'expense', 'refund')
          ORDER BY t.date DESC, t.id DESC
        `,
        limit
      ),
      10000
    ),
    context.executeCustomQuery(buildBoundedSelect(CLASSIFIED_HISTORY_SQL, MAX_HISTORY_ROWS), 10000),
    loadMerchantRules(context),
  ]);

  const suggestions = buildClassificationSuggestions(
    candidateRows.map(asCandidateRow),
    historyRows.map((row: any) => ({
      description: String(row.description ?? ''),
      type: TRANSACTION_TYPES.includes(row.type) ? (row.type as TransactionType) : 'expense',
      category_id: row.category_id === null || row.category_id === undefined ? null : Number(row.category_id),
      company_id: row.company_id === null || row.company_id === undefined ? null : Number(row.company_id),
      occurrences: Number(row.occurrences) || 1,
    })),
    { categories: context.categories, companies: context.companies, merchantRules }
  );

  const matchedCount = suggestions.filter(hasProposedValues).length;
  const needsCategory = describeUnmatchedForModel(suggestions);

  return {
    classificationSuggestions: suggestions,
    result: {
      stagedForReview: suggestions.length,
      matchedByTheApp: matchedCount,
      needsCategory,
      availableCategories: needsCategory.length > 0 ? availableCategoriesForModel(context.categories) : undefined,
      nextStep: needsCategory.length > 0
        ? 'For each needsCategory group you can identify, call suggest_transaction_classifications again with proposals: all of the group\'s transactionIds, an existing category name for its categoryType, and a clean company name. Skip groups you are unsure about; the user picks for them in the Automation tab.'
        : 'Everything was matched. Tell the user to review the Automation tab.',
    },
  };
}

async function stageModelProposals(
  value: unknown,
  context: AiDatabaseToolContext
): Promise<AiToolExecutionOutcome> {
  const proposals = normalizeModelProposals(value);
  const ids = [...new Set(proposals.flatMap((proposal) => proposal.transactionIds))]
    .map((id) => Math.trunc(id))
    .slice(0, MAX_QUERY_LIMIT);
  const rows = await context.executeCustomQuery(
    buildBoundedSelect(
      `
        SELECT ${CLASSIFICATION_CANDIDATE_COLUMNS}
        FROM transactions t
        LEFT JOIN accounts a ON a.id = t.account_id
        WHERE t.id IN (${ids.join(', ')})
      `,
      MAX_QUERY_LIMIT
    ),
    10000
  );
  const { suggestions, unknownTransactionIds, alreadyClassifiedIds } = buildModelSuggestions(
    proposals,
    rows.map(asCandidateRow),
    { categories: context.categories, companies: context.companies }
  );
  const newCategoryNames = [...new Set(
    suggestions
      .filter((suggestion) => suggestion.categoryName && suggestion.categoryId === undefined)
      .map((suggestion) => suggestion.categoryName as string)
  )];

  return {
    classificationSuggestions: suggestions,
    result: {
      stagedForReview: suggestions.length,
      unknownTransactionIds: unknownTransactionIds.length > 0 ? unknownTransactionIds : undefined,
      alreadyClassifiedIds: alreadyClassifiedIds.length > 0 ? alreadyClassifiedIds : undefined,
      newCategoryNames: newCategoryNames.length > 0 ? newCategoryNames : undefined,
      nextStep: 'Briefly tell the user how many groups you named and that they review and apply them in the Automation tab.',
    },
  };
}

async function getUnmatchedMerchantClusters(
  args: Record<string, unknown>,
  context: AiDatabaseToolContext
) {
  if (!context.getUnmatchedRecurringClusters) {
    throw new Error('Unmatched merchant clusters are not available in this context');
  }

  const minOccurrences = boundedLimit(args.minOccurrences, 3);
  const maxRows = boundedLimit(args.maxRows, 25);
  const clusters = await context.getUnmatchedRecurringClusters(minOccurrences);
  const limited = clusters.slice(0, maxRows).map((cluster) => ({
    normalized_description: cluster.normalized_description,
    occurrences: cluster.occurrences,
    average_amount: Math.round(cluster.average_amount * 100) / 100,
    first_seen: cluster.first_seen,
    last_seen: cluster.last_seen,
  }));

  return {
    clusters: limited,
    returnedRows: limited.length,
    minOccurrences,
  };
}

function proposeMerchantRules(args: Record<string, unknown>) {
  const suggestions = normalizeMerchantRuleSuggestions(args.rules);

  return {
    requiresReview: true as const,
    rules: suggestions,
    message:
      'Merchant rules are staged for user review and were not created. The user can approve them in the review panel.',
  };
}

const TRANSACTION_ROWS_TIMEOUT_MS = 10000;
/** Ids looked up by one statement. */
const TRANSACTION_ROWS_CHUNK = 400;

/** Every id put into the text is a positive integer. */
function transactionRowsQuery(transactionIds: number[]): string {
  return `
    SELECT t.id, t.date, t.amount, t.description, t.type, t.trip_id,
           a.currency AS account_currency, c.name AS category_name, comp.name AS company_name,
           p.name AS project_name, tr.name AS trip_name, tea.business_amount AS business_amount,
           tea.status AS allocation_status
    FROM transactions t
    LEFT JOIN accounts a ON a.id = t.account_id
    LEFT JOIN categories c ON c.id = t.category_id
    LEFT JOIN companies comp ON comp.id = t.company_id
    LEFT JOIN projects p ON p.id = t.project_id
    LEFT JOIN trips tr ON tr.id = t.trip_id
    LEFT JOIN trip_expense_allocations tea ON tea.transaction_id = t.id
    WHERE t.id IN (${transactionIds.join(', ')})
  `;
}

const nameOrUndefined = (value: unknown) => (typeof value === 'string' && value ? value : undefined);
const TRIP_REIMBURSEMENT_STATUS_VALUES: readonly unknown[] = ['pending', 'submitted', 'reimbursed', 'denied'] satisfies TripReimbursementStatus[];

/** A transaction as a tool shows it to the user before a write (consent previews, the review list). */
export interface AiTransactionRow {
  id: number;
  date: string;
  /** Signed, in the account's currency: negative is money out. */
  amount: number;
  description: string;
  type: TransactionType | undefined;
  accountCurrency?: string;
  categoryName?: string;
  companyName?: string;
  projectName?: string;
  /** The trip the row is on now. */
  tripId: number | null;
  tripName?: string;
  /** Its business part on that trip, in the account's currency; null when none is set. */
  businessAmount: number | null;
  /** The reimbursement status of that business part; null when none is set. A denied part counts as personal. */
  allocationStatus: TripReimbursementStatus | null;
}

/**
 * Reads transactions by id for a tool: what a consent preview or a staged
 * suggestion shows. Ids that are not positive integers are ignored, and an id
 * that matches no row is simply absent from the result.
 */
export async function loadTransactionRows(
  transactionIds: readonly number[],
  context: Pick<AiDatabaseToolContext, 'executeCustomQuery'>
): Promise<Map<number, AiTransactionRow>> {
  const ids = [...new Set(transactionIds)].filter((id) => Number.isInteger(id) && id > 0);
  const found = new Map<number, AiTransactionRow>();
  for (let offset = 0; offset < ids.length; offset += TRANSACTION_ROWS_CHUNK) {
    const rows = await context.executeCustomQuery(
      transactionRowsQuery(ids.slice(offset, offset + TRANSACTION_ROWS_CHUNK)),
      TRANSACTION_ROWS_TIMEOUT_MS
    );
    for (const row of rows) {
      const id = Number(row.id);
      found.set(id, {
        id,
        date: String(row.date ?? ''),
        amount: Number(row.amount ?? 0),
        description: String(row.description ?? ''),
        type: TRANSACTION_TYPES.includes(row.type) ? (row.type as TransactionType) : undefined,
        accountCurrency: nameOrUndefined(row.account_currency),
        categoryName: nameOrUndefined(row.category_name),
        companyName: nameOrUndefined(row.company_name),
        projectName: nameOrUndefined(row.project_name),
        tripId: row.trip_id === null || row.trip_id === undefined ? null : Number(row.trip_id),
        tripName: nameOrUndefined(row.trip_name),
        businessAmount: row.business_amount === null || row.business_amount === undefined ? null : Number(row.business_amount),
        allocationStatus: TRIP_REIMBURSEMENT_STATUS_VALUES.includes(row.allocation_status) ? row.allocation_status : null,
      });
    }
  }
  return found;
}

/**
 * What the review list shows for classifications the model sent by id alone:
 * each one with the transaction it is about (date, description, amount), so
 * the user sees what they approve. Ids that match no transaction are left out
 * and reported. When the rows cannot be read the classifications are staged
 * as they came.
 */
async function describeStagedClassifications(
  suggestions: TransactionClassificationSuggestion[],
  context: AiDatabaseToolContext
): Promise<{ staged: TransactionClassificationSuggestion[]; unknownTransactionIds: number[] }> {
  let rowsById: Map<number, AiTransactionRow>;
  try {
    rowsById = await loadTransactionRows(suggestions.map((suggestion) => suggestion.transactionId), context);
  } catch (error) {
    log.warn('Could not read the transactions of staged classifications', { operation: 'describeStagedClassifications', error });
    return { staged: suggestions, unknownTransactionIds: [] };
  }

  const staged: TransactionClassificationSuggestion[] = [];
  const unknownTransactionIds: number[] = [];
  for (const suggestion of suggestions) {
    const row = rowsById.get(suggestion.transactionId);
    if (!row) {
      unknownTransactionIds.push(suggestion.transactionId);
      continue;
    }
    staged.push({
      ...suggestion,
      categoryType: suggestion.categoryType ?? categoryTypeFor(row.type),
      source: suggestion.source ?? 'model',
      merchantKey: suggestion.merchantKey ?? normalizeDescription(row.description),
      transaction: {
        id: row.id,
        date: row.date,
        amount: row.amount,
        description: row.description,
        type: row.type,
        account_currency: row.accountCurrency,
        category_name: row.categoryName,
        company_name: row.companyName,
        project_name: row.projectName,
        trip_name: row.tripName,
      },
    });
  }
  return { staged, unknownTransactionIds };
}

async function applyTransactionClassifications(
  args: Record<string, unknown>,
  context: AiDatabaseToolContext
) {
  const suggestions = normalizeClassifications(args.classifications);

  if (context.writeMode === 'review') {
    const { staged, unknownTransactionIds } = await describeStagedClassifications(suggestions, context);
    if (staged.length === 0 && unknownTransactionIds.length > 0) {
      throw new Error(
        `No transaction with id ${unknownTransactionIds.join(', ')}. Use transaction ids that query_transactions returned.`
      );
    }
    const unknown = new Set(unknownTransactionIds);
    return {
      result: {
        requiresReview: true as const,
        classifications: suggestions.filter((suggestion) => !unknown.has(suggestion.transactionId)),
        ...(unknownTransactionIds.length > 0 ? { unknownTransactionIds } : {}),
        message: unknownTransactionIds.length > 0
          ? 'Classifications are staged for user review and were not written to the database. The transaction ids in unknownTransactionIds do not exist and were left out.'
          : 'Classifications are staged for user review and were not written to the database.',
      },
      staged,
    };
  }

  const result = await context.applyTransactionClassifications(suggestions);

  return {
    result: {
      requiresReview: false as const,
      ...result,
    },
    staged: [] as TransactionClassificationSuggestion[],
  };
}

/** Executors for the six original tools, keyed by tool name. */
export const AI_DATABASE_TOOL_EXECUTORS: Record<string, AiToolExecutor> = {
  query_transactions: async (args, context) => ({ result: await queryTransactions(args, context) }),
  find_recurring_subscriptions: async (args, context) => ({ result: await findRecurringSubscriptions(args, context) }),
  suggest_transaction_classifications: suggestTransactionClassifications,
  get_unmatched_merchant_clusters: async (args, context) => ({ result: await getUnmatchedMerchantClusters(args, context) }),
  propose_merchant_rules: async (args) => {
    const proposeResult = proposeMerchantRules(args);
    return { result: proposeResult, merchantRuleSuggestions: proposeResult.rules };
  },
  apply_transaction_classifications: async (args, context) => {
    const { result, staged } = await applyTransactionClassifications(args, context);
    // The model gets the plain classifications back; the review list gets them with their rows.
    return { result, classificationSuggestions: staged };
  },
};

/**
 * Runs one tool call and wraps the outcome into the record the chat shows.
 * `executor` defaults to the six original tools; the registry passes the
 * executor for built-in extensions and JSON packs.
 */
export async function executeAiDatabaseToolCall(
  toolCall: ChatCompletionToolCall,
  context: AiDatabaseToolContext,
  executor?: AiToolExecutor
): Promise<AiDatabaseToolResult> {
  const record: AiToolCallRecord = {
    id: toolCall.id,
    name: toolCall.function.name,
    argumentsJson: toolCall.function.arguments,
    status: 'running',
  };

  try {
    const args = parseToolArguments(toolCall);
    const resolvedExecutor = executor ?? AI_DATABASE_TOOL_EXECUTORS[toolCall.function.name];
    if (!resolvedExecutor) {
      throw new Error(`Unknown AI tool: ${toolCall.function.name}`);
    }

    const outcome = await resolvedExecutor(args, context);

    record.status = 'completed';
    record.result = outcome.result;

    return {
      content: JSON.stringify(outcome.result),
      toolCall: record,
      classificationSuggestions: outcome.classificationSuggestions ?? [],
      merchantRuleSuggestions: outcome.merchantRuleSuggestions ?? [],
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'AI tool call failed';
    record.status = 'failed';
    record.error = message;

    return {
      content: JSON.stringify({ error: message }),
      toolCall: record,
      classificationSuggestions: [],
      merchantRuleSuggestions: [],
    };
  }
}

/**
 * Runs a tool's previewer for the consent card. A call the previewer refuses
 * comes back as `failure`: the failed tool result to hand to the model.
 */
export async function previewAiToolCall(
  toolCall: ChatCompletionToolCall,
  context: AiDatabaseToolContext,
  previewer: AiToolPreviewer
): Promise<{ preview: AiConsentPreview | null; failure?: undefined } | { preview?: undefined; failure: AiDatabaseToolResult }> {
  try {
    return { preview: await previewer(parseToolArguments(toolCall), context) };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'AI tool call failed';
    return {
      failure: {
        content: JSON.stringify({ error: message }),
        toolCall: {
          id: toolCall.id,
          name: toolCall.function.name,
          argumentsJson: toolCall.function.arguments,
          status: 'failed',
          error: message,
        },
        classificationSuggestions: [],
        merchantRuleSuggestions: [],
      },
    };
  }
}

/** Result handed back to the model when the user (or policy) refuses a call. */
export function createDeniedToolResult(toolCall: ChatCompletionToolCall, reason: string): AiDatabaseToolResult {
  const message = `Tool call denied: ${reason}`;
  return {
    content: JSON.stringify({ error: message, denied: true }),
    toolCall: {
      id: toolCall.id,
      name: toolCall.function.name,
      argumentsJson: toolCall.function.arguments,
      status: 'denied',
      error: message,
    },
    classificationSuggestions: [],
    merchantRuleSuggestions: [],
  };
}
