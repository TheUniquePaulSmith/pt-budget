# Updated Database ER Diagram

Based on the current database schema (source of truth: `public/database-schema.js`), including users, accounts, account cards, trips, merchant rules, and recurring-subscription tracking:

```mermaid
erDiagram
    USERS {
        int id PK
        string display_name
        datetime created_at
        datetime updated_at
    }

    ACCOUNTS {
        int id PK
        string name
        string type
        int owner_user_id FK
        string currency
        datetime created_at
        datetime updated_at
    }

    EXCHANGE_RATES {
        string currency PK
        real rate
        datetime updated_at
    }

    ACCOUNT_CARDS {
        int id PK
        int account_id FK
        string last_four
        string full_number
        string nickname
        int user_id FK
        datetime created_at
    }

    ACCOUNT_IDENTIFIERS {
        int id PK
        int account_id FK
        string kind
        string value
        string last_four
        string source
        datetime created_at
    }

    ACCOUNT_DATA_CHECKPOINTS {
        int id PK
        int account_id FK
        int import_batch_id FK
        datetime checked_at
        date data_through
        string through_source
        date latest_transaction_date
    }

    IMPORT_PROFILES {
        int id PK
        string name
        string format
        string fingerprint
        string institution
        int account_id FK
        string config_json
        int use_count
        datetime last_used_at
        datetime created_at
        datetime updated_at
    }

    CATEGORIES {
        int id PK
        string name
        string color
        string type
        datetime created_at
        datetime updated_at
    }

    COMPANIES {
        int id PK
        string name
        datetime created_at
        datetime updated_at
    }

    PROJECTS {
        int id PK
        string name
        string company_name
        string contact_details
        string project_category
        string status
        date start_date
        date end_date
        float estimated_cost
        float actual_cost
        string notes
        int budget_category_id FK
        float monthly_contribution
        string contribution_start_month
        datetime created_at
        datetime updated_at
    }

    TRIPS {
        int id PK
        string name
        string destination
        string purpose
        string trip_category
        string status
        date start_date
        date end_date
        float estimated_cost
        float actual_cost
        string notes
        int budget_category_id FK
        float monthly_contribution
        string contribution_start_month
        datetime created_at
        datetime updated_at
        string expense_mode
        string reimburser
    }

    TRIP_EXPENSE_ALLOCATIONS {
        int transaction_id PK
        int trip_id FK
        float business_amount
        string status
        string note
        datetime created_at
        datetime updated_at
        int reimbursement_id FK
    }

    TRIP_REIMBURSEMENTS {
        int id PK
        int trip_id FK
        float amount
        date received_date
        int transaction_id FK
        string note
        datetime created_at
    }

    TRANSACTIONS {
        int id PK
        date date
        float amount
        string description
        int account_id FK
        int category_id FK
        int company_id FK
        int project_id FK
        int trip_id FK
        string type
        string transaction_hash
        int hash_variation_seed
        string external_id
        string transfer_group_id
        int type_locked
        string type_source
        float type_confidence
        int is_excluded
        int is_flagged
        int import_batch_id FK
        datetime created_at
        datetime updated_at
    }

    TEMP_IMPORT_TRANSACTIONS {
        int id PK
        date date
        float amount
        string description
        int account_id
        string type
        string transaction_hash
        int hash_variation_seed
        string external_id
        string transfer_group_id
        string type_source
        float type_confidence
    }

    CLASSIFICATION_RULES {
        int id PK
        string rule_key UK
        string source
        string pattern
        string match_type
        int priority
        string type
        int account_id FK
        int counterpart_account_id FK
        int enabled
        string notes
        datetime created_at
        datetime updated_at
    }

    BUDGETS {
        int id PK
        int category_id FK
        float amount
        string period
        date start_date
        date end_date
        datetime created_at
        datetime updated_at
    }

    MERCHANT_RULES {
        int id PK
        string rule_key UK
        string source
        string pattern
        string match_type
        int priority
        string merchant_name
        string service_name
        string default_kind
        int enabled
        int user_modified
        string notes
        datetime created_at
        datetime updated_at
    }

    RECURRING_SERIES {
        int id PK
        string name
        int company_id FK
        int rule_id FK
        string kind
        string cadence
        float expected_amount
        int amount_is_variable
        string status
        string match_key UK
        date last_seen_date
        date next_expected_date
        string notes
        int is_autopay
        int due_day
        datetime created_at
        datetime updated_at
    }

    TRANSACTION_SERIES_LINKS {
        int id PK
        int transaction_id FK
        int series_id FK
        string match_source
        datetime created_at
    }

    APP_METADATA {
        string key PK
        string value
        datetime updated_at
    }

    BUDGET_PLANS {
        int id PK
        string effective_month UK
        float total_amount
        string notes
        datetime created_at
        datetime updated_at
    }

    BUDGET_PLAN_CATEGORIES {
        int id PK
        int plan_id FK
        int category_id FK
        float amount
        string carry_mode
        int carry_reset
        datetime created_at
        datetime updated_at
    }

    NOTIFICATIONS {
        int id PK
        string kind
        string type
        string title
        string body
        date due_date
        string recurrence
        int lead_days
        string status
        date snoozed_until
        string source
        string dedupe_key UK
        string entity_table
        int entity_id
        string payload_json
        datetime last_notified_at
        datetime created_at
        datetime updated_at
    }

    NOTIFICATION_SETTINGS {
        string type PK
        int enabled
        int lead_days
        int os_notify
        datetime updated_at
        int grace_days
    }

    AI_TOOL_PACKS {
        int id PK
        string pack_key UK
        string name
        string version
        string source
        int enabled
        string definition_json
        datetime created_at
        datetime updated_at
    }

    AI_TOOL_SETTINGS {
        string tool_name PK
        string pack_key
        int enabled
        string consent
        datetime updated_at
    }

    AI_CHANGE_SETS {
        int id PK
        string source
        string tool_name
        string tool_call_id
        string message_id
        string arguments_json
        string summary_json
        int entry_count
        string status
        string undo_result_json
        datetime created_at
        datetime undone_at
    }

    AI_CHANGE_ENTRIES {
        int id PK
        int change_set_id FK
        string table_name
        string op
        int row_id
        string undo_sql
    }

    TRANSACTION_DETAILS {
        int id PK
        string kind
        string title
        string document_name
        float amount
        string currency
        string details_json
        string source
        datetime created_at
        datetime updated_at
    }

    TRANSACTION_DETAIL_LINKS {
        int detail_id PK
        int transaction_id PK
        string role
    }

    USERS ||--o{ ACCOUNTS : owns
    ACCOUNTS ||--o{ ACCOUNT_CARDS : has
    USERS ||--o{ ACCOUNT_CARDS : carries
    ACCOUNTS ||--o{ ACCOUNT_IDENTIFIERS : known_as
    ACCOUNTS ||--o{ ACCOUNT_DATA_CHECKPOINTS : imported_through
    IMPORT_BATCHES ||--o{ ACCOUNT_DATA_CHECKPOINTS : records
    ACCOUNTS ||--o{ IMPORT_PROFILES : last_imported_into
    ACCOUNTS ||--o{ TRANSACTIONS : contains
    CATEGORIES ||--o{ TRANSACTIONS : categorizes
    COMPANIES ||--o{ TRANSACTIONS : associated_with
    PROJECTS ||--o{ TRANSACTIONS : includes
    TRIPS ||--o{ TRANSACTIONS : includes
    TRIPS ||--o{ TRIP_EXPENSE_ALLOCATIONS : splits
    TRANSACTIONS ||--o| TRIP_EXPENSE_ALLOCATIONS : business_part
    TRIPS ||--o{ TRIP_REIMBURSEMENTS : paid_back_by
    TRANSACTIONS ||--o{ TRIP_REIMBURSEMENTS : arrived_in
    TRIP_REIMBURSEMENTS ||--o{ TRIP_EXPENSE_ALLOCATIONS : paid
    CATEGORIES ||--o{ BUDGETS : has
    COMPANIES ||--o{ RECURRING_SERIES : bills_through
    MERCHANT_RULES ||--o{ RECURRING_SERIES : derives
    RECURRING_SERIES ||--o{ TRANSACTION_SERIES_LINKS : groups
    TRANSACTIONS ||--o| TRANSACTION_SERIES_LINKS : linked_by
    BUDGET_PLANS ||--o{ BUDGET_PLAN_CATEGORIES : allocates
    CATEGORIES ||--o{ BUDGET_PLAN_CATEGORIES : budgeted_as
    CATEGORIES ||--o{ PROJECTS : funds
    CATEGORIES ||--o{ TRIPS : funds
    ACCOUNTS ||--o{ CLASSIFICATION_RULES : scopes
    ACCOUNTS ||--o{ CLASSIFICATION_RULES : counterpart_of
    TRANSACTIONS ||--o| TRANSACTIONS : transfer_group_id
    AI_CHANGE_SETS ||--o{ AI_CHANGE_ENTRIES : recorded
    TRANSACTION_DETAILS ||--o{ TRANSACTION_DETAIL_LINKS : covers
    TRANSACTIONS ||--o{ TRANSACTION_DETAIL_LINKS : described_by
```

