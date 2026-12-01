// Document details (schema v11): items read from receipts and expense
// reports, each linked to every transaction it covers. SQL in
// sqlQueriesTransactionDetails.ts, the rules (what a save may contain, the
// amount check) in transactionDetails.ts.
//
// A save is all or nothing: every record is validated and every transaction
// looked up before the first write. Rows that go away take their links with
// them through the cleanup helpers (transaction delete, import undo); ON
// DELETE is never relied on, because reopened databases run with foreign keys off.

import type { DatabaseWorkerTransport } from './databaseService';
import { logger } from './logging';
import { TRANSACTION_DETAIL_QUERIES } from './sqlQueriesTransactionDetails';
import {
  TransactionDetailsError,
  computeSumCheck,
  normalizeDetailInputs,
  parseDetailFields,
  type NormalizedDetailInput,
} from './transactionDetails';
import {
  TRANSACTION_DETAIL_KINDS,
  type TransactionDetail,
  type TransactionDetailKind,
  type TransactionDetailLink,
  type TransactionDetailPreview,
  type TransactionDetailSaveResult,
  type TransactionDetailSource,
} from '../types/transactionDetails';

type TransactionDetailsTransport = Pick<DatabaseWorkerTransport, 'query'>;

const log = logger.child({ component: 'TransactionDetailsService' });

/** SQLite's default limit on bound parameters is far above this; lists are sent in chunks anyway. */
const ID_CHUNK = 400;

const numberOrNull = (value: unknown) => (value == null || value === '' ? null : Number(value));
const textOrNull = (value: unknown) => (value == null ? null : String(value));

interface TransactionRow {
  id: number;
  date: string | null;
  description: string | null;
  amount: number | null;
  comment: string | null;
  accountId: number | null;
  currency: string | null;
}

function mapToTransactionRow(row: any): TransactionRow {
  return {
    id: Number(row.id),
    date: textOrNull(row.date),
    description: textOrNull(row.description),
    amount: numberOrNull(row.amount),
    comment: textOrNull(row.comment),
    accountId: numberOrNull(row.account_id),
    currency: textOrNull(row.account_currency),
  };
}

function mapToLink(row: any): TransactionDetailLink {
  return {
    transactionId: Number(row.transaction_id),
    role: textOrNull(row.role),
    date: textOrNull(row.date),
    description: textOrNull(row.description),
    amount: numberOrNull(row.amount),
    currency: textOrNull(row.account_currency),
    accountId: numberOrNull(row.account_id),
  };
}

export function mapToTransactionDetail(row: any, links: TransactionDetailLink[]): TransactionDetail {
  const amount = numberOrNull(row.amount);
  const currency = textOrNull(row.currency);
  return {
    id: Number(row.id),
    kind: TRANSACTION_DETAIL_KINDS.includes(row.kind as TransactionDetailKind) ? (row.kind as TransactionDetailKind) : 'other',
    title: String(row.title ?? ''),
    documentName: textOrNull(row.document_name),
    amount,
    currency,
    fields: parseDetailFields(row.details_json),
    source: row.source === 'manual' ? 'manual' : 'ai',
    createdAt: String(row.created_at ?? ''),
    updatedAt: String(row.updated_at ?? ''),
    links,
    check: computeSumCheck(amount, currency, links),
  };
}

function isEmptyComment(comment: string | null): boolean {
  return comment === null || comment.trim() === '';
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    result.push(items.slice(index, index + size));
  }
  return result;
}

function linksOf(record: NormalizedDetailInput, transactions: Map<number, TransactionRow>): TransactionDetailLink[] {
  return record.transactions
    .map((link): TransactionDetailLink => {
      const transaction = transactions.get(link.transactionId) as TransactionRow;
      return {
        transactionId: link.transactionId,
        role: link.role,
        date: transaction.date,
        description: transaction.description,
        amount: transaction.amount,
        currency: transaction.currency,
        accountId: transaction.accountId,
      };
    })
    .sort((left, right) => (left.date ?? '').localeCompare(right.date ?? '') || left.transactionId - right.transactionId);
}

export class TransactionDetailsService {
  constructor(private readonly worker: TransactionDetailsTransport) {}

  private async inTransaction<T>(work: () => Promise<T>): Promise<T> {
    await this.worker.query('BEGIN TRANSACTION');
    try {
      const result = await work();
      await this.worker.query('COMMIT');
      return result;
    } catch (error) {
      await this.worker.query('ROLLBACK').catch((rollbackError) => {
        log.warn('Rollback failed', { operation: 'inTransaction', error: rollbackError });
      });
      throw error;
    }
  }

