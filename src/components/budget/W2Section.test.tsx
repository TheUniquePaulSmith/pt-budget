// @vitest-environment jsdom

import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildW2Overview, W2_ERRORS, type W2Pay } from '@/lib/w2Income';
import type { IncomeSource, User, W2Input, W2Statement } from '@/types/database';

const users = [{ id: 1, display_name: 'Alex' }, { id: 2, display_name: 'Sam' }] as User[];
const sources = [
  { id: 7, name: 'Sam pay', kind: 'recurring_salary', user_id: 2, employer_name: 'ACME' },
  { id: 8, name: 'All deposits', kind: 'linked_account', user_id: 1 },
] as IncomeSource[];

let stored: W2Statement[] = [];
let pay = new Map<number, W2Pay>();
const getW2s = vi.fn(async () => stored);
const getW2Overview = vi.fn(async (year: number) => buildW2Overview(year, stored, pay, 25000));
const saveW2 = vi.fn(async (_input: W2Input, _id?: number | null) => 1);
const deleteW2 = vi.fn(async (_id: number) => undefined);

vi.mock('@/lib/dateOnly', async (original) => ({ ...(await original<typeof import('@/lib/dateOnly')>()), todayLocalISO: () => '2026-12-28' }));
vi.mock('@/contexts/useDatabaseSlices', () => ({
  useW2Slice: () => ({ users, dataVersion: '1:1', getW2s, getW2Overview, saveW2, deleteW2 }),
}));

import { W2Section } from './W2Section';

const w2 = (overrides: Partial<W2Statement> = {}): W2Statement => ({
  id: 1, user_id: 2, income_source_id: 7, year: 2025, employer_name: 'ACME', wages: 30000, federal_tax: 6000,
  social_security_tax: 0, medicare_tax: 0, state_tax: 0, local_tax: 0, other_deductions: 0, created_at: '', updated_at: '',
  user_display_name: 'Sam', ...overrides,
});

beforeEach(() => {
  stored = [];
  pay = new Map();
  vi.clearAllMocks();
});
afterEach(cleanup);

const show = () => render(<W2Section sources={sources} syncKey={0} />);
const type = (testId: string, value: string) => fireEvent.change(screen.getByTestId(testId), { target: { value } });
const pick = (label: RegExp, option: string) => {
  fireEvent.mouseDown(within(screen.getByTestId('w2-dialog')).getByRole('combobox', { name: label }));
  fireEvent.click(screen.getByRole('option', { name: option }));
};

describe('W2Section', () => {
  it('shows the expected take-home next to what arrived, and the other income of the year', async () => {
    stored = [w2(), w2({ id: 2, user_id: 1, user_display_name: 'Alex', income_source_id: null, employer_name: 'Bakery' })];
    pay = new Map([[7, { received: 18000, estimated: 2000 }]]);
    show();
    const rows = await screen.findAllByTestId('w2-row');
    expect(rows.map((row) => row.dataset.status)).toEqual(['below', 'unlinked']);
    for (const text of ['Sam · ACME', '$24,000.00', '$18,000.00', '$2,000.00', '-$4,000.00', 'Less arrived', 'deductions after tax']) {
      expect(rows[0].textContent).toContain(text);
    }
    expect(rows[1].textContent).toContain('choose its income source');
    expect(screen.getByTestId('w2-other-income').textContent).toContain('$7,000.00');
    expect(screen.queryByTestId('w2-totals')).toBeNull();
  });

  it('adds a W-2: the income source fills in the employer and the person', async () => {
    show();
    await screen.findByText(/No W-2s yet/);
    fireEvent.click(screen.getByTestId('w2-add'));
    fireEvent.mouseDown(screen.getByRole('combobox', { name: /Income source/ }));
    // Only a salary has paychecks to compare with.
    expect(screen.queryByRole('option', { name: 'All deposits' })).toBeNull();
    fireEvent.click(screen.getByRole('option', { name: 'Sam pay' }));
    type('w2-wages', '30000');
    type('w2-federal_tax', '3000');
    type('w2-other_deductions', '500.5');
    expect(screen.getByTestId('w2-take-home').textContent).toContain('$26,499.50');
    fireEvent.click(screen.getByTestId('w2-save'));
    await waitFor(() => expect(screen.queryByTestId('w2-dialog')).toBeNull());
    expect(saveW2).toHaveBeenCalledWith({
      user_id: 2, income_source_id: 7, year: 2025, employer_name: 'ACME', wages: 30000, federal_tax: 3000,
      social_security_tax: 0, medicare_tax: 0, state_tax: 0, local_tax: 0, other_deductions: 500.5,
    }, null);
  });

  it('says what is missing and keeps the form when it cannot be saved', async () => {
    show();
    fireEvent.click(screen.getByTestId('w2-add'));
    fireEvent.click(screen.getByTestId('w2-save'));
    expect(screen.getByTestId('w2-error').textContent).toBe('Choose whose W-2 this is.');
    pick(/Person/, 'Alex');
    fireEvent.change(screen.getByRole('textbox', { name: /Employer/ }), { target: { value: 'ACME' } });
    fireEvent.click(screen.getByTestId('w2-save'));
    expect(screen.getByTestId('w2-error').textContent).toBe('Enter the wages from box 1.');
    type('w2-wages', '100');
    saveW2.mockRejectedValueOnce(new Error(W2_ERRORS.sourceTaken));
    fireEvent.click(screen.getByTestId('w2-save'));
    await waitFor(() => expect(screen.getByTestId('w2-error').textContent).toContain('already has a W-2'));
  });

  it('changes and deletes one', async () => {
    stored = [w2()];
    pay = new Map([[7, { received: 24000, estimated: 0 }]]);
    show();
    expect((await screen.findByTestId('w2-row')).dataset.status).toBe('matches');
    fireEvent.click(screen.getByRole('button', { name: 'Edit the W-2 from ACME' }));
    expect((screen.getByTestId('w2-wages') as HTMLInputElement).value).toBe('30,000');
    type('w2-wages', '31000');
    fireEvent.click(screen.getByTestId('w2-save'));
    await waitFor(() => expect(saveW2).toHaveBeenCalledWith(expect.objectContaining({ wages: 31000, federal_tax: 6000 }), 1));
    await waitFor(() => expect(screen.queryByTestId('w2-dialog')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Delete the W-2 from ACME' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    expect(deleteW2).toHaveBeenCalledWith(1);
  });
});
