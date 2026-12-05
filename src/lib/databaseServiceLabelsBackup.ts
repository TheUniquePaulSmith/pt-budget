/**
 * Transaction labels backup: exports what the user decided about their
 * transactions (category, company, project, trip, type, comment, excluded,
 * flagged) with the lists those decisions name, and puts it back on the same
 * transactions after the database was wiped and the statements imported
 * again. The matching rules are the pure `labelsBackup.ts`; this service
 * reads, creates the missing lists and writes the changed rows in one
 * transaction.
 */

import type { DatabaseWorkerTransport } from './databaseService';
import { logger } from './logging';
import { normalizeDescription } from './merchantMatchingService';
import { importMerchantRulesFile } from './merchantRulesBackupService';
import {
  accountRef,
  buildLabelsTransactions,
  hashAccountNumber,
  matchLabelsTransactions,
  planLabelUpdates,
  projectRef,
  proposeAccountPairs,
  readLabelsFile,
  tripRef,
  type LabelsMatchResult,
  type LabelsSourceTransactionRow,
  type LabelsTargetAccount,
  type LabelsTargetRow,
} from './labelsBackup';
import { LABELS_BACKUP_QUERIES as Q } from './sqlQueriesLabelsBackup';
import type { TripLabelChange } from './databaseServiceTripExpenses';
import {
  LABELS_FILE_KIND,
  LABELS_FILE_VERSION,
  type LabelsAccountMapping,
  type LabelsFile,
  type LabelsImportPreview,
  type LabelsImportResult,
  type LabelsMatchCounts,
} from '../types/labelsBackup';

type LabelsBackupTransport = Pick<DatabaseWorkerTransport, 'query'> &
  Partial<Pick<DatabaseWorkerTransport, 'batchQueryReturning'>>;

interface TripExpenseSync {
  syncAfterLabelChange(changes: readonly TripLabelChange[]): Promise<void>;
}

const log = logger.child({ component: 'LabelsBackupService' });

const FILE_NOTE =
  'Your transaction labels (category, company, project, trip, type, comment, excluded, flagged) and the lists they use. ' +
  'Import it in Settings → Data & Backup → Transaction labels after importing the same statements again. ' +
  'It is not encrypted: keep it somewhere private.';

function newId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

const nullableString = (value: unknown): string | null => (value == null || value === '' ? null : String(value));
const nullableNumber = (value: unknown): number | null => (value == null || value === '' ? null : Number(value));
const lower = (value: string) => value.trim().toLowerCase();

export class LabelsBackupService {
  constructor(
    private readonly worker: LabelsBackupTransport,
    private readonly tripExpenses: TripExpenseSync
  ) {}

  // --- export ---------------------------------------------------------------