  private async loadTransactions(ids: readonly number[]): Promise<Map<number, TransactionRow>> {
    const found = new Map<number, TransactionRow>();
    for (const chunk of chunks([...new Set(ids)], ID_CHUNK)) {
      const rows = await this.worker.query(TRANSACTION_DETAIL_QUERIES.transactionsByIds(chunk.length), chunk);
      for (const row of rows) {
        const transaction = mapToTransactionRow(row);
        found.set(transaction.id, transaction);
      }
    }
    return found;
  }

  /** Validates a save and looks up its transactions; throws before anything is written. */
  private async resolve(inputs: unknown): Promise<{ records: NormalizedDetailInput[]; transactions: Map<number, TransactionRow> }> {
    const records = normalizeDetailInputs(inputs);
    const ids = records.flatMap((record) => record.transactions.map((link) => link.transactionId));
    const transactions = await this.loadTransactions(ids);
    const missing = [...new Set(ids)].filter((id) => !transactions.has(id)).sort((left, right) => left - right);
    if (missing.length > 0) {
      throw new TransactionDetailsError(
        'TRANSACTION_NOT_FOUND',
        `No transaction with id ${missing.join(', ')}. Use the ids match_document_lines or query_transactions returned.`
      );
    }
    return { records, transactions };
  }

  private async findSameItem(record: NormalizedDetailInput): Promise<number | null> {
    const ids = record.transactions.map((link) => link.transactionId);
    const rows = await this.worker.query(TRANSACTION_DETAIL_QUERIES.findSameItem(ids.length), [
      record.kind,
      record.title,
      record.documentName ?? '',
      ...ids,
    ]);
    return rows.length > 0 ? Number(rows[0].id) : null;
  }

  // --- reading ---

  private async loadDetails(detailIds: readonly number[]): Promise<TransactionDetail[]> {
    const details: TransactionDetail[] = [];
    for (const chunk of chunks([...new Set(detailIds)], ID_CHUNK)) {
      const [rows, linkRows] = await Promise.all([
        this.worker.query(TRANSACTION_DETAIL_QUERIES.detailsByIds(chunk.length), chunk),
        this.worker.query(TRANSACTION_DETAIL_QUERIES.linksForDetails(chunk.length), chunk),
      ]);
      const linksByDetail = new Map<number, TransactionDetailLink[]>();
      for (const linkRow of linkRows) {
        const detailId = Number(linkRow.detail_id);
        linksByDetail.set(detailId, [...(linksByDetail.get(detailId) ?? []), mapToLink(linkRow)]);
      }
      for (const row of rows) {
        const links = linksByDetail.get(Number(row.id)) ?? [];
        // An item whose transactions are all gone is an orphan (swept when an item is removed); it is not shown.
        if (links.length > 0) {
          details.push(mapToTransactionDetail(row, links));
        }
      }
    }
    return details.sort((left, right) => left.id - right.id);
  }

  /** Every item that covers any of these transactions, each with all of its charges. */
  async listForTransactions(transactionIds: readonly number[]): Promise<TransactionDetail[]> {
    const ids = [...new Set(transactionIds.filter((id) => Number.isInteger(id) && id > 0))];
    if (ids.length === 0) {
      return [];
    }
    const detailIds: number[] = [];
    for (const chunk of chunks(ids, ID_CHUNK)) {
      const rows = await this.worker.query(TRANSACTION_DETAIL_QUERIES.detailIdsForTransactions(chunk.length), chunk);
      detailIds.push(...rows.map((row) => Number(row.detail_id)));
    }
    return detailIds.length === 0 ? [] : this.loadDetails(detailIds);
  }

  async get(detailId: number): Promise<TransactionDetail | null> {
    return (await this.loadDetails([detailId]))[0] ?? null;
  }

  /**
   * What a save would do, without writing: the items with their charges and
   * the amount check, which earlier item each would update, and where the
   * comment would be written. Throws what the save itself would throw.
   */
  async preview(inputs: unknown): Promise<TransactionDetailPreview[]> {
    const { records, transactions } = await this.resolve(inputs);
    const commented = new Set<number>();
    const previews: TransactionDetailPreview[] = [];
    for (const record of records) {
      const links = linksOf(record, transactions);
      const commentTargets = record.comment
        ? record.transactions
          .map((link) => link.transactionId)
          .filter((id) => !commented.has(id) && isEmptyComment((transactions.get(id) as TransactionRow).comment))
        : [];
      commentTargets.forEach((id) => commented.add(id));
      previews.push({
        id: 0,
        kind: record.kind,
        title: record.title,
        documentName: record.documentName,
        amount: record.amount,
        currency: record.currency,
        fields: record.fields,
        source: 'ai',
        createdAt: '',
        updatedAt: '',
        links,
        check: computeSumCheck(record.amount, record.currency, links),
        replacesId: await this.findSameItem(record),
        comment: record.comment,
        commentTargets,
      });
    }
    return previews;
  }

