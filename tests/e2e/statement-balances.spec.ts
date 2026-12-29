import path from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { bootstrapDatabase, navigateToPage, reloadAndUnlock, runQueryAndReadFirstCell } from './helpers/bootstrap';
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

// Statement balances (schema v12): the ending balance of a bank statement is
// entered on the Accounts page or captured by an import, anchors the
// account's current balance, and is checked against the statement before it
// and the transactions between them.

// The sample household's Household Checking already carries six monthly statements; Household Joint has none.
const ENTERED_ACCOUNT = 'Household Joint';
const IMPORT_ACCOUNT = 'Household Checking';
// One checking statement for the account ending in 4821, with a closing
// balance (LEDGERBAL) of 4231.25. Dated 2030, like every import fixture.
const OFX_FIXTURE = path.join(__dirname, 'fixtures', 'sample-import.ofx');

const isoDay = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

/** The last day of the month `monthsBack` months before this one. */
function monthEnd(monthsBack: number): string {
  const now = new Date();
  return isoDay(new Date(now.getFullYear(), now.getMonth() - monthsBack + 1, 0));
}

const usd = (value: number) => `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Accounts page with the account selected; resolves with its Statement balances section. */
async function openStatementBalances(page: Page, accountName: string) {
  await navigateToPage(page, 'accounts');
  const layout = page.getByTestId('accounts-master-detail');
  await layout.getByRole('grid').getByRole('row').filter({ hasText: accountName }).first().click();
  const form = page.getByTestId('account-detail-form');
  await expect(form.getByTestId('account-detail-title')).toHaveText(accountName);
  return { form, section: form.getByTestId('account-statement-balances') };
}

test('two statement balances reconcile an account, and a difference opens the transactions of the period', async ({ page }) => {
  await bootstrapDatabase(page);
  const earlier = monthEnd(2);
  const later = monthEnd(1);
  const periodWhere = `t.account_id = (SELECT id FROM accounts WHERE name = '${ENTERED_ACCOUNT}') AND t.date > '${earlier}' AND t.date <= '${later}'`;
  const periodSum = Number(
    await runQueryAndReadFirstCell(page, `SELECT printf('%.2f', COALESCE(SUM(t.amount), 0)) FROM transactions t WHERE ${periodWhere}`)
  );
  const periodCount = Number(await runQueryAndReadFirstCell(page, `SELECT COUNT(*) FROM transactions t WHERE ${periodWhere}`));
  expect(periodCount).toBeGreaterThan(0);
  const startBalance = 1000;
  const endBalance = Math.round((startBalance + periodSum) * 100) / 100;

  const { form, section } = await openStatementBalances(page, ENTERED_ACCOUNT);
  const rows = section.locator('[data-testid^="statement-row-"]');
  const add = async (date: string, balance: number) => {
    await section.getByTestId('add-statement-button').click();
    await section.getByTestId('statement-add-date').fill(date);
    await section.getByTestId('statement-add-balance').fill(balance.toFixed(2));
    await section.getByRole('button', { name: 'Save new statement balance' }).click();
    await expect(section.getByTestId('statement-add-row')).toHaveCount(0);
  };

  await test.step('the newest statement becomes where the balance counts from', async () => {
    await expect(section).toContainText('No statement balances yet.');
    await add(earlier, startBalance);
    await expect(rows).toHaveCount(1);
    await expect(form.getByTestId('account-balance-basis')).toContainText('Statement balance on');
  });

  await test.step('a second statement that adds up reads as reconciled', async () => {
    await add(later, endBalance);
    await expect(rows).toHaveCount(2);
    // Newest first.
    await expect(rows.first()).toContainText(usd(endBalance));
    await expect(rows.first().locator('[data-testid^="statement-check-"]')).toHaveText('Reconciled');
    await expect(form.getByTestId('account-balance-reconciliation')).toContainText('Reconciled with the statement of');
  });

  await test.step('a second balance for the same day is refused in words', async () => {
    await section.getByTestId('add-statement-button').click();
    await section.getByTestId('statement-add-date').fill(later);
    await section.getByTestId('statement-add-balance').fill('1');
    await section.getByRole('button', { name: 'Save new statement balance' }).click();
    await expect(section.getByTestId('statement-error')).toHaveText(
      'This account already has a balance for that date. Edit that one instead.'
    );
    await section.getByRole('button', { name: 'Cancel new statement balance' }).click();
  });

  await test.step('a statement that does not add up says by how much and shows the period', async () => {
    await rows.first().getByRole('button', { name: 'Edit statement balance' }).click();
    await section.getByTestId('statement-edit-balance').fill((endBalance + 37.2).toFixed(2));
    await section.getByRole('button', { name: 'Save statement balance', exact: true }).click();
    const check = rows.first().locator('[data-testid^="statement-check-"]');
    await expect(check).toHaveText('Off by $37.20');
    await expect(form.getByTestId('account-balance-reconciliation')).toContainText('are off by $37.20');

    await check.click();
    const dialog = page.getByTestId('statement-period-dialog');
    await expect(dialog.getByTestId('statement-period-start')).toContainText(usd(startBalance));
    await expect(dialog.getByTestId('statement-period-expected')).toContainText(usd(endBalance));
    await expect(dialog.getByTestId('statement-period-result')).toContainText(
      'The statement shows $37.20 more than these transactions add up to.'
    );
    const periodRows = dialog.locator('[data-testid^="statement-period-row-"]');
    await expect(periodRows).toHaveCount(periodCount);
    // The running balance ends on what the transactions add up to.
    await expect(periodRows.last()).toContainText(usd(endBalance));
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toHaveCount(0);
  });

  await test.step('the balances are stored as entered and survive a reload', async () => {
    expect(
      await runQueryAndReadFirstCell(
        page,
        `SELECT GROUP_CONCAT(s.as_of_date || ' ' || printf('%.2f', s.balance) || ' ' || s.source, ', ') FROM (SELECT * FROM account_balance_snapshots ORDER BY as_of_date) s JOIN accounts a ON a.id = s.account_id WHERE a.name = '${ENTERED_ACCOUNT}'`
      )
    ).toBe(`${earlier} ${startBalance.toFixed(2)} manual, ${later} ${(endBalance + 37.2).toFixed(2)} manual`);
    await reloadAndUnlock(page);
    const reopened = await openStatementBalances(page, ENTERED_ACCOUNT);
    await expect(reopened.section.locator('[data-testid^="statement-row-"]')).toHaveCount(2);
  });

  await test.step('deleting the newest one moves the anchor back', async () => {
    const reopened = await openStatementBalances(page, ENTERED_ACCOUNT);
    const current = reopened.section.locator('[data-testid^="statement-row-"]');
    await current.first().getByRole('button', { name: 'Delete statement balance' }).click();
    await page.getByTestId('statement-delete-confirm').click();
    await expect(current).toHaveCount(1);
    // The statement that is left stands on the account's opening balance; the 37.20 went with the one deleted.
    await expect(current.first()).toContainText(usd(startBalance));
    await expect(reopened.form.getByTestId('account-balance-basis')).toContainText('Statement balance on');
    await expect(reopened.form.getByTestId('account-balance-reconciliation')).not.toContainText('$37.20');
  });
});

test('an import captures the closing balance of its statement, and undoing the import removes it', async ({ page }) => {
  await bootstrapDatabase(page);
  const captured = `SELECT COALESCE(GROUP_CONCAT(printf('%.2f', balance) || ' ' || as_of_date), 'none') FROM account_balance_snapshots WHERE source = 'import'`;

  await test.step('the sample household starts with statements that reconcile', async () => {
    const { form, section } = await openStatementBalances(page, IMPORT_ACCOUNT);
    const rows = section.locator('[data-testid^="statement-row-"]');
    await expect(rows).toHaveCount(6);
    // The newest two are a month apart, well inside the rows the test database holds.
    await expect(rows.first().locator('[data-testid^="statement-check-"]')).toHaveText('Reconciled');
    await expect(form.getByTestId('account-balance-reconciliation')).toContainText('Reconciled with the statement of');
  });

  await test.step('the Summary shows the balance the file carries and lets the user correct it', async () => {
    await openImportWizard(page);
    await addStatementFiles(page, OFX_FIXTURE);
    if ((await startImport(page)) === 'account') {
      await chooseImportAccount(page, 0, IMPORT_ACCOUNT);
      await nextWizardStep(page, 'layout');
      await confirmReadingSettings(page);
      await nextWizardStep(page, 'review');
      await nextWizardStep(page, 'summary');
    }
    const closing = page.getByTestId('import-summary-closing');
    await expect(closing.getByTestId('import-summary-closing-balance')).toHaveValue('4,231.25');
    await expect(closing).toContainText('From the file');
    // The fixture's 2030 closing date has not come: it counts as today.
    await expect(closing.getByTestId('import-summary-closing-date')).toHaveValue(isoDay(new Date()));

    await closing.getByTestId('import-summary-closing-balance').fill('4000');
    await expect(closing).not.toContainText('From the file');
  });

  await test.step('the import saves it as a statement balance of the account', async () => {
    await runImport(page);
    expect((await readImportResult(page)).inserted).toBe(3);
    await closeImport(page);
    expect(await runQueryAndReadFirstCell(page, captured)).toBe(`4000.00 ${isoDay(new Date())}`);

    const { section } = await openStatementBalances(page, IMPORT_ACCOUNT);
    const row = section.locator('[data-testid^="statement-row-"]').first();
    await expect(row).toContainText('$4,000.00');
    await expect(row).toContainText('Imported from sample-import.ofx');
  });

  await test.step('undoing the import takes the balance back', async () => {
    await navigateToPage(page, 'import');
    await page.getByTestId('import-view-manage').click();
    const history = page.getByTestId('import-history-row').filter({ hasText: 'sample-import.ofx' });
    await history.getByRole('button', { name: 'Undo this import' }).click();
    await page.getByRole('dialog', { name: 'Undo this import?' }).getByTestId('import-undo-confirm').click();
    await expect(history).toHaveCount(0);
    // The Import page is full-screen: leave it to reach the SQL page.
    await closeImport(page);
    expect(await runQueryAndReadFirstCell(page, captured)).toBe('none');
  });
});

test('the reconciliation overview shows every account by month and takes a missing balance', async ({ page }) => {
  await bootstrapDatabase(page);
  const accountId = await runQueryAndReadFirstCell(page, `SELECT id FROM accounts WHERE name = '${ENTERED_ACCOUNT}'`);
  const earlier = monthEnd(2);
  const later = monthEnd(1);
  const periodSum = Number(
    await runQueryAndReadFirstCell(
      page,
      `SELECT printf('%.2f', COALESCE(SUM(amount), 0)) FROM transactions WHERE account_id = ${accountId} AND date > '${earlier}' AND date <= '${later}'`
    )
  );
  await navigateToPage(page, 'accounts');
  await page.getByTestId('accounts-view-reconciliation').click();
  const overview = page.getByTestId('account-reconciliation');
  const dialog = page.getByTestId('statement-entry-dialog');
  const enter = async (date: string, balance: number) => {
    const year = date.slice(0, 4);
    const picker = overview.getByRole('combobox', { name: 'Year' });
    if ((await picker.textContent()) !== year) {
      await picker.click();
      await page.getByRole('option', { name: year }).click();
    }
    await overview.getByTestId(`reconciliation-cell-${accountId}-${date.slice(0, 7)}`).click();
    await expect(dialog.getByTestId('statement-entry-date')).toHaveValue(date);
    // Ready to type: the date is already proposed.
    await expect(dialog.getByTestId('statement-entry-balance')).toBeFocused();
    await dialog.getByTestId('statement-entry-balance').fill(balance.toFixed(2));
    await dialog.getByTestId('statement-entry-save').click();
    await expect(dialog).toHaveCount(0);
    return overview.getByTestId(`reconciliation-cell-${accountId}-${date.slice(0, 7)}`);
  };

  await enter(earlier, 1000);
  const checked = await enter(later, 1000 + periodSum + 12.5);
  await expect(checked).toHaveAttribute('data-status', 'difference');
  await expect(checked).toContainText('$12.50');
  await checked.click();
  await expect(page.getByTestId('statement-period-result')).toContainText('The statement shows $12.50 more');
  await page.getByTestId('statement-period-dialog').getByRole('button', { name: 'Close' }).click();

  // The arrow leads to the account, where the same statement is listed.
  await overview.getByRole('button', { name: `Open ${ENTERED_ACCOUNT}` }).click();
  await expect(page.getByTestId('account-detail-title')).toHaveText(ENTERED_ACCOUNT);
  await expect(page.getByTestId('account-statement-balances')).toContainText('Off by $12.50');
});
