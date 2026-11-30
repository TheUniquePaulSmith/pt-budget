/**
 * Tools that keep what a document says about transactions. The model reads a
 * receipt or a report line and passes the facts as key / value fields together
 * with the transactions the item covers; the app stores them
 * (`databaseServiceTransactionDetails.ts`), checks the item's amount against
 * the sum of those charges itself, and shows the result as readable metadata
 * on the transactions. Saving asks the user first, with a preview of exactly
 * what will be stored.
 */
import type { AiDatabaseToolContext, AiToolExecutor, AiToolPreviewer } from '@/lib/aiDatabaseTools';
import { WELL_KNOWN_DETAIL_FIELD_KEYS } from '@/lib/transactionDetails';
import type { AiToolDefinition } from '@/types/aiTools';
import {
  TRANSACTION_DETAIL_FIELD_TYPES,
  TRANSACTION_DETAIL_KINDS,
  TRANSACTION_DETAIL_LIMITS,
  type TransactionDetail,
  type TransactionDetailSaveResult,
} from '@/types/transactionDetails';

/** Transactions one read may ask about. */
export const MAX_DETAIL_LOOKUP_TRANSACTIONS = 200;

const saveDocumentDetailsTool: AiToolDefinition = {
  name: 'save_document_details',
  description:
    `Save what a document says about transactions, so it can be read later on the transaction itself. One record per document item: one receipt, or one line of an expense report. Link the record to EVERY transaction the item covers: a ride whose fare and tip were charged separately is one record with two transactions (roles "Fare" and "Tip"). Use transaction ids that match_document_lines or query_transactions returned; never guess an id. Do not save subtotal or total lines. Put each fact into fields as a key and a value, with a snake_case key; prefer these keys when they fit: ${WELL_KNOWN_DETAIL_FIELD_KEYS.join(', ')}. Money is a plain number with type "money", a date is YYYY-MM-DD with type "date", a date and time is YYYY-MM-DDTHH:MM with type "datetime". The app, not you, compares each record's amount with the sum of its transactions and returns sumMatches and difference: report a mismatch to the user as it is, do not adjust numbers to make it fit. The user sees a preview and has to allow the save. Saving an item again (same kind, title and document) updates it.`,
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      records: {
        type: 'array',
        description: `The items to save, at most ${TRANSACTION_DETAIL_LIMITS.maxRecords} per call. All of them are saved, or none.`,
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            kind: {
              type: 'string',
              enum: [...TRANSACTION_DETAIL_KINDS],
              description: '"purchase_receipt" for a receipt or invoice of one purchase, "expense_report_line" for one line of an expense report, "other" for anything else.',
            },
            title: { type: 'string', description: 'A short name for the item, such as "CityRide to the airport" or "Hotel, 3 nights".' },
            documentName: { type: ['string', 'null'], description: 'File name of the attachment the item was read from.' },
            amount: { type: ['number', 'null'], description: 'The item\'s amount on the document: positive for money spent, negative for a credit. Leave out when the document gives none.' },
            currency: { type: ['string', 'null'], description: 'ISO 4217 code of that amount, for example USD.' },
            fields: {
              type: 'array',
              description: `The facts, at most ${TRANSACTION_DETAIL_LIMITS.maxFields}. Short values; no long free text.`,
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  key: { type: 'string', description: 'snake_case name of the fact, such as pickup, dropoff, tip.' },
                  label: { type: ['string', 'null'], description: 'Display label, only for a key that is not in the preferred list.' },
                  value: { type: ['string', 'number'], description: 'The value: a plain number for money and number, ISO for date and datetime, text otherwise.' },
                  type: { type: ['string', 'null'], enum: [...TRANSACTION_DETAIL_FIELD_TYPES, null] as unknown as Array<string | number>, description: 'Defaults to text (number for a numeric value).' },
                },
                required: ['key', 'value'],
              },
            },
            transactions: {
              type: 'array',
              description: 'Every transaction the item covers.',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  transactionId: { type: 'integer' },
                  role: { type: ['string', 'null'], description: 'What part of the item this charge is, such as "Fare" or "Tip", when there are several.' },
                },
                required: ['transactionId'],
              },
            },
            comment: { type: ['string', 'null'], description: 'Optional one line for the transactions\' comment. It is written only where a transaction has no comment yet.' },
          },
          required: ['kind', 'title', 'transactions'],
        },
      },
    },
    required: ['records'],
  },
  crud: 'update',
  group: 'Documents',
  consentDefault: 'ask',
  source: 'builtin',
  enabled: true,
};

