import { describe, expect, it, vi } from 'vitest';
import type { ChatCompletionToolCall } from '@wllama/wllama/esm';

import { executeAiDatabaseToolCall, type AiDatabaseToolContext } from './aiDatabaseTools';

function createToolCall(name: string, args: unknown): ChatCompletionToolCall {
  return {
    id: `call-${name}`,
    type: 'function',
    function: {
      name,
      arguments: JSON.stringify(args),
    },
  };
}

function createContext(overrides: Partial<AiDatabaseToolContext> = {}): AiDatabaseToolContext {
  return {
    executeCustomQuery: vi.fn().mockResolvedValue([{ id: 1 }]),
    applyTransactionClassifications: vi.fn().mockResolvedValue({ appliedCount: 1, transactionIds: [1] }),
    categories: [],
    companies: [],
    projects: [],
    trips: [],
    writeMode: 'review',
    ...overrides,
  };
}

describe('executeAiDatabaseToolCall', () => {
  it('runs bounded SELECT queries through the safe query function', async () => {
    const context = createContext();

    const result = await executeAiDatabaseToolCall(
      createToolCall('query_transactions', {
        sql: 'SELECT id FROM transactions ORDER BY id DESC',
        maxRows: 5,
      }),
      context
    );

    expect(result.toolCall.status).toBe('completed');
    expect(context.executeCustomQuery).toHaveBeenCalledWith(
      'SELECT * FROM (SELECT id FROM transactions ORDER BY id DESC) LIMIT 5',
      10000
    );
  });

  it('rejects mutation SQL before it reaches the database', async () => {
    const context = createContext();

    const result = await executeAiDatabaseToolCall(
      createToolCall('query_transactions', { sql: 'UPDATE transactions SET category_id = 1' }),
      context
    );

    expect(result.toolCall.status).toBe('failed');
    expect(context.executeCustomQuery).not.toHaveBeenCalled();
  });

  it('stages classification writes in review mode', async () => {
    const context = createContext({ writeMode: 'review' });

    const result = await executeAiDatabaseToolCall(
      createToolCall('apply_transaction_classifications', {
        classifications: [
          { transactionId: 1, categoryName: 'Groceries', categoryType: 'expense' },
        ],
      }),
      context
    );

    expect(result.toolCall.status).toBe('completed');
    expect(result.classificationSuggestions).toHaveLength(1);
    expect(context.applyTransactionClassifications).not.toHaveBeenCalled();
  });

  it('applies classification writes in auto-apply mode', async () => {
    const context = createContext({ writeMode: 'autoApply' });

    const result = await executeAiDatabaseToolCall(
      createToolCall('apply_transaction_classifications', {
        classifications: [
          { transactionId: 1, categoryName: 'Groceries', categoryType: 'expense' },
        ],
      }),
      context
    );

    expect(result.toolCall.status).toBe('completed');
    expect(context.applyTransactionClassifications).toHaveBeenCalledWith([
      { transactionId: 1, categoryName: 'Groceries', categoryType: 'expense' },
    ]);
  });
});

describe('suggest_transaction_classifications', () => {
  const stamp = { created_at: '2026-01-01', updated_at: '2026-01-01' };
  const categories = [
    { id: 1, name: 'Groceries', type: 'expense' as const, color: '#000', ...stamp },
    { id: 2, name: 'Dining', type: 'expense' as const, color: '#000', ...stamp },
  ];
  const companies = [{ id: 10, name: 'Kroger', ...stamp }];

  function queryBySql(sql: string) {
    if (sql.includes('FROM merchant_rules')) return Promise.resolve([]);
    if (sql.includes('GROUP BY description, type, category_id, company_id')) {
      return Promise.resolve([
        { description: 'KROGER #512 SL', type: 'expense', category_id: 1, company_id: 10, occurrences: 2 },
      ]);
    }
    return Promise.resolve([
      { id: 7, date: '2026-11-02', amount: -54.1, description: 'KROGER #847 SL', type: 'expense', category_id: null, company_id: null, account_currency: 'USD' },
      { id: 8, date: '2026-11-01', amount: -30, description: 'TST* CAMPFIRE BREWING', type: 'expense', category_id: null, company_id: null, account_currency: 'USD' },
    ]);
  }

  it('stages app matches and hands unmatched merchants back to the model', async () => {
    const context = createContext({ executeCustomQuery: vi.fn(queryBySql), categories, companies });

    const result = await executeAiDatabaseToolCall(createToolCall('suggest_transaction_classifications', {}), context);
    const payload = JSON.parse(result.content);

    expect(result.classificationSuggestions).toHaveLength(2);
    expect(result.classificationSuggestions[0]).toMatchObject({ transactionId: 7, categoryId: 1, companyId: 10, source: 'history' });
    expect(result.classificationSuggestions[1]).toMatchObject({ transactionId: 8, source: undefined });
    expect(payload).toMatchObject({
      stagedForReview: 2,
      matchedByTheApp: 1,
      needsCategory: [{ merchant: 'CAMPFIRE BREWING', transactionIds: [8], categoryType: 'expense' }],
      availableCategories: { expense: ['Groceries', 'Dining'], income: [] },
    });
    expect(context.applyTransactionClassifications).not.toHaveBeenCalled();
  });

  it('stages the model\'s proposals for the transactions it names', async () => {
    const executeCustomQuery = vi.fn(queryBySql);
    const context = createContext({ executeCustomQuery, categories, companies, writeMode: 'autoApply' });

    const result = await executeAiDatabaseToolCall(
      createToolCall('suggest_transaction_classifications', {
        proposals: [{ transactionIds: [8, 404], categoryName: 'Dining', companyName: 'Campfire Brewing', reason: 'Brewery' }],
      }),
      context
    );
    const payload = JSON.parse(result.content);

    expect(executeCustomQuery.mock.calls[0][0]).toContain('WHERE t.id IN (8, 404)');
    expect(result.classificationSuggestions.find((suggestion) => suggestion.transactionId === 8)).toMatchObject({
      categoryId: 2,
      companyName: 'Campfire Brewing',
      source: 'model',
    });
    expect(payload).toMatchObject({ unknownTransactionIds: [404] });
    // Staging only, even in auto-apply mode.
    expect(context.applyTransactionClassifications).not.toHaveBeenCalled();
  });

  it('reports invalid proposals to the model', async () => {
    const result = await executeAiDatabaseToolCall(
      createToolCall('suggest_transaction_classifications', { proposals: [{ transactionIds: [8] }] }),
      createContext()
    );

    expect(result.toolCall.status).toBe('failed');
    expect(result.classificationSuggestions).toEqual([]);
  });
});
