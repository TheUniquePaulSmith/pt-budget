import { describe, expect, it, vi } from 'vitest';

import type { AiDatabaseToolContext } from '@/lib/aiDatabaseTools';
import { WELL_KNOWN_DETAIL_FIELD_KEYS } from '@/lib/transactionDetails';
import type { TransactionDetail, TransactionDetailPreview, TransactionDetailSaveResult } from '@/types/transactionDetails';

import { BUILTIN_TOOL_DEFINITIONS, getBuiltinToolExecutor, getBuiltinToolPreviewer } from './builtinTools';
import { DETAIL_TOOL_DEFINITIONS, DETAIL_TOOL_EXECUTORS, DETAIL_TOOL_PREVIEWERS, MAX_DETAIL_LOOKUP_TRANSACTIONS } from './detailTools';
import { composeToolRegistry } from './toolRegistry';
import { validateToolArguments } from './toolSchema';

const context = (overrides: Partial<AiDatabaseToolContext> = {}) => overrides as AiDatabaseToolContext;

const check = (overrides: Partial<TransactionDetailSaveResult['check']> = {}) => ({
  documentAmount: 34.12,
  documentCurrency: 'USD',
  linkedTotal: 34.12,
  linkedCurrency: 'USD',
  difference: 0,
  sumMatches: true,
  ...overrides,
});

const records = [{
  kind: 'purchase_receipt',
  title: 'CityRide to the airport',
  amount: 34.12,
  fields: [{ key: 'tip', value: 6, type: 'money' }],
  transactions: [{ transactionId: 1, role: 'Fare' }, { transactionId: 2, role: 'Tip' }],
}];

describe('document detail tools', () => {
  it('are built-in tools: saving asks first, reading never does', () => {
    const registry = composeToolRegistry();
    expect(registry.getTool('save_document_details')).toMatchObject({ crud: 'update', consent: 'ask', enabled: true, group: 'Documents', source: 'builtin' });
    expect(registry.getTool('get_transaction_details')).toMatchObject({ crud: 'read', consent: 'always', enabled: true });
    expect(BUILTIN_TOOL_DEFINITIONS).toEqual(expect.arrayContaining(DETAIL_TOOL_DEFINITIONS));
    expect(getBuiltinToolExecutor('save_document_details')).toBe(DETAIL_TOOL_EXECUTORS.save_document_details);
    expect(getBuiltinToolPreviewer('save_document_details')).toBe(DETAIL_TOOL_PREVIEWERS.save_document_details);
    expect(getBuiltinToolPreviewer('get_transaction_details')).toBeUndefined();
  });

  it('tells the model which field keys to prefer, and the declared schema accepts a typical call', () => {
    const [save] = DETAIL_TOOL_DEFINITIONS;
    for (const key of WELL_KNOWN_DETAIL_FIELD_KEYS) {
      expect(save.description).toContain(key);
    }
    expect(validateToolArguments(save.inputSchema, { records })).toEqual([]);
    expect(validateToolArguments(save.inputSchema, { records: [{ ...records[0], kind: 'receipt' }] })).not.toEqual([]);
  });
});

describe('save_document_details', () => {
  it('hands the records to the app and reports what the app worked out', async () => {
    const saved: TransactionDetailSaveResult[] = [
      { id: 7, created: true, kind: 'purchase_receipt', title: 'CityRide to the airport', transactionIds: [1, 2], check: check(), commentsWritten: [1] },
      { id: 3, created: false, kind: 'expense_report_line', title: 'Ground transport', transactionIds: [1], check: check({ linkedTotal: 28.12, difference: 6, sumMatches: false }), commentsWritten: [] },
    ];
    const saveDocumentDetails = vi.fn(async () => saved);

    const outcome = await DETAIL_TOOL_EXECUTORS.save_document_details({ records }, context({ saveDocumentDetails }));

    expect(saveDocumentDetails).toHaveBeenCalledWith(records);
    expect(outcome.result).toEqual({
      saved: 2,
      created: 1,
      updated: 1,
      records: [
        { detailId: 7, title: 'CityRide to the airport', created: true, transactionIds: [1, 2], documentAmount: 34.12, linkedTotal: 34.12, difference: 0, sumMatches: true, commentsWritten: [1] },
        { detailId: 3, title: 'Ground transport', created: false, transactionIds: [1], documentAmount: 34.12, linkedTotal: 28.12, difference: 6, sumMatches: false, commentsWritten: [] },
      ],
      warning: expect.stringContaining('1 of the saved items do not equal the sum of their transactions'),
    });
  });

  it('has no warning when every item adds up', async () => {
    const saveDocumentDetails = vi.fn(async (): Promise<TransactionDetailSaveResult[]> => [
      { id: 7, created: true, kind: 'other', title: 'Note', transactionIds: [1], check: check({ documentAmount: null, difference: null, sumMatches: null }), commentsWritten: [] },
    ]);
    const outcome = await DETAIL_TOOL_EXECUTORS.save_document_details({ records }, context({ saveDocumentDetails }));
    expect(outcome.result).not.toHaveProperty('warning');
  });

  it('refuses a call without records, and says so where saving is not available', async () => {
    const saveDocumentDetails = vi.fn();
    await expect(DETAIL_TOOL_EXECUTORS.save_document_details({}, context({ saveDocumentDetails }))).rejects.toThrow(
      'save_document_details needs records: a list of items to save'
    );
    expect(saveDocumentDetails).not.toHaveBeenCalled();
    await expect(DETAIL_TOOL_EXECUTORS.save_document_details({ records }, context())).rejects.toThrow(
      'save_document_details is not available in this context'
    );
  });

  it('previews through the app, passing its refusal on', async () => {
    const preview = [{ id: 0, title: 'CityRide to the airport' }] as TransactionDetailPreview[];
    const previewDocumentDetails = vi.fn(async () => preview);

    await expect(DETAIL_TOOL_PREVIEWERS.save_document_details({ records }, context({ previewDocumentDetails }))).resolves.toEqual({
      type: 'documentDetails',
      records: preview,
    });
    expect(previewDocumentDetails).toHaveBeenCalledWith(records);

    previewDocumentDetails.mockRejectedValueOnce(new Error('No transaction with id 404.'));
    await expect(DETAIL_TOOL_PREVIEWERS.save_document_details({ records }, context({ previewDocumentDetails }))).rejects.toThrow('No transaction with id 404.');
    // Nothing to preview with: the card falls back to the raw arguments.
    await expect(DETAIL_TOOL_PREVIEWERS.save_document_details({ records }, context())).resolves.toBeNull();
  });
});

