// Database Schema Creation
//
// Source of truth for the SQLite schema. `createTables()` in database-worker.js
// runs every CREATE_TABLES entry on a brand-new database; existing databases
// are brought up to date by `runMigrations()` from the MIGRATIONS list below.
//
// Money conventions: transactions.amount is signed (negative = money out,
// positive = money in). transactions.type says what the movement *means*:
//   expense  — spending (amount < 0)
//   income   — earnings arriving in a depository account (amount > 0)
//   refund   — money back from a merchant; nets against spending (amount > 0)
//   transfer — movement between the household's own accounts (card payment,
//              savings transfer, loan payment, investment contribution); counts
//              toward neither income nor spending. Both legs share
//              transfer_group_id when both accounts are tracked.
// transactions.type_source records how the type was decided (schema v4):
//   sign     — defaulted from the amount sign (import / manual entry default)
//   rule     — a classification_rules row matched the description
//   pair     — matched to the opposite leg in another account (transfer)
//   inferred — heuristic (e.g. money back from a merchant on a credit card)
//   manual   — the user chose it; type_locked = 1 and nothing automatic may
//              change it again
// type_confidence (0..1) is the detector's confidence for automatic sources
// and NULL for sign/manual.
export const CREATE_TABLES = {
  CATEGORIES: `
    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      color TEXT DEFAULT '#1976d2',
      type TEXT CHECK(type IN ('income', 'expense')) NOT NULL DEFAULT 'expense',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `,

  COMPANIES: `
    CREATE TABLE IF NOT EXISTS companies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `,

  USERS: `
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      display_name TEXT NOT NULL,
      is_primary INTEGER NOT NULL DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `,

  // `type` is the kind of account; `ownership` says whether it is held by one
  // person or jointly (it used to be a fourth `type` value, 'joint').
  // opening_balance + SUM(amount since opening_balance_date) is the running
  // balance for depository and credit accounts; investment/retirement/loan
  // balances come from account_balance_snapshots instead.
  ACCOUNTS: `
    CREATE TABLE IF NOT EXISTS accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      type TEXT CHECK(type IN ('checking', 'savings', 'credit', 'loan', 'investment', 'retirement')) NOT NULL,
      ownership TEXT CHECK(ownership IN ('individual', 'joint')) NOT NULL DEFAULT 'individual',
      owner_user_id INTEGER NOT NULL,
      institution TEXT,
      opening_balance REAL NOT NULL DEFAULT 0,
      opening_balance_date DATE,
      credit_limit REAL,
      is_active INTEGER NOT NULL DEFAULT 1,
      include_in_net_worth INTEGER NOT NULL DEFAULT 1,
      import_sign_inverted INTEGER NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'USD',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (owner_user_id) REFERENCES users (id) ON DELETE CASCADE
    )
  `,

  ACCOUNT_CARDS: `
    CREATE TABLE IF NOT EXISTS account_cards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id INTEGER NOT NULL,
      last_four TEXT NOT NULL,
      full_number TEXT,
      nickname TEXT,
      user_id INTEGER,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE SET NULL
    )
  `,

  // One row per import run, so the app can say when data was last brought in,
  // through what date, and undo an import. source = 'csv' means "from a
  // statement file" of any format; file_format (schema v7) says which
  // ('delimited' | 'ofx', NULL on rows written before v7). profile_id is the
  // saved layout the file was read with, and issues_json a compact summary of
  // what the import analysis found (counts per issue code, accepted
  // assumptions).
  IMPORT_BATCHES: `
    CREATE TABLE IF NOT EXISTS import_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      imported_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      source TEXT CHECK(source IN ('csv', 'manual', 'sample')) NOT NULL DEFAULT 'csv',
      file_name TEXT,
      account_ids_json TEXT,
      total_rows INTEGER NOT NULL DEFAULT 0,
      inserted_count INTEGER NOT NULL DEFAULT 0,
      duplicate_count INTEGER NOT NULL DEFAULT 0,
      skipped_count INTEGER NOT NULL DEFAULT 0,
      rejected_count INTEGER NOT NULL DEFAULT 0,
      min_date DATE,
      max_date DATE,
      profile_id INTEGER REFERENCES import_profiles (id) ON DELETE SET NULL,
      file_format TEXT,
      issues_json TEXT
    )
  `,

  TRANSACTIONS: `
    CREATE TABLE IF NOT EXISTS transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date DATE NOT NULL,
      amount REAL NOT NULL,
      description TEXT NOT NULL,
      comment TEXT,
      account_id INTEGER NOT NULL,
      card_id INTEGER,
      category_id INTEGER,
      company_id INTEGER,
      project_id INTEGER,
      trip_id INTEGER,
      type TEXT CHECK(type IN ('income', 'expense', 'refund', 'transfer')) NOT NULL,
      transaction_hash TEXT UNIQUE,
      hash_variation_seed INTEGER DEFAULT 0,
      external_id TEXT,
      transfer_group_id TEXT,
      type_locked INTEGER NOT NULL DEFAULT 0,
      type_source TEXT CHECK(type_source IN ('sign', 'rule', 'pair', 'inferred', 'manual')) NOT NULL DEFAULT 'sign',
      type_confidence REAL,
      is_excluded INTEGER NOT NULL DEFAULT 0,
      is_flagged INTEGER NOT NULL DEFAULT 0,
      import_batch_id INTEGER,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (account_id) REFERENCES accounts (id),
      FOREIGN KEY (card_id) REFERENCES account_cards (id) ON DELETE SET NULL,
      FOREIGN KEY (category_id) REFERENCES categories (id),
      FOREIGN KEY (company_id) REFERENCES companies (id),
      FOREIGN KEY (project_id) REFERENCES projects (id),
      FOREIGN KEY (trip_id) REFERENCES trips (id),
      FOREIGN KEY (import_batch_id) REFERENCES import_batches (id) ON DELETE SET NULL
    )
  `,

  BUDGET_PLANS: `
    CREATE TABLE IF NOT EXISTS budget_plans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      effective_month TEXT NOT NULL UNIQUE CHECK(effective_month GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]'),
      total_amount REAL,
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `,

  BUDGET_PLAN_CATEGORIES: `
    CREATE TABLE IF NOT EXISTS budget_plan_categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      plan_id INTEGER NOT NULL,
      category_id INTEGER NOT NULL,
      amount REAL NOT NULL,
      -- Roll-over of unused (surplus) or overspent (deficit) budget into the
      -- following month; carry_reset = 1 zeroes the carried balance from this
      -- plan's effective_month onward.
      carry_mode TEXT CHECK(carry_mode IN ('none', 'surplus', 'deficit', 'both')) NOT NULL DEFAULT 'none',
      carry_reset INTEGER NOT NULL DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (plan_id) REFERENCES budget_plans (id) ON DELETE CASCADE,
      FOREIGN KEY (category_id) REFERENCES categories (id)
    )
  `,

  // deposit_account_id / match_pattern: the v2 single-account fields. Since
  // v10 they are copied into income_source_splits / income_source_match_rules
  // and no longer read. employer_name (v10) helps find the payroll deposits.
  INCOME_SOURCES: `
    CREATE TABLE IF NOT EXISTS income_sources (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      kind TEXT CHECK(kind IN ('linked_account','recurring_salary')) NOT NULL,
      user_id INTEGER,
      account_id INTEGER,
      amount REAL,
      frequency TEXT CHECK(frequency IN ('weekly','biweekly','semi_monthly','monthly')),
      start_date DATE,
      end_date DATE,
      is_active INTEGER NOT NULL DEFAULT 1,
      notes TEXT,
      deposit_account_id INTEGER,
      match_pattern TEXT,
      employer_name TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE SET NULL,
      FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE,
      FOREIGN KEY (deposit_account_id) REFERENCES accounts (id) ON DELETE SET NULL
    )
  `,

  // Version 10: how a paycheck is split by the employer's direct deposit.
  // Rows apply in sort_order: 'fixed' takes value (currency units, capped at
  // what is left), 'percent' takes value % of the net pay, and the one
  // 'remainder' row gets the rest. account_id NULL = an account the app does
  // not track (the money still counts as part of the paycheck).
  INCOME_SOURCE_SPLITS: `
    CREATE TABLE IF NOT EXISTS income_source_splits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      income_source_id INTEGER NOT NULL,
      account_id INTEGER,
      allocation TEXT CHECK(allocation IN ('fixed', 'percent', 'remainder')) NOT NULL,
      value REAL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (income_source_id) REFERENCES income_sources (id) ON DELETE CASCADE,
      FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE SET NULL
    )
  `,

  // Version 10: the statement descriptions of an income source's deposits
  // (normalized, merchant_rules semantics). A rule only looks at the source's
  // tracked split accounts, or at every account when it has none.
  INCOME_SOURCE_MATCH_RULES: `
    CREATE TABLE IF NOT EXISTS income_source_match_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      income_source_id INTEGER NOT NULL,
      pattern TEXT NOT NULL,
      match_type TEXT CHECK(match_type IN ('exact', 'prefix', 'contains')) NOT NULL DEFAULT 'prefix',
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (income_source_id) REFERENCES income_sources (id) ON DELETE CASCADE
    )
  `,

  // Version 10: the deposits received from an income source. One transaction
  // belongs to at most one source. Deposits of one paycheck (several split
  // accounts, within a few days) share pay_date.
  //   kind         'regular' the scheduled paycheck, 'bonus' extra pay
  //                (keyword or off-cycle), 'reimbursement' / 'other' set by
  //                the user
  //   kind_source  'auto' re-derived on every match run, 'manual' the user's
  //                choice and kept
  //   match_source 'rule' found by a match rule (replaced on a re-run),
  //                'manual' linked by the user (kept), 'excluded' the user
  //                said it is not this source's deposit (kept; never counted
  //                and never matched to this source again)
  // The rows go with their transaction on delete and import undo (removed by
  // the app: reopened databases run with foreign keys off).
  INCOME_SOURCE_DEPOSITS: `
    CREATE TABLE IF NOT EXISTS income_source_deposits (
      transaction_id INTEGER PRIMARY KEY,
      income_source_id INTEGER NOT NULL,
      pay_date DATE NOT NULL,
      kind TEXT CHECK(kind IN ('regular', 'bonus', 'reimbursement', 'other')) NOT NULL DEFAULT 'regular',
      kind_source TEXT CHECK(kind_source IN ('auto', 'manual')) NOT NULL DEFAULT 'auto',
      match_source TEXT CHECK(match_source IN ('rule', 'manual', 'excluded')) NOT NULL DEFAULT 'rule',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (transaction_id) REFERENCES transactions (id) ON DELETE CASCADE,
      FOREIGN KEY (income_source_id) REFERENCES income_sources (id) ON DELETE CASCADE
    )
  `,

  // Version 13: what an employer reported for a person and year (Form W-2),
  // to check the income that arrived. Amounts are positive, in the default
  // currency; other_deductions is what else left the pay after tax. No Social
  // Security number or employer ID is kept. Both references are cleared by
  // the app on delete (reopened databases run with foreign keys off).
  W2_STATEMENTS: `
    CREATE TABLE IF NOT EXISTS w2_statements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      income_source_id INTEGER,
      year INTEGER NOT NULL,
      employer_name TEXT NOT NULL,
      wages REAL NOT NULL,
      federal_tax REAL NOT NULL DEFAULT 0,
      social_security_tax REAL NOT NULL DEFAULT 0,
      medicare_tax REAL NOT NULL DEFAULT 0,
      state_tax REAL NOT NULL DEFAULT 0,
      local_tax REAL NOT NULL DEFAULT 0,
      other_deductions REAL NOT NULL DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE SET NULL,
      FOREIGN KEY (income_source_id) REFERENCES income_sources (id) ON DELETE SET NULL
    )
  `,

  PROJECTS: `
    CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      company_name TEXT,
      contact_details TEXT,
      project_category TEXT CHECK(project_category IN ('plumbing', 'electrical', 'hvac', 'roofing', 'flooring', 'painting', 'landscaping', 'general_contractor', 'other')) DEFAULT 'other',
      status TEXT CHECK(status IN ('planning', 'in_progress', 'completed', 'on_hold')) DEFAULT 'planning',
      start_date DATE,
      end_date DATE,
      estimated_cost REAL DEFAULT 0,
      actual_cost REAL DEFAULT 0,
      notes TEXT,
      -- Optional savings fund: contributions accrue monthly into the linked
      -- budget category from contribution_start_month ('YYYY-MM').
      budget_category_id INTEGER REFERENCES categories (id) ON DELETE SET NULL,
      monthly_contribution REAL,
      contribution_start_month TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `,

  TRIPS: `
    CREATE TABLE IF NOT EXISTS trips (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      destination TEXT,
      purpose TEXT,
      trip_category TEXT CHECK(trip_category IN ('business', 'vacation', 'family', 'medical', 'education', 'other')) DEFAULT 'other',
      status TEXT CHECK(status IN ('planning', 'in_progress', 'completed', 'cancelled')) DEFAULT 'planning',
      start_date DATE,
      end_date DATE,
      estimated_cost REAL DEFAULT 0,
      actual_cost REAL DEFAULT 0,
      notes TEXT,
      -- Optional savings fund (see projects).
      budget_category_id INTEGER REFERENCES categories (id) ON DELETE SET NULL,
      monthly_contribution REAL,
      contribution_start_month TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      -- Version 9: business expenses. 'personal' trips show no business UI;
      -- on a 'business' trip a newly linked expense is fully business, on a
      -- 'mixed' one it starts personal. reimburser is who pays it back.
      expense_mode TEXT NOT NULL DEFAULT 'personal' CHECK(expense_mode IN ('personal', 'business', 'mixed')),
      reimburser TEXT
    )
  `,

  // Version 9: the business part of a trip expense. One row per transaction,
  // valid only while transactions.trip_id still equals trip_id (the service
  // prunes rows whose transaction moved or left the trip; never rely on the
  // ON DELETE actions, foreign keys are off on reopened databases).
  //   business_amount  the business part, a positive magnitude in the
  //                    transaction's account currency, at most the charge
  //   status           pending -> submitted -> reimbursed, or denied (a
  //                    denied business part counts as personal again)
  //   reimbursement_id the receipt that marked it reimbursed (NULL when the
  //                    status was set by hand); deleting that receipt sets
  //                    the part back to submitted
  TRIP_EXPENSE_ALLOCATIONS: `
    CREATE TABLE IF NOT EXISTS trip_expense_allocations (
      transaction_id INTEGER PRIMARY KEY,
      trip_id INTEGER NOT NULL,
      business_amount REAL NOT NULL CHECK(business_amount >= 0),
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'submitted', 'reimbursed', 'denied')),
      note TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      reimbursement_id INTEGER,
      FOREIGN KEY (transaction_id) REFERENCES transactions (id) ON DELETE CASCADE,
      FOREIGN KEY (trip_id) REFERENCES trips (id) ON DELETE CASCADE,
      FOREIGN KEY (reimbursement_id) REFERENCES trip_reimbursements (id) ON DELETE SET NULL
    )
  `,

  // Version 9: money received back for a trip's business expenses. amount is
  // in the default currency and need not match what was claimed. A receipt
  // may point at the deposit it arrived in, which is often a paycheck.
  TRIP_REIMBURSEMENTS: `
    CREATE TABLE IF NOT EXISTS trip_reimbursements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      trip_id INTEGER NOT NULL,
      amount REAL NOT NULL CHECK(amount > 0),
      received_date DATE,
      transaction_id INTEGER,
      note TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (trip_id) REFERENCES trips (id) ON DELETE CASCADE,
      FOREIGN KEY (transaction_id) REFERENCES transactions (id) ON DELETE SET NULL
    )
  `,

  // Staging area for CSV import. Cleared before and after every import, so a
  // migration that changes its shape can simply drop and recreate it. The
  // classification columns are filled by the import's detection step and
  // copied into transactions by BULK_INSERT_FROM_TEMP.
  TEMP_IMPORT_TRANSACTIONS: `
    CREATE TABLE IF NOT EXISTS temp_import_transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date DATE NOT NULL,
      amount REAL NOT NULL,
      description TEXT NOT NULL,
      comment TEXT,
      account_id INTEGER NOT NULL,
      card_id INTEGER,
      category_id INTEGER,
      company_id INTEGER,
      project_id INTEGER,
      trip_id INTEGER,
      type TEXT CHECK(type IN ('income', 'expense', 'refund', 'transfer')) NOT NULL,
      transaction_hash TEXT,
      hash_variation_seed INTEGER DEFAULT 0,
      external_id TEXT,
      transfer_group_id TEXT,
      type_source TEXT CHECK(type_source IN ('sign', 'rule', 'pair', 'inferred', 'manual')) NOT NULL DEFAULT 'sign',
      type_confidence REAL
    )
  `,

  // Statement balances: what the bank (or the loan ledger) says an account
  // held at the end of as_of_date, signed like transactions (negative on a
  // card or loan is owed). The newest one is the account's balance anchor
  // (src/lib/accountBalances.ts); for a transacted account two consecutive
  // ones are checked against the transactions between them
  // (src/lib/statementReconciliation.ts).
  //   source           'manual' entered on the Accounts page (also the sample set)
  //                    'import' the closing balance of an imported statement
  //                    'loan'   the balance the loan ledger computes for a
  //                             linked account; never reconciled
  //   import_batch_id  the import that captured it (version 12), so undoing
  //                    that import removes it. No foreign key: the app removes
  //                    the rows itself (reopened databases run with foreign
  //                    keys off).
  ACCOUNT_BALANCE_SNAPSHOTS: `
    CREATE TABLE IF NOT EXISTS account_balance_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id INTEGER NOT NULL,
      as_of_date DATE NOT NULL,
      balance REAL NOT NULL,
      note TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      source TEXT NOT NULL DEFAULT 'manual' CHECK(source IN ('manual', 'import', 'loan')),
      import_batch_id INTEGER,
      UNIQUE (account_id, as_of_date),
      FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE
    )
  `,

  // default_category_id lets a rule categorize matching rows at import time,
  // not just name the merchant.
  MERCHANT_RULES: `
    CREATE TABLE IF NOT EXISTS merchant_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rule_key TEXT NOT NULL UNIQUE,
      source TEXT CHECK(source IN ('community', 'user')) NOT NULL DEFAULT 'user',
      pattern TEXT NOT NULL,
      match_type TEXT CHECK(match_type IN ('exact', 'prefix', 'contains')) NOT NULL DEFAULT 'prefix',
      priority INTEGER NOT NULL DEFAULT 100,
      merchant_name TEXT NOT NULL,
      service_name TEXT,
      default_kind TEXT CHECK(default_kind IN ('subscription', 'bill', 'purchase', 'unknown')) NOT NULL DEFAULT 'unknown',
      enabled INTEGER NOT NULL DEFAULT 1,
      user_modified INTEGER NOT NULL DEFAULT 0,
      notes TEXT,
      default_category_id INTEGER,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (default_category_id) REFERENCES categories (id) ON DELETE SET NULL
    )
  `,

  RECURRING_SERIES: `
    CREATE TABLE IF NOT EXISTS recurring_series (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      company_id INTEGER,
      rule_id INTEGER,
      kind TEXT CHECK(kind IN ('subscription', 'bill')) NOT NULL DEFAULT 'subscription',
      cadence TEXT CHECK(cadence IN ('weekly', 'biweekly', 'monthly', 'quarterly', 'yearly', 'irregular')) NOT NULL DEFAULT 'monthly',
      expected_amount REAL,
      amount_is_variable INTEGER NOT NULL DEFAULT 0,
      status TEXT CHECK(status IN ('candidate', 'active', 'inactive', 'ignored')) NOT NULL DEFAULT 'candidate',
      match_key TEXT NOT NULL UNIQUE,
      last_seen_date DATE,
      next_expected_date DATE,
      notes TEXT,
      -- Payment reminders: non-autopay series are surfaced as notifications;
      -- due_day (1-31) overrides the detected next_expected_date when set.
      is_autopay INTEGER NOT NULL DEFAULT 0,
      due_day INTEGER,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (company_id) REFERENCES companies (id) ON DELETE SET NULL,
      FOREIGN KEY (rule_id) REFERENCES merchant_rules (id) ON DELETE SET NULL
    )
  `,

  TRANSACTION_SERIES_LINKS: `
    CREATE TABLE IF NOT EXISTS transaction_series_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      transaction_id INTEGER NOT NULL UNIQUE,
      series_id INTEGER NOT NULL,
      match_source TEXT CHECK(match_source IN ('rule', 'heuristic', 'ai', 'manual')) NOT NULL DEFAULT 'rule',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (transaction_id) REFERENCES transactions (id) ON DELETE CASCADE,
      FOREIGN KEY (series_id) REFERENCES recurring_series (id) ON DELETE CASCADE
    )
  `,

  APP_METADATA: `
    CREATE TABLE IF NOT EXISTS app_metadata (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `,

  // Version 6: manual exchange rates. rate = units of the default currency
  // (app_metadata 'preferences.defaultCurrency', USD when unset) per 1 unit of
  // `currency`; NULL = unknown, and rows in that currency drop out of every
  // cross-account total until a rate is entered (sqlMoneyExpressions.ts). The
  // default currency itself never needs a row: its rate is 1 by definition.
  EXCHANGE_RATES: `
    CREATE TABLE IF NOT EXISTS exchange_rates (
      currency TEXT PRIMARY KEY,
      rate REAL,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `,

  // Reminders (user-created: birthdays, anniversaries, seasonal chores) and
  // alerts (system-generated: overdue non-autopay payments, budget overspend).
  // A reminder's due_date is its next occurrence; `recurrence` advances it.
  // System alerts upsert on dedupe_key so rescans are idempotent.
  NOTIFICATIONS: `
    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT CHECK(kind IN ('reminder', 'alert')) NOT NULL,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT,
      due_date DATE,
      recurrence TEXT CHECK(recurrence IN ('once', 'monthly', 'yearly')) NOT NULL DEFAULT 'once',
      lead_days INTEGER,
      status TEXT CHECK(status IN ('active', 'snoozed', 'dismissed', 'done')) NOT NULL DEFAULT 'active',
      snoozed_until DATE,
      source TEXT CHECK(source IN ('user', 'system')) NOT NULL DEFAULT 'user',
      dedupe_key TEXT UNIQUE,
      entity_table TEXT,
      entity_id INTEGER,
      payload_json TEXT,
      last_notified_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `,

  // Per-type notification defaults; `type` uses the notifications.type
  // vocabulary. Missing rows fall back to built-in defaults in the app.
  NOTIFICATION_SETTINGS: `
    CREATE TABLE IF NOT EXISTS notification_settings (
      type TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL DEFAULT 1,
      lead_days INTEGER NOT NULL DEFAULT 7,
      os_notify INTEGER NOT NULL DEFAULT 0,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      grace_days INTEGER
    )
  `,

  // User-imported AI tool packs (declarative MCP-style tool definitions).
  // Built-in packs ship as static JSON and are not stored here.
  AI_TOOL_PACKS: `
    CREATE TABLE IF NOT EXISTS ai_tool_packs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pack_key TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      version TEXT,
      source TEXT CHECK(source IN ('builtin', 'user')) NOT NULL DEFAULT 'user',
      enabled INTEGER NOT NULL DEFAULT 1,
      definition_json TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `,

  // Per-tool enable flag and persisted consent policy; pack_key is NULL for
  // built-in TypeScript tools. 'ask' prompts inline, 'always' skips the
  // prompt, 'deny' blocks the tool entirely.
  AI_TOOL_SETTINGS: `
    CREATE TABLE IF NOT EXISTS ai_tool_settings (
      tool_name TEXT PRIMARY KEY,
      pack_key TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      consent TEXT CHECK(consent IN ('ask', 'always', 'deny')) NOT NULL DEFAULT 'ask',
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `,

  // Version 4: user-defined rules that decide a transaction's type from its
  // description ("PYMT BY FUNDS TRANSFER" → transfer, "EXT TRANSFER TO
  // HUNTINGTON" → transfer, "REFUND" → refund). Banks word these differently,
  // so the list is per household; patterns are matched against the normalized
  // description exactly like merchant_rules. account_id scopes a rule to one
  // account (NULL = any); counterpart_account_id names the other side of a
  // transfer when it is known, which the pairing step uses as a strong hint.
  CLASSIFICATION_RULES: `
    CREATE TABLE IF NOT EXISTS classification_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rule_key TEXT NOT NULL UNIQUE,
      source TEXT CHECK(source IN ('community', 'user')) NOT NULL DEFAULT 'user',
      pattern TEXT NOT NULL,
      match_type TEXT CHECK(match_type IN ('exact', 'prefix', 'contains')) NOT NULL DEFAULT 'contains',
      priority INTEGER NOT NULL DEFAULT 100,
      type TEXT CHECK(type IN ('income', 'expense', 'refund', 'transfer')) NOT NULL,
      account_id INTEGER,
      counterpart_account_id INTEGER,
      enabled INTEGER NOT NULL DEFAULT 1,
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE,
      FOREIGN KEY (counterpart_account_id) REFERENCES accounts (id) ON DELETE SET NULL
    )
  `,

  // Version 5: loans. A loan is money borrowed by one household member
  // (owner_user_id), optionally for a project (what the work was and who did
  // it) and optionally backed by a tracked 'loan' / 'credit' account whose
  // balance snapshot the app keeps in step with the computed balance.
  //   loan_type  installment        fixed APR, amortizing (auto, personal, mortgage)
  //              deferred_interest  promotional financing: no interest if the
  //                                 balance is paid by promo_end_date, otherwise
  //                                 interest from opened_date at
  //                                 deferred_interest_rate is charged back
  //              line_of_credit     revolving balance, interest on what is drawn
  //              other
  // interest_rate / deferred_interest_rate are APR percentages (6.49 = 6.49%).
  // allows_full_payoff = 0 means the lender forbids or penalizes early payoff
  // (prepayment_terms says what). expected_payment is the scheduled payment
  // the projection assumes; payment_due_day (1-31) is when it is due.
  LOANS: `
    CREATE TABLE IF NOT EXISTS loans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      loan_type TEXT CHECK(loan_type IN ('installment', 'deferred_interest', 'line_of_credit', 'other')) NOT NULL DEFAULT 'installment',
      status TEXT CHECK(status IN ('active', 'paid_off', 'closed')) NOT NULL DEFAULT 'active',
      owner_user_id INTEGER NOT NULL,
      project_id INTEGER,
      account_id INTEGER,
      lender TEXT,
      opened_date DATE,
      original_principal REAL NOT NULL DEFAULT 0,
      interest_rate REAL,
      term_months INTEGER,
      expected_payment REAL,
      payment_due_day INTEGER,
      first_payment_date DATE,
      allows_full_payoff INTEGER NOT NULL DEFAULT 1,
      prepayment_terms TEXT,
      promo_end_date DATE,
      deferred_interest_rate REAL,
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (owner_user_id) REFERENCES users (id) ON DELETE CASCADE,
      FOREIGN KEY (project_id) REFERENCES projects (id) ON DELETE SET NULL,
      FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE SET NULL
    )
  `,

  // Loan-owned description rules: a transaction whose normalized description
  // matches (merchant_rules semantics) and whose money leaves account_id
  // (NULL = any account) is a payment on the loan. These take precedence over
  // subscription detection: matched rows never become recurring series.
  LOAN_MATCH_RULES: `
    CREATE TABLE IF NOT EXISTS loan_match_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      loan_id INTEGER NOT NULL,
      pattern TEXT NOT NULL,
      match_type TEXT CHECK(match_type IN ('exact', 'prefix', 'contains')) NOT NULL DEFAULT 'contains',
      account_id INTEGER,
      enabled INTEGER NOT NULL DEFAULT 1,
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (loan_id) REFERENCES loans (id) ON DELETE CASCADE,
      FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE
    )
  `,

  // One row per payment. transaction_id links a tracked transaction (the
  // row's date/amount then mirror it); NULL is a payment recorded by hand
  // from an account the app does not track. principal_amount /
  // interest_amount are NULL while the split is computed from the loan
  // terms; split_source = 'manual' means the user typed the split from the
  // lender's statement and the computation must keep it.
  LOAN_PAYMENTS: `
    CREATE TABLE IF NOT EXISTS loan_payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      loan_id INTEGER NOT NULL,
      transaction_id INTEGER UNIQUE,
      payment_date DATE NOT NULL,
      amount REAL NOT NULL,
      principal_amount REAL,
      interest_amount REAL,
      split_source TEXT CHECK(split_source IN ('computed', 'manual')) NOT NULL DEFAULT 'computed',
      match_source TEXT CHECK(match_source IN ('rule', 'manual')) NOT NULL DEFAULT 'manual',
      notes TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (loan_id) REFERENCES loans (id) ON DELETE CASCADE,
      FOREIGN KEY (transaction_id) REFERENCES transactions (id) ON DELETE CASCADE
    )
  `,

  // Version 7: statement import. A profile is the remembered way to read one
  // bank's file shape, so a repeat import needs no mapping.
  //   format       'delimited' (CSV / TSV / semicolon text) or 'ofx' (OFX / QFX)
  //   fingerprint  what identifies the shape: the normalized header signature
  //                of a delimited file, or the institution + account type of
  //                an OFX file. Not unique: two accounts at one bank share it.
  //   account_id   the account files of this shape were last imported into
  //                (NULL = ask, or the file carries several accounts)
  //   config_json  the layout: column roles, date order, decimal separator,
  //                amount sign, reader options (ImportProfileConfig in
  //                src/lib/statementImport/types.ts)
  IMPORT_PROFILES: `
    CREATE TABLE IF NOT EXISTS import_profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      format TEXT CHECK(format IN ('delimited', 'ofx')) NOT NULL,
      fingerprint TEXT NOT NULL,
      institution TEXT,
      account_id INTEGER,
      config_json TEXT NOT NULL,
      use_count INTEGER NOT NULL DEFAULT 0,
      last_used_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE SET NULL
    )
  `,

  // What a statement file calls an account, for any account type (cards keep
  // living in account_cards, which also carries the cardholder).
  //   kind    'number'  an account number as exported: value holds its digits
  //                     only (masking characters dropped), last_four the
  //                     trailing four
  //           'label'   a text label with no usable number ("Joint Checking"):
  //                     value is lower-cased and trimmed, last_four is NULL
  //   source  'import'  remembered when the user confirmed an account for a file
  //           'manual'  typed by the user
  ACCOUNT_IDENTIFIERS: `
    CREATE TABLE IF NOT EXISTS account_identifiers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id INTEGER NOT NULL,
      kind TEXT CHECK(kind IN ('number', 'label')) NOT NULL,
      value TEXT NOT NULL,
      last_four TEXT,
      source TEXT CHECK(source IN ('import', 'manual')) NOT NULL DEFAULT 'import',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE
    )
  `,

  // How far an account's data is known to be complete (schema v8): one row
  // per account per import, written even when the file brought nothing new
  // (import_batch_id NULL), because an import without the payment is what
  // confirms the payment is missing. A payment is "overdue" only once the
  // latest data_through runs past its due date plus the posting grace.
  //   data_through             the date the imported data covers through
  //   through_source           'statement_end' the file's own end date (OFX DTEND)
  //                            'import_date'   the day of the import
  //                            'user'          set by the user at import
  //                            'backfill'      from an import run before v8
  //   latest_transaction_date  the newest date for the account in the file
  //                            (rows already stored included)
  // The rows go with their batch on undo and with their account on delete
  // (removed by the app: reopened databases run with foreign keys off).
  ACCOUNT_DATA_CHECKPOINTS: `
    CREATE TABLE IF NOT EXISTS account_data_checkpoints (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id INTEGER NOT NULL,
      import_batch_id INTEGER,
      checked_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      data_through DATE NOT NULL,
      through_source TEXT CHECK(through_source IN ('statement_end', 'import_date', 'user', 'backfill')) NOT NULL,
      latest_transaction_date DATE,
      FOREIGN KEY (account_id) REFERENCES accounts (id) ON DELETE CASCADE,
      FOREIGN KEY (import_batch_id) REFERENCES import_batches (id) ON DELETE CASCADE
    )
  `,

  // Version 11: what the AI assistant changed, so it can be undone. One change
  // set per tool call that wrote something (or per "Apply" in the Automation
  // tab); its entries are written by the TEMP triggers of
  // database-change-journal.js while the worker has the set's id in scope.
  //   source             'tool' a tool the model called, 'automation' a staged
  //                      suggestion the user applied
  //   tool_call_id       the provider's id of the call; ties the set to a
  //   message_id         tool badge and to a message of the chat
  //   summary_json       [{ table, inserted, updated, deleted }] (distinct rows)
  //   status             'open' while it is being recorded, then 'applied';
  //                      'undone' / 'partly_undone' after an undo (final)
  //   undo_result_json   { reverted, skipped: [{ table, op, rowId }] }
  // No CHECKs on the text columns: the service validates them, and a new
  // value must never need a table rebuild. Sets are pruned by age and count.
  AI_CHANGE_SETS: `
    CREATE TABLE IF NOT EXISTS ai_change_sets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source TEXT NOT NULL DEFAULT 'tool',
      tool_name TEXT NOT NULL,
      tool_call_id TEXT,
      message_id TEXT,
      arguments_json TEXT,
      summary_json TEXT,
      entry_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'open',
      undo_result_json TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      undone_at DATETIME
    )
  `,

  // Version 11: one row a change set touched, with the statement that puts it
  // back. undo_sql is complete SQL written by the journal triggers: a DELETE
  // (for an inserted row) or an UPDATE (for an updated row), each guarded by
  // the row's fingerprint so it only applies while the row is still as the
  // change left it, or an INSERT OR IGNORE (for a deleted row). Undo runs
  // them newest first and then deletes them.
  AI_CHANGE_ENTRIES: `
    CREATE TABLE IF NOT EXISTS ai_change_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      change_set_id INTEGER NOT NULL,
      table_name TEXT NOT NULL,
      op TEXT NOT NULL,
      row_id INTEGER NOT NULL,
      undo_sql TEXT NOT NULL,
      FOREIGN KEY (change_set_id) REFERENCES ai_change_sets (id) ON DELETE CASCADE
    )
  `,

  // Version 11: what a document says about one or more transactions: a
  // purchase receipt, a line of an expense report. One item can cover several
  // charges (a ride's fare and its tip are one line of the report), and a
  // charge can carry several items (its receipt and the report line), hence
  // the link table below. The file itself is never stored, only its name.
  //   kind          'purchase_receipt' | 'expense_report_line' | 'other'
  //   amount        the document's total for the item, in `currency`; NULL
  //                 when the document gives none. The app compares it with
  //                 the sum of the linked charges.
  //   details_json  { version: 1, fields: [{ key, label?, value, type? }] }
  //   source        'ai' saved by the assistant, 'manual' typed by the user
  // No CHECKs on kind and source: the service validates them.
  TRANSACTION_DETAILS: `
    CREATE TABLE IF NOT EXISTS transaction_details (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL DEFAULT 'other',
      title TEXT NOT NULL,
      document_name TEXT,
      amount REAL,
      currency TEXT,
      details_json TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'ai',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `,

  // Version 11: which transactions a document item covers. role says what
  // part of the item the charge is ("Fare", "Tip"). The rows go with their
  // transaction on delete and import undo, and an item left without any
  // transaction is removed (by the app: reopened databases run with foreign
  // keys off).
  TRANSACTION_DETAIL_LINKS: `
    CREATE TABLE IF NOT EXISTS transaction_detail_links (
      detail_id INTEGER NOT NULL,
      transaction_id INTEGER NOT NULL,
      role TEXT,
      PRIMARY KEY (detail_id, transaction_id),
      FOREIGN KEY (detail_id) REFERENCES transaction_details (id) ON DELETE CASCADE,
      FOREIGN KEY (transaction_id) REFERENCES transactions (id) ON DELETE CASCADE
    )
  `
};

