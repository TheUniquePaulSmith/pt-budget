/**
 * Income sources (schema v10): CRUD with the direct-deposit split and the
 * statement descriptions, matching income rows to their source, payroll
 * detection and the paycheck history. The rules and the maths are the pure
 * src/lib/incomeMatching.ts; this class runs the SQL around them.
 *
 * Deposits (`income_source_deposits`) are written only by `applyMatching`
 * and the user's paycheck actions. Every read joins the live transaction and
 * keeps only rows that are still income, so a row whose type changed drops
 * out at once; `applyMatching` prunes those links and the ones whose row was
 * deleted (foreign keys are off on reopened databases). Transaction delete
 * and import undo also remove their links by hand.
 */

import type { DatabaseWorkerTransport } from './databaseService';
import { INCOME_SOURCE_QUERIES } from './sqlQueriesIncomeSources';
import { W2_QUERIES } from './sqlQueriesW2';
import { addDaysISO, todayLocalISO } from './dateOnly';
import {
  buildPaychecks,
  defaultAmount,
  detectPayrollCandidates,
  incomeRuleMatches,
  normalizeIncomeRule,
  PAYDAY_WINDOW_DAYS,
  planIncomeLinks,
  summarizePaychecks,
  validateSplits,
  type ExistingIncomeLink,
  type PlannedIncomeLink,
} from './incomeMatching';
import { estimateUncoveredIncome, type EstimatedIncome } from './incomeEstimates';
import { normalizeDescription } from './merchantMatchingService';
import { logger } from './logging';
import type {
  IncomeDepositKind,
  IncomeSource,
  IncomeSourceMatchRule,
  IncomeSourceMatchRuleInput,
  IncomeSourceSplit,
  IncomeSourceSplitInput,
  MerchantRuleMatchType,
  TransactionScopeFilters,
} from '../types/database';
import type {
  AccountDataThrough,
  DetectedPayroll,
  DetectPayrollOptions,
  IncomeDepositRow,
  IncomeMatchingSummary,
  IncomePaycheck,
  IncomePaycheckDeposit,
  IncomeSourcePaycheckSummary,
} from '../types/incomeSources';

/** `batchQueryReturning` is optional: matching batches its writes when the transport has it. */
type IncomeSourcesTransport = Pick<DatabaseWorkerTransport, 'query'> & Partial<Pick<DatabaseWorkerTransport, 'batchQueryReturning'>>;

const log = logger.child({ component: 'IncomeSourcesService' });

const MATCH_TYPES: ReadonlySet<string> = new Set<MerchantRuleMatchType>(['exact', 'prefix', 'contains']);
const DEPOSIT_KINDS: ReadonlySet<string> = new Set<IncomeDepositKind>(['regular', 'bonus', 'reimbursement', 'other']);
/** How far back payroll detection looks. */
const DETECTION_LOOKBACK_DAYS = 400;

/** What a save takes: the source fields plus its split and descriptions. */
export type IncomeSourceSaveInput = Omit<IncomeSource, 'id' | 'created_at' | 'updated_at' | 'account_name' | 'splits' | 'match_rules'> & {
  splits?: IncomeSourceSplitInput[];
  match_rules?: IncomeSourceMatchRuleInput[];
};

function numberOrNull(value: unknown): number | null {
  return value == null || value === '' ? null : Number(value);
}

export function mapToIncomeSource(row: any): IncomeSource {
  return {
    id: Number(row.id),
    name: row.name,
    kind: row.kind,
    user_id: numberOrNull(row.user_id),
    account_id: numberOrNull(row.account_id),
    amount: numberOrNull(row.amount),
    frequency: row.frequency ?? null,
    start_date: row.start_date ?? null,
    end_date: row.end_date ?? null,
    is_active: Number(row.is_active ?? 1),
    notes: row.notes,
    employer_name: row.employer_name ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    account_name: row.account_name,
    user_display_name: row.user_display_name,
    owner_display_name: row.owner_display_name,
  };
}

