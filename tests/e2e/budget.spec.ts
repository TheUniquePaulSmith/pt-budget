import { expect, test } from '@playwright/test';

import { bootstrapDatabase, runQueryAndReadFirstCell } from './helpers/bootstrap';

function currentMonthKey() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

test('creates a budget plan and reports over/under across month, quarter, and year views', async ({ page }) => {
  await bootstrapDatabase(page, { sampleDataTransactionLimit: 500 });

  await page.getByRole('button', { name: 'Budget', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Budget', exact: true })).toBeVisible();

  // Create (or update) the plan effective this month.
  await page.getByRole('button', { name: 'Manage Plan' }).click();
  const planDialog = page.getByRole('dialog', { name: 'Budget Plan' });
  await planDialog.getByLabel('Total Amount').fill('2500');
  await planDialog.getByRole('button', { name: 'Save' }).click();
  await expect(planDialog).not.toBeVisible();

  // The status panel reflects the saved plan with an over/under chip.
  await expect(page.getByText('Budget Status')).toBeVisible();
  await expect(page.getByText('$2,500.00').first()).toBeVisible();
  await expect(page.getByText(/(left|over)$/).first()).toBeVisible();

  // History shows previous months with over/under (or no plan) chips.
  await expect(page.getByText('History')).toBeVisible();
  await expect(page.getByText(new RegExp(`${currentMonthKey()}: .*(under|over)$`)).first()).toBeVisible();

  // Quarter and year viewpoints roll up the monthly budgets.
  await page.getByRole('button', { name: 'Quarter' }).click();
  await expect(page.getByText(/^\d{4}-Q[1-4]$/).first()).toBeVisible();
  await expect(page.getByText('Budget Status')).toBeVisible();

  await page.getByRole('button', { name: 'Year' }).click();
  await expect(page.getByText(String(new Date().getFullYear()), { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Budget Status')).toBeVisible();

  // Persisted through the worker (upsert keeps a single row per month).
  const planCount = Number(
    await runQueryAndReadFirstCell(
      page,
      `SELECT COUNT(*) AS count FROM budget_plans WHERE effective_month = '${currentMonthKey()}';`
    )
  );
  expect(planCount).toBe(1);
});

test('adds a recurring salary income source that feeds expected income', async ({ page }) => {
  await bootstrapDatabase(page, { sampleDataTransactionLimit: 500 });

  await page.getByRole('button', { name: 'Budget', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Budget', exact: true })).toBeVisible();

  await expect(page.getByRole('heading', { name: 'Income Sources' })).toBeVisible();
  await page.getByRole('button', { name: 'Add', exact: true }).click();

  const incomeDialog = page.getByRole('dialog', { name: 'Add Income Source' });
  await incomeDialog.getByLabel('Name').fill('Playwright Salary');
  await incomeDialog.getByLabel('Net pay per paycheck').fill('1234');
  await incomeDialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(incomeDialog).not.toBeVisible();

  await expect(page.getByText('Playwright Salary')).toBeVisible();

  const sourceCount = Number(
    await runQueryAndReadFirstCell(
      page,
      `SELECT COUNT(*) AS count FROM income_sources WHERE name = 'Playwright Salary' AND kind = 'recurring_salary';`
    )
  );
  expect(sourceCount).toBe(1);
});

test('sets up a split direct deposit and shows the matched paychecks of a salary', async ({ page }) => {
  await bootstrapDatabase(page, { sampleDataTransactionLimit: 500 });
  await page.getByRole('button', { name: 'Budget', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Income Sources' })).toBeVisible();

  // The sample salary is split three ways and its paychecks are matched on load.
  const avery = page.getByTestId('income-source-row').filter({ hasText: 'Avery salary' });
  await expect(avery.getByTestId('income-source-splits')).toContainText('Rest to Household Checking');
  await expect(avery.getByText(/^Last paycheck /)).toBeVisible();

  // A new salary: three deposit lines, one remainder.
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add Income Source' });
  await dialog.getByLabel('Name').fill('Split Salary');
  await dialog.getByLabel('Net pay per paycheck').fill('3200');
  const rows = dialog.getByTestId('income-split-row');
  const chooseAccount = async (index: number, name: RegExp) => {
    await rows.nth(index).getByRole('combobox').first().click();
    await page.getByRole('option', { name }).first().click();
  };
  const chooseAllocation = async (index: number, name: string) => {
    await rows.nth(index).getByRole('combobox').nth(1).click();
    await page.getByRole('option', { name, exact: true }).click();
  };
  await dialog.getByTestId('income-split-add').click();
  await chooseAccount(0, /^Household Checking/);
  await dialog.getByTestId('income-split-add').click();
  await chooseAccount(1, /^Rainy Day Savings/);
  await rows.nth(1).getByLabel('Amount').fill('500');
  await dialog.getByTestId('income-split-add').click();
  await chooseAccount(2, /^Household Joint/);
  await chooseAllocation(2, 'Remainder');
  await expect(dialog.getByTestId('income-split-errors')).toContainText('Only one account can get the remainder.');
  await expect(dialog.getByRole('button', { name: 'Add', exact: true })).toBeDisabled();
  await chooseAllocation(2, 'Percent of net pay');
  await rows.nth(2).getByLabel('Percent').fill('10');
  await expect(dialog.getByTestId('income-split-preview')).toContainText('On a $3,200.00 paycheck:');
  await expect(dialog.getByTestId('income-split-preview')).toContainText('$2,380.00 → Household Checking');

  await dialog.getByTestId('income-rule-pattern').fill('Split Salary Payroll RBR2611');
  await dialog.getByTestId('income-rule-add').click();
  await expect(dialog.getByTestId('income-rule-chip')).toHaveText('Starts with: SPLIT SALARY PAYROLL');
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(dialog).not.toBeVisible();

  const saved = page.getByTestId('income-source-row').filter({ hasText: 'Split Salary' });
  await expect(saved.getByTestId('income-source-splits')).toContainText('$500.00 to Rainy Day Savings');
  await expect(saved.getByTestId('income-source-splits')).toContainText('10% to Household Joint');

  // Editing the sample salary: its own deposits preview, and detection finds its payroll.
  await avery.getByRole('button', { name: 'Edit income source' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit Income Source' });
  await expect(edit.getByText(/^Matches [0-9]+ deposits$/)).toBeVisible();
  await edit.getByTestId('payroll-detect').click();
  const candidate = edit.getByTestId('payroll-detect-candidate').first();
  await expect(candidate).toContainText('CEDAR VALLEY PAYROLL');
  await expect(candidate).toContainText('Matches the employer');
  await edit.getByRole('button', { name: 'Cancel' }).click();

  // The paycheck history: regular pay as expected, and a paycheck marked as a bonus becomes extra pay.
  await avery.getByTestId('income-source-paychecks').click();
  const history = page.getByRole('dialog', { name: 'Paychecks: Avery salary' });
  const newest = history.getByTestId('paycheck-row').filter({ hasNot: page.getByTestId('paycheck-status-missing') }).first();
  await expect(newest.getByText(/ to Household Checking · CEDAR VALLEY PAYROLL DIRECT DEP/)).toBeVisible();
  await expect(history.getByTestId('paycheck-status-as_expected').first()).toBeVisible();
  await newest.getByRole('combobox', { name: 'Kind of pay' }).click();
  await page.getByRole('option', { name: 'Bonus', exact: true }).click();
  await expect(newest.getByTestId('paycheck-status-extra')).toBeVisible();
  await history.getByRole('button', { name: 'Close' }).click();

  // Stored as the UI shows it (the SQL page leaves the Budget page, so these come last).
  expect(Number(await runQueryAndReadFirstCell(page, 'SELECT COUNT(DISTINCT t.account_id) FROM income_source_deposits d JOIN transactions t ON t.id = d.transaction_id WHERE d.income_source_id = 1'))).toBe(3);
  expect(await runQueryAndReadFirstCell(page, "SELECT group_concat(allocation, ',') FROM (SELECT s.allocation FROM income_source_splits s JOIN income_sources i ON i.id = s.income_source_id WHERE i.name = 'Split Salary' ORDER BY s.sort_order)")).toBe('remainder,fixed,percent');
  expect(Number(await runQueryAndReadFirstCell(page, "SELECT COUNT(*) FROM income_source_deposits WHERE income_source_id = 1 AND kind = 'bonus' AND kind_source = 'manual'"))).toBeGreaterThan(0);
});