  async exportFile(): Promise<LabelsFile> {
    const [accounts, categories, companies, projects, trips, classificationRules, merchantRules, transactions] =
      await Promise.all([
        this.readTargetAccounts(),
        this.worker.query(Q.CATEGORIES),
        this.worker.query(Q.COMPANIES),
        this.worker.query(Q.PROJECTS),
        this.worker.query(Q.TRIPS),
        this.worker.query(Q.USER_CLASSIFICATION_RULES),
        this.worker.query(Q.USER_MERCHANT_RULES),
        this.worker.query(Q.EXPORT_TRANSACTIONS),
      ]);
    const accountRows = await this.worker.query(Q.ACCOUNTS);
    const currencyById = new Map<number, string | null>(accountRows.map((row) => [Number(row.id), nullableString(row.currency)]));

    const file: LabelsFile = {
      kind: LABELS_FILE_KIND,
      version: LABELS_FILE_VERSION,
      exported_at: new Date().toISOString(),
      note: FILE_NOTE,
      accounts: accounts.map((account) => ({
        ref: accountRef(account.id),
        name: account.name,
        institution: account.institution,
        type: account.type as LabelsFile['accounts'][number]['type'],
        currency: currencyById.get(account.id) ?? null,
        card_last_fours: account.card_last_fours,
        number_last_fours: account.number_last_fours,
        number_hashes: account.number_hashes,
      })),
      categories: categories.map((row) => ({
        name: String(row.name),
        type: row.type === 'income' ? 'income' : 'expense',
        color: nullableString(row.color),
      })),
      companies: companies.map((row) => ({ name: String(row.name) })),
      projects: projects.map((row) => ({
        ref: projectRef(Number(row.id)),
        name: String(row.name),
        company_name: nullableString(row.company_name),
        contact_details: nullableString(row.contact_details),
        project_category: row.project_category ?? 'other',
        status: row.status ?? 'planning',
        start_date: nullableString(row.start_date),
        end_date: nullableString(row.end_date),
        estimated_cost: nullableNumber(row.estimated_cost),
        actual_cost: nullableNumber(row.actual_cost),
        notes: nullableString(row.notes),
        budget_category: nullableString(row.budget_category_name),
        monthly_contribution: nullableNumber(row.monthly_contribution),
        contribution_start_month: nullableString(row.contribution_start_month),
      })),
      trips: trips.map((row) => ({
        ref: tripRef(Number(row.id)),
        name: String(row.name),
        destination: nullableString(row.destination),
        purpose: nullableString(row.purpose),
        trip_category: row.trip_category ?? 'other',
        status: row.status ?? 'planning',
        start_date: nullableString(row.start_date),
        end_date: nullableString(row.end_date),
        estimated_cost: nullableNumber(row.estimated_cost),
        actual_cost: nullableNumber(row.actual_cost),
        notes: nullableString(row.notes),
        budget_category: nullableString(row.budget_category_name),
        monthly_contribution: nullableNumber(row.monthly_contribution),
        contribution_start_month: nullableString(row.contribution_start_month),
        expense_mode: row.expense_mode ?? 'personal',
        reimburser: nullableString(row.reimburser),
      })),
      classification_rules: classificationRules.map((row) => ({
        pattern: String(row.pattern),
        match_type: row.match_type,
        priority: Number(row.priority ?? 100),
        type: row.type,
        account: row.account_id == null ? null : accountRef(Number(row.account_id)),
        counterpart_account: row.counterpart_account_id == null ? null : accountRef(Number(row.counterpart_account_id)),
        enabled: Boolean(Number(row.enabled ?? 1)),
        notes: nullableString(row.notes),
      })),
      merchant_rules: merchantRules.map((row) => ({
        rule_key: String(row.rule_key),
        pattern: String(row.pattern),
        match_type: row.match_type,
        priority: Number(row.priority ?? 50),
        merchant_name: String(row.merchant_name),
        service_name: nullableString(row.service_name),
        default_kind: row.default_kind ?? 'unknown',
        enabled: Boolean(Number(row.enabled ?? 1)),
        notes: nullableString(row.notes),
        default_category: nullableString(row.default_category_name),
      })),
      transactions: buildLabelsTransactions(transactions as LabelsSourceTransactionRow[]),
    };
    log.withOperation('exportLabels').info('Built transaction labels file', {
      transactions: file.transactions.length,
      accounts: file.accounts.length,
    });
    return file;
  }

  // --- import ---------------------------------------------------------------

  /** Reads a file and proposes an account here for each of its accounts. Throws `LabelsFileError`. */
  async preview(input: unknown): Promise<LabelsImportPreview & { rejected: number }> {
    const { file, rejected } = readLabelsFile(input);
    const targets = await this.readTargetAccounts();
    return {
      file,
      rejected,
      accounts: proposeAccountPairs(file, targets),
      counts: {
        transactions: file.transactions.length,
        categories: file.categories.length,
        companies: file.companies.length,
        projects: file.projects.length,
        trips: file.trips.length,
        classificationRules: file.classification_rules.length,
        merchantRules: file.merchant_rules.length,
      },
    };
  }

  /** How the file's transactions would match with this account pairing, without writing. */
  async countMatches(file: LabelsFile, mapping: LabelsAccountMapping): Promise<LabelsMatchCounts> {
    const rows = await this.readTargetRows(mapping);
    return matchLabelsTransactions(file.transactions, mapping, rows).counts;
  }