export function mapToIncomeSourceSplit(row: any): IncomeSourceSplit {
  const allocation = row.allocation === 'fixed' || row.allocation === 'percent' ? row.allocation : 'remainder';
  return {
    id: Number(row.id),
    income_source_id: Number(row.income_source_id),
    account_id: numberOrNull(row.account_id),
    allocation,
    value: allocation === 'remainder' ? null : numberOrNull(row.value),
    sort_order: Number(row.sort_order ?? 0),
  };
}

export function mapToIncomeSourceMatchRule(row: any): IncomeSourceMatchRule {
  return {
    id: Number(row.id),
    income_source_id: Number(row.income_source_id),
    // Normalized on read too: patterns copied by the v10 migration were only upper-cased.
    pattern: normalizeDescription(String(row.pattern ?? '')),
    match_type: MATCH_TYPES.has(row.match_type) ? row.match_type : 'prefix',
    enabled: Number(row.enabled ?? 1),
  };
}

/** The later of an account's newest transaction and the date a statement or the user gave. */
function dataThroughOf(row: any): string | null {
  const dates = [row.latest_transaction_date, row.stated_through].filter((value): value is string => typeof value === 'string' && value !== '');
  return dates.sort().at(-1) ?? null;
}

function mapToDepositRow(row: any): IncomeDepositRow {
  return {
    id: Number(row.id),
    date: String(row.date),
    amount: Number(row.amount),
    default_amount: row.default_amount == null ? null : Number(row.default_amount),
    description: String(row.description ?? ''),
    account_id: Number(row.account_id),
    account_name: row.account_name ?? null,
    account_currency: row.account_currency ?? null,
  };
}

function mapToPaycheckDeposit(row: any): IncomePaycheckDeposit & { pay_date: string; income_source_id: number } {
  return {
    ...mapToDepositRow(row),
    income_source_id: Number(row.income_source_id),
    pay_date: String(row.pay_date),
    kind: DEPOSIT_KINDS.has(row.kind) ? row.kind : 'regular',
    kind_source: row.kind_source === 'manual' ? 'manual' : 'auto',
    match_source: row.match_source === 'manual' ? 'manual' : 'rule',
    reimbursement_amount: Number(row.reimbursement_amount ?? 0),
  };
}

/**
 * The checks a save must pass: a linked source needs its account, a salary
 * its amount and frequency, and a split (when set) the rules of
 * `validateSplits`. Errors are English: the form validates before saving.
 */
export function validateIncomeSourceInput(input: Pick<IncomeSourceSaveInput, 'kind' | 'account_id' | 'amount' | 'frequency' | 'splits'>): void {
  if (input.kind === 'linked_account' && input.account_id == null) {
    throw new Error('Linked account income sources require an account');
  }
  if (input.kind === 'recurring_salary' && (input.amount == null || !input.frequency)) {
    throw new Error('Recurring salary income sources require an amount and frequency');
  }
  const codes = validateSplits(input.splits ?? []);
  if (codes.length > 0) throw new Error(`Invalid direct-deposit split: ${codes.join(', ')}`);
}

export class IncomeSourcesService {
  constructor(private readonly worker: IncomeSourcesTransport) {}

  private async inTransaction<T>(work: () => Promise<T>): Promise<T> {
    await this.worker.query('BEGIN TRANSACTION');
    try {
      const result = await work();
      await this.worker.query('COMMIT');
      return result;
    } catch (error) {
      await this.worker.query('ROLLBACK');
      throw error;
    }
  }

  /**
   * One statement per parameter set as a single worker message in its own
   * transaction. The worker runs messages one at a time, so the write is
   * atomic and never leaves a transaction open between messages: a
   * BEGIN … COMMIT spread over several messages would collide with another
   * caller's transaction (the Budget page matches while the user may be
   * saving a plan). Without a batch transport (unit tests) it runs the
   * statements one by one.
   */
  private async runAtomic(sql: string, parameterSets: unknown[][]): Promise<void> {
    if (parameterSets.length === 0) return;
    if (this.worker.batchQueryReturning) {
      await this.worker.batchQueryReturning(sql, parameterSets as any[][], { useTransaction: true });
      return;
    }
    for (const parameters of parameterSets) await this.worker.query(sql, parameters);
  }

