// @vitest-environment jsdom
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import type { Transaction, Trip } from '@/types/database';

import AiMarkdownMessage from './AiMarkdownMessage';
import { AiReferencesContext, type AiReferencesValue } from './AiReferenceLink';

const coffee = { id: 12, date: '2026-03-09', description: 'CAMPFIRE COFFEE', amount: -4.5, account_currency: 'USD' } as Transaction;
const chicago = { id: 3, name: 'Chicago conference', start_date: '2026-03-09', end_date: '2026-03-12' } as Trip;

function references(open = vi.fn()): AiReferencesValue {
  return {
    transaction: (id) => (id === coffee.id ? coffee : null),
    trip: (id) => (id === chicago.id ? chicago : null),
    open,
  };
}

function renderWithReferences(content: string, value: AiReferencesValue = references()) {
  return render(
    <AiReferencesContext.Provider value={value}>
      <AiMarkdownMessage content={content} />
    </AiReferencesContext.Provider>
  );
}

describe('AiMarkdownMessage', () => {
  it('renders a markdown table as an HTML table with headers and rows', () => {
    const content = [
      '| Merchant | Count |',
      '| --- | --- |',
      '| Netflix | 12 |',
      '| Spotify | 8 |',
    ].join('\n');

    render(<AiMarkdownMessage content={content} />);

    const table = screen.getByRole('table');
    expect(within(table).getByText('Merchant')).toBeInTheDocument();
    expect(within(table).getByText('Count')).toBeInTheDocument();

    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(3);
    expect(within(rows[1]).getByText('Netflix')).toBeInTheDocument();
    expect(within(rows[1]).getByText('12')).toBeInTheDocument();
    expect(within(rows[2]).getByText('Spotify')).toBeInTheDocument();
  });

  it('renders bold text, lists, and inline code', () => {
    const content = [
      '**Summary**',
      '',
      '- First item',
      '- Second item with `inline code`',
    ].join('\n');

    render(<AiMarkdownMessage content={content} />);

    expect(screen.getByText('Summary').tagName).toBe('STRONG');
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByText('inline code').tagName).toBe('CODE');
  });

  it('renders links with target blank and rel noopener', () => {
    render(<AiMarkdownMessage content="[docs](https://example.com/docs)" />);

    const link = screen.getByRole('link', { name: 'docs' });
    expect(link).toHaveAttribute('href', 'https://example.com/docs');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('preserves single newlines as line breaks within a paragraph', () => {
    const { container } = render(<AiMarkdownMessage content={'Line one\nLine two'} />);

    expect(container.querySelector('br')).not.toBeNull();
  });

  it('turns the id of a transaction that exists into something to click, and opens it', async () => {
    const user = userEvent.setup();
    const open = vi.fn();
    renderWithReferences('The coffee is #12.', references(open));

    const link = screen.getByRole('button', { name: 'Open transaction #12' });
    expect(link).toHaveTextContent('#12');
    expect(link).toHaveAttribute('data-testid', 'ai-reference-transaction-12');
    await user.click(link);
    expect(open).toHaveBeenCalledWith({ type: 'transaction', id: 12 });
  });

  it('links references inside tables, lists and bold text too', () => {
    renderWithReferences(['| Charge | Id |', '| --- | --- |', '| Coffee | #12 |', '', '- **#12** again'].join('\n'));

    expect(screen.getAllByRole('button', { name: 'Open transaction #12' })).toHaveLength(2);
  });

  it('leaves an id as text when there is no such transaction, and inside code', () => {
    renderWithReferences('Nothing has #999, and `#12` is code.');

    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByText(/Nothing has #999/)).toBeInTheDocument();
    expect(screen.getByText('#12').tagName).toBe('CODE');
  });

  it('opens a trip from a link to it, by name or as "trip #3"', async () => {
    const user = userEvent.setup();
    const open = vi.fn();
    renderWithReferences('It is on [Chicago conference](trip:3), that is trip #3.', references(open));

    const links = screen.getAllByRole('button', { name: 'Open trip Chicago conference' });
    expect(links.map((link) => link.textContent)).toEqual(['Chicago conference', '#3']);
    await user.click(links[0]);
    expect(open).toHaveBeenCalledWith({ type: 'trip', id: 3 });
  });

  it('shows a link to an item that does not exist as its text, never as a dead link', () => {
    renderWithReferences('See [the old trip](trip:44) and [that charge](transaction:999).');

    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByText(/the old trip/)).toBeInTheDocument();
    expect(screen.getByText(/that charge/)).toBeInTheDocument();
  });

  it('shows references as plain text where nothing can open them', () => {
    render(<AiMarkdownMessage content="The coffee is #12 on [Chicago conference](trip:3)." />);

    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByText('The coffee is #12 on Chicago conference.')).toBeInTheDocument();
  });

  it('keeps web links as links and still drops link targets it does not know', () => {
    renderWithReferences('[docs](https://example.com/page#12) and [bad](javascript:alert(1))');

    expect(screen.getByRole('link', { name: 'docs' })).toHaveAttribute('href', 'https://example.com/page#12');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(document.querySelector('a[href^="javascript"]')).toBeNull();
  });
});
