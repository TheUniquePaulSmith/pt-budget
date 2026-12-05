import path from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { bootstrapDatabase, navigateToPage, runQueryAndReadFirstCell } from './helpers/bootstrap';
import {
  addStatementFiles,
  closeImport,
  confirmReadingSettings,
  nextWizardStep,
  openImportWizard,
  runImport,
  startImport,
} from './helpers/importFlow';

// Two weekly card payments (checking → Rewards Visa), one grocery charge and
// one merchant credit on the card. The account numbers are sample-data card
// numbers, so the import ties both values to their accounts: the checking
// card's full number is recognised (two sample cards end in 4821, so the last
// four alone would be ambiguous) and the Visa's unique last four, 9034, is an
// assumption the user confirms.
const TRANSFERS_CSV_PATH = path.join(__dirname, 'fixtures', 'sample-import-transfers.csv');
const CHECKING_ACCOUNT_NAME = 'Household Checking';

/** Walks the Import page with the transfers file up to "Things to check". */
async function reviewTransfersCsv(page: Page) {
  await openImportWizard(page);
  await addStatementFiles(page, TRANSFERS_CSV_PATH);
  expect(await startImport(page)).toBe('account');

  await expect(page.getByTestId('import-account-0')).toHaveAttribute('data-status', 'recognised');
  await expect(page.getByTestId('import-account-0-select')).toContainText(CHECKING_ACCOUNT_NAME);
  await expect(page.getByTestId('import-account-1')).toHaveAttribute('data-status', 'assumed');
  await expect(page.getByTestId('import-account-1-select')).toContainText('Rewards Visa');
  await page.getByTestId('import-account-1-confirm').click();

  await nextWizardStep(page, 'layout');
  await confirmReadingSettings(page);
  await nextWizardStep(page, 'review');
}

