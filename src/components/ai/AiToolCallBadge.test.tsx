// @vitest-environment jsdom

import React from 'react';
import { render, screen, waitForElementToBeRemoved } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import AiToolCallBadge from './AiToolCallBadge';
import type { AiToolCallRecord } from '@/types/ai';

describe('AiToolCallBadge', () => {
  it('shows a badge for a completed tool call and expands to reveal input/output on click', async () => {
    const user = userEvent.setup();
    const toolCall: AiToolCallRecord = {
      id: 'call-1',
      name: 'query_transactions',
      argumentsJson: '{"limit":5,"merchant":"Amazon"}',
      status: 'completed',
      result: { rows: [{ id: 1, amount: -42.5 }] },
    };

    render(<AiToolCallBadge toolCall={toolCall} />);

    const badge = screen.getByText('Used query_transactions');
    expect(screen.queryByText('Input')).not.toBeInTheDocument();

    await user.click(badge);

    expect(screen.getByText('Input')).toBeInTheDocument();
    expect(screen.getByText('Output')).toBeInTheDocument();
    expect(screen.getByText(/"merchant": "Amazon"/)).toBeInTheDocument();
    expect(screen.getByText(/"amount": -42.5/)).toBeInTheDocument();

    await user.click(badge);
    await waitForElementToBeRemoved(() => screen.queryByText('Input'));
  });

  it('renders a failed tool call with an error color and shows the error message when expanded', async () => {
    const user = userEvent.setup();
    const toolCall: AiToolCallRecord = {
      id: 'call-2',
      name: 'apply_transaction_classifications',
      argumentsJson: '{}',
      status: 'failed',
      error: 'Write mode disabled',
    };

    render(<AiToolCallBadge toolCall={toolCall} />);

    await user.click(screen.getByText('Failed apply_transaction_classifications'));

    expect(screen.getByText('Error')).toBeInTheDocument();
    expect(screen.getByText('Write mode disabled')).toBeInTheDocument();
  });

  describe('a call that changed data', () => {
    const toolCall: AiToolCallRecord = {
      id: 'call-3',
      name: 'update_transaction',
      argumentsJson: '{"transactionId":5}',
      status: 'completed',
      result: { updated: true },
      changeSetId: 12,
    };

    it('offers Undo while its change stands', async () => {
      const user = userEvent.setup();
      const onUndo = vi.fn();
      render(<AiToolCallBadge toolCall={toolCall} changeStatus="applied" onUndo={onUndo} />);

      await user.click(screen.getByRole('button', { name: 'Undo' }));
      expect(onUndo).toHaveBeenCalledTimes(1);
      // Undo does not open the call's details.
      expect(screen.queryByText('Input')).not.toBeInTheDocument();
    });

    it('holds Undo back while a reply is running', () => {
      render(<AiToolCallBadge toolCall={toolCall} changeStatus="applied" onUndo={vi.fn()} undoDisabled />);
      expect(screen.getByRole('button', { name: 'Undo' })).toBeDisabled();
    });

    it('says when the change was undone, fully or in part', () => {
      const { rerender } = render(<AiToolCallBadge toolCall={toolCall} changeStatus="undone" onUndo={vi.fn()} />);
      expect(screen.getByTestId('ai-tool-call-change-update_transaction')).toHaveTextContent('Undone');
      expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();

      rerender(<AiToolCallBadge toolCall={toolCall} changeStatus="partly_undone" onUndo={vi.fn()} />);
      expect(screen.getByTestId('ai-tool-call-change-update_transaction')).toHaveTextContent('Partly undone');
    });

    it('shows nothing extra for a call that wrote nothing', () => {
      render(<AiToolCallBadge toolCall={{ ...toolCall, changeSetId: undefined }} />);
      expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
      expect(screen.queryByTestId('ai-tool-call-change-update_transaction')).not.toBeInTheDocument();
    });
  });
});