const getTransactionDetailsTool: AiToolDefinition = {
  name: 'get_transaction_details',
  description:
    'Read the document details saved for transactions: the items from receipts and expense reports that cover them, with their fields, every charge of each item and whether the item\'s amount equals the sum of its charges. Use it before saving, to see what is already there, and to answer questions about a trip, a ride or a purchase from what was saved.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      transactionIds: {
        type: 'array',
        description: `Ids of the transactions, at most ${MAX_DETAIL_LOOKUP_TRANSACTIONS}.`,
        items: { type: 'integer' },
      },
    },
    required: ['transactionIds'],
  },
  crud: 'read',
  group: 'Documents',
  consentDefault: 'always',
  source: 'builtin',
  enabled: true,
};

function requireRecords(args: Record<string, unknown>): unknown {
  if (!Array.isArray(args.records)) {
    throw new Error('save_document_details needs records: a list of items to save');
  }
  return args.records;
}

function requireCapability<T>(capability: T | undefined, toolName: string): T {
  if (!capability) {
    throw new Error(`${toolName} is not available in this context`);
  }
  return capability;
}

function describeSaved(saved: TransactionDetailSaveResult) {
  return {
    detailId: saved.id,
    title: saved.title,
    created: saved.created,
    transactionIds: saved.transactionIds,
    documentAmount: saved.check.documentAmount,
    linkedTotal: saved.check.linkedTotal,
    difference: saved.check.difference,
    sumMatches: saved.check.sumMatches,
    commentsWritten: saved.commentsWritten,
  };
}

function describeDetail(detail: TransactionDetail) {
  return {
    detailId: detail.id,
    kind: detail.kind,
    title: detail.title,
    documentName: detail.documentName,
    amount: detail.amount,
    currency: detail.currency,
    fields: detail.fields,
    transactions: detail.links.map((link) => ({
      transactionId: link.transactionId,
      role: link.role,
      date: link.date,
      description: link.description,
      amount: link.amount,
      currency: link.currency,
    })),
    linkedTotal: detail.check.linkedTotal,
    difference: detail.check.difference,
    sumMatches: detail.check.sumMatches,
    savedAt: detail.updatedAt,
  };
}

export const DETAIL_TOOL_DEFINITIONS: AiToolDefinition[] = [saveDocumentDetailsTool, getTransactionDetailsTool];

export const DETAIL_TOOL_EXECUTORS: Record<string, AiToolExecutor> = {
  save_document_details: async (args, context) => {
    const save = requireCapability(context.saveDocumentDetails, 'save_document_details');
    const saved = await save(requireRecords(args));
    const mismatches = saved.filter((record) => record.check.sumMatches === false).length;
    return {
      result: {
        saved: saved.length,
        created: saved.filter((record) => record.created).length,
        updated: saved.filter((record) => !record.created).length,
        records: saved.map(describeSaved),
        ...(mismatches > 0
          ? { warning: `${mismatches} of the saved items do not equal the sum of their transactions (sumMatches false). Tell the user the difference for each; a charge may be missing from the item or linked by mistake.` }
          : {}),
      },
    };
  },

  get_transaction_details: async (args, context: AiDatabaseToolContext) => {
    const read = requireCapability(context.getTransactionDetails, 'get_transaction_details');
    const ids = Array.isArray(args.transactionIds)
      ? [...new Set(args.transactionIds.filter((id): id is number => typeof id === 'number' && Number.isInteger(id) && id > 0))]
      : [];
    if (ids.length === 0) {
      throw new Error('transactionIds must list at least one transaction id');
    }
    if (ids.length > MAX_DETAIL_LOOKUP_TRANSACTIONS) {
      throw new Error(`transactionIds lists ${ids.length} transactions; ask for at most ${MAX_DETAIL_LOOKUP_TRANSACTIONS} at a time`);
    }
    const details = await read(ids);
    const covered = new Set(details.flatMap((detail) => detail.links.map((link) => link.transactionId)));
    return {
      result: {
        details: details.map(describeDetail),
        transactionsWithoutDetails: ids.filter((id) => !covered.has(id)),
      },
    };
  },
};

/** What a save would store, for the consent card. A record the save would refuse is refused here already. */
export const DETAIL_TOOL_PREVIEWERS: Record<string, AiToolPreviewer> = {
  save_document_details: async (args, context) => {
    const preview = context.previewDocumentDetails;
    if (!preview) {
      return null;
    }
    return { type: 'documentDetails', records: await preview(requireRecords(args)) };
  },
};
