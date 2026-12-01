import { expect, test } from '@playwright/test';

import {
  addAnthropicProfile,
  askAi,
  changeRow,
  confirmUndoDialog,
  hasToolResult,
  lastTurnText,
  mockAnthropic,
} from './helpers/anthropicMock';
import { bootstrapDatabase, runQueryAndReadFirstCell } from './helpers/bootstrap';

// A classification the assistant sends by transaction id is staged in the
// Automation tab for review. The staged entry shows the transaction it is
// about and the name of the trip, the user applies it, and the apply is a
// change that can be undone. The provider is mocked on the app's own origin.

test('a staged classification shows its transaction and trip, is applied from Automation and can be undone', async ({ page, context }) => {
  const target = { transactionId: 0, tripId: 0 };
  const mock = await mockAnthropic(context, {
    reply: (body) => {
      if (hasToolResult(body)) {
        return { text: 'It is staged in the Automation tab for you to approve.' };
      }
      if (lastTurnText(body).includes('Put that charge on the trip')) {
        return {
          toolCalls: [{
            id: 'toolu_stage',
            name: 'apply_transaction_classifications',
            input: {
              classifications: [{ transactionId: target.transactionId, tripId: target.tripId, confidence: 0.95, reason: 'Ride home after the trip' }],
            },
          }],
        };
      }
      return { text: 'Nothing to do.' };
    },
  });

  await page.setViewportSize({ width: 1700, height: 900 });
  await bootstrapDatabase(page);

  target.tripId = Number(await runQueryAndReadFirstCell(page, 'SELECT MIN(id) FROM trips'));
  const tripName = await runQueryAndReadFirstCell(page, `SELECT name FROM trips WHERE id = ${target.tripId}`);
  target.transactionId = Number(
    await runQueryAndReadFirstCell(page, "SELECT MAX(id) FROM transactions WHERE trip_id IS NULL AND type = 'expense'")
  );
  const description = await runQueryAndReadFirstCell(page, `SELECT description FROM transactions WHERE id = ${target.transactionId}`);
  expect(target.transactionId).toBeGreaterThan(0);
  expect(tripName).not.toBe('');

  await addAnthropicProfile(page, mock);
  await askAi(page, 'Put that charge on the trip.');
  // The tool is an update: it asks unless the user has allowed it, and in review mode it only stages.
  // Once something is staged the panel shows the Automation tab by itself.
  const consent = page.getByTestId('ai-consent-card');
  const ready = page.getByTestId('ai-classification-ready');
  await expect(consent.or(ready)).toBeVisible();
  if (await consent.isVisible()) {
    await consent.getByRole('button', { name: 'Allow once' }).click();
  }
  await expect(ready).toBeVisible();
  await expect(page.getByTestId('ai-tab-automation')).toHaveAttribute('aria-selected', 'true');
  expect(await runQueryAndReadFirstCell(page, `SELECT COALESCE(trip_id, 0) FROM transactions WHERE id = ${target.transactionId}`)).toBe('0');

  // The staged entry says which transaction it is, not only its number.
  const group = ready.getByTestId('ai-classification-group');
  await expect(group).toHaveCount(1);
  await expect(group).toContainText('1 transaction');
  await expect(group).not.toContainText(`#${target.transactionId}`);
  await expect(group.getByTestId('ai-classification-trip')).toHaveText(`Trip: ${tripName}`);
  await expect(group).toContainText('Suggested by AI: Ride home after the trip');
  await group.getByRole('button', { name: 'Show transactions' }).click();
  // The group is titled after the merchant, and the row under it is the transaction itself.
  await expect(group.getByRole('checkbox', { name: description, exact: true })).toBeChecked();
  await expect(group.getByText(description, { exact: true })).toHaveCount(2);

  // Applying it writes the trip, as one change of the AI change log.
  await page.getByRole('button', { name: 'Apply 1 transaction' }).click();
  await expect(ready).toHaveCount(0);
  expect(await runQueryAndReadFirstCell(page, `SELECT trip_id FROM transactions WHERE id = ${target.transactionId}`)).toBe(String(target.tripId));

  await page.getByTestId('ai-tab-changes').click();
  const change = changeRow(page, 'apply_transaction_classifications');
  await expect(change).toHaveCount(1);
  await expect(change).toContainText('Applied in Automation');
  await expect(change.getByTestId('ai-change-summary')).toContainText('Transactions: 1 changed');
  await change.getByRole('button', { name: 'Undo apply_transaction_classifications' }).click();
  await confirmUndoDialog(page);
  await expect(change).toHaveAttribute('data-status', 'undone');
  expect(await runQueryAndReadFirstCell(page, `SELECT COALESCE(trip_id, 0) FROM transactions WHERE id = ${target.transactionId}`)).toBe('0');
});