test('@smoke detects transfer pairs and a refund while importing a file, and lets the user confirm them', async ({ page }) => {
  await bootstrapDatabase(page);

  await reviewTransfersCsv(page);

  // Both card payments pair up (checking out ↔ card in, one day apart, transfer
  // wording on both sides); the lone merchant credit on the card is a refund.
  // The pairs are listed with their legs; both are checked by default.
  const transfers = page.getByTestId('import-review-transfers');
  await expect(transfers).toBeVisible();
  const pairs = transfers.getByTestId('import-transfer-pair');
  await expect(pairs).toHaveCount(2);
  await expect(pairs.first()).toContainText('PYMT BY FUNDS TRANSFER');
  await expect(pairs.first()).toContainText('PAYMENT - THANK YOU');
  await expect(transfers.getByRole('checkbox').first()).toBeChecked();
  await expect(transfers.getByTestId('import-refunds')).toHaveText('1 refund detected.');

  await nextWizardStep(page, 'summary');
  await expect(page.getByTestId('import-summary-transfers')).toHaveText(/2$/);
  await expect(page.getByTestId('import-run')).toHaveText('Import 6 transactions');
  await runImport(page);
  const result = page.getByTestId('import-result-0');
  await expect(result).toContainText('6 transactions imported');
  await expect(result).toContainText('2 transfers between your accounts');
  await expect(result).toContainText('1 refund detected');
  await closeImport(page);

  // Both legs of each payment are transfers sharing a group, in different accounts.
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM transactions WHERE description IN ('PYMT BY FUNDS TRANSFER', 'PAYMENT - THANK YOU') AND type = 'transfer' AND type_source = 'pair' AND transfer_group_id IS NOT NULL"
    )
  ).toBe('4');
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM transactions a JOIN transactions b ON b.transfer_group_id = a.transfer_group_id AND b.id > a.id WHERE a.account_id != b.account_id AND a.amount = -b.amount AND a.description IN ('PYMT BY FUNDS TRANSFER', 'PAYMENT - THANK YOU')"
    )
  ).toBe('2');
  // The card payments count as neither income nor spending...
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM transactions WHERE description = 'PAYMENT - THANK YOU' AND type = 'income'"
    )
  ).toBe('0');
  // ...the merchant credit is a refund, and the grocery charge stays an expense.
  expect(
    await runQueryAndReadFirstCell(page, "SELECT type || ':' || type_source FROM transactions WHERE description = 'Playwright Merchant Credit'")
  ).toBe('refund:inferred');
  expect(
    await runQueryAndReadFirstCell(page, "SELECT type || ':' || type_source FROM transactions WHERE description = 'Playwright Transfer Grocery Store'")
  ).toBe('expense:sign');

  // The Transactions page points at the automatically typed rows for review...
  await navigateToPage(page, 'transactions');
  const banner = page.getByTestId('type-review-banner');
  await expect(banner).toBeVisible();
  await expect(banner).toContainText('typed automatically');
  await banner.getByRole('button', { name: 'Review' }).click();
  await expect(page.getByRole('checkbox', { name: 'Needs type review' })).toBeChecked();

  // ...where the inferred refund carries a dashed "Refund?" chip and can be confirmed from its menu.
  // The card payments matched with full confidence, so they are not questions and are not listed.
  const refundRow = page.getByRole('row').filter({ has: page.getByText('Playwright Merchant Credit') }).first();
  await expect(refundRow).toBeVisible();
  await expect(refundRow.getByTestId('indicator-refund')).toHaveText(/Refund\?/);
  await expect(page.getByRole('row').filter({ has: page.getByText('PAYMENT - THANK YOU') })).toHaveCount(0);
  await refundRow.getByTitle('More Actions').click();
  await page.getByTestId('row-action-confirm-type').click();
  await expect(page.getByRole('menuitem', { name: /Confirm as Refund/ })).not.toBeVisible();

  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT type || ':' || type_locked || ':' || type_source FROM transactions WHERE description = 'Playwright Merchant Credit'"
    )
  ).toBe('refund:1:manual');

  // A certain transfer has a solid chip and nothing to confirm; its link dialog shows the
  // other leg (the checking side of the same payment), marked as linked and selected.
  await navigateToPage(page, 'transactions');
  const transferRow = page.getByRole('row').filter({ has: page.getByText('PAYMENT - THANK YOU') }).first();
  await expect(transferRow).toBeVisible();
  await expect(transferRow.getByTestId('indicator-transfer')).toHaveText('Transfer');
  await transferRow.getByTitle('More Actions').click();
  await expect(page.getByTestId('row-action-confirm-type')).toHaveCount(0);
  await page.getByTestId('row-action-link-transfer').click();
  const linkDialog = page.getByRole('dialog', { name: 'Link Transfer' });
  await expect(linkDialog).toContainText(`Linked to ${CHECKING_ACCOUNT_NAME}`);
  const linkedLeg = linkDialog
    .locator('[data-testid^="transfer-candidate-"]')
    .filter({ has: page.getByTestId('transfer-candidate-linked') });
  await expect(linkedLeg).toHaveCount(1);
  await expect(linkedLeg).toContainText('PYMT BY FUNDS TRANSFER');
  await expect(linkedLeg).toContainText('1 day earlier');
  await expect(linkedLeg.getByRole('radio')).toBeChecked();
  await expect(linkDialog.getByRole('button', { name: 'Link', exact: true })).toBeDisabled();
  await linkDialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(linkDialog).not.toBeVisible();
});

