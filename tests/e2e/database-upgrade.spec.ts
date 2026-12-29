import fs from 'node:fs';
import path from 'node:path';

import { expect, test, type Page } from '@playwright/test';

import {
  TEST_PASSWORD,
  runQueryAndReadFirstCell,
  seedBrowserCompatibility,
} from './helpers/bootstrap';

// An encrypted export taken from the schema-version-1 build (sample data plus a
// completed subscription scan), password TEST_PASSWORD. Captured with a
// one-off Playwright run against the pre-migration build (see
// tests/e2e-tools/export-v1-fixture.spec.ts); do not edit by hand. The file
// was later re-wrapped into archive format v2 (random root key + password key
// slot) with scripts/convert-archive-v1-to-v2.mjs — the inner ZIP, and so the
// schema-v1 database inside, is unchanged.
const V1_ARCHIVE_PATH = path.join(__dirname, 'fixtures', 'v1-budget-tracker.zip');
// Same procedure from the schema-version-2 build (devel/latest at 75f6835):
// sample data plus a completed subscription scan, password TEST_PASSWORD,
// re-wrapped the same way.
const V2_ARCHIVE_PATH = path.join(__dirname, 'fixtures', 'v2-budget-tracker.zip');

async function loadArchiveAndUnlock(page: Page, archivePath: string = V1_ARCHIVE_PATH) {
  await seedBrowserCompatibility(page);
  await page.goto('/');

  const loadButton = page.getByRole('button', { name: 'Load from File' });
  await expect(loadButton).toBeVisible();

  // The app opens a native file picker from a detached input element, so
  // intercept the file chooser rather than looking for an input in the DOM.
  const [fileChooser] = await Promise.all([
    page.waitForEvent('filechooser', { timeout: 10_000 }),
    loadButton.click(),
  ]);
  await fileChooser.setFiles(archivePath);

  await expect(page.getByText('Enter Password')).toBeVisible();
  await page.getByLabel('Password', { exact: true }).fill(TEST_PASSWORD);
  await page.getByRole('button', { name: 'Unlock' }).click();

  await expect(page.getByRole('button', { name: 'SQL Query' })).toBeVisible();
  await expect(page.getByTestId('database-status-text')).toHaveText('Connected');
}