  async apply(file: LabelsFile, mapping: LabelsAccountMapping): Promise<LabelsImportResult> {
    const operationLog = log.withOperation('importLabels');
    const created = { categories: 0, companies: 0, projects: 0, trips: 0 };

    // Lists first: the rows below point at them by id.
    const categoryIds = await this.ensureCategories(file, created);
    const companyIds = await this.ensureCompanies(file, created);
    const projectIds = await this.ensureProjects(file, categoryIds, created);
    const tripIds = await this.ensureTrips(file, categoryIds, created);
    const classificationRules = await this.importClassificationRules(file, mapping);
    const merchantRules = await this.importMerchantRules(file, categoryIds);

    const rows = await this.readTargetRows(mapping);
    const matched: LabelsMatchResult = matchLabelsTransactions(file.transactions, mapping, rows);
    const rowsById = new Map(rows.map((row) => [row.id, row]));
    const { updates, transferGroups } = planLabelUpdates(file.transactions, matched.matches, rowsById, {
      category: (name) => categoryIds.get(lower(name)) ?? null,
      company: (name) => companyIds.get(lower(name)) ?? null,
      project: (ref) => projectIds.get(ref) ?? null,
      trip: (ref) => tripIds.get(ref) ?? null,
      newGroupId: newId,
    });

    const parameterSets = updates.map((update) => [
      update.category_id,
      update.company_id,
      update.project_id,
      update.trip_id,
      update.type,
      update.type_source,
      update.type_locked,
      update.type_confidence,
      update.transfer_group_id,
      update.comment,
      update.is_excluded,
      update.is_flagged,
      update.id,
    ]);
    if (parameterSets.length > 0) {
      if (this.worker.batchQueryReturning) {
        // One worker message in one transaction: all rows change, or none.
        await this.worker.batchQueryReturning(Q.APPLY_LABELS, parameterSets, { useTransaction: true });
      } else {
        for (const parameters of parameterSets) await this.worker.query(Q.APPLY_LABELS, parameters);
      }
    }

    const tripChanges: TripLabelChange[] = updates
      .filter((update) => update.trip_id !== update.previousTripId || update.typeChanged)
      .map((update) => ({
        transactionId: update.id,
        previousTripId: update.previousTripId,
        nextTripId: update.trip_id,
        typeChanged: update.typeChanged,
      }));
    if (tripChanges.length > 0) await this.tripExpenses.syncAfterLabelChange(tripChanges);

    const result: LabelsImportResult = {
      matches: matched.counts,
      updated: updates.length,
      created,
      rules: { classification: classificationRules, merchant: merchantRules },
      transferGroups,
      unmatched: matched.unmatched.map((index) => file.transactions[index]),
    };
    operationLog.info('Imported transaction labels', {
      matches: result.matches,
      updated: result.updated,
      created,
    });
    return result;
  }

  // --- reads ----------------------------------------------------------------

  private async readTargetAccounts(): Promise<LabelsTargetAccount[]> {
    const [accounts, cards, numbers] = await Promise.all([
      this.worker.query(Q.ACCOUNTS),
      this.worker.query(Q.CARDS),
      this.worker.query(Q.ACCOUNT_NUMBERS),
    ]);
    const byId = new Map<number, LabelsTargetAccount>();
    for (const row of accounts) {
      byId.set(Number(row.id), {
        id: Number(row.id),
        name: String(row.name ?? ''),
        institution: nullableString(row.institution),
        type: String(row.type),
        card_last_fours: [],
        number_last_fours: [],
        number_hashes: [],
      });
    }
    const addUnique = (list: string[], value: string | null) => {
      if (value && !list.includes(value)) list.push(value);
    };
    for (const card of cards) {
      const account = byId.get(Number(card.account_id));
      if (!account) continue;
      addUnique(account.card_last_fours, nullableString(card.last_four));
      if (card.full_number) addUnique(account.number_hashes, await hashAccountNumber(String(card.full_number)));
    }
    for (const number of numbers) {
      const account = byId.get(Number(number.account_id));
      if (!account) continue;
      const value = String(number.value ?? '');
      addUnique(account.number_last_fours, nullableString(number.last_four) ?? (value.length >= 4 ? value.slice(-4) : null));
      addUnique(account.number_hashes, await hashAccountNumber(value));
    }
    return Array.from(byId.values());
  }