test('rules written after a transfer was paired take it over on the next auto-classification, which then has nothing new', async ({ page }) => {
  await bootstrapDatabase(page);

  // The pairs land first, typed by matching: no rule exists yet.
  await reviewTransfersCsv(page);
  await nextWizardStep(page, 'summary');
  await runImport(page);
  await closeImport(page);
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM transactions WHERE description = 'PYMT BY FUNDS TRANSFER' AND type_source = 'pair' AND transfer_group_id IS NOT NULL"
    )
  ).toBe('2');

  // Then the household writes a rule for the wording on the checking statement.
  await navigateToPage(page, 'transactions');
  await page.getByTestId('transactions-type-rules').click();
  const rulesDialog = page.getByRole('dialog', { name: 'Type Rules' });
  await rulesDialog.getByTestId('type-rules-add').click();
  const editor = page.getByRole('dialog', { name: 'Create Type Rule' });
  await editor.getByLabel('Description pattern').fill('PYMT BY FUNDS TRANSFER');
  await expect(editor.getByTestId('type-rule-preview')).toContainText('would apply to 2 existing transactions');
  await editor.getByRole('button', { name: 'Create Rule' }).click();
  await expect(editor).not.toBeVisible();
  await rulesDialog.getByRole('button', { name: 'Close' }).click();

  // The scan applies it to the rows the preview counted, although they were paired already...
  await page.getByTestId('transactions-auto-classify').click();
  const scanSummary = page.getByTestId('auto-classify-summary');
  await expect(scanSummary).toContainText(/2 typed by rules/);
  await scanSummary.getByRole('button', { name: 'Close' }).click();
  await expect(scanSummary).not.toBeVisible();

  // ...and a second run says what is in place instead of a row of zeros.
  await page.getByTestId('transactions-auto-classify').click();
  await expect(scanSummary).toContainText('nothing new to classify');
  await expect(scanSummary).toContainText(/\d+ linked transfers, \d+ transactions typed by your rules/);

  // The rule is the reason for the type now; the pairing is the one made at import.
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM transactions a JOIN transactions b ON b.transfer_group_id = a.transfer_group_id AND b.id != a.id WHERE a.description = 'PYMT BY FUNDS TRANSFER' AND a.type = 'transfer' AND a.type_source = 'rule' AND b.description = 'PAYMENT - THANK YOU'"
    )
  ).toBe('2');
});

test('applies a type rule created from the Transactions page on the next auto-classification', async ({ page }) => {
  await bootstrapDatabase(page);

  // A hand-entered expense whose description the rule will match.
  await page.getByRole('button', { name: 'Dashboard' }).click();
  await page.getByRole('button', { name: 'Add Transaction' }).first().click();
  const addDialog = page.getByRole('dialog', { name: 'Add New Transaction' });
  await addDialog.getByRole('textbox', { name: 'Description' }).fill('Playwright Zelle To Self 7731');
  await addDialog.getByRole('spinbutton', { name: 'Amount' }).fill('40');
  await addDialog.getByRole('combobox', { name: 'Account' }).click();
  await page.getByRole('option', { name: new RegExp(CHECKING_ACCOUNT_NAME, 'i') }).click();
  await addDialog.getByRole('button', { name: 'Add Transaction' }).click();
  await expect(addDialog).not.toBeVisible();

  await navigateToPage(page, 'transactions');
  await page.getByTestId('transactions-type-rules').click();
  const rulesDialog = page.getByRole('dialog', { name: 'Type Rules' });
  await expect(rulesDialog).toBeVisible();
  await rulesDialog.getByTestId('type-rules-add').click();

  const editor = page.getByRole('dialog', { name: 'Create Type Rule' });
  await editor.getByLabel('Description pattern').fill('Playwright Zelle To Self');
  // Transfer is the default type; the preview counts the row entered above.
  await expect(editor.getByTestId('type-rule-preview')).toContainText('would apply to 1 existing transaction');
  await editor.getByRole('button', { name: 'Create Rule' }).click();
  await expect(editor).not.toBeVisible();
  await expect(rulesDialog).toContainText('PLAYWRIGHT ZELLE TO SELF');
  await rulesDialog.getByRole('button', { name: 'Close' }).click();

  await page.getByTestId('transactions-auto-classify').click();
  const scanSummary = page.getByTestId('auto-classify-summary');
  await expect(scanSummary).toBeVisible();
  await expect(scanSummary).toContainText(/1 typed by rules/);

  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT type || ':' || type_source FROM transactions WHERE description = 'Playwright Zelle To Self 7731'"
    )
  ).toBe('transfer:rule');
  expect(
    await runQueryAndReadFirstCell(page, "SELECT COUNT(*) FROM classification_rules WHERE pattern = 'PLAYWRIGHT ZELLE TO SELF' AND type = 'transfer'")
  ).toBe('1');
});