  /** Every source with its split and descriptions, active first. */
  async list(): Promise<IncomeSource[]> {
    const [sourceRows, splitRows, ruleRows] = await Promise.all([
      this.worker.query(INCOME_SOURCE_QUERIES.GET_ALL),
      this.worker.query(INCOME_SOURCE_QUERIES.GET_ALL_SPLITS),
      this.worker.query(INCOME_SOURCE_QUERIES.GET_ALL_RULES),
    ]);
    const splits = new Map<number, IncomeSourceSplit[]>();
    for (const split of splitRows.map(mapToIncomeSourceSplit)) {
      const list = splits.get(split.income_source_id!) ?? [];
      list.push(split);
      splits.set(split.income_source_id!, list);
    }
    const rules = new Map<number, IncomeSourceMatchRule[]>();
    for (const rule of ruleRows.map(mapToIncomeSourceMatchRule)) {
      const list = rules.get(rule.income_source_id!) ?? [];
      list.push(rule);
      rules.set(rule.income_source_id!, list);
    }
    return sourceRows.map((row: any) => {
      const source = mapToIncomeSource(row);
      return { ...source, splits: splits.get(source.id) ?? [], match_rules: rules.get(source.id) ?? [] };
    });
  }

  private sourceParams(input: IncomeSourceSaveInput): unknown[] {
    const salary = input.kind === 'recurring_salary';
    return [
      input.name,
      input.kind,
      input.user_id ?? null,
      salary ? null : input.account_id ?? null,
      input.amount ?? null,
      input.frequency ?? null,
      input.start_date ?? null,
      input.end_date ?? null,
      input.is_active ?? 1,
      input.notes ?? null,
      salary ? input.employer_name?.trim() || null : null,
    ];
  }

  private async writeChildren(sourceId: number, input: IncomeSourceSaveInput): Promise<void> {
    await this.worker.query(INCOME_SOURCE_QUERIES.DELETE_SPLITS_FOR_SOURCE, [sourceId]);
    await this.worker.query(INCOME_SOURCE_QUERIES.DELETE_RULES_FOR_SOURCE, [sourceId]);
    // A linked-account source is its account: it has no split and no descriptions.
    if (input.kind !== 'recurring_salary') return;
    let order = 0;
    for (const split of input.splits ?? []) {
      await this.worker.query(INCOME_SOURCE_QUERIES.INSERT_SPLIT, [
        sourceId,
        split.account_id ?? null,
        split.allocation,
        split.allocation === 'remainder' ? null : Number(split.value),
        order++,
      ]);
    }
    const seen = new Set<string>();
    for (const rule of input.match_rules ?? []) {
      const normalized = normalizeIncomeRule(rule);
      const key = `${normalized.match_type}:${normalized.pattern}`;
      if (!normalized.pattern || seen.has(key)) continue;
      seen.add(key);
      await this.worker.query(INCOME_SOURCE_QUERIES.INSERT_RULE, [sourceId, normalized.pattern, normalized.match_type, rule.enabled ?? 1]);
    }
  }

  async create(input: IncomeSourceSaveInput): Promise<number> {
    validateIncomeSourceInput(input);
    try {
      return await this.inTransaction(async () => {
        const rows = await this.worker.query(INCOME_SOURCE_QUERIES.CREATE, this.sourceParams(input));
        const id = Number(rows[0].id);
        await this.writeChildren(id, input);
        return id;
      });
    } catch (error) {
      log.error('Failed to add income source', { operation: 'create', error });
      throw error;
    }
  }

  async update(id: number, input: IncomeSourceSaveInput): Promise<void> {
    validateIncomeSourceInput(input);
    try {
      await this.inTransaction(async () => {
        await this.worker.query(INCOME_SOURCE_QUERIES.UPDATE, [...this.sourceParams(input), id]);
        await this.writeChildren(id, input);
        if (input.kind !== 'recurring_salary') {
          await this.worker.query(INCOME_SOURCE_QUERIES.DELETE_DEPOSITS_FOR_SOURCE, [id]);
        }
      });
    } catch (error) {
      log.error('Failed to update income source', { operation: 'update', error });
      throw error;
    }
  }

  /** Sets only the expected net pay (the "update expected amount" hint). */
  async updateAmount(id: number, amount: number): Promise<void> {
    if (!(amount > 0)) throw new Error('The expected amount must be above zero');
    await this.worker.query(INCOME_SOURCE_QUERIES.UPDATE_AMOUNT, [amount, id]);
  }