  private async readTargetRows(mapping: LabelsAccountMapping): Promise<LabelsTargetRow[]> {
    const accountIds = Array.from(new Set(Object.values(mapping).filter((id): id is number => id != null)));
    const rows: LabelsTargetRow[] = [];
    for (const accountId of accountIds) {
      const accountRows = await this.worker.query(Q.TARGET_ROWS_FOR_ACCOUNT, [accountId]);
      for (const row of accountRows) {
        rows.push({
          id: Number(row.id),
          account_id: Number(row.account_id),
          date: String(row.date),
          amount: Number(row.amount),
          description: String(row.description ?? ''),
          hash_variation_seed: nullableNumber(row.hash_variation_seed),
          external_id: nullableString(row.external_id),
          category_id: nullableNumber(row.category_id),
          company_id: nullableNumber(row.company_id),
          project_id: nullableNumber(row.project_id),
          trip_id: nullableNumber(row.trip_id),
          type: row.type,
          type_source: row.type_source ?? 'sign',
          type_locked: Number(row.type_locked ?? 0),
          type_confidence: nullableNumber(row.type_confidence),
          transfer_group_id: nullableString(row.transfer_group_id),
          comment: nullableString(row.comment),
          is_excluded: Number(row.is_excluded ?? 0),
          is_flagged: Number(row.is_flagged ?? 0),
        });
      }
    }
    return rows;
  }

  // --- lists ----------------------------------------------------------------

  /** Name (lower case) → id, creating every category the file names that is missing here. */
  private async ensureCategories(file: LabelsFile, created: LabelsImportResult['created']): Promise<Map<string, number>> {
    const ids = new Map<string, number>();
    for (const row of await this.worker.query(Q.CATEGORIES)) ids.set(lower(String(row.name)), Number(row.id));

    const wanted = new Map<string, { name: string; type: 'income' | 'expense'; color: string | null }>();
    for (const category of file.categories) wanted.set(lower(category.name), category);
    const referenced = [
      ...file.transactions.map((entry) => ({ name: entry.category, income: entry.amount > 0 })),
      ...file.projects.map((project) => ({ name: project.budget_category, income: false })),
      ...file.trips.map((trip) => ({ name: trip.budget_category, income: false })),
      ...file.merchant_rules.map((rule) => ({ name: rule.default_category, income: false })),
    ];
    for (const { name, income } of referenced) {
      if (name && name.trim() && !wanted.has(lower(name))) {
        wanted.set(lower(name), { name: name.trim(), type: income ? 'income' : 'expense', color: null });
      }
    }
    for (const [key, category] of wanted) {
      if (ids.has(key)) continue;
      const rows = await this.worker.query(Q.INSERT_CATEGORY, [
        category.name.trim(),
        category.color ?? '#1976d2',
        category.type === 'income' ? 'income' : 'expense',
      ]);
      ids.set(key, Number(rows[0].id));
      created.categories += 1;
    }
    return ids;
  }

  private async ensureCompanies(file: LabelsFile, created: LabelsImportResult['created']): Promise<Map<string, number>> {
    const ids = new Map<string, number>();
    for (const row of await this.worker.query(Q.COMPANIES)) ids.set(lower(String(row.name)), Number(row.id));
    const names = [...file.companies.map((company) => company.name), ...file.transactions.map((entry) => entry.company)];
    for (const name of names) {
      if (!name || !name.trim() || ids.has(lower(name))) continue;
      const rows = await this.worker.query(Q.INSERT_COMPANY, [name.trim()]);
      ids.set(lower(name), Number(rows[0].id));
      created.companies += 1;
    }
    return ids;
  }

  /** File reference → project id here: the same name and start date is the same project. */
  private async ensureProjects(
    file: LabelsFile,
    categoryIds: Map<string, number>,
    created: LabelsImportResult['created']
  ): Promise<Map<string, number>> {
    const existing = await this.worker.query(Q.PROJECTS);
    const ids = new Map<string, number>();
    for (const project of file.projects) {
      const same = existing.find(
        (row) => lower(String(row.name)) === lower(project.name) && (nullableString(row.start_date) ?? '') === (project.start_date ?? '')
      );
      if (same) {
        ids.set(project.ref, Number(same.id));
        continue;
      }
      const rows = await this.worker.query(Q.INSERT_PROJECT, [
        project.name,
        project.company_name ?? '',
        project.contact_details ?? '',
        project.project_category ?? 'other',
        project.status ?? 'planning',
        project.start_date,
        project.end_date,
        project.estimated_cost ?? 0,
        project.actual_cost ?? 0,
        project.notes,
        project.budget_category ? (categoryIds.get(lower(project.budget_category)) ?? null) : null,
        project.monthly_contribution,
        project.contribution_start_month,
      ]);
      const id = Number(rows[0].id);
      existing.push({ id, name: project.name, start_date: project.start_date });
      ids.set(project.ref, id);
      created.projects += 1;
    }
    return ids;
  }

