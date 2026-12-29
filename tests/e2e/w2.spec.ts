import { expect, test } from '@playwright/test';

import { bootstrapDatabase, navigateToPage, runQueryAndReadFirstCell } from './helpers/bootstrap';

const money = (text: string | null) => Number((text ?? '').replace(/[^0-9.-]/g, ''));

test('a W-2 is compared with the paychecks of its income source', async ({ page }) => {
  await bootstrapDatabase(page, { sampleDataTransactionLimit: 1_000_000 });
  await navigateToPage(page, 'budget');
  const section = page.getByTestId('w2-section');
  const dialog = page.getByTestId('w2-dialog');
  const row = section.getByTestId('w2-row').filter({ hasText: 'Pine Ridge Health Network' });
  const remove = async () => {
    await row.getByRole('button', { name: /Delete the W-2/ }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
    await expect(row).toHaveCount(0);
  };

  // The sample household starts with W-2s; Jordan's makes way for the one entered here.
  await expect(section.getByTestId('w2-row').first()).toBeVisible();
  if ((await row.count()) > 0) await remove();
  await section.getByTestId('w2-add').click();
  await dialog.getByRole('combobox', { name: /Income source/ }).click();
  await page.getByRole('option', { name: 'Jordan salary' }).click();
  await expect(dialog.getByRole('textbox', { name: /Employer/ })).toHaveValue('Pine Ridge Health Network');
  const year = String(new Date().getFullYear());
  await dialog.getByRole('combobox', { name: /Year/ }).click();
  await page.getByRole('option', { name: year }).click();
  await dialog.getByTestId('w2-wages').fill('250000');
  await dialog.getByTestId('w2-save').click();
  await expect(dialog).toHaveCount(0);

  // The page goes to the year just entered. Far more was earned than arrived.
  await expect(row).toHaveAttribute('data-status', 'below');
  const figure = async (label: string) => money(await row.getByText(label, { exact: true }).locator('xpath=following-sibling::*[1]').textContent());
  const received = await figure('Paychecks received');
  const estimated = await figure('Estimated, not imported');
  expect(received).toBeGreaterThan(0);

  // With what arrived as the take-home, it lines up.
  await row.getByRole('button', { name: /Edit the W-2/ }).click();
  await dialog.getByTestId('w2-wages').fill((received + estimated + 1000).toFixed(2));
  await dialog.getByTestId('w2-federal_tax').fill('1000');
  await dialog.getByTestId('w2-save').click();
  await expect(row).toHaveAttribute('data-status', 'matches');

  // The same paychecks in the database.
  const stored = await runQueryAndReadFirstCell(
    page,
    `SELECT printf('%.2f', SUM(t.amount)) FROM income_source_deposits d JOIN transactions t ON t.id = d.transaction_id JOIN w2_statements w ON w.income_source_id = d.income_source_id WHERE w.year = ${year} AND w.employer_name = 'Pine Ridge Health Network' AND d.kind IN ('regular', 'bonus') AND substr(d.pay_date, 1, 4) = '${year}'`
  );
  expect(Number(stored)).toBeCloseTo(received, 2);

  await navigateToPage(page, 'budget');
  await remove();
});
