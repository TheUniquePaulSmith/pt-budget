// @vitest-environment jsdom

import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@mui/material', async () => {
  const actual = await vi.importActual<typeof import('@mui/material')>('@mui/material');

  return {
    ...actual,
    useMediaQuery: () => false,
  };
});

// What the details dialog reads for a row (document details, schema v11).
const { mockGetTransactionDetails } = vi.hoisted(() => ({
  mockGetTransactionDetails: vi.fn(async (_transactionIds: number[]): Promise<unknown[]> => []),
}));

vi.mock('@/contexts/useDatabaseSlices', () => ({
  useTransactionReportSlice: vi.fn(),
  useTransactionQuickActionsSlice: vi.fn(),
  useClassificationRulesSlice: vi.fn(),
  useTransactionTypeActionsSlice: vi.fn(),
  useTripAssignSlice: vi.fn(() => ({ trips: [], assignTransactionsToTrip: vi.fn() })),
  useTransactionDetailsSlice: vi.fn(() => ({
    transactionVersion: 0,
    getTransactionDetails: mockGetTransactionDetails,
    removeTransactionDetail: vi.fn(),
  })),
}));

vi.mock('@/components/common/DataGrid/AppDataGrid', () => ({
  AppDataGrid: ({
    rows,
    columns,
    checkboxSelection,
    rowSelectionModel,
    onRowSelectionModelChange,
    slotProps,
    getRowClassName,
  }: {
    rows: any[];
    columns: Array<any>;
    checkboxSelection?: boolean;
    rowSelectionModel?: { type: 'include' | 'exclude'; ids: Set<number> };
    onRowSelectionModelChange?: (model: { type: 'include'; ids: Set<number> }) => void;
    slotProps?: { row?: Record<string, unknown> };
    getRowClassName?: (params: { row: any }) => string;
  }) => (
    <table role="grid">
      <thead>
        <tr role="row">
          {checkboxSelection && <th role="columnheader">Select</th>}
          {columns.map((column) => (
            <th role="columnheader" key={column.field}>{column.headerName ?? column.field}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          // The real DataGrid stamps data-id on each row and spreads slotProps.row onto it.
          <tr
            role="row"
            key={row.id}
            data-id={row.id}
            className={getRowClassName?.({ row }) ?? ''}
            {...((slotProps?.row ?? {}) as React.HTMLAttributes<HTMLTableRowElement>)}
          >
            {checkboxSelection && (
              <td role="gridcell">
                <input
                  type="checkbox"
                  aria-label={`Select row ${row.id}`}
                  checked={rowSelectionModel?.ids?.has(row.id) ?? false}
                  onChange={(event) => {
                    const next = new Set(rowSelectionModel?.ids ?? []);
                    if (event.target.checked) next.add(row.id);
                    else next.delete(row.id);
                    onRowSelectionModelChange?.({ type: 'include', ids: next });
                  }}
                />
              </td>
            )}
            {columns.map((column) => (
              <td role="gridcell" key={column.field}>
                {column.renderCell
                  ? column.renderCell({ row, value: row[column.field] })
                  : String(row[column.field] ?? '')}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  ),
}));

vi.mock('@mui/icons-material', () => {
  const createIcon = (testId: string) => {
    function MockIcon() {
      return React.createElement('span', { 'data-testid': testId });
    }

    return MockIcon;
  };

  return {
    FilterList: createIcon('filter-list-icon'),
    ClearAll: createIcon('clear-all-icon'),
    Download: createIcon('download-icon'),
    EditNote: createIcon('edit-note-icon'),
    MoreVert: createIcon('more-vert-icon'),
    Receipt: createIcon('receipt-icon'),
    ReceiptLong: createIcon('receipt-long-icon'),
    DeleteOutline: createIcon('delete-outline-icon'),
    CheckCircleOutline: createIcon('check-circle-outline-icon'),
    ErrorOutline: createIcon('error-outline-icon'),
    InfoOutlined: createIcon('info-outlined-icon'),
    ViewColumn: createIcon('view-column-icon'),
    ExpandMore: createIcon('expand-more-icon'),
    ExpandLess: createIcon('expand-less-icon'),
    Label: createIcon('label-icon'),
    CalendarMonth: createIcon('calendar-month-icon'),
    CreditCard: createIcon('credit-card-icon'),
    Flag: createIcon('flag-icon'),
    Savings: createIcon('savings-icon'),
    Work: createIcon('work-icon'),
    Autorenew: createIcon('autorenew-icon'),
    Business: createIcon('business-icon'),
    Category: createIcon('category-icon'),
    Clear: createIcon('clear-icon'),
    Assignment: createIcon('assignment-icon'),
    Close: createIcon('close-icon'),
    Delete: createIcon('delete-icon'),
    Edit: createIcon('edit-icon'),
    FlagOutlined: createIcon('flag-outlined-icon'),
    SwapHoriz: createIcon('swap-horiz-icon'),
    TrendingDown: createIcon('trending-down-icon'),
    TrendingUp: createIcon('trending-up-icon'),
    Undo: createIcon('undo-icon'),
    Visibility: createIcon('visibility-icon'),
    VisibilityOff: createIcon('visibility-off-icon'),
    Add: createIcon('add-icon'),
    AutoFixHigh: createIcon('auto-fix-high-icon'),
    Link: createIcon('link-icon'),
    LinkOff: createIcon('link-off-icon'),
    Rule: createIcon('rule-icon'),
    TaskAlt: createIcon('task-alt-icon'),
    FlightTakeoff: createIcon('flight-takeoff-icon'),
  };
});

vi.mock('@mui/x-date-pickers/LocalizationProvider', () => ({
  LocalizationProvider: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock('@mui/x-date-pickers/AdapterDateFns', () => ({
  AdapterDateFns: class AdapterDateFnsMock {},
}));

vi.mock('@mui/x-date-pickers/DatePicker', () => ({
  DatePicker: ({ label }: { label: string }) => (
    <input aria-label={label} data-testid={`date-picker-${label.toLowerCase().replace(/\s+/g, '-')}`} />
  ),
}));

vi.mock('./TransactionLabelDialog', () => ({
  default: ({ open, transaction }: { open: boolean; transaction: { description?: string } | null }) =>
    open ? <div data-testid="transaction-label-dialog">{transaction?.description}</div> : null,
}));

import TransactionReport from './TransactionReport';
import {
  useClassificationRulesSlice,
  useTransactionQuickActionsSlice,
  useTransactionReportSlice,
  useTransactionTypeActionsSlice,
} from '@/contexts/useDatabaseSlices';
import type { Account, Category, Company, Project, Transaction, TransactionQueryParams } from '@/types/database';

const mockedUseTransactionReportSlice = vi.mocked(useTransactionReportSlice);
const mockedUseTransactionQuickActionsSlice = vi.mocked(useTransactionQuickActionsSlice);
const mockedUseClassificationRulesSlice = vi.mocked(useClassificationRulesSlice);
const mockedUseTransactionTypeActionsSlice = vi.mocked(useTransactionTypeActionsSlice);

const categories: Category[] = [
  { id: 1, name: 'Salary', type: 'income', color: '#4caf50', created_at: '2026-04-25T00:00:00.000Z', updated_at: '2026-04-25T00:00:00.000Z' },
  { id: 2, name: 'Groceries', type: 'expense', color: '#f44336', created_at: '2026-04-25T00:00:00.000Z', updated_at: '2026-04-25T00:00:00.000Z' },
];

const companies: Company[] = [
  { id: 1, name: 'Employer Inc', created_at: '2026-04-25T00:00:00.000Z', updated_at: '2026-04-25T00:00:00.000Z' },
  { id: 2, name: 'Fresh Market', created_at: '2026-04-25T00:00:00.000Z', updated_at: '2026-04-25T00:00:00.000Z' },
];

const accounts: Account[] = [
  { id: 1, name: 'Primary Checking', type: 'checking', owner_user_id: 1, owner_display_name: 'Pat', created_at: '2026-04-25T00:00:00.000Z', updated_at: '2026-04-25T00:00:00.000Z' },
];

const users = [
  { id: 1, display_name: 'Pat', is_primary: 1, created_at: '2026-04-25T00:00:00.000Z', updated_at: '2026-04-25T00:00:00.000Z' },
];

const projects: Project[] = [
  { id: 4, name: 'Kitchen Remodel', company_name: 'Acme Builders', contact_details: 'builder@example.com', project_category: 'other', status: 'in_progress', start_date: null, end_date: null, estimated_cost: null, actual_cost: null, notes: null, created_at: '2026-04-25T00:00:00.000Z', updated_at: '2026-04-25T00:00:00.000Z' },
];

const baseTransactions: Transaction[] = [
  {
    id: 1,
    date: '2026-04-20',
    amount: 2500,
    description: 'Monthly salary deposit',
    account_id: 1,
    card_id: null,
    category_id: 1,
    company_id: 1,
    project_id: null,
    trip_id: null,
    type: 'income',
    transaction_hash: 'abc123',
    created_at: '2026-04-20T00:00:00.000Z',
    updated_at: '2026-04-20T00:00:00.000Z',
    category_name: 'Salary',
    company_name: 'Employer Inc',
    account_name: 'Primary Checking',
    service_name: 'Payroll',
  },
  {
    id: 2,
    date: '2026-04-22',
    amount: -82.35,
    description: 'Weekly grocery shopping',
    account_id: 1,
    card_id: null,
    category_id: 2,
    company_id: 2,
    project_id: 4,
    trip_id: null,
    type: 'expense',
    transaction_hash: 'def456',
    created_at: '2026-04-22T00:00:00.000Z',
    updated_at: '2026-04-22T00:00:00.000Z',
    category_name: 'Groceries',
    company_name: 'Fresh Market',
    service_name: 'Grocery Delivery',
    account_name: 'Primary Checking',
    project_name: 'Kitchen Remodel',
  },
];

function createMockGetTransactionsPaginated(allTransactions: Transaction[]) {
  return vi.fn().mockImplementation(async (params: TransactionQueryParams) => {
    let filtered = allTransactions;
    if (params.search) {
      const s = params.search.toLowerCase();
      filtered = filtered.filter(t =>
        t.description.toLowerCase().includes(s) ||
        (t.category_name || '').toLowerCase().includes(s) ||
        (t.company_name || '').toLowerCase().includes(s)
      );
    }
    if (params.type) {
      filtered = filtered.filter(t => t.type === params.type);
    }
    const totalIncome = filtered.filter(t => t.type === 'income').reduce((s, t) => s + t.amount, 0);
    const totalExpenses = filtered.filter(t => t.type === 'expense').reduce((s, t) => s + Math.abs(t.amount), 0);
    const start = params.page * params.pageSize;
    return { data: filtered.slice(start, start + params.pageSize), total: filtered.length, totalIncome, totalExpenses };
  });
}

const trips = [{ id: 7, name: 'Client Summit', status: 'completed', expense_mode: 'mixed' }];

function renderReport(
  transactions: Transaction[] = baseTransactions,
  options: { reviewCount?: number; scanSummary?: Record<string, number>; transferCandidates?: unknown[]; awaitingTransfers?: unknown[] } = {}
) {
  const getTransactionsPaginated = createMockGetTransactionsPaginated(transactions);
  const getTransactionsForExport = vi.fn().mockResolvedValue(transactions);
  const setTransactionComment = vi.fn().mockResolvedValue(undefined);
  const applyTransactionClassifications = vi.fn().mockResolvedValue({ appliedCount: 0, transactionIds: [] });
  const bulkLinkTransactionsToSeries = vi.fn().mockResolvedValue({ appliedCount: 0 });
  const setTransactionFlag = vi.fn().mockResolvedValue(undefined);
  const setTransactionExcluded = vi.fn().mockResolvedValue(undefined);
  const setTransactionType = vi.fn().mockResolvedValue(undefined);
  const deleteTransaction = vi.fn().mockResolvedValue(undefined);

  mockedUseTransactionReportSlice.mockReturnValue({
    transactionVersion: 0,
    budgetVersion: 0,
    categories,
    companies,
    projects,
    accounts,
    users,
    trips,
    recurringSeries: [],
    getTransactionsPaginated,
    getTransactionsForExport,
    setTransactionComment,
    getEffectiveBudgetPlan: vi.fn().mockResolvedValue(null),
    applyTransactionClassifications,
    bulkLinkTransactionsToSeries,
  } as never);

  mockedUseTransactionQuickActionsSlice.mockReturnValue({
    categories,
    companies,
    trips: [],
    recurringSeries: [],
    setTransactionCategory: vi.fn().mockResolvedValue(undefined),
    setTransactionCompany: vi.fn().mockResolvedValue(undefined),
    setTransactionComment,
    linkTransactionToSeries: vi.fn().mockResolvedValue(undefined),
    unlinkTransactionFromSeries: vi.fn().mockResolvedValue(undefined),
    updateTransactionLabels: vi.fn().mockResolvedValue(undefined),
    deleteTransaction,
    setTransactionFlag,
    setTransactionExcluded,
    setTransactionType,
    addCompany: vi.fn().mockResolvedValue(undefined),
    updateCompany: vi.fn().mockResolvedValue(undefined),
  } as never);

  const runClassificationScan = vi.fn().mockResolvedValue({
    scanned: 2,
    rulesApplied: 0,
    transfersPaired: 1,
    refundsInferred: 0,
    transfersAwaiting: 0,
    reverted: 0,
    transfersLinked: 1,
    ruleTyped: 0,
    ...options.scanSummary,
  });
  const countTypeReviews = vi.fn().mockResolvedValue(options.reviewCount ?? 0);
  mockedUseClassificationRulesSlice.mockReturnValue({
    accounts,
    classificationRules: [],
    transactionVersion: 0,
    addClassificationRule: vi.fn().mockResolvedValue(1),
    updateClassificationRule: vi.fn().mockResolvedValue(undefined),
    deleteClassificationRule: vi.fn().mockResolvedValue(undefined),
    previewClassificationRuleMatches: vi.fn().mockResolvedValue(0),
    runClassificationScan,
    countTypeReviews,
    getAwaitingTransfers: vi.fn().mockResolvedValue(options.awaitingTransfers ?? []),
  } as never);

  const confirmTransactionType = vi.fn().mockResolvedValue(undefined);
  mockedUseTransactionTypeActionsSlice.mockReturnValue({
    accounts,
    confirmTransactionType,
    linkTransfer: vi.fn().mockResolvedValue(undefined),
    unlinkTransfer: vi.fn().mockResolvedValue(undefined),
    getTransferCandidates: vi.fn().mockResolvedValue(options.transferCandidates ?? []),
    addClassificationRule: vi.fn().mockResolvedValue(1),
    previewClassificationRuleMatches: vi.fn().mockResolvedValue(0),
  } as never);

  render(
    <ThemeProvider theme={createTheme()}>
      <TransactionReport />
    </ThemeProvider>
  );

  return {
    getTransactionsPaginated,
    setTransactionComment,
    applyTransactionClassifications,
    bulkLinkTransactionsToSeries,
    setTransactionFlag,
    setTransactionExcluded,
    setTransactionType,
    deleteTransaction,
    runClassificationScan,
    countTypeReviews,
    confirmTransactionType,
  };
}

describe('TransactionReport', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mockedUseTransactionReportSlice.mockReset();
    mockedUseTransactionQuickActionsSlice.mockReset();
    mockedUseClassificationRulesSlice.mockReset();
    mockedUseTransactionTypeActionsSlice.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('fetches and renders transactions on mount', async () => {
    const { getTransactionsPaginated } = renderReport();

    await waitFor(() => {
      expect(screen.getByText('Monthly salary deposit')).toBeInTheDocument();
    });
    expect(screen.getByText('Payroll')).toBeInTheDocument();

    expect(getTransactionsPaginated).toHaveBeenCalledWith(expect.objectContaining({ page: 0 }));
  });

  it('filters by search term and restores all rows when filters are cleared', async () => {
    renderReport();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });

    await waitFor(() => {
      expect(screen.getByText('Monthly salary deposit')).toBeInTheDocument();
    });

    expect(screen.getByText('Weekly grocery shopping')).toBeInTheDocument();
    expect(screen.getByText('Project: Kitchen Remodel')).toBeInTheDocument();

    await user.type(screen.getByRole('textbox', { name: 'Search' }), 'salary');
    vi.advanceTimersByTime(350);

    await waitFor(() => {
      expect(screen.getByText('Monthly salary deposit')).toBeInTheDocument();
      expect(screen.queryByText('Weekly grocery shopping')).not.toBeInTheDocument();
    });

    await user.click(screen.getByRole('button', { name: 'Clear Filters' }));
    vi.advanceTimersByTime(350);

    await waitFor(() => {
      expect(screen.getByText('Monthly salary deposit')).toBeInTheDocument();
      expect(screen.getByText('Weekly grocery shopping')).toBeInTheDocument();
    });
  });

  it('opens the label dialog for the selected transaction', async () => {
    renderReport();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });

    await waitFor(() => {
      expect(screen.getByText('Monthly salary deposit')).toBeInTheDocument();
    });

    const salaryRow = screen.getByText('Monthly salary deposit').closest('tr');
    if (!salaryRow) throw new Error('Salary transaction row was not rendered');

    await user.click(within(salaryRow).getByTitle('Label Transaction'));

    expect(await screen.findByTestId('transaction-label-dialog')).toHaveTextContent('Monthly salary deposit');
  });

  it('opens and saves the comment dialog for the selected transaction', async () => {
    const { setTransactionComment } = renderReport();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });

    await waitFor(() => {
      expect(screen.getByText('Monthly salary deposit')).toBeInTheDocument();
    });

    const salaryRow = screen.getByText('Monthly salary deposit').closest('tr');
    if (!salaryRow) throw new Error('Salary transaction row was not rendered');

    await user.click(within(salaryRow).getByTitle('Edit Comment'));
    const dialog = await screen.findByRole('dialog', { name: 'Edit Comment' });
    const input = within(dialog).getByLabelText('Comment');
    await user.clear(input);
    await user.type(input, 'Updated salary memo');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(setTransactionComment).toHaveBeenCalledWith(1, 'Updated salary memo');
    });
  });

  it('shows the bulk actions bar once a row is selected and clears it on demand', async () => {
    renderReport();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });

    await waitFor(() => {
      expect(screen.getByText('Monthly salary deposit')).toBeInTheDocument();
    });

    expect(screen.queryByText('1 selected')).not.toBeInTheDocument();

    await user.click(screen.getByRole('checkbox', { name: 'Select row 1' }));

    expect(screen.getByText('1 selected')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Set Category/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Set Company/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Set Project/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Subscription Link/ })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Clear Selection/ }));

    expect(screen.queryByText('1 selected')).not.toBeInTheDocument();
  });

  it('applies a bulk category to every selected transaction', async () => {
    const { applyTransactionClassifications } = renderReport();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });

    await waitFor(() => {
      expect(screen.getByText('Monthly salary deposit')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('checkbox', { name: 'Select row 1' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select row 2' }));
    await user.click(screen.getByRole('button', { name: /Set Category/ }));

    const dialog = await screen.findByRole('dialog', { name: /Set Category/ });
    await user.click(within(dialog).getByLabelText('Category'));
    await user.click(await screen.findByRole('option', { name: 'Groceries' }));
    await user.click(within(dialog).getByRole('button', { name: 'Apply' }));

    await waitFor(() => {
      expect(applyTransactionClassifications).toHaveBeenCalledWith([
        { transactionId: 1, categoryId: 2 },
        { transactionId: 2, categoryId: 2 },
      ]);
    });
  });

  it('filters for transactions missing a category', async () => {
    const { getTransactionsPaginated } = renderReport();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });

    await waitFor(() => {
      expect(screen.getByText('Monthly salary deposit')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('checkbox', { name: 'Missing Category' }));

    await waitFor(() => {
      expect(getTransactionsPaginated).toHaveBeenLastCalledWith(
        expect.objectContaining({ missingCategory: true })
      );
    });
  });

  it('offers business and personal views once a trip is picked, and clears them with the trips', async () => {
    const { getTransactionsPaginated } = renderReport();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });

    await waitFor(() => {
      expect(screen.getByText('Monthly salary deposit')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('transactions-trip-share')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('transactions-filter-trips'));
    await user.click(await screen.findByRole('option', { name: 'Client Summit' }));
    expect(await screen.findByTestId('transactions-trip-share')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Combined' })).toHaveAttribute('aria-pressed', 'true');

    await user.click(screen.getByRole('button', { name: 'Business' }));
    await waitFor(() => {
      expect(getTransactionsPaginated).toHaveBeenLastCalledWith(
        expect.objectContaining({ tripIds: [7], tripShare: 'business' })
      );
    });
    expect(screen.getByText(/Total Expenses counts only its business part/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Personal' }));
    await waitFor(() => {
      expect(getTransactionsPaginated).toHaveBeenLastCalledWith(
        expect.objectContaining({ tripIds: [7], tripShare: 'personal' })
      );
    });

    await user.click(screen.getByRole('button', { name: 'Clear Filters' }));
    await waitFor(() => {
      expect(getTransactionsPaginated).toHaveBeenLastCalledWith(
        expect.objectContaining({ tripIds: undefined, tripShare: undefined })
      );
    });
    expect(screen.queryByTestId('transactions-trip-share')).not.toBeInTheDocument();
  });

  it('edits the comment from the row menu', async () => {
    const { setTransactionComment } = renderReport();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });

    await waitFor(() => {
      expect(screen.getByText('Monthly salary deposit')).toBeInTheDocument();
    });
    const salaryRow = screen.getByText('Monthly salary deposit').closest('tr');
    if (!salaryRow) throw new Error('Salary transaction row was not rendered');

    fireEvent.contextMenu(salaryRow, { clientX: 120, clientY: 80 });
    await user.click(await screen.findByRole('menuitem', { name: 'Edit comment…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit Comment' });
    const input = within(dialog).getByLabelText('Comment');
    await user.clear(input);
    await user.type(input, 'Reimbursable');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(setTransactionComment).toHaveBeenCalledWith(1, 'Reimbursable');
    });
  });

  it('opens the row action menu on right-click and flags the row from it', async () => {
    const { setTransactionFlag } = renderReport();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });

    await waitFor(() => {
      expect(screen.getByText('Monthly salary deposit')).toBeInTheDocument();
    });

    const salaryRow = screen.getByText('Monthly salary deposit').closest('tr');
    if (!salaryRow) throw new Error('Salary transaction row was not rendered');

    fireEvent.contextMenu(salaryRow, { clientX: 120, clientY: 80 });

    expect(await screen.findByRole('menuitem', { name: 'Edit…' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Flag for review' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Exclude from reports' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Delete…' })).toBeInTheDocument();
    // A positive (income) row can become a refund or a transfer, never an expense.
    expect(screen.getByRole('menuitem', { name: 'Mark as Refund' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Mark as Transfer' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Mark as Expense' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('menuitem', { name: 'Flag for review' }));

    await waitFor(() => {
      expect(setTransactionFlag).toHaveBeenCalledWith(1, true);
    });
  });

  it('asks for confirmation before deleting from the row menu', async () => {
    const { deleteTransaction } = renderReport();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });

    await waitFor(() => {
      expect(screen.getByText('Weekly grocery shopping')).toBeInTheDocument();
    });

    const groceryRow = screen.getByText('Weekly grocery shopping').closest('tr');
    if (!groceryRow) throw new Error('Grocery transaction row was not rendered');

    await user.click(within(groceryRow).getByTitle('More Actions'));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete…' }));

    const dialog = await screen.findByRole('dialog', { name: 'Delete transaction?' });
    expect(within(dialog).getByText('Weekly grocery shopping')).toBeInTheDocument();
    expect(deleteTransaction).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));

    await waitFor(() => {
      expect(deleteTransaction).toHaveBeenCalledWith(2);
    });
  });

  it('passes the review filters to the query', async () => {
    const { getTransactionsPaginated } = renderReport();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });

    await waitFor(() => {
      expect(screen.getByText('Monthly salary deposit')).toBeInTheDocument();
    });

    await user.click(screen.getByRole('checkbox', { name: 'Flagged only' }));
    await waitFor(() => {
      expect(getTransactionsPaginated).toHaveBeenLastCalledWith(expect.objectContaining({ flaggedOnly: true }));
    });

    await user.click(screen.getByRole('checkbox', { name: 'Show excluded' }));
    await waitFor(() => {
      expect(getTransactionsPaginated).toHaveBeenLastCalledWith(
        expect.objectContaining({ flaggedOnly: true, includeExcluded: true })
      );
    });
  });

  it('runs auto-classification from the toolbar and reports what changed', async () => {
    const { runClassificationScan } = renderReport();
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });

    await waitFor(() => {
      expect(screen.getByText('Monthly salary deposit')).toBeInTheDocument();
    });

    await user.click(screen.getByTestId('transactions-auto-classify'));

    await waitFor(() => expect(runClassificationScan).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      expect(screen.getByTestId('auto-classify-summary')).toHaveTextContent(
        'Checked 2 transactions: 1 transfer paired, 0 refunds detected, 0 typed by rules.'
      );
    });
  });

  it('says what is already in place when auto-classification has nothing to change', async () => {
    renderReport(baseTransactions, {
      scanSummary: { scanned: 4781, transfersPaired: 0, transfersLinked: 212, ruleTyped: 2 },
    });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });

    await waitFor(() => {
      expect(screen.getByText('Monthly salary deposit')).toBeInTheDocument();
    });
    await user.click(screen.getByTestId('transactions-auto-classify'));

    await waitFor(() => {
      expect(screen.getByTestId('auto-classify-summary')).toHaveTextContent(
        'Checked 4781 transactions: nothing new to classify. Already in place: 212 linked transfers, 2 transactions typed by your rules.'
      );
    });
  });

  it('shows the review banner and switches the list to rows needing type review', async () => {
    const { getTransactionsPaginated } = renderReport(baseTransactions, { reviewCount: 3 });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });

    const banner = await screen.findByTestId('type-review-banner');
    expect(banner).toHaveTextContent('3 transactions were typed automatically');

    await user.click(within(banner).getByRole('button', { name: 'Review' }));

    await waitFor(() => {
      expect(getTransactionsPaginated).toHaveBeenLastCalledWith(expect.objectContaining({ needsTypeReview: true }));
    });
    expect(screen.queryByTestId('type-review-banner')).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Needs type review' })).toBeChecked();
  });

  it('marks an unconfirmed automatic transfer and offers to confirm it from the row menu', async () => {
    const autoTransfer: Transaction = {
      ...baseTransactions[1],
      id: 3,
      description: 'PYMT BY FUNDS TRANSFER',
      type: 'transfer',
      type_source: 'pair',
      type_confidence: 0.92,
      type_locked: 0,
      transfer_group_id: 'g1',
      transfer_counterpart_id: 9,
      transfer_counterpart_account_name: 'Rewards Visa',
    };
    const { confirmTransactionType } = renderReport([autoTransfer]);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });

    await waitFor(() => {
      expect(screen.getByText('PYMT BY FUNDS TRANSFER')).toBeInTheDocument();
    });
    expect(screen.getByTestId('indicator-transfer')).toHaveTextContent('Transfer?');

    await user.click(screen.getByTitle('More Actions'));
    await user.click(await screen.findByTestId('row-action-confirm-type'));

    await waitFor(() => expect(confirmTransactionType).toHaveBeenCalledWith(3));
  });

  it('names the account a pending transfer waits for, and asks once that account is imported without it', async () => {
    const pending = (id: number): Transaction => ({
      ...baseTransactions[1],
      id,
      description: `EXT TRANSFER ${id}`,
      type: 'transfer',
      type_source: 'inferred',
      type_confidence: 0.8,
      type_locked: 0,
      transfer_group_id: null,
    });
    renderReport([pending(3), pending(4)], {
      reviewCount: 2,
      awaitingTransfers: [
        { transactionId: 3, accountId: accounts[0].id, state: 'waiting', dataThrough: '2030-09-01' },
        { transactionId: 4, accountId: accounts[0].id, state: 'unmatched', dataThrough: '2030-12-31' },
      ],
    });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });
    await waitFor(() => expect(screen.getAllByTestId('indicator-transfer').map((chip) => chip.textContent)).toEqual(['Pending transfer', 'Transfer?']));
    await user.hover(screen.getAllByTestId('indicator-transfer')[0]);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(/The other side is expected in .+, imported through Sep 1, 2030 so far/);
  });

  it('says a transfer has no category instead of calling it uncategorized, and offers no category to set', async () => {
    const transfer: Transaction = {
      ...baseTransactions[1],
      id: 3,
      description: 'ONLINE TRANSFER TO SAVINGS',
      type: 'transfer',
      type_source: 'rule',
      type_confidence: 1,
      type_locked: 0,
      category_id: null,
      category_name: undefined,
    };
    renderReport([transfer]);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });

    await waitFor(() => {
      expect(screen.getByText('ONLINE TRANSFER TO SAVINGS')).toBeInTheDocument();
    });
    expect(screen.getByTestId('category-cell-transfer')).toHaveTextContent(/^Transfer$/);
    expect(screen.queryByText('Uncategorized')).not.toBeInTheDocument();

    await user.click(screen.getByTitle('More Actions'));
    expect(await screen.findByTestId('row-action-set-company')).toBeInTheDocument();
    expect(screen.queryByTestId('row-action-set-category')).not.toBeInTheDocument();
  });

  it('does not ask about a transfer typed by a rule or matched with full confidence, and shows the leg it is linked to', async () => {
    const linked = {
      transfer_group_id: 'g1',
      transfer_counterpart_id: 9,
      transfer_counterpart_account_name: 'Household Checking',
      type: 'transfer' as const,
      type_locked: 0,
    };
    const byRule: Transaction = {
      ...baseTransactions[1],
      ...linked,
      id: 3,
      amount: 1000,
      description: 'PYMT BY FUNDS TRANSFER',
      type_source: 'rule',
      type_confidence: 1,
    };
    renderReport([byRule], {
      transferCandidates: [
        {
          id: 9,
          account_id: 1,
          account_name: 'Household Checking',
          date: '2026-12-03',
          amount: -1000,
          description: 'INTERNET PMT TO CCD',
          type: 'transfer',
          type_locked: 0,
          transfer_group_id: 'g1',
          dateGapDays: 0,
          amountMatches: true,
        },
      ],
    });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });

    await waitFor(() => {
      expect(screen.getByText('PYMT BY FUNDS TRANSFER')).toBeInTheDocument();
    });
    // A solid "Transfer" chip, and nothing to confirm in the menu.
    expect(screen.getByTestId('indicator-transfer')).toHaveTextContent(/^Transfer$/);
    await user.click(screen.getByTitle('More Actions'));
    expect(screen.queryByTestId('row-action-confirm-type')).not.toBeInTheDocument();

    // The link dialog lists the other leg, marked and already selected.
    await user.click(await screen.findByTestId('row-action-link-transfer'));
    const candidate = await screen.findByTestId('transfer-candidate-9');
    expect(candidate).toHaveTextContent('INTERNET PMT TO CCD');
    expect(within(candidate).getByTestId('transfer-candidate-linked')).toHaveTextContent('Linked');
    expect(within(candidate).getByRole('radio')).toBeChecked();
  });

  it('still asks about a pair matched below full confidence, whatever its source says about rules', async () => {
    const guess: Transaction = {
      ...baseTransactions[1],
      id: 4,
      description: 'MOVE TO SAVINGS',
      type: 'transfer',
      type_source: 'pair',
      type_confidence: 0.99,
      type_locked: 0,
      transfer_group_id: 'g2',
      transfer_counterpart_id: 10,
      transfer_counterpart_account_name: 'Savings',
    };
    const certain: Transaction = { ...guess, id: 5, description: 'CARD PAYMENT', type_confidence: 1 };
    renderReport([guess, certain]);

    await waitFor(() => {
      expect(screen.getByText('MOVE TO SAVINGS')).toBeInTheDocument();
    });
    expect(screen.getAllByTestId('indicator-transfer').map((chip) => chip.textContent)).toEqual(['Transfer?', 'Transfer']);
  });

  it('marks a row that has document details and opens them from the chip and from the row menu', async () => {
    const withDetails: Transaction = { ...baseTransactions[1], id: 7, description: 'CITYRIDE TIP', amount: -6, detail_count: 2 };
    const plain: Transaction = { ...baseTransactions[1], id: 8, description: 'HARBORLIGHT TRATTORIA', detail_count: 0 };
    mockGetTransactionDetails.mockResolvedValue([{
      id: 4,
      kind: 'purchase_receipt',
      title: 'CityRide to the airport',
      documentName: 'ride-receipt.pdf',
      amount: 34.12,
      currency: 'USD',
      fields: [{ key: 'pickup', value: '500 Howard St' }],
      source: 'ai',
      createdAt: '2026-11-30 18:05:11',
      updatedAt: '2026-11-30 18:05:11',
      links: [
        { transactionId: 6, role: 'Fare', date: '2026-03-09', description: 'CITYRIDE TRIP', amount: -28.12, currency: 'USD', accountId: 1 },
        { transactionId: 7, role: 'Tip', date: '2026-03-10', description: 'CITYRIDE TIP', amount: -6, currency: 'USD', accountId: 1 },
      ],
      check: { documentAmount: 34.12, documentCurrency: 'USD', linkedTotal: 34.12, linkedCurrency: 'USD', difference: 0, sumMatches: true },
    }]);
    renderReport([withDetails, plain]);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) });

    await waitFor(() => expect(screen.getByText('HARBORLIGHT TRATTORIA')).toBeInTheDocument());
    // Only the row that has details carries the chip.
    const chips = screen.getAllByTestId('indicator-details');
    expect(chips).toHaveLength(1);
    expect(chips[0]).toHaveTextContent('Details');

    await user.click(chips[0]);
    const dialog = await screen.findByTestId('transaction-details-dialog');
    await waitFor(() => expect(within(dialog).getByText('CityRide to the airport')).toBeInTheDocument());
    expect(mockGetTransactionDetails).toHaveBeenCalledWith([7]);
    expect(within(dialog).getByTestId('transaction-details-link-7')).toHaveTextContent('CITYRIDE TIP · Tip · this transaction');
    await user.click(within(dialog).getByTestId('transaction-details-close'));
    await waitFor(() => expect(screen.queryByTestId('transaction-details-dialog')).not.toBeInTheDocument());

    // The row menu offers it too, and only for that row.
    const menuButtons = screen.getAllByTitle('More Actions');
    await user.click(menuButtons[1]);
    await screen.findByTestId('row-action-edit-comment');
    expect(screen.queryByTestId('row-action-document-details')).not.toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('row-action-edit-comment')).not.toBeInTheDocument());

    await user.click(menuButtons[0]);
    await user.click(await screen.findByTestId('row-action-document-details'));
    expect(await screen.findByTestId('transaction-details-dialog')).toBeInTheDocument();
  });
});
