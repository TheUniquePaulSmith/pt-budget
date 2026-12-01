// @vitest-environment jsdom

import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AiChatMessage } from '@/types/ai';
import type { Transaction, Trip } from '@/types/database';

import AiMarkdownMessage from './AiMarkdownMessage';
import { AiReferencesProvider } from './AiReferences';

const mockSlice = vi.fn();

vi.mock('@/contexts/useDatabaseSlices', () => ({
  useTransactionSummarySlice: () => mockSlice(),
}));

// The dialogs are tested on their own; here they show what was opened and let the test move between the two.
vi.mock('@/components/transactions/TransactionSummaryDialog', () => ({
  default: ({ open, transactionId, onOpenTrip }: { open: boolean; transactionId: number | null; onOpenTrip?: (id: number) => void }) =>
    open ? (
      <div data-testid="transaction-dialog-stub">
        {transactionId}
        <button type="button" onClick={() => onOpenTrip?.(3)}>to trip</button>
      </div>
    ) : null,
}));

vi.mock('@/components/trips/TripSummaryDialog', () => ({
  default: ({ open, tripId, onOpenTransaction }: { open: boolean; tripId: number | null; onOpenTransaction?: (id: number) => void }) =>
    open ? (
      <div data-testid="trip-dialog-stub">
        {tripId}
        <button type="button" onClick={() => onOpenTransaction?.(12)}>to transaction</button>
      </div>
    ) : null,
}));

const coffee = { id: 12, date: '2026-03-09', description: 'CAMPFIRE COFFEE', amount: -4.5, account_currency: 'USD' } as Transaction;
const chicago = { id: 3, name: 'Chicago conference', start_date: '2026-03-09', end_date: '2026-03-12' } as Trip;

function message(role: AiChatMessage['role'], content: string, id = content): AiChatMessage {
  return { id, role, content } as AiChatMessage;
}

function slice(overrides: Record<string, unknown> = {}) {
  return {
    transactionVersion: 1,
    accounts: [],
    users: [],
    trips: [chicago],
    getTransactionById: vi.fn(),
    getTransactionsByIds: vi.fn(async (ids: number[]) => [coffee].filter((row) => ids.includes(row.id))),
    ...overrides,
  };
}

function renderChat(messages: AiChatMessage[]) {
  return render(
    <AiReferencesProvider messages={messages}>
      {messages.map((item) => <AiMarkdownMessage key={item.id} content={item.content} />)}
    </AiReferencesProvider>
  );
}

describe('AiReferencesProvider', () => {
  beforeEach(() => {
    mockSlice.mockReset();
  });

  it('makes a transaction the reply names a link, and leaves a number that is no transaction as text', async () => {
    const value = slice();
    mockSlice.mockReturnValue(value);

    renderChat([message('assistant', 'The coffee is #12, and #999 is nothing.')]);

    const link = await screen.findByRole('button', { name: 'Open transaction #12' });
    expect(link).toHaveTextContent('#12');
    expect(value.getTransactionsByIds).toHaveBeenCalledWith([12, 999]);
    expect(screen.queryByRole('button', { name: 'Open transaction #999' })).not.toBeInTheDocument();
    expect(screen.getByText(/#999 is nothing/)).toBeInTheDocument();
  });

  it('looks up only what the assistant wrote, not what the user typed', async () => {
    const value = slice();
    mockSlice.mockReturnValue(value);

    renderChat([message('user', 'What is #12?')]);

    await waitFor(() => expect(screen.getByText('What is #12?')).toBeInTheDocument());
    expect(value.getTransactionsByIds).not.toHaveBeenCalled();
  });

  it('opens the transaction, and from it the trip and back', async () => {
    const user = userEvent.setup();
    mockSlice.mockReturnValue(slice());

    renderChat([message('assistant', 'See #12 on [Chicago conference](trip:3).')]);

    await user.click(await screen.findByRole('button', { name: 'Open transaction #12' }));
    expect(screen.getByTestId('transaction-dialog-stub')).toHaveTextContent('12');

    await user.click(screen.getByRole('button', { name: 'to trip' }));
    expect(screen.queryByTestId('transaction-dialog-stub')).not.toBeInTheDocument();
    expect(screen.getByTestId('trip-dialog-stub')).toHaveTextContent('3');

    await user.click(screen.getByRole('button', { name: 'to transaction' }));
    expect(screen.getByTestId('transaction-dialog-stub')).toHaveTextContent('12');
  });

  it('makes a trip link a button for a trip that exists, and plain text for one that does not', async () => {
    const user = userEvent.setup();
    mockSlice.mockReturnValue(slice());

    renderChat([message('assistant', 'Trips: [Chicago conference](trip:3) and [Old one](trip:44).')]);

    await user.click(screen.getByRole('button', { name: 'Open trip Chicago conference' }));
    expect(screen.getByTestId('trip-dialog-stub')).toHaveTextContent('3');
    expect(screen.getByText(/Old one/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Old one' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Old one/ })).not.toBeInTheDocument();
  });

  it('looks the transactions up again when transactions change, so a deleted one stops being a link', async () => {
    const value = slice();
    mockSlice.mockReturnValue(value);
    const messages = [message('assistant', 'The coffee is #12.')];
    const view = renderChat(messages);
    await screen.findByRole('button', { name: 'Open transaction #12' });

    mockSlice.mockReturnValue(slice({ transactionVersion: 2, getTransactionsByIds: vi.fn(async () => []) }));
    view.rerender(
      <AiReferencesProvider messages={messages}>
        <AiMarkdownMessage content={messages[0].content} />
      </AiReferencesProvider>
    );

    await waitFor(() => expect(screen.queryByRole('button', { name: 'Open transaction #12' })).not.toBeInTheDocument());
    expect(screen.getByText('The coffee is #12.')).toBeInTheDocument();
  });

  it('waits until an id is written out before looking it up', async () => {
    const value = slice();
    mockSlice.mockReturnValue(value);
    const stream = (content: string) => [message('assistant', content, 'a1')];
    const view = renderChat(stream('The coffee is #1'));
    for (const content of ['The coffee is #12', 'The coffee is #123', 'The coffee is #12.']) {
      view.rerender(
        <AiReferencesProvider messages={stream(content)}>
          <AiMarkdownMessage content={content} />
        </AiReferencesProvider>
      );
    }

    await screen.findByRole('button', { name: 'Open transaction #12' });
    expect(value.getTransactionsByIds).toHaveBeenCalledTimes(1);
    expect(value.getTransactionsByIds).toHaveBeenCalledWith([12]);
  });

  it('does not look anything up again while a reply grows without naming a new transaction', async () => {
    const value = slice();
    mockSlice.mockReturnValue(value);
    const view = renderChat([message('assistant', 'The coffee is #12', 'a1')]);
    await screen.findByRole('button', { name: 'Open transaction #12' });

    const grown = [message('assistant', 'The coffee is #12, bought on the way in.', 'a1')];
    view.rerender(
      <AiReferencesProvider messages={grown}>
        <AiMarkdownMessage content={grown[0].content} />
      </AiReferencesProvider>
    );

    await screen.findByText(/bought on the way in/);
    expect(value.getTransactionsByIds).toHaveBeenCalledTimes(1);
  });
});
