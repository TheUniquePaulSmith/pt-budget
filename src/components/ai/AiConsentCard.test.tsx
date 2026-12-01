// @vitest-environment jsdom

import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import { describe, expect, it, vi } from 'vitest';

import AiConsentCard from './AiConsentCard';
import type { AiConsentRequest } from '@/types/aiTools';

const theme = createTheme();

const request: AiConsentRequest = {
  id: 'req-1',
  toolCallId: 'call-1',
  toolName: 'create_transaction',
  crud: 'create',
  description: 'Create a transaction.',
  argumentsJson: '{"accountId":1,"amount":-12.5,"description":"Coffee"}',
  source: 'builtin',
};

function renderCard(onDecision = vi.fn()) {
  render(
    <ThemeProvider theme={theme}>
      <AiConsentCard request={request} onDecision={onDecision} />
    </ThemeProvider>
  );
  return onDecision;
}

describe('AiConsentCard', () => {
  it('shows the tool, its CRUD badge, description and a formatted argument preview', () => {
    renderCard();

    expect(screen.getByRole('group', { name: 'Consent required for create_transaction' })).toBeInTheDocument();
    expect(screen.getByTestId('ai-consent-crud')).toHaveTextContent('Create');
    expect(screen.getByText('Create a transaction.')).toBeInTheDocument();
    expect(screen.getByText(/"description": "Coffee"/)).toBeInTheDocument();
  });

  it('reports each decision', async () => {
    const user = userEvent.setup();
    const onDecision = renderCard();

    await user.click(screen.getByRole('button', { name: 'Allow once' }));
    await user.click(screen.getByRole('button', { name: 'Allow this session' }));
    await user.click(screen.getByRole('button', { name: 'Always allow' }));
    await user.click(screen.getByRole('button', { name: 'Deny' }));

    expect(onDecision.mock.calls.map((call) => call[0])).toEqual(['allow_once', 'allow_session', 'allow_always', 'deny']);
  });

  it('offers only Allow once and Deny next to attached files', async () => {
    const user = userEvent.setup();
    const onDecision = vi.fn();
    render(
      <ThemeProvider theme={theme}>
        <AiConsentCard request={request} onDecision={onDecision} onceOnly />
      </ThemeProvider>
    );

    expect(screen.queryByRole('button', { name: 'Allow this session' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Always allow' })).not.toBeInTheDocument();
    expect(screen.getByTestId('ai-consent-once-only')).toHaveTextContent('every change is asked for one at a time');

    await user.click(screen.getByRole('button', { name: 'Allow once' }));
    await user.click(screen.getByRole('button', { name: 'Deny' }));
    expect(onDecision.mock.calls.map((call) => call[0])).toEqual(['allow_once', 'deny']);
  });

  it('marks delete calls and pack tools', () => {
    render(
      <ThemeProvider theme={theme}>
        <AiConsentCard request={{ ...request, crud: 'delete', source: 'pack', packKey: 'user:x' }} onDecision={vi.fn()} />
      </ThemeProvider>
    );
    expect(screen.getByTestId('ai-consent-crud')).toHaveTextContent('Delete');
    expect(screen.getByText('Pack')).toBeInTheDocument();
  });

  it('shows what a save of document details will store, in words, with the raw arguments folded away', async () => {
    const user = userEvent.setup();
    const record = {
      id: 0,
      kind: 'purchase_receipt' as const,
      title: 'CityRide to the airport',
      documentName: 'ride-receipt.pdf',
      amount: 34.12,
      currency: 'USD',
      fields: [{ key: 'tip', value: 6, type: 'money' as const }],
      source: 'ai' as const,
      createdAt: '',
      updatedAt: '',
      links: [
        { transactionId: 1, role: 'Fare', date: '2026-03-09', description: 'CITYRIDE TRIP', amount: -28.12, currency: 'USD', accountId: 1 },
        { transactionId: 2, role: 'Tip', date: '2026-03-10', description: 'CITYRIDE TIP', amount: -6, currency: 'USD', accountId: 1 },
      ],
      check: { documentAmount: 34.12, documentCurrency: 'USD', linkedTotal: 34.12, linkedCurrency: 'USD', difference: 0, sumMatches: true },
      replacesId: null,
      comment: 'CityRide to the airport',
      commentTargets: [1, 2],
    };
    render(
      <ThemeProvider theme={theme}>
        <AiConsentCard
          request={{
            ...request,
            toolName: 'save_document_details',
            crud: 'update',
            description: 'Save what a document says about transactions (instructions for the model).',
            argumentsJson: '{"records":[{"title":"CityRide to the airport"}]}',
            preview: {
              type: 'documentDetails',
              records: [record, { ...record, title: 'Ground transport', kind: 'expense_report_line', replacesId: 4, comment: null, commentTargets: [] }],
            },
          }}
          onDecision={vi.fn()}
        />
      </ThemeProvider>
    );

    const preview = screen.getByTestId('ai-consent-preview');
    expect(preview).toHaveTextContent('This saves 2 document items on the transactions they cover:');
    expect(screen.getAllByTestId('transaction-details-card')).toHaveLength(2);
    expect(preview).toHaveTextContent('CITYRIDE TIP · Tip');
    expect(preview).toHaveTextContent('The transactions add up to the amount on the document.');
    expect(screen.getByTestId('ai-consent-preview-comment')).toHaveTextContent(
      'Also sets the comment of 2 transactions that have none: “CityRide to the airport”'
    );
    expect(screen.getByTestId('ai-consent-preview-updates')).toHaveTextContent('Replaces what was saved for this item before.');

    // The tool's description is written for the model; the preview stands in for it.
    expect(screen.queryByText(/instructions for the model/)).not.toBeInTheDocument();
    expect(screen.queryByText(/"records"/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Arguments' }));
    expect(screen.getByText(/"records"/)).toBeInTheDocument();
  });
});
