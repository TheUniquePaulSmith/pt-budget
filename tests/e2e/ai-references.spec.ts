import { expect, test } from '@playwright/test';

import {
  addAnthropicProfile,
  allowToolOnce,
  askAi,
  changeRow,
  confirmUndoDialog,
  hasToolResult,
  lastToolName,
  lastTurnText,
  mockAnthropic,
  toolResultText,
} from './helpers/anthropicMock';
import { bootstrapDatabase, runQueryAndReadFirstCell } from './helpers/bootstrap';

// What the assistant names can be opened: a transaction written as #id and a
// trip written as a link become clickable, and the transaction's dialog has
// the row menu's actions in place. The trip tools read and change a trip
// behind a preview, and what they change can be undone. The provider is
// mocked on the app's own origin.

test('a transaction and a trip the assistant names open in place, with the row actions', async ({ page, context }) => {
  const target = { transactionId: 0, tripId: 0, tripName: '' };
  const mock = await mockAnthropic(context, {
    reply: () => ({
      text: `The ride is #${target.transactionId} on [${target.tripName}](trip:${target.tripId}). There is no #99999999.`,
    }),
  });

  await page.setViewportSize({ width: 1700, height: 900 });
  await bootstrapDatabase(page);

  target.transactionId = Number(
    await runQueryAndReadFirstCell(
      page,
      "SELECT MIN(id) FROM transactions WHERE trip_id IS NOT NULL AND type = 'expense' AND COALESCE(is_flagged, 0) = 0"
    )
  );
  expect(target.transactionId).toBeGreaterThan(0);
  target.tripId = Number(await runQueryAndReadFirstCell(page, `SELECT trip_id FROM transactions WHERE id = ${target.transactionId}`));
  target.tripName = await runQueryAndReadFirstCell(page, `SELECT name FROM trips WHERE id = ${target.tripId}`);
  const description = await runQueryAndReadFirstCell(page, `SELECT description FROM transactions WHERE id = ${target.transactionId}`);

  await addAnthropicProfile(page, mock);
  await askAi(page, 'Which charge was the ride?');

  // The id of a real transaction is something to click; a number that is no transaction stays text.
  const reference = page.getByTestId(`ai-reference-transaction-${target.transactionId}`);
  await expect(reference).toHaveText(`#${target.transactionId}`);
  await expect(page.getByText('There is no #99999999.')).toBeVisible();
  await expect(page.getByTestId('ai-reference-transaction-99999999')).toHaveCount(0);

  await reference.click();
  const summary = page.getByTestId('transaction-summary-dialog');
  await expect(summary.getByTestId('transaction-summary-description')).toHaveText(description);
  await expect(summary.getByTestId('transaction-summary-trip')).toHaveText(target.tripName);

  // The row menu's actions are there, in place, and act on this transaction.
  const actions = summary.getByTestId('transaction-actions-list');
  await expect(actions.getByRole('menuitem', { name: 'Set Category…' })).toBeVisible();
  await expect(actions.getByRole('menuitem', { name: 'Change Trip…' })).toBeVisible();
  await expect(actions.getByRole('menuitem', { name: 'Delete…' })).toBeVisible();
  await actions.getByRole('menuitem', { name: 'Flag for review' }).click();
  await expect(summary.getByText('Flagged', { exact: true })).toBeVisible();
  await expect(actions.getByRole('menuitem', { name: 'Remove flag' })).toBeVisible();

  await actions.getByTestId('row-action-edit-comment').click();
  await page.getByTestId('transaction-comment-input').fill('Ride to the airport');
  await page.getByTestId('transaction-comment-save').click();
  await expect(summary.getByTestId('transaction-summary-comment')).toHaveText('Ride to the airport');

  // From the transaction to its trip, and back through the trip's list.
  await summary.getByRole('button', { name: `Open trip ${target.tripName}` }).click();
  const tripSummary = page.getByTestId('trip-summary-dialog');
  await expect(tripSummary.getByRole('heading', { name: target.tripName })).toBeVisible();
  await expect(tripSummary.getByTestId('trip-summary-spent')).not.toBeEmpty();
  await tripSummary.getByTestId(`trip-summary-transaction-${target.transactionId}`).click();
  await expect(summary.getByTestId('transaction-summary-comment')).toHaveText('Ride to the airport');
  await summary.getByTestId('transaction-summary-close').click();
  await expect(summary).toHaveCount(0);

  // The trip the reply links to opens too.
  await page.getByTestId(`ai-reference-trip-${target.tripId}`).click();
  await expect(tripSummary.getByRole('heading', { name: target.tripName })).toBeVisible();
  await tripSummary.getByTestId('trip-summary-close').click();
  await expect(tripSummary).toHaveCount(0);

  expect(
    await runQueryAndReadFirstCell(page, `SELECT is_flagged || '|' || comment FROM transactions WHERE id = ${target.transactionId}`)
  ).toBe('1|Ride to the airport');
});