describe('get_transaction_details', () => {
  const detail: TransactionDetail = {
    id: 7,
    kind: 'purchase_receipt',
    title: 'CityRide to the airport',
    documentName: 'ride-receipt.pdf',
    amount: 34.12,
    currency: 'USD',
    fields: [{ key: 'tip', value: 6, type: 'money' }],
    source: 'ai',
    createdAt: '2026-11-30 10:00:00',
    updatedAt: '2026-11-30 10:05:00',
    links: [
      { transactionId: 1, role: 'Fare', date: '2026-03-09', description: 'CITYRIDE TRIP', amount: -28.12, currency: 'USD', accountId: 1 },
      { transactionId: 2, role: 'Tip', date: '2026-03-10', description: 'CITYRIDE TIP', amount: -6, currency: 'USD', accountId: 1 },
    ],
    check: check(),
  };

  it('returns the saved items and names the transactions that have none', async () => {
    const getTransactionDetails = vi.fn(async () => [detail]);

    const outcome = await DETAIL_TOOL_EXECUTORS.get_transaction_details({ transactionIds: [2, 9, 2] }, context({ getTransactionDetails }));

    expect(getTransactionDetails).toHaveBeenCalledWith([2, 9]);
    expect(outcome.result).toEqual({
      details: [{
        detailId: 7,
        kind: 'purchase_receipt',
        title: 'CityRide to the airport',
        documentName: 'ride-receipt.pdf',
        amount: 34.12,
        currency: 'USD',
        fields: [{ key: 'tip', value: 6, type: 'money' }],
        transactions: [
          { transactionId: 1, role: 'Fare', date: '2026-03-09', description: 'CITYRIDE TRIP', amount: -28.12, currency: 'USD' },
          { transactionId: 2, role: 'Tip', date: '2026-03-10', description: 'CITYRIDE TIP', amount: -6, currency: 'USD' },
        ],
        linkedTotal: 34.12,
        difference: 0,
        sumMatches: true,
        savedAt: '2026-11-30 10:05:00',
      }],
      transactionsWithoutDetails: [9],
    });
  });

  it('needs ids, and not too many at once', async () => {
    const getTransactionDetails = vi.fn(async () => []);
    await expect(DETAIL_TOOL_EXECUTORS.get_transaction_details({ transactionIds: [] }, context({ getTransactionDetails }))).rejects.toThrow(
      'transactionIds must list at least one transaction id'
    );
    await expect(DETAIL_TOOL_EXECUTORS.get_transaction_details({ transactionIds: ['1', 1.5, -2] }, context({ getTransactionDetails }))).rejects.toThrow(
      'transactionIds must list at least one transaction id'
    );
    const tooMany = Array.from({ length: MAX_DETAIL_LOOKUP_TRANSACTIONS + 1 }, (_unused, index) => index + 1);
    await expect(DETAIL_TOOL_EXECUTORS.get_transaction_details({ transactionIds: tooMany }, context({ getTransactionDetails }))).rejects.toThrow(
      `transactionIds lists ${MAX_DETAIL_LOOKUP_TRANSACTIONS + 1} transactions; ask for at most ${MAX_DETAIL_LOOKUP_TRANSACTIONS} at a time`
    );
    expect(getTransactionDetails).not.toHaveBeenCalled();
  });
});
