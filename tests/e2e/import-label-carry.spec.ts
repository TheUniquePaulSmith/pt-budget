import fs from 'node:fs';
import path from 'node:path';

import { expect, test } from '@playwright/test';

import { bootstrapDatabase, runQueryAndReadFirstCell } from './helpers/bootstrap';
import {
  addStatementFiles,
  chooseImportAccount,
  closeImport,
  confirmReadingSettings,
  nextWizardStep,
  openImportWizard,
  readImportResult,
  runImport,
  startImport,
} from './helpers/importFlow';

/**
 * Labels carried forward (src/lib/labelCarry.ts): the import itself files
 * nothing, so a new row of a description the user has filed before takes that
 * category and company once the import is done. The sample household's
 * paychecks are Salary, so the next one is too; a shop nobody has filed stays
 * as it came.
 */

const ACCOUNT = 'Household Checking';
const PAYCHECK = 'CEDAR VALLEY PAYROLL DIRECT DEP';
const NEW_SHOP = 'QUILLFEATHER STATIONERS';
const PAYCHECK_AMOUNT = '2317.46';

/** Local calendar date as yyyy-MM-dd (same convention as src/lib/dateOnly.ts). */
function today(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/** "Category / Company" of the newest transaction that matches. */
const LABELS_OF = (where: string) =>
  `SELECT c.name || ' / ' || co.name FROM transactions t JOIN categories c ON c.id = t.category_id JOIN companies co ON co.id = t.company_id WHERE ${where} ORDER BY t.date DESC, t.id DESC LIMIT 1`;

test('an imported paycheck takes the category and company of the earlier ones', async ({ page }, testInfo) => {
  await bootstrapDatabase(page);

  // The household's paychecks are filed, all the same way.
  const filed = Number(
    await runQueryAndReadFirstCell(
      page,
      `SELECT COUNT(*) FROM transactions WHERE description = '${PAYCHECK}' AND category_id IS NOT NULL AND company_id IS NOT NULL`
    )
  );
  expect(filed).toBeGreaterThanOrEqual(2);
  const earlierLabels = await runQueryAndReadFirstCell(page, LABELS_OF(`t.description = '${PAYCHECK}'`));
  expect(earlierLabels).toMatch(/^Salary \/ /);

  const directory = testInfo.outputPath('statements');
  fs.mkdirSync(directory, { recursive: true });
  const statement = path.join(directory, 'checking-new-paycheck.csv');
  fs.writeFileSync(
    statement,
    ['Date,Description,Amount', `${today()},${PAYCHECK},${PAYCHECK_AMOUNT}`, `${today()},${NEW_SHOP},-18.25`].join('\r\n') + '\r\n'
  );

  await openImportWizard(page);
  await addStatementFiles(page, statement);
  expect(await startImport(page)).toBe('account');
  await chooseImportAccount(page, 0, ACCOUNT);
  await nextWizardStep(page, 'layout');
  await confirmReadingSettings(page);
  await nextWizardStep(page, 'review');
  await nextWizardStep(page, 'summary');
  await runImport(page);
  expect(await readImportResult(page)).toEqual({ inserted: 2, duplicates: 0 });

  // Done says what the import filed by itself.
  const carried = page.getByTestId('import-done-labels');
  await expect(carried).toContainText('took the category or company you gave earlier ones with the same description.');
  expect(Number(await carried.getAttribute('data-count'))).toBeGreaterThanOrEqual(1);
  await closeImport(page);

  // The new paycheck is filed like the ones before it; the new shop is not filed at all.
  expect(await runQueryAndReadFirstCell(page, LABELS_OF(`t.description = '${PAYCHECK}' AND t.amount = ${PAYCHECK_AMOUNT}`))).toBe(earlierLabels);
  expect(
    await runQueryAndReadFirstCell(page, `SELECT COUNT(*) FROM transactions WHERE description = '${NEW_SHOP}' AND category_id IS NULL`)
  ).toBe('1');
});