  async delete(id: number): Promise<void> {
    try {
      await this.inTransaction(async () => {
        await this.worker.query(INCOME_SOURCE_QUERIES.DELETE_DEPOSITS_FOR_SOURCE, [id]);
        await this.worker.query(INCOME_SOURCE_QUERIES.DELETE_SPLITS_FOR_SOURCE, [id]);
        await this.worker.query(INCOME_SOURCE_QUERIES.DELETE_RULES_FOR_SOURCE, [id]);
        await this.worker.query(W2_QUERIES.CLEAR_SOURCE, [id]);
        await this.worker.query(INCOME_SOURCE_QUERIES.DELETE, [id]);
      });
    } catch (error) {
      log.error('Failed to delete income source', { operation: 'delete', error });
      throw error;
    }
  }

  // --- matching ---

  private async loadLinks(): Promise<Map<number, ExistingIncomeLink & { pay_date: string }>> {
    const rows = await this.worker.query(INCOME_SOURCE_QUERIES.GET_ALL_LINKS);
    const links = new Map<number, ExistingIncomeLink & { pay_date: string }>();
    for (const row of rows) {
      links.set(Number(row.transaction_id), {
        income_source_id: Number(row.income_source_id),
        pay_date: String(row.pay_date),
        kind: DEPOSIT_KINDS.has(row.kind) ? row.kind : 'regular',
        kind_source: row.kind_source === 'manual' ? 'manual' : 'auto',
        match_source: row.match_source === 'manual' || row.match_source === 'excluded' ? row.match_source : 'rule',
      });
    }
    return links;
  }

  /**
   * The income rows a description would claim, for the editor's "Would
   * match" list: in the given accounts (any when none), not already another
   * source's deposit.
   */
  async previewMatches(input: {
    rules: IncomeSourceMatchRuleInput[];
    accountIds?: number[];
    sourceId?: number | null;
  }): Promise<IncomeDepositRow[]> {
    const rules = input.rules
      .map((rule) => ({ ...normalizeIncomeRule(rule), enabled: rule.enabled ?? 1 }))
      .filter((rule) => rule.pattern);
    if (rules.length === 0) return [];
    const accounts = new Set(input.accountIds ?? []);
    const [rows, links] = await Promise.all([this.worker.query(INCOME_SOURCE_QUERIES.GET_INCOME_ROWS), this.loadLinks()]);
    return rows
      .map(mapToDepositRow)
      .filter((row: IncomeDepositRow) => {
        const link = links.get(row.id);
        // As in applyMatching: a row another source holds, or one the user
        // took off a source, is never matched here.
        if (link && (link.match_source === 'excluded' || link.income_source_id !== input.sourceId)) return false;
        if (accounts.size > 0 && !accounts.has(row.account_id)) return false;
        const normalized = normalizeDescription(row.description);
        return rules.some((rule) => incomeRuleMatches(normalized, rule));
      })
      .sort((a: IncomeDepositRow, b: IncomeDepositRow) => b.date.localeCompare(a.date) || b.id - a.id);
  }