  // --- writing ---

  /**
   * Saves a batch of items, all or nothing. An item saved before (same kind,
   * title and document, sharing a transaction) is updated with the new fields
   * and the new set of charges. The comment is written only where a
   * transaction has none.
   */
  async saveMany(inputs: unknown, source: TransactionDetailSource = 'ai'): Promise<TransactionDetailSaveResult[]> {
    const { records, transactions } = await this.resolve(inputs);

    const results = await this.inTransaction(async () => {
      const saved: TransactionDetailSaveResult[] = [];
      for (const record of records) {
        const existingId = await this.findSameItem(record);
        let id: number;
        if (existingId === null) {
          const inserted = await this.worker.query(TRANSACTION_DETAIL_QUERIES.INSERT, [
            record.kind,
            record.title,
            record.documentName,
            record.amount,
            record.currency,
            record.detailsJson,
            source,
          ]);
          id = Number(inserted[0]?.id);
          if (!Number.isInteger(id) || id <= 0) {
            throw new Error('The item could not be saved');
          }
        } else {
          id = existingId;
          await this.worker.query(TRANSACTION_DETAIL_QUERIES.UPDATE, [record.amount, record.currency, record.detailsJson, source, id]);
          await this.worker.query(TRANSACTION_DETAIL_QUERIES.DELETE_LINKS_FOR_DETAIL, [id]);
        }
        for (const link of record.transactions) {
          await this.worker.query(TRANSACTION_DETAIL_QUERIES.INSERT_LINK, [id, link.transactionId, link.role]);
        }

        const commentsWritten: number[] = [];
        if (record.comment) {
          for (const link of record.transactions) {
            const written = await this.worker.query(TRANSACTION_DETAIL_QUERIES.SET_COMMENT_WHERE_EMPTY, [record.comment, link.transactionId]);
            if (written.length > 0) {
              commentsWritten.push(link.transactionId);
            }
          }
        }

        saved.push({
          id,
          created: existingId === null,
          kind: record.kind,
          title: record.title,
          transactionIds: record.transactions.map((link) => link.transactionId),
          check: computeSumCheck(record.amount, record.currency, linksOf(record, transactions)),
          commentsWritten,
        });
      }
      return saved;
    });

    log.info('Document details saved', {
      operation: 'saveMany',
      records: results.length,
      created: results.filter((result) => result.created).length,
      savedBy: source,
    });
    return results;
  }

  /**
   * Removes one item and its links. The transactions and their comments stay.
   * Leftovers of rows that went away without the cleanup helpers are swept
   * here, on the user's own action: a save by the assistant is recorded in the
   * AI change log, and a sweep inside it would count as the assistant's change
   * and come back with its undo.
   */
  async remove(detailId: number): Promise<void> {
    await this.inTransaction(async () => {
      await this.worker.query(TRANSACTION_DETAIL_QUERIES.DELETE_LINKS_FOR_DETAIL, [detailId]);
      await this.worker.query(TRANSACTION_DETAIL_QUERIES.DELETE, [detailId]);
      await this.sweepOrphans();
    });
  }

  // --- cleanup for rows that go away (plain statements: callers own the transaction) ---

  /** Before a transaction is deleted: its links go, and an item that covered nothing else. */
  async cleanupForDeletedTransaction(transactionId: number): Promise<void> {
    await this.worker.query(TRANSACTION_DETAIL_QUERIES.DELETE_DETAILS_ONLY_FOR_TRANSACTION, [transactionId, transactionId]);
    await this.worker.query(TRANSACTION_DETAIL_QUERIES.DELETE_LINKS_FOR_TRANSACTION, [transactionId]);
  }

  /** Before an import batch's rows are deleted (undo). */
  async cleanupForImportBatch(batchId: number): Promise<void> {
    await this.worker.query(TRANSACTION_DETAIL_QUERIES.DELETE_DETAILS_ONLY_FOR_BATCH, [batchId, batchId]);
    await this.worker.query(TRANSACTION_DETAIL_QUERIES.DELETE_LINKS_FOR_BATCH, [batchId]);
  }

  /** Removes links and items left behind by a path that deleted rows without the helpers above. */
  async sweepOrphans(): Promise<void> {
    await this.worker.query(TRANSACTION_DETAIL_QUERIES.DELETE_LINKS_WITHOUT_TRANSACTION);
    await this.worker.query(TRANSACTION_DETAIL_QUERIES.DELETE_LINKS_WITHOUT_DETAIL);
    await this.worker.query(TRANSACTION_DETAIL_QUERIES.DELETE_DETAILS_WITHOUT_LINKS);
  }
}