test('@smoke upgrades a schema v1 archive to the current schema without losing rows', async ({ page }) => {
  await loadArchiveAndUnlock(page);

  // Opening an older database runs the pending migrations before the app
  // reports Connected, so the version is already current here.
  expect(await runQueryAndReadFirstCell(page, 'SELECT user_version FROM pragma_user_version')).toBe('13');

  // Version 13: W-2s per person and year.
  expect(await runQueryAndReadFirstCell(page, "SELECT COUNT(*) FROM pragma_table_info('w2_statements')")).toBe('14');

  // Version 8: how far each account's data is complete, and the posting grace.
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT group_concat(name, ',') FROM pragma_table_info('account_data_checkpoints')"
    )
  ).toBe('id,account_id,import_batch_id,checked_at,data_through,through_source,latest_transaction_date');
  expect(
    await runQueryAndReadFirstCell(page, "SELECT COUNT(*) FROM pragma_table_info('notification_settings') WHERE name = 'grace_days'")
  ).toBe('1');
  // Version 9: trip business expenses (expense mode, allocations, reimbursements).
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM pragma_table_info('trips') WHERE name IN ('expense_mode', 'reimburser')"
    )
  ).toBe('2');
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT group_concat(name, ',') FROM pragma_table_info('trip_expense_allocations')"
    )
  ).toBe('transaction_id,trip_id,business_amount,status,note,created_at,updated_at,reimbursement_id');
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT group_concat(name, ',') FROM pragma_table_info('trip_reimbursements')"
    )
  ).toBe('id,trip_id,amount,received_date,transaction_id,note,created_at');

  // Version 7: the statement-import tables and the import batch details exist
  // on an upgraded database too, with the same columns a fresh one gets.
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('import_profiles', 'account_identifiers')"
    )
  ).toBe('2');
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT group_concat(name, ',') FROM pragma_table_info('import_batches')"
    )
  ).toBe(
    'id,imported_at,source,file_name,account_ids_json,total_rows,inserted_count,duplicate_count,skipped_count,rejected_count,min_date,max_date,profile_id,file_format,issues_json'
  );
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name IN ('idx_import_profiles_fingerprint', 'idx_account_identifiers_account_value', 'idx_account_identifiers_value', 'idx_account_identifiers_last_four')"
    )
  ).toBe('4');

  // Version 5: the loan tables exist on an upgraded database too.
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('loans', 'loan_match_rules', 'loan_payments')"
    )
  ).toBe('3');

  // Rebuilt tables carry the new columns...
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM pragma_table_info('transactions') WHERE name IN ('is_excluded', 'is_flagged', 'type_locked', 'transfer_group_id', 'external_id', 'import_batch_id')"
    )
  ).toBe('6');
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM pragma_table_info('accounts') WHERE name IN ('ownership', 'institution', 'opening_balance', 'opening_balance_date', 'credit_limit', 'is_active', 'include_in_net_worth', 'import_sign_inverted')"
    )
  ).toBe('8');

  // ...and every row survived the rebuild with a version-2 (SHA-256) hash.
  const transactionCount = Number(
    await runQueryAndReadFirstCell(page, 'SELECT COUNT(*) FROM transactions')
  );
  expect(transactionCount).toBeGreaterThan(0);
  expect(
    await runQueryAndReadFirstCell(
      page,
      'SELECT COUNT(*) FROM transactions WHERE transaction_hash IS NULL OR length(transaction_hash) != 64'
    )
  ).toBe('0');

  // Dropping the old transactions table must not cascade-delete the series
  // links that reference it (foreign keys are switched off for the rebuild).
  expect(
    Number(await runQueryAndReadFirstCell(page, 'SELECT COUNT(*) FROM transaction_series_links'))
  ).toBeGreaterThan(0);
  expect(
    await runQueryAndReadFirstCell(
      page,
      'SELECT COUNT(*) FROM transaction_series_links l LEFT JOIN transactions t ON t.id = l.transaction_id WHERE t.id IS NULL'
    )
  ).toBe('0');

  // "joint" stops being an account type and becomes an ownership.
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM accounts WHERE ownership = 'joint' AND type = 'checking'"
    )
  ).toBe('1');
  expect(
    await runQueryAndReadFirstCell(page, "SELECT COUNT(*) FROM accounts WHERE type = 'joint'")
  ).toBe('0');

  // Tables that version 1 forgot to migrate, plus the new version-2 tables.
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('budget_plans', 'budget_plan_categories', 'income_sources', 'import_batches', 'account_balance_snapshots')"
    )
  ).toBe('5');

  // Version 6: per-account currency (defaulted to USD on upgrade) and the exchange-rate table.
  expect(
    await runQueryAndReadFirstCell(page, "SELECT COUNT(*) FROM pragma_table_info('accounts') WHERE name = 'currency'")
  ).toBe('1');
  expect(await runQueryAndReadFirstCell(page, "SELECT COUNT(*) FROM accounts WHERE currency != 'USD'")).toBe('0');
  expect(
    await runQueryAndReadFirstCell(page, "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'exchange_rates'")
  ).toBe('1');

  // Column additions on tables that were not rebuilt.
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM pragma_table_info('income_sources') WHERE name IN ('deposit_account_id', 'match_pattern')"
    )
  ).toBe('2');
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM pragma_table_info('merchant_rules') WHERE name = 'default_category_id'"
    )
  ).toBe('1');

  // Version 3: notification and AI tool tables, plus nullable/defaulted
  // columns on tables that version 2 had already created fresh.
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('notifications', 'notification_settings', 'ai_tool_packs', 'ai_tool_settings')"
    )
  ).toBe('4');
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM pragma_table_info('recurring_series') WHERE name IN ('is_autopay', 'due_day')"
    )
  ).toBe('2');
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM pragma_table_info('budget_plan_categories') WHERE name IN ('carry_mode', 'carry_reset')"
    )
  ).toBe('2');
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM pragma_table_info('projects') WHERE name IN ('budget_category_id', 'monthly_contribution', 'contribution_start_month')"
    )
  ).toBe('3');
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM pragma_table_info('trips') WHERE name IN ('budget_category_id', 'monthly_contribution', 'contribution_start_month')"
    )
  ).toBe('3');
  // Existing series default to "not autopay" so payment reminders can start from them.
  expect(
    await runQueryAndReadFirstCell(page, 'SELECT COUNT(*) FROM recurring_series WHERE is_autopay != 0')
  ).toBe('0');
  // The v3 indexes exist after the post-migration ensureIndexes pass.
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name IN ('idx_notifications_status_due', 'idx_recurring_series_autopay')"
    )
  ).toBe('2');

  // Version 4: transaction classification. The rules table exists, every row
  // carries a type provenance (hand-picked types were backfilled as manual) and
  // the staging table was recreated with the classification columns.
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'classification_rules'"
    )
  ).toBe('1');
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM pragma_table_info('transactions') WHERE name IN ('type_source', 'type_confidence')"
    )
  ).toBe('2');
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM pragma_table_info('temp_import_transactions') WHERE name IN ('transfer_group_id', 'type_source', 'type_confidence')"
    )
  ).toBe('3');
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM transactions WHERE type_locked = 1 AND type_source != 'manual'"
    )
  ).toBe('0');
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name IN ('idx_transactions_type_review', 'idx_classification_rules_enabled')"
    )
  ).toBe('2');
});

