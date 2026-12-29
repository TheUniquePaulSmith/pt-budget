/**
 * W-2s per person and year (schema v13): what each employer reported, checked
 * against the paychecks of the income source it is linked to. The rules are
 * the pure src/lib/w2Income.ts. No Social Security number or employer ID is
 * asked for or stored.
 */
import type { DatabaseWorkerTransport } from './databaseService';
import type { IncomeSourcesService } from './databaseServiceIncomeSources';
import { todayLocalISO } from './dateOnly';
import { logger } from './logging';
import { W2_QUERIES } from './sqlQueriesW2';
import { buildW2Overview, validateW2, W2_DEDUCTION_FIELDS, W2_ERRORS, type W2Overview, type W2Pay } from './w2Income';
import type { W2Input, W2Statement } from '../types/database';

const log = logger.child({ component: 'W2Service' });

export function mapToW2Statement(row: any): W2Statement {
  return {
    id: Number(row.id),
    user_id: row.user_id == null ? null : Number(row.user_id),
    income_source_id: row.income_source_id == null ? null : Number(row.income_source_id),
    year: Number(row.year),
    employer_name: String(row.employer_name),
    wages: Number(row.wages),
    federal_tax: Number(row.federal_tax ?? 0),
    social_security_tax: Number(row.social_security_tax ?? 0),
    medicare_tax: Number(row.medicare_tax ?? 0),
    state_tax: Number(row.state_tax ?? 0),
    local_tax: Number(row.local_tax ?? 0),
    other_deductions: Number(row.other_deductions ?? 0),
    created_at: row.created_at,
    updated_at: row.updated_at,
    user_display_name: row.user_display_name ?? undefined,
    income_source_name: row.income_source_name ?? undefined,
  };
}

export class W2Service {
  constructor(
    private readonly worker: Pick<DatabaseWorkerTransport, 'query'>,
    private readonly incomeSources: Pick<IncomeSourcesService, 'estimateUncovered'>
  ) {}

  async list(): Promise<W2Statement[]> {
    return (await this.worker.query(W2_QUERIES.GET_ALL)).map(mapToW2Statement);
  }

  /** Adds a W-2, or changes the one with `id`. Rejects with a W2_ERRORS code. */
  async save(input: W2Input, id: number | null = null, today = todayLocalISO()): Promise<number> {
    const problem = validateW2(input, today);
    if (problem) throw new Error(problem);
    try {
      if (input.income_source_id != null) {
        const same = await this.worker.query(W2_QUERIES.FIND_SAME_SOURCE, [input.income_source_id, input.year, id ?? 0]);
        if (same.length > 0) throw new Error(W2_ERRORS.sourceTaken);
      }
      const params = [
        input.user_id,
        input.income_source_id,
        input.year,
        input.employer_name.trim(),
        input.wages,
        ...W2_DEDUCTION_FIELDS.map((field) => input[field] ?? 0),
      ];
      if (id != null) {
        await this.worker.query(W2_QUERIES.UPDATE, [...params, id]);
        return id;
      }
      const rows = await this.worker.query(W2_QUERIES.CREATE, params);
      return Number(rows[0]?.id);
    } catch (error) {
      // The figures of a W-2 stay out of the log.
      if ((error as Error).message !== W2_ERRORS.sourceTaken) log.error('Failed to save a W-2', { operation: 'saveW2', error });
      throw error;
    }
  }

  async delete(id: number): Promise<void> {
    await this.worker.query(W2_QUERIES.DELETE, [id]);
  }

  /** The W-2s of a year against the pay that arrived (or that the imports cannot show). */
  async getOverview(year: number, today = todayLocalISO()): Promise<W2Overview> {
    const start = `${year}-01-01`;
    const end = `${year}-12-31`;
    const w2s = (await this.list()).filter((w2) => w2.year === year);
    if (w2s.length === 0) return buildW2Overview(year, [], new Map(), 0);
    const [payRows, totalRows, estimates] = await Promise.all([
      this.worker.query(W2_QUERIES.PAY_BY_SOURCE, [start, end]),
      this.worker.query(W2_QUERIES.TOTAL_INCOME, [start, end]),
      // A job that ended still paid in its year.
      this.incomeSources.estimateUncovered(start, end < today ? end : today, undefined, { includeEnded: true }),
    ]);
    const pay = new Map<number, W2Pay>();
    const of = (sourceId: number) => {
      const entry = pay.get(sourceId) ?? { received: 0, estimated: 0 };
      pay.set(sourceId, entry);
      return entry;
    };
    for (const row of payRows) of(Number(row.income_source_id)).received = Number(row.received ?? 0);
    for (const estimate of estimates) of(estimate.source.id).estimated += estimate.amount;
    return buildW2Overview(year, w2s, pay, Number(totalRows[0]?.total ?? 0));
  }

  /** Keeps the W-2s of a deleted person, without the person. */
  async cleanupForDeletedUser(userId: number): Promise<void> {
    await this.worker.query(W2_QUERIES.CLEAR_USER, [userId]);
  }
}
