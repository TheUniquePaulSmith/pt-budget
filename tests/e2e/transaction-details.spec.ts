import fs from 'node:fs';
import path from 'node:path';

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
import { bootstrapDatabase, navigateToPage, runQueryAndReadFirstCell } from './helpers/bootstrap';
import { importStatementFile } from './helpers/importFlow';

// What the assistant reads from a receipt and an expense report is saved onto
// the transactions it covers: one item linked to both charges of a ride (fare
// and tip). The user sees what will be stored before allowing it, the app
// checks the sums itself, and the save can be undone. The provider is mocked on
// the app's own origin and the files are synthetic. Afterwards the details
// are read on the Transactions page: an indicator on both rows, the dialog
// behind it and the row menu, and one item removed by hand.

const ACCOUNT = 'Household Checking';
const FARE = 'CITYRIDE TRIP 8842';
const TIP = 'CITYRIDE TIP 8842';
const COMMENT = 'CityRide to the airport (fare + tip)';

function writeStatement(directory: string): string {
  fs.mkdirSync(directory, { recursive: true });
  const file = path.join(directory, 'card-march.csv');
  const lines = [
    'Date,Description,Amount',
    `2026-03-09,${FARE},-28.12`,
    `2026-03-10,${TIP},-6.00`,
    '2026-03-10,HARBORLIGHT TRATTORIA,-96.40',
  ];
  fs.writeFileSync(file, `${lines.join('\r\n')}\r\n`);
  return file;
}

const pdf = (name: string, text: string) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from(`%PDF-1.4\n% ${text}\n`) });