test('upgrades a schema v2 archive to the current version, keeping rows and adding only the v3 and v4 changes', async ({ page }) => {
  test.skip(!fs.existsSync(V2_ARCHIVE_PATH), 'v2 baseline archive not captured (see tests/e2e-tools)');
  await loadArchiveAndUnlock(page, V2_ARCHIVE_PATH);

  expect(await runQueryAndReadFirstCell(page, 'SELECT user_version FROM pragma_user_version')).toBe('13');
  // A v2 database already has import_batches; version 7 only adds its three columns.
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM pragma_table_info('import_batches') WHERE name IN ('profile_id', 'file_format', 'issues_json')"
    )
  ).toBe('3');
  // Version 8 backfills one checkpoint per earlier batch and account it wrote to.
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT (SELECT COUNT(*) FROM account_data_checkpoints WHERE through_source = 'backfill') = (SELECT COUNT(*) FROM (SELECT DISTINCT t.import_batch_id, t.account_id FROM transactions t JOIN import_batches b ON b.id = t.import_batch_id JOIN accounts a ON a.id = t.account_id))"
    )
  ).toBe('1');
  // Version 10: income source splits, rules and deposits; every salary source
  // with a v2 deposit account gets it as its remainder split, and every v2
  // match pattern becomes a rule.
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('income_source_splits', 'income_source_match_rules', 'income_source_deposits')"
    )
  ).toBe('3');
  expect(
    await runQueryAndReadFirstCell(page, "SELECT COUNT(*) FROM pragma_table_info('income_sources') WHERE name = 'employer_name'")
  ).toBe('1');
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT (SELECT COUNT(*) FROM income_source_splits WHERE allocation = 'remainder') = (SELECT COUNT(*) FROM income_sources s JOIN accounts a ON a.id = s.deposit_account_id WHERE s.kind = 'recurring_salary')"
    )
  ).toBe('1');
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT (SELECT COUNT(*) FROM income_source_match_rules) = (SELECT COUNT(*) FROM income_sources WHERE TRIM(COALESCE(match_pattern, '')) != '')"
    )
  ).toBe('1');
  // Version 11: the AI change log and the document details, all four empty.
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('ai_change_sets', 'ai_change_entries', 'transaction_details', 'transaction_detail_links')"
    )
  ).toBe('4');
  expect(
    await runQueryAndReadFirstCell(page, "SELECT COUNT(*) FROM pragma_table_info('ai_change_entries') WHERE name = 'undo_sql'")
  ).toBe('1');
  // Version 12: a statement balance says where it came from and which import captured it.
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM pragma_table_info('account_balance_snapshots') WHERE name IN ('source', 'import_batch_id')"
    )
  ).toBe('2');
  expect(await runQueryAndReadFirstCell(page, "SELECT COUNT(*) FROM account_balance_snapshots WHERE source NOT IN ('manual', 'import', 'loan')")).toBe('0');
  // The journal's triggers belong to the connection, never to the database file.
  expect(await runQueryAndReadFirstCell(page, "SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger'")).toBe('0');

  // Rows survive: the v2 archive carries transactions, series and links.
  expect(Number(await runQueryAndReadFirstCell(page, 'SELECT COUNT(*) FROM transactions'))).toBeGreaterThan(0);
  expect(Number(await runQueryAndReadFirstCell(page, 'SELECT COUNT(*) FROM recurring_series'))).toBeGreaterThan(0);
  expect(
    Number(await runQueryAndReadFirstCell(page, 'SELECT COUNT(*) FROM transaction_series_links'))
  ).toBeGreaterThan(0);
  expect(
    await runQueryAndReadFirstCell(
      page,
      'SELECT COUNT(*) FROM transaction_series_links l LEFT JOIN transactions t ON t.id = l.transaction_id WHERE t.id IS NULL'
    )
  ).toBe('0');
  // Versions 3 and 4 do not rehash: every row keeps the hash the archive carried.
  // (The baseline was exported from sample fixtures, so hash length is not asserted here.)
  expect(
    await runQueryAndReadFirstCell(page, 'SELECT COUNT(*) FROM transactions WHERE transaction_hash IS NULL')
  ).toBe('0');

  // v3 additions on a database whose v2 tables were created by the v2 migration
  // itself (CREATE TABLE IF NOT EXISTS must be a no-op for them here).
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ('notifications', 'notification_settings', 'ai_tool_packs', 'ai_tool_settings')"
    )
  ).toBe('4');
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM pragma_table_info('recurring_series') WHERE name IN ('is_autopay', 'due_day')"
    )
  ).toBe('2');
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM pragma_table_info('budget_plan_categories') WHERE name IN ('carry_mode', 'carry_reset')"
    )
  ).toBe('2');
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM pragma_table_info('projects') WHERE name IN ('budget_category_id', 'monthly_contribution', 'contribution_start_month')"
    )
  ).toBe('3');
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM pragma_table_info('trips') WHERE name IN ('budget_category_id', 'monthly_contribution', 'contribution_start_month')"
    )
  ).toBe('3');
  // Legacy plan categories default to no carry-over.
  expect(
    await runQueryAndReadFirstCell(page, "SELECT COUNT(*) FROM budget_plan_categories WHERE carry_mode != 'none' OR carry_reset != 0")
  ).toBe('0');
  // Nothing was notified yet.
  expect(await runQueryAndReadFirstCell(page, 'SELECT COUNT(*) FROM notifications')).toBe('0');

  // Version 4: transaction classification. The rules table exists, every row
  // carries a type provenance (hand-picked types were backfilled as manual) and
  // the staging table was recreated with the classification columns.
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'classification_rules'"
    )
  ).toBe('1');
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM pragma_table_info('transactions') WHERE name IN ('type_source', 'type_confidence')"
    )
  ).toBe('2');
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM pragma_table_info('temp_import_transactions') WHERE name IN ('transfer_group_id', 'type_source', 'type_confidence')"
    )
  ).toBe('3');
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM transactions WHERE type_locked = 1 AND type_source != 'manual'"
    )
  ).toBe('0');
  expect(
    await runQueryAndReadFirstCell(
      page,
      "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name IN ('idx_transactions_type_review', 'idx_classification_rules_enabled')"
    )
  ).toBe('2');
});