// Indexes — run on every open (IF NOT EXISTS makes them idempotent). A table
// rebuilt by a migration loses its indexes with the old table; ensureIndexes()
// runs after migrations and recreates them on the new one.
export const CREATE_INDEXES = [
  `CREATE INDEX IF NOT EXISTS idx_transactions_date_id ON transactions(date DESC, id DESC)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_bpc_plan_category ON budget_plan_categories(plan_id, category_id)`,
  `CREATE INDEX IF NOT EXISTS idx_budget_plans_month ON budget_plans(effective_month)`,
  `CREATE INDEX IF NOT EXISTS idx_transactions_card ON transactions(card_id) WHERE card_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_transactions_type_date ON transactions(type, date)`,
  `CREATE INDEX IF NOT EXISTS idx_temp_import_transactions_hash ON temp_import_transactions(transaction_hash) WHERE transaction_hash IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_temp_import_transactions_external_id ON temp_import_transactions(account_id, external_id) WHERE external_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_merchant_rules_enabled ON merchant_rules(enabled, priority)`,
  `CREATE INDEX IF NOT EXISTS idx_recurring_series_status ON recurring_series(status, kind)`,
  `CREATE INDEX IF NOT EXISTS idx_tsl_series ON transaction_series_links(series_id)`,
  `CREATE INDEX IF NOT EXISTS idx_transactions_company_null ON transactions(company_id) WHERE company_id IS NULL`,
  `CREATE INDEX IF NOT EXISTS idx_transactions_category_null ON transactions(category_id) WHERE category_id IS NULL`,
  `CREATE INDEX IF NOT EXISTS idx_transactions_project_null ON transactions(project_id) WHERE project_id IS NULL`,
  // account_id has no index despite being an FK: supports list filtering by
  // account (account_id IN (...)) and the account/income analytics joins.
  `CREATE INDEX IF NOT EXISTS idx_transactions_account_id ON transactions(account_id)`,
  // trip_id is usually NULL, so a partial index stays small while accelerating
  // trip transaction lookups and trip cost rollups.
  `CREATE INDEX IF NOT EXISTS idx_transactions_trip_id ON transactions(trip_id) WHERE trip_id IS NOT NULL`,
  // Transfer pairing, import history and review flags are all sparse.
  `CREATE INDEX IF NOT EXISTS idx_transactions_transfer_group ON transactions(transfer_group_id) WHERE transfer_group_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_transactions_import_batch ON transactions(import_batch_id) WHERE import_batch_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_transactions_account_external_id ON transactions(account_id, external_id) WHERE external_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_transactions_flagged ON transactions(is_flagged) WHERE is_flagged = 1`,
  // Replaces the old single-column UNIQUE on last_four: still blocks true
  // dupes on the same account, but now allows different accounts to share a
  // last_four (disambiguated, when needed, by full_number below).
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_account_cards_account_last_four ON account_cards(account_id, last_four)`,
  // full_number is optional (used only to disambiguate cards that share a
  // last_four); unique only when present so most rows are unaffected.
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_account_cards_full_number ON account_cards(full_number) WHERE full_number IS NOT NULL`,
  // last_four is only the trailing column of the composite unique index
  // above, so restore a plain leading index for lookup-by-last-four alone.
  `CREATE INDEX IF NOT EXISTS idx_account_cards_last_four ON account_cards(last_four)`,
  // Version 3: notifications, payment reminders, budget funds, AI tool packs.
  `CREATE INDEX IF NOT EXISTS idx_notifications_status_due ON notifications(status, due_date)`,
  `CREATE INDEX IF NOT EXISTS idx_notifications_entity ON notifications(entity_table, entity_id) WHERE entity_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_recurring_series_autopay ON recurring_series(is_autopay, status)`,
  `CREATE INDEX IF NOT EXISTS idx_projects_budget_category ON projects(budget_category_id) WHERE budget_category_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_trips_budget_category ON trips(budget_category_id) WHERE budget_category_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_ai_tool_settings_pack ON ai_tool_settings(pack_key) WHERE pack_key IS NOT NULL`,
  // Version 4: transaction classification. Automatically typed rows awaiting
  // confirmation are sparse; the amount index serves transfer-pair lookups
  // (the opposite leg has the negated amount within a few days).
  `CREATE INDEX IF NOT EXISTS idx_transactions_type_review ON transactions(type_source) WHERE type_locked = 0 AND type_source != 'sign'`,
  `CREATE INDEX IF NOT EXISTS idx_transactions_amount_date ON transactions(amount, date)`,
  `CREATE INDEX IF NOT EXISTS idx_classification_rules_enabled ON classification_rules(enabled, priority)`,
  // Version 5: loans. Payments are read per loan (ledger) and by transaction
  // (the subscription scan skips loan payments); rules are read per loan.
  `CREATE INDEX IF NOT EXISTS idx_loans_owner ON loans(owner_user_id)`,
  `CREATE INDEX IF NOT EXISTS idx_loans_project ON loans(project_id) WHERE project_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_loan_match_rules_loan ON loan_match_rules(loan_id, enabled)`,
  `CREATE INDEX IF NOT EXISTS idx_loan_payments_loan_date ON loan_payments(loan_id, payment_date)`,
  // Version 7: statement import. A file is matched to its saved layout by
  // fingerprint, and to an account by the number or label it carries (the
  // full value first, then the last four digits).
  `CREATE INDEX IF NOT EXISTS idx_import_profiles_fingerprint ON import_profiles(fingerprint)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_account_identifiers_account_value ON account_identifiers(account_id, kind, value)`,
  `CREATE INDEX IF NOT EXISTS idx_account_identifiers_value ON account_identifiers(value)`,
  `CREATE INDEX IF NOT EXISTS idx_account_identifiers_last_four ON account_identifiers(last_four) WHERE last_four IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_account_data_checkpoints_account ON account_data_checkpoints(account_id, data_through)`,
  `CREATE INDEX IF NOT EXISTS idx_account_data_checkpoints_batch ON account_data_checkpoints(import_batch_id) WHERE import_batch_id IS NOT NULL`,
  // Version 9: trip business expenses are read per trip.
  `CREATE INDEX IF NOT EXISTS idx_trip_expense_allocations_trip ON trip_expense_allocations(trip_id)`,
  `CREATE INDEX IF NOT EXISTS idx_trip_reimbursements_trip ON trip_reimbursements(trip_id)`,
  // Version 10: income source splits, rules and deposits are read per source.
  `CREATE INDEX IF NOT EXISTS idx_income_source_splits_source ON income_source_splits(income_source_id, sort_order)`,
  `CREATE INDEX IF NOT EXISTS idx_income_source_match_rules_source ON income_source_match_rules(income_source_id)`,
  `CREATE INDEX IF NOT EXISTS idx_w2_statements_year ON w2_statements(year)`,
  `CREATE INDEX IF NOT EXISTS idx_income_source_deposits_source ON income_source_deposits(income_source_id, pay_date)`,
  // Version 11: a change set's entries are read newest first for undo; the
  // details of a transaction are read through its links.
  `CREATE INDEX IF NOT EXISTS idx_ai_change_entries_set ON ai_change_entries(change_set_id, id)`,
  `CREATE INDEX IF NOT EXISTS idx_transaction_detail_links_transaction ON transaction_detail_links(transaction_id)`,
];