test('document details are previewed, saved onto every charge they cover, shown on the transactions and can be undone', async ({ page, context }, testInfo) => {
  const ids = { fare: 0, tip: 0 };
  const mock = await mockAnthropic(context, {
    reply: (body) => {
      if (hasToolResult(body)) {
        return { text: toolResultText(body).includes('"error"') ? 'That could not be saved.' : `Saved with ${lastToolName(body)}.` };
      }
      const prompt = lastTurnText(body);
      if (prompt.includes('Save what the documents say')) {
        return {
          toolCalls: [{
            id: 'toolu_save',
            name: 'save_document_details',
            input: {
              records: [
                {
                  kind: 'purchase_receipt',
                  title: 'CityRide to the airport',
                  documentName: 'ride-receipt.pdf',
                  amount: 34.12,
                  currency: 'USD',
                  fields: [
                    { key: 'pickup', value: '500 Howard St' },
                    { key: 'dropoff', value: 'SFO Terminal 2' },
                    { key: 'pickup_time', value: '2026-03-09T18:42', type: 'datetime' },
                    { key: 'fare', value: 28.12, type: 'money' },
                    { key: 'tip', value: 6, type: 'money' },
                  ],
                  transactions: [{ transactionId: ids.fare, role: 'Fare' }, { transactionId: ids.tip, role: 'Tip' }],
                  comment: COMMENT,
                },
                {
                  kind: 'expense_report_line',
                  title: 'Ground transport',
                  documentName: 'expense-report.pdf',
                  amount: 40,
                  currency: 'USD',
                  fields: [{ key: 'report_id', value: 'ER-2291' }, { key: 'line_number', value: 4 }],
                  transactions: [{ transactionId: ids.fare }, { transactionId: ids.tip }],
                },
              ],
            },
          }],
        };
      }
      if (prompt.includes('Save it for charge 999999')) {
        return {
          toolCalls: [{
            id: 'toolu_bad',
            name: 'save_document_details',
            input: { records: [{ kind: 'other', title: 'Unknown charge', fields: [], transactions: [{ transactionId: 999999 }] }] },
          }],
        };
      }
      return { text: 'Nothing to do.' };
    },
  });

  await page.setViewportSize({ width: 1700, height: 900 });
  await bootstrapDatabase(page);
  expect(await importStatementFile(page, writeStatement(testInfo.outputPath('statements')), { accountName: ACCOUNT })).toEqual({
    inserted: 3,
    duplicates: 0,
  });
  ids.fare = Number(await runQueryAndReadFirstCell(page, `SELECT id FROM transactions WHERE description = '${FARE}'`));
  ids.tip = Number(await runQueryAndReadFirstCell(page, `SELECT id FROM transactions WHERE description = '${TIP}'`));
  expect(ids.fare).toBeGreaterThan(0);
  expect(ids.tip).toBeGreaterThan(0);

  await addAnthropicProfile(page, mock);
  await page.getByTestId('ai-tab-chat').click();
  await page.getByTestId('ai-attachment-input').setInputFiles([
    pdf('ride-receipt.pdf', 'CityRide fare 28.12 tip 6.00 total 34.12'),
    pdf('expense-report.pdf', 'Ground transport 40.00'),
  ]);
  await askAi(page, 'Save what the documents say onto the ride charges.');

  // The consent card says in words what will be stored, with the app's own check of the sums.
  const card = page.getByTestId('ai-consent-card');
  const preview = card.getByTestId('ai-consent-preview');
  await expect(preview).toContainText('This saves 2 document items on the transactions they cover:');
  const [receipt, reportLine] = [preview.getByTestId('transaction-details-card').nth(0), preview.getByTestId('transaction-details-card').nth(1)];
  await expect(receipt).toContainText('CityRide to the airport');
  await expect(receipt).toContainText('From ride-receipt.pdf');
  await expect(receipt.getByTestId('transaction-details-field-pickup')).toHaveText('500 Howard St');
  await expect(receipt.getByTestId('transaction-details-field-tip')).toHaveText('$6.00');
  await expect(receipt.getByTestId(`transaction-details-link-${ids.fare}`)).toContainText(`${FARE} · Fare`);
  await expect(receipt.getByTestId(`transaction-details-link-${ids.tip}`)).toContainText(`${TIP} · Tip`);
  await expect(receipt.getByTestId('transaction-details-check')).toHaveAttribute('data-check', 'matches');
  await expect(receipt.getByTestId('ai-consent-preview-comment')).toContainText('Also sets the comment of 2 transactions that have none');
  // The report line says 40.00 for charges of 34.12: shown before anything is saved.
  await expect(reportLine.getByTestId('transaction-details-check')).toHaveAttribute('data-check', 'short');
  await expect(reportLine.getByTestId('transaction-details-check')).toContainText('$34.12: $5.88 less than the amount on the document.');
  // With files attached, a change can only be allowed one at a time.
  await expect(card.getByTestId('ai-consent-once-only')).toBeVisible();
  expect(await runQueryAndReadFirstCell(page, 'SELECT COUNT(*) FROM transaction_details')).toBe('0');

  await page.getByTestId('ai-tab-chat').click();
  await allowToolOnce(page, 'save_document_details');
  await expect(page.getByText('Saved with save_document_details.')).toBeVisible();

  // One item per document line, each linked to both charges; the comment went onto both.
  expect(await runQueryAndReadFirstCell(page, 'SELECT COUNT(*) FROM transaction_details')).toBe('2');
  expect(await runQueryAndReadFirstCell(page, 'SELECT COUNT(*) FROM transaction_detail_links')).toBe('4');
  expect(await runQueryAndReadFirstCell(page, `SELECT COUNT(*) FROM transactions WHERE comment = '${COMMENT}'`)).toBe('2');
  expect(await runQueryAndReadFirstCell(
    page,
    `SELECT json_extract(details_json, '$.fields[0].key') || '=' || json_extract(details_json, '$.fields[0].value') FROM transaction_details WHERE kind = 'purchase_receipt'`
  )).toBe('pickup=500 Howard St');

  // The model got the app's verdict on the sums, not its own.
  const afterSave = mock.messageRequests.find((body) => hasToolResult(body) && lastToolName(body) === 'save_document_details');
  const result = toolResultText(afterSave!);
  expect(result).toContain('"saved":2');
  expect(result).toContain('"sumMatches":true');
  expect(result).toContain('"difference":5.88');
  expect(result).toContain('1 of the saved items do not equal the sum of their transactions');

  // On the Transactions page both charges carry the indicator; it opens what was saved.
  await navigateToPage(page, 'transactions');
  await page.getByRole('textbox', { name: 'Search' }).fill('CITYRIDE');
  const fareRow = page.getByRole('row').filter({ hasText: FARE });
  const tipRow = page.getByRole('row').filter({ hasText: TIP });
  await expect(fareRow.getByTestId('indicator-details')).toBeVisible();
  await expect(tipRow.getByTestId('indicator-details')).toBeVisible();
  await expect(tipRow).toContainText(COMMENT);

  await tipRow.getByTestId('indicator-details').click();
  const dialog = page.getByTestId('transaction-details-dialog');
  await expect(dialog.getByTestId('transaction-details-subject')).toContainText(TIP);
  await expect(dialog.getByTestId('transaction-details-card')).toHaveCount(2);
  const savedReceipt = dialog.getByTestId('transaction-details-card').filter({ hasText: 'CityRide to the airport' });
  // Readable values, not the stored ones: a label per key, the time as a time.
  await expect(savedReceipt).toContainText('Pickup time');
  await expect(savedReceipt.getByTestId('transaction-details-field-pickup_time')).toContainText('6:42');
  await expect(savedReceipt.getByTestId('transaction-details-field-fare')).toHaveText('$28.12');
  await expect(savedReceipt.getByTestId(`transaction-details-link-${ids.tip}`)).toContainText('this transaction');
  await expect(savedReceipt.getByTestId(`transaction-details-link-${ids.fare}`)).toContainText(`${FARE} · Fare`);
  await expect(savedReceipt.getByTestId('transaction-details-check')).toHaveAttribute('data-check', 'matches');
  await dialog.getByTestId('transaction-details-close').click();
  await expect(dialog).toHaveCount(0);

  // The row menu of the other charge opens the same items.
  await fareRow.getByTitle('More Actions').click();
  await page.getByTestId('row-action-document-details').click();
  await expect(dialog.getByTestId('transaction-details-subject')).toContainText(FARE);
  await expect(dialog.getByTestId('transaction-details-card')).toHaveCount(2);
  await dialog.getByTestId('transaction-details-close').click();
  await expect(dialog).toHaveCount(0);

  // A save that cannot work goes back to the model without bothering the user.
  await askAi(page, 'Save it for charge 999999 as well.');
  await expect(page.getByText('That could not be saved.')).toBeVisible();
  await expect(page.getByTestId('ai-consent-card')).toHaveCount(0);
  const refused = mock.messageRequests.filter((body) => hasToolResult(body)).pop();
  expect(toolResultText(refused!)).toContain('No transaction with id 999999');
  expect(await runQueryAndReadFirstCell(page, 'SELECT COUNT(*) FROM transaction_details')).toBe('2');

  // The save is one change: undoing it takes the items, the links and the comments back.
  await page.getByTestId('ai-tab-changes').click();
  const change = changeRow(page, 'save_document_details');
  await expect(change).toHaveCount(1);
  await expect(change.getByTestId('ai-change-summary')).toContainText('Document details: 2 added');
  await expect(change.getByTestId('ai-change-summary')).toContainText('Document links: 4 added');
  await expect(change.getByTestId('ai-change-summary')).toContainText('Transactions: 2 changed');
  await change.getByRole('button', { name: 'Undo save_document_details' }).click();
  await confirmUndoDialog(page);
  await expect(change).toHaveAttribute('data-status', 'undone');
  expect(await runQueryAndReadFirstCell(page, 'SELECT COUNT(*) FROM transaction_details')).toBe('0');
  expect(await runQueryAndReadFirstCell(page, 'SELECT COUNT(*) FROM transaction_detail_links')).toBe('0');
  expect(await runQueryAndReadFirstCell(page, `SELECT COUNT(*) FROM transactions WHERE comment = '${COMMENT}'`)).toBe('0');
  // The rows no longer carry the indicator, and the row menu no longer offers the details.
  await navigateToPage(page, 'transactions');
  await page.getByRole('textbox', { name: 'Search' }).fill('CITYRIDE');
  await expect(fareRow).toHaveCount(1);
  await expect(page.getByTestId('indicator-details')).toHaveCount(0);
  await fareRow.getByTitle('More Actions').click();
  await expect(page.getByTestId('row-action-edit-comment')).toBeVisible();
  await expect(page.getByTestId('row-action-document-details')).toHaveCount(0);
  await page.keyboard.press('Escape');

  // Saved again, one of the two items is removed by hand; the other stays on both rows.
  await askAi(page, 'Save what the documents say onto the ride charges.');
  await allowToolOnce(page, 'save_document_details');
  await expect(page.getByText('Saved with save_document_details.')).toHaveCount(2);
  await expect(tipRow.getByTestId('indicator-details')).toBeVisible();
  await tipRow.getByTestId('indicator-details').click();
  await expect(dialog.getByTestId('transaction-details-card')).toHaveCount(2);
  await dialog.getByRole('button', { name: 'Remove Ground transport' }).click();
  await page.getByTestId('transaction-details-remove-confirm').click();
  await expect(dialog.getByTestId('transaction-details-card')).toHaveCount(1);
  await expect(dialog).toContainText('CityRide to the airport');
  await dialog.getByTestId('transaction-details-close').click();
  await expect(fareRow.getByTestId('indicator-details')).toBeVisible();
  expect(await runQueryAndReadFirstCell(page, 'SELECT kind FROM transaction_details')).toBe('purchase_receipt');
  expect(await runQueryAndReadFirstCell(page, 'SELECT COUNT(*) FROM transaction_detail_links')).toBe('2');
});
