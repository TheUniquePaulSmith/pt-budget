import fs from 'node:fs';
import path from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import { bootstrapDatabase, navigateToPage, runQueryAndReadFirstCell } from './helpers/bootstrap';

// Trip business expenses (schema v9): a trip marked business + personal, its
// charges split into a business part to be paid back and a personal rest,
// the reimbursement received, and the trip's Insights with the business part
// filtered out.

const currency = (value: number) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(value);

interface TripExpectation {
  id: number;
  name: string;
  linkedSpend: number;
  expenseMode?: string;
  businessShare?: number;
  personalShare?: number;
  received?: number;
}

const MANIFEST_PATH = path.join(__dirname, '..', '..', 'public', 'sample-data', 'expectations.json');
const manifest: { natural: boolean; trips?: TripExpectation[] } | null = fs.existsSync(MANIFEST_PATH)
  ? JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'))
  : null;
const seededMixedTrip = manifest?.natural ? manifest.trips?.find((trip) => trip.expenseMode === 'mixed') : undefined;

async function addTransactionFromDashboard(page: Page, description: string, amount: string) {
  await page.getByRole('button', { name: 'Dashboard' }).click();
  await page.getByRole('button', { name: 'Add Transaction' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Add New Transaction' });
  await dialog.getByRole('textbox', { name: 'Description' }).fill(description);
  await dialog.getByRole('spinbutton', { name: 'Amount' }).fill(amount);
  await dialog.getByRole('combobox', { name: 'Account' }).click();
  await page.getByRole('option', { name: /Household Checking/i }).click();
  await dialog.getByRole('button', { name: 'Add Transaction' }).click();
  await expect(dialog).not.toBeVisible();
}

async function openTrip(page: Page, name: string) {
  await navigateToPage(page, 'trips');
  await page.getByRole('button', { name: `View details of ${name}` }).click();
  await expect(page.getByTestId('trip-detail')).toBeVisible();
  await expect(page.getByRole('heading', { name })).toBeVisible();
}

test('@smoke the seeded work trip shows business, personal and what came back', async ({ page }) => {
  test.skip(!seededMixedTrip, 'needs natural sample-data fixtures with expectations.json');
  const trip = seededMixedTrip!;
  await bootstrapDatabase(page);

  await navigateToPage(page, 'trips');
  await expect(page.getByTestId(`trip-card-personal-${trip.id}`)).toContainText(currency(trip.personalShare ?? 0));

  await openTrip(page, trip.name);
  await expect(page.getByTestId('trip-figure-spent')).toHaveText(currency(trip.linkedSpend));
  await expect(page.getByTestId('trip-figure-business')).toHaveText(currency(trip.businessShare ?? 0));
  await expect(page.getByTestId('trip-figure-personal')).toHaveText(currency(trip.personalShare ?? 0));
  await expect(page.getByTestId('trip-figure-received')).toHaveText(currency(trip.received ?? 0));

  // Insights opens on the personal part: what the trip really cost.
  await page.getByTestId('trip-tab-insights').click();
  await expect(page.getByTestId('trip-insights-total')).toHaveText(currency(trip.personalShare ?? 0));
  await page.getByTestId('trip-insights-view-business').click();
  await expect(page.getByTestId('trip-insights-total')).toHaveText(currency(trip.businessShare ?? 0));
  await page.getByTestId('trip-insights-view-all').click();
  await expect(page.getByTestId('trip-insights-total')).toHaveText(currency(trip.linkedSpend));
});

test("puts one row on a trip from its menu and adds the rest from the trip's dates", async ({ page }) => {
  await bootstrapDatabase(page);
  const stamp = Date.now();
  const tripName = `Lisbon Weekend ${stamp}`;
  const dinner = `Lisbon Dinner ${stamp}`;
  const tram = `Lisbon Tram ${stamp}`;
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

  // A one-day trip today: the charges added from the dashboard land inside its dates.
  await navigateToPage(page, 'trips');
  await page.getByRole('button', { name: 'Add Trip' }).click();
  const tripDialog = page.getByRole('dialog', { name: 'Add New Trip' });
  await tripDialog.getByLabel('Trip Name').fill(tripName);
  await tripDialog.getByLabel('Start Date').fill(today);
  await tripDialog.getByLabel('End Date').fill(today);
  await tripDialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(tripDialog).not.toBeVisible();

  await addTransactionFromDashboard(page, dinner, '45');
  await addTransactionFromDashboard(page, tram, '3.1');

  // Transactions page: right-click one row and set its trip, no selection needed.
  await navigateToPage(page, 'transactions');
  await page.getByRole('textbox', { name: 'Search' }).fill(String(stamp));
  const dinnerRow = page.getByRole('row').filter({ hasText: dinner });
  await expect(dinnerRow).toHaveCount(1);
  await dinnerRow.getByRole('gridcell', { name: dinner }).click({ button: 'right' });
  await page.getByTestId('row-action-set-trip').click();
  const tripPicker = page.getByRole('dialog', { name: 'Set Trip' });
  await expect(tripPicker).toContainText(`Apply to ${dinner}`);
  await tripPicker.getByTestId('bulk-trip-select').fill(tripName);
  await page.getByRole('option', { name: tripName }).click();
  await tripPicker.getByTestId('bulk-trip-apply').click();
  await expect(tripPicker).not.toBeVisible();

  // The row's menu now offers to change it, starting on the trip it is on.
  await dinnerRow.getByRole('gridcell', { name: dinner }).click({ button: 'right' });
  await expect(page.getByTestId('row-action-set-trip')).toHaveText('Change Trip…');
  await page.keyboard.press('Escape');

  // The trip: the dinner is linked, the tram waits below with the trip's other charges.
  await openTrip(page, tripName);
  await page.getByTestId('trip-tab-transactions').click();
  const linked = page.getByTestId('trip-linked-transactions');
  const candidates = page.getByTestId('trip-candidates');
  await expect(linked.getByRole('row').filter({ hasText: dinner })).toHaveCount(1);
  await expect(candidates.getByRole('row').filter({ hasText: tram })).toHaveCount(1);
  await expect(candidates).not.toContainText(dinner);

  await candidates.getByRole('button', { name: `Add ${tram} to the trip` }).click();
  await expect(linked.getByRole('row').filter({ hasText: tram })).toHaveCount(1);
  await expect(candidates.getByRole('row').filter({ hasText: tram })).toHaveCount(0);

  expect(
    await runQueryAndReadFirstCell(
      page,
      `SELECT COUNT(*) FROM transactions t JOIN trips tr ON tr.id = t.trip_id WHERE tr.name = '${tripName}'`
    )
  ).toBe('2');
});

test('assigns charges to a mixed trip, splits them and records the reimbursement', async ({ page }) => {
  await bootstrapDatabase(page);
  const stamp = Date.now();
  const tripName = `Denver Offsite ${stamp}`;
  const flight = `Offsite Flight ${stamp}`;
  const hotel = `Offsite Hotel ${stamp}`;
  const souvenirs = `Offsite Souvenirs ${stamp}`;

  // A trip for both: some charges go on the expense report, some are ours.
  await navigateToPage(page, 'trips');
  await page.getByRole('button', { name: 'Add Trip' }).click();
  const tripDialog = page.getByRole('dialog', { name: 'Add New Trip' });
  await tripDialog.getByLabel('Trip Name').fill(tripName);
  await tripDialog.getByRole('combobox', { name: 'Expenses' }).click();
  await page.getByRole('option', { name: 'Business + personal' }).click();
  await tripDialog.getByLabel('Reimbursed by').fill('Acme Corp');
  await tripDialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(tripDialog).not.toBeVisible();

  await addTransactionFromDashboard(page, flight, '400.25');
  await addTransactionFromDashboard(page, hotel, '600');
  await addTransactionFromDashboard(page, souvenirs, '80.5');

  // Transactions page: filter to the three charges and put them on the trip in one go.
  await navigateToPage(page, 'transactions');
  await page.getByRole('textbox', { name: 'Search' }).fill(`Offsite`);
  const rows = page.getByRole('row').filter({ hasText: String(stamp) });
  await expect(rows).toHaveCount(3);
  for (const row of await rows.all()) {
    await row.getByRole('checkbox').check();
  }
  await page.getByTestId('bulk-set-trip').click();
  const bulkDialog = page.getByRole('dialog', { name: 'Set Trip' });
  await bulkDialog.getByTestId('bulk-trip-select').fill(tripName);
  await page.getByRole('option', { name: tripName }).click();
  await bulkDialog.getByTestId('bulk-trip-apply').click();
  await expect(bulkDialog).not.toBeVisible();

  // The trip filter finds them again.
  await page.getByTestId('transactions-filter-trips').fill(tripName);
  await page.getByRole('option', { name: tripName }).click();
  await expect(page.getByRole('row').filter({ hasText: String(stamp) })).toHaveCount(3);

  // A mixed trip starts personal: the flight is all business, the hotel half.
  await openTrip(page, tripName);
  await expect(page.getByTestId('trip-figure-spent')).toHaveText(currency(1080.75));
  await expect(page.getByTestId('trip-figure-business')).toHaveText(currency(0));

  await page.getByTestId('trip-tab-transactions').click();
  const flightRow = page.getByRole('row').filter({ hasText: flight });
  await flightRow.getByRole('checkbox').check();
  await page.getByTestId('trip-bulk-business').click();
  await expect(flightRow.locator('[data-testid^="trip-row-business-"]')).toHaveText(currency(400.25));
  await expect(flightRow.locator('[data-testid^="trip-row-personal-"]')).toHaveText(currency(0));

  await page.getByRole('button', { name: `Split ${hotel}` }).click();
  const splitDialog = page.getByRole('dialog', { name: 'Business and personal' });
  await splitDialog.getByTestId('trip-split-business-amount').fill('300');
  await expect(splitDialog.getByText(`Personal: ${currency(300)}`)).toBeVisible();
  await splitDialog.getByTestId('trip-split-save').click();
  await expect(splitDialog).not.toBeVisible();

  // Overview: business 700.25 is owed; 380.50 was ours.
  await page.getByTestId('trip-tab-overview').click();
  await expect(page.getByTestId('trip-figure-business')).toHaveText(currency(700.25));
  await expect(page.getByTestId('trip-figure-personal')).toHaveText(currency(380.5));
  await expect(page.getByTestId('trip-figure-outstanding')).toHaveText(currency(700.25));

  // The employer paid back a little less than claimed, inside a paycheck we can't point at.
  await page.getByTestId('trip-record-reimbursement').click();
  const reimburseDialog = page.getByRole('dialog', { name: 'Record reimbursement' });
  await reimburseDialog.getByTestId('trip-reimbursement-amount').fill('690');
  await reimburseDialog.getByTestId('trip-reimbursement-save').click();
  await expect(reimburseDialog).not.toBeVisible();
  await expect(page.getByTestId('trip-figure-received')).toHaveText(currency(690));
  await expect(page.getByTestId('trip-figure-outstanding')).toHaveText(currency(10.25));
  await expect(page.getByTestId('trip-figure-net-cost')).toHaveText(currency(390.75));
  await expect(page.getByTestId('trip-status-count-reimbursed')).toContainText('Reimbursed: 2');

  // Insights, personal view: the half hotel and the souvenirs.
  await page.getByTestId('trip-tab-insights').click();
  await expect(page.getByTestId('trip-insights-total')).toHaveText(currency(380.5));
  await expect(page.getByTestId('trip-insights-rows')).toContainText(souvenirs);
  await expect(page.getByTestId('trip-insights-rows')).not.toContainText(flight);

  // What the UI persisted.
  expect(
    await runQueryAndReadFirstCell(
      page,
      `SELECT printf('%.2f', SUM(ea.business_amount)) FROM trip_expense_allocations ea JOIN trips tr ON tr.id = ea.trip_id WHERE tr.name = '${tripName}' AND ea.status = 'reimbursed'`
    )
  ).toBe('700.25');
});

test('splits a trip into business and personal on Transactions, and labels its rows from the trip', async ({ page }) => {
  test.skip(!seededMixedTrip, 'needs natural sample-data fixtures with expectations.json');
  const trip = seededMixedTrip!;
  await bootstrapDatabase(page);

  // Transactions page: the trip filter's sub-filter totals only the business or the personal part.
  await navigateToPage(page, 'transactions');
  const expensesCard = page.locator('.MuiCard-root').filter({ hasText: 'Total Expenses' });
  await expect(page.getByTestId('transactions-trip-share')).toHaveCount(0);
  await page.getByTestId('transactions-filter-trips').click();
  await page.getByRole('option', { name: trip.name }).click();
  await page.keyboard.press('Escape');
  await expect(expensesCard).toContainText(currency(trip.linkedSpend));
  await page.getByTestId('trip-share-business').click();
  await expect(expensesCard).toContainText(currency(trip.businessShare ?? 0));
  await page.getByTestId('trip-share-personal').click();
  await expect(expensesCard).toContainText(currency(trip.personalShare ?? 0));
  await page.getByTestId('trip-share-combined').click();
  await expect(expensesCard).toContainText(currency(trip.linkedSpend));

  // The trip's Transactions tab: the same row menu, without moving the row to a trip or a subscription.
  await openTrip(page, trip.name);
  await page.getByTestId('trip-tab-transactions').click();
  const linked = page.getByTestId('trip-linked-transactions');
  const firstRow = linked.locator('.MuiDataGrid-row').first();
  const rowId = await firstRow.getAttribute('data-id');
  expect(rowId).toBeTruthy();
  await firstRow.getByRole('gridcell').nth(2).click({ button: 'right' });
  await expect(page.getByTestId('row-action-set-category')).toBeVisible();
  await expect(page.getByTestId('row-action-set-company')).toBeVisible();
  await expect(page.getByTestId('row-action-trip-remove')).toBeVisible();
  await expect(page.getByTestId('row-action-set-trip')).toHaveCount(0);
  await expect(page.getByTestId('row-action-subscription-link')).toHaveCount(0);

  const comment = `Client dinner receipt ${Date.now()}`;
  await page.getByTestId('row-action-edit-comment').click();
  const commentDialog = page.getByRole('dialog', { name: 'Edit Comment' });
  await commentDialog.getByLabel('Comment').fill(comment);
  await commentDialog.getByRole('button', { name: 'Save' }).click();
  await expect(commentDialog).not.toBeVisible();

  // A category for the selected rows from the trip's own bulk bar.
  await firstRow.getByRole('checkbox').check();
  await linked.getByTestId('trip-bulk-category').click();
  const categoryDialog = page.getByRole('dialog', { name: 'Set Category' });
  await categoryDialog.getByLabel('Category').click();
  await page.getByRole('option', { name: 'Groceries' }).click();
  await categoryDialog.getByRole('button', { name: 'Apply' }).click();
  await expect(categoryDialog).not.toBeVisible();

  await expect
    .poll(() =>
      runQueryAndReadFirstCell(
        page,
        `SELECT t.comment || ' / ' || c.name || ' / ' || t.trip_id FROM transactions t JOIN categories c ON c.id = t.category_id WHERE t.id = ${rowId}`
      )
    )
    // Labelling a row keeps it on the trip.
    .toBe(`${comment} / Groceries / ${trip.id}`);
});