// Schema versioning — applied by runMigrations() in database-worker.js.
//
// A fresh database gets every table from createTables() and is stamped with
// SCHEMA_VERSION directly; migrations only ever run against databases created
// by an older build. Each migration runs inside one transaction with foreign
// keys switched off (so rebuilding a parent table does not cascade-delete its
// children) and is verified with PRAGMA foreign_key_check before it commits.
//
// A migration's `statements` may contain:
//   - a SQL string (must be idempotent: CREATE TABLE IF NOT EXISTS, ...)
//   - { op: 'addColumn', table, column, ddl }        skipped if the column exists
//   - { op: 'dropTable', table }
//   - { op: 'rebuild', table, guardColumn, create, columnExpressions }
//       Recreates `table` from `create` (its CREATE_TABLES entry) to change
//       constraints: CREATE <table>_new -> INSERT ... SELECT (columns the old
//       table also has, or a SQL expression from columnExpressions) -> DROP old
//       -> RENAME. Skipped when the table already has `guardColumn`.
//   - { op: 'rehashTransactions' }                     recomputes legacy hashes
//   - an UPDATE ... WHERE string is allowed too when it is a no-op on rerun
//   - an INSERT INTO ... SELECT ... WHERE NOT EXISTS string likewise
export const SCHEMA_VERSION = 13;
export const MIGRATIONS = [
  {
    version: 1,
    statements: [
      CREATE_TABLES.MERCHANT_RULES,
      CREATE_TABLES.RECURRING_SERIES,
      CREATE_TABLES.TRANSACTION_SERIES_LINKS,
      CREATE_TABLES.APP_METADATA,
    ],
  },
  {
    version: 2,
    statements: [
      // Tables that shipped after version 1 without a migration entry.
      CREATE_TABLES.BUDGET_PLANS,
      CREATE_TABLES.BUDGET_PLAN_CATEGORIES,
      CREATE_TABLES.INCOME_SOURCES,
      // New in version 2.
      CREATE_TABLES.IMPORT_BATCHES,
      CREATE_TABLES.ACCOUNT_BALANCE_SNAPSHOTS,
      // accounts: 'joint' stops being a type and becomes an ownership; the type
      // list widens to loan / investment / retirement; balance and import
      // settings are added.
      {
        op: 'rebuild',
        table: 'accounts',
        guardColumn: 'ownership',
        create: CREATE_TABLES.ACCOUNTS,
        columnExpressions: {
          type: `CASE WHEN type = 'joint' THEN 'checking' ELSE type END`,
          ownership: `CASE WHEN type = 'joint' THEN 'joint' ELSE 'individual' END`,
        },
      },
      // transactions: type gains 'refund' and 'transfer'; review/exclusion
      // flags, transfer pairing, bank reference id and import batch are added.
      {
        op: 'rebuild',
        table: 'transactions',
        guardColumn: 'is_excluded',
        create: CREATE_TABLES.TRANSACTIONS,
        columnExpressions: {},
      },
      // The staging table carries its own type CHECK and is empty between imports.
      { op: 'dropTable', table: 'temp_import_transactions' },
      CREATE_TABLES.TEMP_IMPORT_TRANSACTIONS,
      {
        op: 'addColumn',
        table: 'income_sources',
        column: 'deposit_account_id',
        ddl: 'deposit_account_id INTEGER REFERENCES accounts (id) ON DELETE SET NULL',
      },
      { op: 'addColumn', table: 'income_sources', column: 'match_pattern', ddl: 'match_pattern TEXT' },
      {
        op: 'addColumn',
        table: 'merchant_rules',
        column: 'default_category_id',
        ddl: 'default_category_id INTEGER REFERENCES categories (id) ON DELETE SET NULL',
      },
      // Version-1 hashes were 32-bit and keyed differently on the CSV path;
      // recompute every legacy hash as SHA-256 keyed on the numeric account id.
      { op: 'rehashTransactions' },
    ],
  },
  {
    version: 3,
    statements: [
      // Notifications / reminders and the AI tool registry.
      CREATE_TABLES.NOTIFICATIONS,
      CREATE_TABLES.NOTIFICATION_SETTINGS,
      CREATE_TABLES.AI_TOOL_PACKS,
      CREATE_TABLES.AI_TOOL_SETTINGS,
      // recurring_series: autopay flag and explicit due day for payment reminders.
      { op: 'addColumn', table: 'recurring_series', column: 'is_autopay', ddl: 'is_autopay INTEGER NOT NULL DEFAULT 0' },
      { op: 'addColumn', table: 'recurring_series', column: 'due_day', ddl: 'due_day INTEGER' },
      // budget_plan_categories: per-category roll-over mode and reset marker.
      {
        op: 'addColumn',
        table: 'budget_plan_categories',
        column: 'carry_mode',
        ddl: "carry_mode TEXT CHECK(carry_mode IN ('none', 'surplus', 'deficit', 'both')) NOT NULL DEFAULT 'none'",
      },
      { op: 'addColumn', table: 'budget_plan_categories', column: 'carry_reset', ddl: 'carry_reset INTEGER NOT NULL DEFAULT 0' },
      // projects / trips: optional savings fund linked to a budget category.
      {
        op: 'addColumn',
        table: 'projects',
        column: 'budget_category_id',
        ddl: 'budget_category_id INTEGER REFERENCES categories (id) ON DELETE SET NULL',
      },
      { op: 'addColumn', table: 'projects', column: 'monthly_contribution', ddl: 'monthly_contribution REAL' },
      { op: 'addColumn', table: 'projects', column: 'contribution_start_month', ddl: 'contribution_start_month TEXT' },
      {
        op: 'addColumn',
        table: 'trips',
        column: 'budget_category_id',
        ddl: 'budget_category_id INTEGER REFERENCES categories (id) ON DELETE SET NULL',
      },
      { op: 'addColumn', table: 'trips', column: 'monthly_contribution', ddl: 'monthly_contribution REAL' },
      { op: 'addColumn', table: 'trips', column: 'contribution_start_month', ddl: 'contribution_start_month TEXT' },
    ],
  },
  {
    version: 4,
    statements: [
      // Transaction classification: description rules plus provenance and
      // confidence for automatically decided types.
      CREATE_TABLES.CLASSIFICATION_RULES,
      {
        op: 'addColumn',
        table: 'transactions',
        column: 'type_source',
        ddl: "type_source TEXT CHECK(type_source IN ('sign', 'rule', 'pair', 'inferred', 'manual')) NOT NULL DEFAULT 'sign'",
      },
      { op: 'addColumn', table: 'transactions', column: 'type_confidence', ddl: 'type_confidence REAL' },
      // Types the user already chose by hand (type_locked = 1) were manual decisions.
      `UPDATE transactions SET type_source = 'manual' WHERE type_locked = 1 AND type_source = 'sign'`,
      // The staging table gains the same columns; it is empty between imports.
      { op: 'dropTable', table: 'temp_import_transactions' },
      CREATE_TABLES.TEMP_IMPORT_TRANSACTIONS,
    ],
  },
  {
    version: 5,
    statements: [
      // Loans: terms, loan-owned payment rules and the payment ledger.
      CREATE_TABLES.LOANS,
      CREATE_TABLES.LOAN_MATCH_RULES,
      CREATE_TABLES.LOAN_PAYMENTS,
    ],
  },
  {
    version: 6,
    statements: [
      // Per-account currency (ISO 4217) and the manual exchange-rate table.
      { op: 'addColumn', table: 'accounts', column: 'currency', ddl: "currency TEXT NOT NULL DEFAULT 'USD'" },
      CREATE_TABLES.EXCHANGE_RATES,
    ],
  },
  {
    version: 7,
    statements: [
      // Statement import: saved file layouts, account numbers / labels for
      // any account type, and what each import run was read with and found.
      CREATE_TABLES.IMPORT_PROFILES,
      CREATE_TABLES.ACCOUNT_IDENTIFIERS,
      {
        op: 'addColumn',
        table: 'import_batches',
        column: 'profile_id',
        ddl: 'profile_id INTEGER REFERENCES import_profiles (id) ON DELETE SET NULL',
      },
      { op: 'addColumn', table: 'import_batches', column: 'file_format', ddl: 'file_format TEXT' },
      { op: 'addColumn', table: 'import_batches', column: 'issues_json', ddl: 'issues_json TEXT' },
    ],
  },
  {
    version: 8,
    statements: [
      // How far each account's data is complete, so a payment is overdue only
      // when an import newer than its due date does not show it.
      CREATE_TABLES.ACCOUNT_DATA_CHECKPOINTS,
      { op: 'addColumn', table: 'notification_settings', column: 'grace_days', ddl: 'grace_days INTEGER' },
      // Earlier imports count as complete through the day before the UTC day
      // they ran (never before their newest row): imported_at is UTC, so its
      // date can be a day ahead of the local import day, and a date too early
      // only waits for the next import, while one too late confirms a miss
      // early. One row per batch and account it wrote to.
      `INSERT INTO account_data_checkpoints (account_id, import_batch_id, checked_at, data_through, through_source, latest_transaction_date)
       SELECT t.account_id, b.id, b.imported_at,
              MAX(COALESCE(b.max_date, date(b.imported_at, '-1 day')), date(b.imported_at, '-1 day')),
              'backfill', MAX(t.date)
         FROM import_batches b
         JOIN transactions t ON t.import_batch_id = b.id
         -- Rows of an account deleted while foreign keys were off would fail the FK check.
         JOIN accounts a ON a.id = t.account_id
        WHERE NOT EXISTS (SELECT 1 FROM account_data_checkpoints c
                           WHERE c.import_batch_id = b.id AND c.account_id = t.account_id)
        GROUP BY b.id, t.account_id`,
    ],
  },
  {
    version: 9,
    statements: [
      // Trip business expenses: how a trip's expenses split between business
      // and personal, and the reimbursements received for them.
      {
        op: 'addColumn',
        table: 'trips',
        column: 'expense_mode',
        ddl: "expense_mode TEXT NOT NULL DEFAULT 'personal' CHECK(expense_mode IN ('personal', 'business', 'mixed'))",
      },
      { op: 'addColumn', table: 'trips', column: 'reimburser', ddl: 'reimburser TEXT' },
      CREATE_TABLES.TRIP_EXPENSE_ALLOCATIONS,
      CREATE_TABLES.TRIP_REIMBURSEMENTS,
      // Dev databases made from an earlier build of this version lack it.
      { op: 'addColumn', table: 'trip_expense_allocations', column: 'reimbursement_id', ddl: 'reimbursement_id INTEGER' },
      // A business trip starts with business expenses (a no-op on rerun).
      `UPDATE trips SET expense_mode = 'business' WHERE trip_category = 'business' AND expense_mode = 'personal'`,
    ],
  },
  {
    version: 10,
    statements: [
      // Income sources: split direct deposit, statement descriptions and the
      // deposits received, plus the employer name used to find them.
      { op: 'addColumn', table: 'income_sources', column: 'employer_name', ddl: 'employer_name TEXT' },
      CREATE_TABLES.INCOME_SOURCE_SPLITS,
      CREATE_TABLES.INCOME_SOURCE_MATCH_RULES,
      CREATE_TABLES.INCOME_SOURCE_DEPOSITS,
      // The v2 single deposit account becomes the remainder split, and the v2
      // match pattern a prefix rule (both no-ops on rerun). Accounts deleted
      // while foreign keys were off would fail the FK check, so join them.
      `INSERT INTO income_source_splits (income_source_id, account_id, allocation, value, sort_order)
       SELECT s.id, s.deposit_account_id, 'remainder', NULL, 0
         FROM income_sources s
         JOIN accounts a ON a.id = s.deposit_account_id
        WHERE NOT EXISTS (SELECT 1 FROM income_source_splits x WHERE x.income_source_id = s.id)
          AND s.kind = 'recurring_salary'`,
      `INSERT INTO income_source_match_rules (income_source_id, pattern, match_type)
       SELECT s.id, UPPER(TRIM(s.match_pattern)), 'prefix'
         FROM income_sources s
        WHERE NOT EXISTS (SELECT 1 FROM income_source_match_rules r WHERE r.income_source_id = s.id)
          AND s.match_pattern IS NOT NULL AND TRIM(s.match_pattern) != ''`,
    ],
  },
  {
    version: 11,
    statements: [
      // The AI assistant's change log (undo) and what documents say about
      // transactions. Four new tables, nothing existing changes.
      CREATE_TABLES.AI_CHANGE_SETS,
      CREATE_TABLES.AI_CHANGE_ENTRIES,
      CREATE_TABLES.TRANSACTION_DETAILS,
      CREATE_TABLES.TRANSACTION_DETAIL_LINKS,
    ],
  },
  {
    version: 12,
    statements: [
      // Statement balances say where they came from, and which import
      // captured them (so undoing the import removes them).
      {
        op: 'addColumn',
        table: 'account_balance_snapshots',
        column: 'source',
        ddl: "source TEXT NOT NULL DEFAULT 'manual' CHECK(source IN ('manual', 'import', 'loan'))",
      },
      { op: 'addColumn', table: 'account_balance_snapshots', column: 'import_batch_id', ddl: 'import_batch_id INTEGER' },
      // Until now only the loan ledger wrote balances with this note; they are
      // computed, not statements to reconcile (a no-op on rerun).
      `UPDATE account_balance_snapshots SET source = 'loan' WHERE source = 'manual' AND note LIKE 'Loan: %'`,
    ],
  },
  {
    version: 13,
    // W-2s per person and year. One new table, nothing existing changes.
    statements: [CREATE_TABLES.W2_STATEMENTS],
  },
];