## Key Features:

1. **Users Table**: Central user management with display names
2. **Accounts + Account Cards**: Accounts are owned via `owner_user_id`; card last-four digits live on `account_cards` and drive account matching when a statement file is imported (accounts without a card are matched through `account_identifiers`). `account_cards.last_four` is unique per account (not globally), so different accounts may share a last-four; an optional `full_number` disambiguates them (used only for matching — never displayed, since the UI always shows just the last four digits) via `idx_account_cards_full_number`
3. **Trips Table**: Full trip management with categories, status, dates, and costs
4. **Transaction Labeling**: Transactions can be associated with both projects and trips
5. **CSV Import Staging**: `temp_import_transactions` stages imports for duplicate analysis before `transactions` receives them
6. **Merchant Rules**: Community-seeded + user-defined description patterns that map raw bank charge descriptions to merchants (`companies`), optional services, and a default kind (subscription / bill / purchase). Community reseeds respect `user_modified`
7. **Recurring Series**: Detected subscriptions and recurring bills with cadence, expected amount, status lifecycle (candidate → active / inactive / ignored), and idempotent rescans via unique `match_key`
8. **Transaction–Series Links**: Join table connecting transactions to their recurring series (avoids altering the transactions table)
9. **App Metadata**: Key/value store for versioned assets such as the community merchant-rules seed version. Feature code namespaces its keys (`notifications.*`, `ai.*`, `logging.*`); `ai.provider.config` holds the AI provider profiles (including API keys, which is why they live in the encrypted database)
10. **Budget Carry-over** (v3): `budget_plan_categories.carry_mode` rolls unused (`surplus`), overspent (`deficit`) or both into the next month; `carry_reset = 1` zeroes the carried balance from that plan's `effective_month`
11. **Savings Funds** (v3): a project or trip may link to a budget category (`budget_category_id`) with a `monthly_contribution` accruing from `contribution_start_month`; the fund balance is contributions minus linked spend
12. **Notifications** (v3): user reminders (birthday / anniversary / seasonal / custom; once, monthly, yearly) and system alerts (overdue non-autopay payments, budget overspend). Alerts upsert on `dedupe_key` so rescans are idempotent; `notification_settings` holds per-type lead-time defaults. `recurring_series.is_autopay` / `due_day` drive payment reminders
13. **AI Tool Registry** (v3): `ai_tool_packs` stores user-imported declarative tool packs; `ai_tool_settings` stores the per-tool enable flag and consent policy (`ask` / `always` / `deny`)
14. **Transaction Classification** (v4): `transactions.type` (`income` / `expense` / `refund` / `transfer`) is the only thing analytics look at; `type_source` records how it was decided (`sign` default, `rule`, `pair`, `inferred`, `manual`) and `type_confidence` the detector's confidence. The two legs of a transfer share `transfer_group_id`. `classification_rules` holds the household's description patterns ("PYMT BY FUNDS TRANSFER" → transfer), optionally scoped to one account and naming the transfer's counterpart account. `type_locked = 1` / `type_source = 'manual'` marks a user decision that automatic classification never overrides. The classifier (`src/lib/transactionClassifier.ts`) runs on the staged rows of a CSV import, on demand from the Transactions page, and once per database on open
15. **Statement Import** (v7): `import_profiles` remembers how to read one bank's file shape (`format` `delimited` / `ofx`, a `fingerprint` of the header signature or of the OFX institution + account type, the layout in `config_json`, and the account it was last imported into). `account_identifiers` stores what a statement file calls an account — a `number` (digits only, with `last_four`) or a text `label` — for any account type, so checking, savings and loan accounts can be recognised the way cards are through `account_cards`. `import_batches` records the profile, the `file_format` and an `issues_json` summary of what the import analysis found; `source = 'csv'` means "from a statement file" of any format
16. **Account freshness** (v8): `account_data_checkpoints` records, for every account an import touched, how far its data is complete (`data_through`: the OFX statement end, the import day, or a date the user chose in the wizard) and the newest row the file had for it. A row is written even when the file brought nothing new (`import_batch_id` NULL), because that import is what confirms a payment is missing. An `overdue_payment` alert is confirmed only once the latest `data_through` of the series' account reaches the due date plus `notification_settings.grace_days` (default 3); before that it shows as "not confirmed" and fires no browser notification. Accounts never imported keep the device-date rule. An open account that was imported before and whose latest `data_through` is `notifications.staleAccountMonths` (app_metadata, default 6) months old raises a `stale_account` alert until a newer import
17. **AI change log** (v11): every write an AI tool makes is recorded row by row as its inverse statement, so the user can undo a change set from the AI panel's Changes tab. A row that was changed again afterwards is left as it is, and an undo that would leave other records pointing at something missing is rolled back. The log is kept in real tables because the worker reopens the database on every export
18. **Document details** (v11): what a receipt or an expense report says about transactions, as typed key / value fields. One item is linked to every transaction it covers (a ride's fare and its tip are two charges and one item), and the app compares the item's amount with the sum of those charges. The uploaded files themselves are never stored

## Relationships:

- **One-to-Many**: Users → Accounts → Transactions
- **Optional References**: Transactions can reference Projects, Trips, Categories, and Companies
- **Flexible Labeling**: Transactions can be labeled with either a Project OR a Trip (or neither)
- **Merchant Mapping**: `merchant_rules.merchant_name` is resolved to a `companies` row at match time (not a hard FK, so rules can seed before companies exist)
- **Subscriptions**: A transaction belongs to at most one recurring series (`transaction_series_links.transaction_id` is UNIQUE)
- **Transfers**: exactly two rows (in different accounts, opposite directions) share a `transfer_group_id`; deleting or re-typing one leg clears the group on the other
- **Document details**: one item (`transaction_details`) covers one or more transactions and a transaction can be covered by several items (`transaction_detail_links`, many-to-many with a `role`); the links go with their transaction and an item left covering nothing is removed, by the service
- **AI change log**: `ai_change_entries.row_id` is the rowid of a row in `table_name`, whatever that table is: not a foreign key

## Schema Versioning:

Schema changes are delivered by a `PRAGMA user_version`-gated migration runner in `public/database-worker.js` (`runMigrations()`), driven by the `MIGRATIONS` export in `public/database-schema.js`. Migration statements must be idempotent (`CREATE TABLE IF NOT EXISTS`) because fresh databases already receive all tables from `createTables()`, which creates every entry of `CREATE_TABLES` in declaration order.

| Version | Contents |
|---|---|
| 1 | merchant_rules, recurring_series, transaction_series_links, app_metadata |
| 2 | budget tables and income_sources (back-filled), import_batches, account_balance_snapshots, accounts/transactions rebuilds, SHA-256 rehash |
| 3 | notifications, notification_settings, ai_tool_packs, ai_tool_settings; `recurring_series.is_autopay` / `due_day`; `budget_plan_categories.carry_mode` / `carry_reset`; `projects` and `trips` fund columns (`budget_category_id`, `monthly_contribution`, `contribution_start_month`). Every added column is nullable or defaulted, so sample-data fixtures need no regeneration |
| 4 | classification_rules; `transactions.type_source` / `type_confidence` (defaulted; rows with `type_locked = 1` are backfilled to `manual`); `temp_import_transactions` recreated with `transfer_group_id` / `type_source` / `type_confidence`. On the first open after the upgrade the app runs one classification scan so pre-existing card payments and merchant credits get typed |
| 5 | loans, loan_match_rules, loan_payments (loan terms, loan-owned payment rules, payment ledger) |
| 6 | `accounts.currency` (ISO 4217, `NOT NULL DEFAULT 'USD'`) and `exchange_rates` (`currency` PK, nullable `rate`, `updated_at`). The household's default currency lives in `app_metadata` under `preferences.defaultCurrency` (USD when absent); `rate` is units of the default currency per 1 unit of `currency`, NULL = unknown. `sqlMoneyExpressions.ts` multiplies every money row by that rate inside `spendExpr` / `incomeExpr`, so every cross-account SUM is in the default currency and rows in a currency without a rate are skipped. Fixtures regenerated for the new column |
| 7 | import_profiles, account_identifiers; `import_batches.profile_id` (FK, `ON DELETE SET NULL`) / `file_format` / `issues_json`. Purely additive: no table is rebuilt, no row is rewritten, and the `import_batches.source` CHECK is unchanged |
| 8 | account_data_checkpoints; `notification_settings.grace_days`. Additive, plus one idempotent backfill: every earlier batch gets a checkpoint per account it wrote to, complete through the day before the UTC day it ran (`imported_at` is UTC, so this never runs past the local import day; never before its newest row), `through_source = 'backfill'` |
| 9 | Trip business expenses: `trips.expense_mode` (`personal` / `business` / `mixed`, `NOT NULL DEFAULT 'personal'`; existing `business` trips become `business`) and `trips.reimburser`; `trip_expense_allocations` (one row per trip expense: the business part as a positive amount in the account currency, capped at the charge in every query, and its status `pending` / `submitted` / `reimbursed` / `denied`, plus `reimbursement_id`, the receipt that marked it reimbursed, so deleting that receipt sets exactly those parts back to `submitted`; valid only while `transactions.trip_id` still equals its `trip_id`, pruned by the service otherwise); `trip_reimbursements` (money received back, in the default currency, optionally pointing at the deposit or paycheck it came in). Purely additive |
| 10 | Income sources: `income_sources.employer_name`; `income_source_splits` (a salary's direct-deposit split in order: `fixed` amount, `percent` of the net pay, one `remainder`; `account_id` NULL = an account the app does not track); `income_source_match_rules` (normalized statement descriptions, `exact` / `prefix` / `contains`); `income_source_deposits` (one row per matched income transaction: the source, `pay_date` grouping the deposits of one paycheck, `kind` `regular` / `bonus` / `reimbursement` / `other`, `kind_source` and `match_source` `rule` / `manual` / `excluded`; pruned by the service when its row is gone or no longer income). The v2 `deposit_account_id` / `match_pattern` are copied once into a remainder split and a prefix rule and no longer read. Purely additive |
| 11 | AI change log and document details: `ai_change_sets` (one per tool call or Automation apply that wrote something: `source` `tool` / `automation`, the tool, the provider's call id and the chat message, a per-table summary, `status` `open` while recording, then `applied`, `undone` or `partly_undone`) and `ai_change_entries` (one per row touched: `table_name`, `op` `insert` / `update` / `delete`, `row_id` and `undo_sql`, the complete statement that puts the row back, guarded by a fingerprint of the row as the change left it; written by TEMP triggers the worker installs on every open, see `public/database-change-journal.js`, and deleted when the set is undone or pruned after 14 days / 100 sets); `transaction_details` (an item read from a receipt or an expense report: `kind` `purchase_receipt` / `expense_report_line` / `other`, `title`, `document_name`, `amount` and `currency` as printed on the document, `details_json` = `{ version: 1, fields: [{ key, label?, value, type? }] }`, `source` `ai` / `manual`) and `transaction_detail_links` (`detail_id` + `transaction_id` primary key, `role`). No CHECK constraints: the services validate the values. Purely additive |
| 12 | Statement balances: `account_balance_snapshots.source` (`manual` entered on the Accounts page, `import` the closing balance of an imported statement, `loan` the figure the loan ledger computes for a linked account; rows the ledger wrote before are marked once by their `Loan: ` note) and `account_balance_snapshots.import_batch_id` (the import that captured it; no foreign key, the undo removes the rows itself). A balance is what the account held at the end of `as_of_date`, signed like transactions; the newest one anchors the account's current balance and, on a checking, savings or credit account, two consecutive ones are checked against the transactions between them (`src/lib/statementReconciliation.ts`). Additive, plus that one UPDATE |
| 13 | W-2s: `w2_statements` (what an employer reported for a person and year: `wages` box 1, `federal_tax` 2, `social_security_tax` 4, `medicare_tax` 6, `state_tax` 17, `local_tax` 19, and `other_deductions`, what else left the pay after tax; positive amounts in the default currency). `income_source_id` names the paychecks it is compared with (`src/lib/w2Income.ts`); it and `user_id` are cleared by the services when their row is deleted. No Social Security number or employer ID. Purely additive |