  /**
   * Links every salary source to its deposits. Sources
   * with the most specific description go first, and a row belongs to the
   * first source that claims it. Rule links are recomputed; links and kinds
   * the user set are kept. Only what changed is written, so a run with
   * nothing new (every Budget page load) writes nothing. Safe to run at any time.
   */
  async applyMatching(): Promise<IncomeMatchingSummary> {
    const summary: IncomeMatchingSummary = { linked: 0, bySource: {}, changed: 0 };
    try {
      await this.worker.query(INCOME_SOURCE_QUERIES.PRUNE_LINKS);
      const [sources, rows, existing] = await Promise.all([
        this.list(),
        this.worker.query(INCOME_SOURCE_QUERIES.GET_INCOME_ROWS),
        this.loadLinks(),
      ]);
      const salaries = sources
        .filter((source) => source.kind === 'recurring_salary')
        .sort((a, b) => longestPattern(b) - longestPattern(a) || a.id - b.id);
      const incomeRows = rows.map(mapToDepositRow);
      // Rows linked by hand belong to their source; a row the user took off a
      // source stays unlinked (another source taking it would lose that choice).
      const claimed = new Set<number>();
      for (const [transactionId, link] of existing) {
        if (link.match_source !== 'rule') claimed.add(transactionId);
      }
      const planned: PlannedIncomeLink[] = [];
      for (const source of salaries) {
        const links = planIncomeLinks({ source, rows: incomeRows, existing, claimed });
        for (const link of links) claimed.add(link.transaction_id);
        planned.push(...links);
        summary.bySource[source.id] = links.length;
      }
      summary.linked = planned.length;

      const plannedIds = new Set(planned.map((link) => link.transaction_id));
      const stale = [...existing.entries()]
        .filter(([transactionId, link]) => link.match_source === 'rule' && !plannedIds.has(transactionId))
        .map(([transactionId]) => transactionId);
      const changed = planned.filter((link) => {
        const current = existing.get(link.transaction_id);
        return !current
          || current.income_source_id !== link.income_source_id
          || current.pay_date !== link.pay_date
          || current.kind !== link.kind
          || current.kind_source !== link.kind_source
          || current.match_source !== link.match_source;
      });
      summary.changed = stale.length + changed.length;
      if (summary.changed === 0) return summary;

      // Two atomic writes (see runAtomic). Should the second fail, the next
      // run finds the same links missing and writes them again.
      await this.runAtomic(INCOME_SOURCE_QUERIES.DELETE_FOR_TRANSACTION, stale.map((transactionId) => [transactionId]));
      await this.runAtomic(INCOME_SOURCE_QUERIES.UPSERT_LINK, changed.map((link) => [
        link.transaction_id,
        link.income_source_id,
        link.pay_date,
        link.kind,
        link.kind_source,
        link.match_source,
      ]));
      log.info('Income sources matched', { operation: 'applyMatching', linked: summary.linked, written: changed.length, removed: stale.length });
      return summary;
    } catch (error) {
      log.error('Failed to match income deposits', { operation: 'applyMatching', error });
      throw error;
    }
  }

  /** Payroll-looking deposits of the last ~13 months, best first (see detectPayrollCandidates). */
  async detectPayroll(options: DetectPayrollOptions & { sourceId?: number | null } = {}): Promise<DetectedPayroll[]> {
    const since = addDaysISO(todayLocalISO(), -DETECTION_LOOKBACK_DAYS);
    const [rows, links] = await Promise.all([
      this.worker.query(INCOME_SOURCE_QUERIES.GET_INCOME_ROWS_SINCE, [since]),
      this.loadLinks(),
    ]);
    const free = rows.map(mapToDepositRow).filter((row: IncomeDepositRow) => {
      const link = links.get(row.id);
      return !link || link.match_source === 'excluded' || link.income_source_id === options.sourceId;
    });
    return detectPayrollCandidates(free, options);
  }

  // --- paychecks ---

  /**
   * How far each account's data reaches, by account id (null: no data): a
   * split account's share counts as short only once its data runs past the
   * payday (see buildPaychecks).
   */
  private async loadDataThrough(): Promise<AccountDataThrough> {
    const rows = await this.worker.query(INCOME_SOURCE_QUERIES.ACCOUNT_DATA_THROUGH);
    return new Map(rows.map((row: any) => [Number(row.account_id), dataThroughOf(row)]));
  }