// Default Data Inserts
export const DEFAULT_DATA = {
  CATEGORIES: `
    INSERT OR IGNORE INTO categories (id, name, color, type) VALUES
    (1, 'Groceries', '#4caf50', 'expense'),
    (2, 'Utilities', '#ff9800', 'expense'),
    (3, 'Transportation', '#2196f3', 'expense'),
    (4, 'Entertainment', '#9c27b0', 'expense'),
    (5, 'Healthcare', '#f44336', 'expense'),
    (6, 'Dining Out', '#ff5722', 'expense'),
    (7, 'Shopping', '#795548', 'expense'),
    (8, 'Education', '#607d8b', 'expense'),
    (9, 'Travel', '#00bcd4', 'expense'),
    (10, 'Other Expenses', '#9e9e9e', 'expense'),
    (11, 'Salary', '#4caf50', 'income'),
    (12, 'Freelance', '#8bc34a', 'income'),
    (13, 'Investment', '#cddc39', 'income'),
    (14, 'Other Income', '#ffeb3b', 'income')
  `,

  USERS: `
    INSERT OR IGNORE INTO users (id, display_name, is_primary) VALUES
    (1, 'Default User', 1)
  `,

  ACCOUNTS: `
    INSERT OR IGNORE INTO accounts (id, name, type, ownership, owner_user_id) VALUES
    (1, 'Primary Checking', 'checking', 'individual', 1),
    (2, 'Savings Account', 'savings', 'individual', 1),
    (3, 'Credit Card', 'credit', 'individual', 1)
  `,

  ACCOUNT_CARDS: `
    INSERT OR IGNORE INTO account_cards (id, account_id, last_four, nickname, user_id) VALUES
    (1, 1, '1234', 'Main Debit Card', 1),
    (2, 2, '5678', NULL, 1),
    (3, 3, '9012', 'Primary Credit Card', 1)
  `,

  TRIPS: `
    INSERT OR IGNORE INTO trips (id, name, destination, purpose, trip_category, status, expense_mode) VALUES
    (1, 'Summer Vacation 2024', 'Hawaii', 'Family vacation', 'vacation', 'planning', 'personal'),
    (2, 'Business Conference NYC', 'New York', 'Annual company conference', 'business', 'planning', 'business')
  `
};
