import path from 'node:path';

import { expect, test } from '@playwright/test';

import { bootstrapDatabase, navigateToPage, runQueryAndReadFirstCell } from './helpers/bootstrap';
import {
  addStatementFiles,
  chooseImportAccount,
  closeImport,
  confirmReadingSettings,
  importStatementFile,
  nextWizardStep,
  openImportWizard,
  readImportResult,
  runImport,
  startImport,
  waitForWizardStep,
} from './helpers/importFlow';

// What an import recognises beyond an exact copy: a bank's "history" download
// words the same transactions differently, and a transfer's other side may
// not be imported yet. All files are synthetic.
const fixture = (name: string) => path.join(__dirname, 'fixtures', name);
const CHECKING = 'Household Checking';
const JOINT = 'Household Joint';
const SAVINGS = 'Rainy Day Savings';

test('keeps a transfer pending until its other side arrives, and leaves out rows worded differently', async ({ page }) => {
  await bootstrapDatabase(page);
  await importStatementFile(page, fixture('recognition-joint.csv'), { accountName: JOINT });
  expect(await importStatementFile(page, fixture('recognition-checking.csv'), { accountName: CHECKING })).toMatchObject({ inserted: 4 });

  // August found its other side in the joint account; December has none there yet.
  const december = "SELECT type || ':' || type_source || ':' || (transfer_group_id IS NOT NULL) FROM transactions WHERE amount = -3450 AND date = '2030-12-14'";
  expect(await runQueryAndReadFirstCell(page, december)).toBe('transfer:inferred:0');

  // The history download of the same account, first aimed at the wrong account.
  await openImportWizard(page);
  await addStatementFiles(page, fixture('recognition-checking-history.csv'));
  const step = await startImport(page);
  if (step === 'summary') {
    await page.getByTestId('import-review-details').click();
    await waitForWizardStep(page, 'account');
  }
  await chooseImportAccount(page, 0, SAVINGS);
  await nextWizardStep(page, 'layout');
  await confirmReadingSettings(page);
  await nextWizardStep(page, 'review');
  await expect(page.getByTestId('import-other-account')).toContainText('3 of the 4 rows for these dates are already in Household Checking');

  await page.getByTestId('import-other-account').getByRole('button', { name: 'Change account' }).click();
  await waitForWizardStep(page, 'account');
  await chooseImportAccount(page, 0, CHECKING);
  await nextWizardStep(page, 'layout');
  await confirmReadingSettings(page);
  await nextWizardStep(page, 'review');
  await expect(page.getByTestId('import-other-account')).toBeHidden();
  const likely = page.getByTestId('import-review-likely');
  await expect(likely.getByTestId('import-likely-row')).toHaveCount(3);
  await expect(likely).toContainText('Already imported as “ACME PAYROLL”');

  // Only the coffee is new.
  await nextWizardStep(page, 'summary');
  await expect(page.getByTestId('import-summary-likely')).toContainText('3 rows are left out');
  await expect(page.getByTestId('import-run')).toHaveText('Import 1 transaction');
  await runImport(page);
  expect(await readImportResult(page)).toEqual({ inserted: 1, duplicates: 3 });
  await closeImport(page);

  // The list says what the open transfer waits for, and the user may decide at any time.
  await navigateToPage(page, 'transactions');
  await page.getByTestId('type-review-banner').getByRole('button', { name: 'Review' }).click();
  const row = page.getByRole('row').filter({ hasText: 'Outside Transfer from Lakeside Bank' });
  const chip = row.getByTestId('indicator-transfer');
  await expect(chip).toHaveText('Pending transfer');
  await chip.hover();
  await expect(page.getByRole('tooltip')).toContainText('The other side is expected in Household Joint');
  await row.getByTitle('More Actions').click();
  await page.getByTestId('row-action-confirm-type').click();
  await expect(row).toBeHidden();
  expect(await runQueryAndReadFirstCell(page, december)).toBe('transfer:manual:0');
});