  /**
   * The expected pay between two dates that the imported data does not cover
   * (rules in src/lib/incomeEstimates.ts). Income totals add it to the income
   * that arrived and say how much of the total it is.
   */
  async estimateUncovered(
    startDate: string,
    endDate: string,
    filters?: TransactionScopeFilters,
    /** Also the sources no longer active, up to their end date (without one, how long they paid is unknown). */
    options: { includeEnded?: boolean } = {}
  ): Promise<EstimatedIncome[]> {
    const sources = (await this.list())
      .map((source) => (options.includeEnded && source.is_active !== 1 && source.end_date ? { ...source, is_active: 1 } : source))
      .filter((source) => source.is_active === 1 && Number(source.amount) > 0);
    if (sources.length === 0) return [];
    const [coverageRows, arrivalRows, depositRows] = await Promise.all([
      this.worker.query(INCOME_SOURCE_QUERIES.ACCOUNT_DATA_THROUGH),
      this.worker.query(INCOME_SOURCE_QUERIES.INCOME_BY_ACCOUNT_DAY, [
        addDaysISO(startDate, -PAYDAY_WINDOW_DAYS),
        addDaysISO(endDate, PAYDAY_WINDOW_DAYS),
      ]),
      this.worker.query(INCOME_SOURCE_QUERIES.GET_ALL_DEPOSITS),
    ]);
    return estimateUncoveredIncome({
      sources,
      startDate,
      endDate,
      filters,
      coverage: coverageRows.map((row: any) => ({
        account_id: Number(row.account_id),
        account_type: row.account_type,
        first_date: row.first_date || null,
        data_through: dataThroughOf(row),
      })),
      arrivals: arrivalRows.map((row: any) => ({ account_id: Number(row.account_id), date: String(row.date), amount: Number(row.amount) })),
      deposits: depositRows
        .map(mapToPaycheckDeposit)
        .filter((deposit) => deposit.kind === 'regular')
        .map((deposit) => ({
          income_source_id: deposit.income_source_id,
          pay_date: deposit.pay_date,
          account_id: deposit.account_id,
          amount: defaultAmount(deposit),
        })),
    });
  }

  async getPaychecks(source: IncomeSource, today = todayLocalISO()): Promise<IncomePaycheck[]> {
    const [rows, dataThrough] = await Promise.all([
      this.worker.query(INCOME_SOURCE_QUERIES.GET_DEPOSITS_FOR_SOURCE, [source.id]),
      this.loadDataThrough(),
    ]);
    return buildPaychecks({ source, deposits: rows.map(mapToPaycheckDeposit), today, dataThrough });
  }

  /** The list rows' figures for every salary source, by source id. */
  async getPaycheckSummaries(sources: IncomeSource[], today = todayLocalISO()): Promise<Record<number, IncomeSourcePaycheckSummary>> {
    const [depositRows, dataThrough] = await Promise.all([
      this.worker.query(INCOME_SOURCE_QUERIES.GET_ALL_DEPOSITS),
      this.loadDataThrough(),
    ]);
    const rows = depositRows.map(mapToPaycheckDeposit);
    const bySource = new Map<number, typeof rows>();
    for (const row of rows) {
      const list = bySource.get(row.income_source_id) ?? [];
      list.push(row);
      bySource.set(row.income_source_id, list);
    }
    const summaries: Record<number, IncomeSourcePaycheckSummary> = {};
    for (const source of sources) {
      if (source.kind !== 'recurring_salary') continue;
      const paychecks = buildPaychecks({ source, deposits: bySource.get(source.id) ?? [], today, dataThrough });
      summaries[source.id] = summarizePaychecks(source.id, source.amount, paychecks);
    }
    return summaries;
  }

  /** The user's kind for one paycheck; it is kept by later matching. */
  async setPaycheckKind(sourceId: number, payDate: string, fromKind: IncomeDepositKind, toKind: IncomeDepositKind): Promise<void> {
    if (!DEPOSIT_KINDS.has(toKind)) throw new Error(`Unknown deposit kind: ${toKind}`);
    await this.worker.query(INCOME_SOURCE_QUERIES.SET_PAYCHECK_KIND, [toKind, sourceId, payDate, fromKind]);
  }

  /** Takes a deposit off its source for good (it is not matched to that source again). */
  async excludeDeposit(transactionId: number): Promise<void> {
    await this.worker.query(INCOME_SOURCE_QUERIES.EXCLUDE_DEPOSIT, [transactionId]);
  }

  // --- cleanup (callers run these inside their own transaction) ---

  async cleanupForDeletedTransaction(transactionId: number): Promise<void> {
    await this.worker.query(INCOME_SOURCE_QUERIES.DELETE_FOR_TRANSACTION, [transactionId]);
  }

  async cleanupForImportBatch(batchId: number): Promise<void> {
    await this.worker.query(INCOME_SOURCE_QUERIES.DELETE_FOR_IMPORT_BATCH, [batchId]);
  }
}

function longestPattern(source: IncomeSource): number {
  return Math.max(0, ...(source.match_rules ?? []).map((rule) => rule.pattern.length));
}
