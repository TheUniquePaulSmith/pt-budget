import { expect, test } from '@playwright/test';

import { addAnthropicProfile, allowToolOnce, askAi, hasToolResult, mockAnthropic, toolResultText } from './helpers/anthropicMock';
import { bootstrapDatabase, runQueryAndReadFirstCell } from './helpers/bootstrap';

// The tools in the running app: the shipped pack's SQL on the worker's own
// SQLite, and several calls in one question where a later one needs what an
// earlier one created. The provider is mocked on the app's own origin.

test('the spending tools run, and a category made in a question can be used in the same question', async ({ page, context }) => {
  const results: string[] = [];
  let transactionId = 0;
  const mock = await mockAnthropic(context, {
    reply: (body) => {
      if (!hasToolResult(body)) {
        const range = { startDate: '2000-01-01', endDate: '2100-01-01' };
        return {
          toolCalls: [
            { id: 'toolu_months', name: 'monthly_totals', input: { months: 6 } },
            { id: 'toolu_categories', name: 'spend_by_category', input: range },
            { id: 'toolu_merchants', name: 'top_merchants', input: { ...range, limit: 3 } },
          ],
        };
      }
      const text = toolResultText(body);
      results.push(text);
      if (results.length === 1) {
        return { toolCalls: [{ id: 'toolu_create', name: 'create_category', input: { name: 'Beekeeping', type: 'expense' } }] };
      }
      if (results.length === 2) {
        const { categoryId } = JSON.parse(text) as { categoryId: number };
        return { toolCalls: [{ id: 'toolu_set', name: 'set_transaction_category', input: { transactionId, categoryId } }] };
      }
      if (results.length === 3) {
        return { toolCalls: [{ id: 'toolu_missing', name: 'set_transaction_note', input: { transactionId: 99999999, note: 'x' } }] };
      }
      return { text: 'All tools answered.' };
    },
  });

  await page.setViewportSize({ width: 1700, height: 900 });
  await bootstrapDatabase(page);
  transactionId = Number(await runQueryAndReadFirstCell(page, "SELECT MAX(id) FROM transactions WHERE type = 'expense'"));
  await addAnthropicProfile(page, mock);

  await askAi(page, 'How do we spend?');
  await allowToolOnce(page, 'create_category');
  await allowToolOnce(page, 'set_transaction_category');
  await allowToolOnce(page, 'set_transaction_note');
  await expect(page.getByText('All tools answered.')).toBeVisible();

  for (const name of ['monthly_totals', 'spend_by_category', 'top_merchants', 'create_category', 'set_transaction_category', 'set_transaction_note']) {
    await expect(page.getByTestId(`ai-tool-call-${name}`)).toHaveAttribute('data-status', 'completed');
  }

  const [months, categories, merchants] = results[0].split('\n').map((line) => JSON.parse(line) as { rows: Array<Record<string, unknown>>; returnedRows: number });
  expect(months.returnedRows).toBe(6);
  expect(Object.keys(months.rows[0])).toEqual(['month', 'income', 'expenses', 'net']);
  expect(categories.returnedRows).toBeGreaterThan(3);
  expect(merchants.returnedRows).toBe(3);
  expect(JSON.parse(results[3])).toMatchObject({ changes: 0 });

  expect(await runQueryAndReadFirstCell(page, `SELECT c.name FROM transactions t JOIN categories c ON c.id = t.category_id WHERE t.id = ${transactionId}`)).toBe('Beekeeping');
});