test('the assistant finds a charge missing from a trip, links it and marks it business, each behind a preview, and both can be undone', async ({ page, context }) => {
  const target = { transactionId: 0, tripId: 0, tripName: '' };
  const seen = { unmatched: '', tools: [] as string[] };
  const mock = await mockAnthropic(context, {
    reply: (body) => {
      if (hasToolResult(body)) {
        const tool = lastToolName(body);
        if (tool === 'get_unmatched_trip_transactions') {
          seen.unmatched = toolResultText(body);
          return {
            toolCalls: [{
              id: 'toolu_assign',
              name: 'assign_transactions_to_trip',
              input: { tripId: target.tripId, transactionIds: [target.transactionId] },
            }],
          };
        }
        if (tool === 'assign_transactions_to_trip') {
          return { text: `Linked #${target.transactionId} to [${target.tripName}](trip:${target.tripId}).` };
        }
        return { text: 'It now counts as business.' };
      }
      const text = lastTurnText(body);
      if (text.includes('missing')) {
        seen.tools = (body.tools ?? []).map((tool) => tool.name);
        return { toolCalls: [{ id: 'toolu_unmatched', name: 'get_unmatched_trip_transactions', input: { tripId: target.tripId } }] };
      }
      if (text.includes('business')) {
        return {
          toolCalls: [{
            id: 'toolu_split',
            name: 'set_trip_expense_split',
            input: { items: [{ transactionId: target.transactionId, share: 'business' }] },
          }],
        };
      }
      return { text: 'Nothing to do.' };
    },
  });

  await page.setViewportSize({ width: 1700, height: 900 });
  await bootstrapDatabase(page);

  // A trip on which a linked expense starts as personal, and a charge inside its dates that is on no trip.
  target.tripId = Number(
    await runQueryAndReadFirstCell(
      page,
      "SELECT MIN(id) FROM trips WHERE start_date IS NOT NULL AND end_date IS NOT NULL AND expense_mode <> 'business'"
    )
  );
  expect(target.tripId).toBeGreaterThan(0);
  target.tripName = await runQueryAndReadFirstCell(page, `SELECT name FROM trips WHERE id = ${target.tripId}`);
  target.transactionId = Number(
    await runQueryAndReadFirstCell(
      page,
      `SELECT MAX(t.id) FROM transactions t JOIN trips p ON p.id = ${target.tripId}
       WHERE t.trip_id IS NULL AND t.type = 'expense' AND t.amount < 0 AND t.date BETWEEN p.start_date AND p.end_date`
    )
  );
  expect(target.transactionId).toBeGreaterThan(0);
  const description = await runQueryAndReadFirstCell(page, `SELECT description FROM transactions WHERE id = ${target.transactionId}`);
  const tripOfTarget = () => runQueryAndReadFirstCell(page, `SELECT COALESCE(trip_id, 0) FROM transactions WHERE id = ${target.transactionId}`);
  const businessPart = () =>
    runQueryAndReadFirstCell(
      page,
      `SELECT COALESCE((SELECT CASE WHEN ABS(a.business_amount + t.amount) < 0.005 THEN 'whole charge' ELSE 'part' END
         FROM trip_expense_allocations a JOIN transactions t ON t.id = a.transaction_id
        WHERE a.transaction_id = ${target.transactionId}), 'none')`
    );

  await addAnthropicProfile(page, mock);
  await askAi(page, 'What is missing from the trip?');

  // Reading asks nothing; the link asks, and shows the transaction it is about.
  const assignCard = page.getByTestId('ai-consent-card');
  await expect(assignCard.getByTestId('ai-consent-preview')).toContainText(`This puts 1 transaction on the trip “${target.tripName}”:`);
  await expect(assignCard.getByTestId(`ai-consent-preview-transaction-${target.transactionId}`)).toContainText(description);
  await allowToolOnce(page, 'assign_transactions_to_trip');
  await expect(assignCard).toHaveCount(0);
  await expect(page.getByTestId(`ai-reference-transaction-${target.transactionId}`)).toBeVisible();
  expect(seen.tools).toEqual(expect.arrayContaining([
    'query_transactions', 'list_trips', 'get_trip_transactions', 'get_unmatched_trip_transactions',
    'assign_transactions_to_trip', 'set_trip_expense_split',
  ]));
  // The app's own search found the charge: it is inside the trip's dates and on no trip.
  expect(seen.unmatched).toContain(`"transactionId":${target.transactionId},`);
  expect(await tripOfTarget()).toBe(String(target.tripId));
  expect(await businessPart()).toBe('none');

  // The linked transaction opens from the reply and says which trip it is on now.
  await page.getByTestId(`ai-reference-transaction-${target.transactionId}`).click();
  const summary = page.getByTestId('transaction-summary-dialog');
  await expect(summary.getByTestId('transaction-summary-trip')).toHaveText(target.tripName);
  await summary.getByTestId('transaction-summary-close').click();

  await askAi(page, 'Mark it as business.');
  const splitCard = page.getByTestId('ai-consent-card');
  await expect(splitCard.getByTestId('ai-consent-preview')).toContainText('This sets how much of 1 trip expense is business:');
  await expect(splitCard.getByTestId(`ai-consent-preview-transaction-${target.transactionId}`)).toContainText(description);
  await expect(splitCard.getByTestId(`ai-consent-preview-transaction-${target.transactionId}`)).toContainText('Business: $');
  await allowToolOnce(page, 'set_trip_expense_split');
  await expect(page.getByText('It now counts as business.')).toBeVisible();
  expect(await businessPart()).toBe('whole charge');

  // Both writes are changes of the AI change log; undone newest first, the charge is back on no trip.
  await page.getByTestId('ai-tab-changes').click();
  const split = changeRow(page, 'set_trip_expense_split');
  await split.getByRole('button', { name: 'Undo set_trip_expense_split' }).click();
  await confirmUndoDialog(page);
  await expect(split).toHaveAttribute('data-status', 'undone');
  expect(await businessPart()).toBe('none');
  expect(await tripOfTarget()).toBe(String(target.tripId));

  await page.getByTestId('ai-tab-changes').click();
  const linked = changeRow(page, 'assign_transactions_to_trip');
  await linked.getByRole('button', { name: 'Undo assign_transactions_to_trip' }).click();
  await confirmUndoDialog(page);
  await expect(linked).toHaveAttribute('data-status', 'undone');
  expect(await tripOfTarget()).toBe('0');
});