  private async ensureTrips(
    file: LabelsFile,
    categoryIds: Map<string, number>,
    created: LabelsImportResult['created']
  ): Promise<Map<string, number>> {
    const existing = await this.worker.query(Q.TRIPS);
    const ids = new Map<string, number>();
    for (const trip of file.trips) {
      const same = existing.find(
        (row) => lower(String(row.name)) === lower(trip.name) && (nullableString(row.start_date) ?? '') === (trip.start_date ?? '')
      );
      if (same) {
        ids.set(trip.ref, Number(same.id));
        continue;
      }
      const rows = await this.worker.query(Q.INSERT_TRIP, [
        trip.name,
        trip.destination,
        trip.purpose,
        trip.trip_category ?? 'other',
        trip.status ?? 'planning',
        trip.start_date,
        trip.end_date,
        trip.estimated_cost ?? 0,
        trip.actual_cost ?? 0,
        trip.notes,
        trip.budget_category ? (categoryIds.get(lower(trip.budget_category)) ?? null) : null,
        trip.monthly_contribution,
        trip.contribution_start_month,
        trip.expense_mode ?? 'personal',
        trip.reimburser,
      ]);
      const id = Number(rows[0].id);
      existing.push({ id, name: trip.name, start_date: trip.start_date });
      ids.set(trip.ref, id);
      created.trips += 1;
    }
    return ids;
  }

  // --- rules ----------------------------------------------------------------

  /**
   * Adds the file's own type rules that are not here yet. A rule scoped to an
   * account the user did not pair is left out: it would apply to every account.
   */
  private async importClassificationRules(file: LabelsFile, mapping: LabelsAccountMapping): Promise<number> {
    const existing = await this.worker.query(Q.USER_CLASSIFICATION_RULES);
    const key = (pattern: string, matchType: string, type: string, accountId: number | null, counterpartId: number | null) =>
      [pattern, matchType, type, accountId ?? '', counterpartId ?? ''].join('\u0000');
    const known = new Set(
      existing.map((row) =>
        key(String(row.pattern), String(row.match_type), String(row.type), nullableNumber(row.account_id), nullableNumber(row.counterpart_account_id))
      )
    );
    let added = 0;
    for (const rule of file.classification_rules) {
      const pattern = normalizeDescription(rule.pattern);
      if (!pattern || !['exact', 'prefix', 'contains'].includes(rule.match_type)) continue;
      const accountId = rule.account ? (mapping[rule.account] ?? null) : null;
      if (rule.account && accountId == null) continue;
      const counterpartId = rule.type === 'transfer' && rule.counterpart_account ? (mapping[rule.counterpart_account] ?? null) : null;
      const ruleKey = key(pattern, rule.match_type, rule.type, accountId, counterpartId);
      if (known.has(ruleKey)) continue;
      await this.worker.query(Q.INSERT_CLASSIFICATION_RULE, [
        `user:${newId()}`,
        pattern,
        rule.match_type,
        Number.isFinite(rule.priority) ? Math.round(rule.priority) : 100,
        rule.type,
        accountId,
        counterpartId,
        rule.enabled === false ? 0 : 1,
        rule.notes ?? null,
      ]);
      known.add(ruleKey);
      added += 1;
    }
    return added;
  }

  /** Upserts the merchant rules by rule key (as the rules backup does), then sets their categories. */
  private async importMerchantRules(file: LabelsFile, categoryIds: Map<string, number>): Promise<number> {
    if (file.merchant_rules.length === 0) return 0;
    const { imported } = await importMerchantRulesFile(
      {
        query: (sql, parameters) => this.worker.query(sql, parameters as any[]),
        generateRuleKey: () => `user:${newId()}`,
      },
      { table: 'merchant_rules', data: file.merchant_rules }
    );
    for (const rule of file.merchant_rules) {
      if (!rule.default_category || !rule.rule_key.startsWith('user:')) continue;
      const categoryId = categoryIds.get(lower(rule.default_category));
      if (categoryId != null) await this.worker.query(Q.SET_MERCHANT_RULE_CATEGORY, [categoryId, rule.rule_key]);
    }
    return imported;
  }
}
