// @vitest-environment jsdom

import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AiChatMessage } from '@/types/ai';
import type { AiChangeSet, AiChangeUndoResult } from '@/types/aiChangeLog';

const { panelState, sliceState } = vi.hoisted(() => ({
  panelState: { messages: [] as AiChatMessage[], changesVersion: 0 },
  sliceState: { changes: [] as AiChangeSet[] },
}));

const mockNotifyChangesUpdated = vi.fn();
const mockListAiChangeSets = vi.fn(async () => sliceState.changes);
const mockUndoAiChangeSet = vi.fn();

vi.mock('@/contexts/useAiToolsSlices', () => ({
  useAiChangeLogSlice: () => ({
    isDatabaseLoaded: true,
    listAiChangeSets: mockListAiChangeSets,
    undoAiChangeSet: mockUndoAiChangeSet,
    runInAiChangeSet: vi.fn(),
  }),
}));

vi.mock('./AiPanelProvider', () => ({
  useAiPanel: () => ({
    messages: panelState.messages,
    setMessages: (update: AiChatMessage[] | ((current: AiChatMessage[]) => AiChatMessage[])) => {
      panelState.messages = typeof update === 'function' ? update(panelState.messages) : update;
    },
    changesVersion: panelState.changesVersion,
    notifyChangesUpdated: mockNotifyChangesUpdated,
  }),
}));

import { AiChangesProvider } from './AiChangesContext';
import AiChangesTab from './AiChangesTab';

const theme = createTheme();

function changeSet(id: number, overrides: Partial<AiChangeSet> = {}): AiChangeSet {
  return {
    id,
    source: 'tool',
    toolName: 'update_transaction',
    toolCallId: `call-${id}`,
    messageId: null,
    argumentsJson: '{}',
    summary: [{ table: 'transactions', inserted: 0, updated: 1, deleted: 0 }],
    entryCount: 1,
    status: 'applied',
    createdAt: '2026-11-30T17:05:00Z',
    undoneAt: null,
    undoResult: null,
    ...overrides,
  };
}

function undone(change: AiChangeSet, overrides: Partial<AiChangeUndoResult> = {}): AiChangeUndoResult {
  return { status: 'undone', changeSet: { ...change, status: 'undone' }, reverted: change.entryCount, skipped: [], dependents: [], ...overrides };
}

/** An assistant message whose tool calls recorded these change sets. */
function assistantMessage(...changeSetIds: number[]): AiChatMessage {
  return {
    id: 'a1',
    role: 'assistant',
    content: 'Done.',
    createdAt: '2026-11-30T17:05:01Z',
    toolCalls: changeSetIds.map((changeSetId) => ({
      id: `call-${changeSetId}`,
      name: 'update_transaction',
      argumentsJson: '{}',
      status: 'completed' as const,
      changeSetId,
    })),
  };
}

function renderTab() {
  return render(
    <ThemeProvider theme={theme}>
      <AiChangesProvider>
        <AiChangesTab />
      </AiChangesProvider>
    </ThemeProvider>
  );
}

describe('AiChangesTab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    panelState.messages = [];
    sliceState.changes = [];
    mockListAiChangeSets.mockImplementation(async () => sliceState.changes);
  });

  it('says so when the assistant has changed nothing', async () => {
    renderTab();
    expect(await screen.findByTestId('ai-changes-empty')).toHaveTextContent('The assistant has not changed anything yet.');
    expect(screen.queryByTestId('ai-changes-undo-chat')).not.toBeInTheDocument();
  });

  it('lists what each change did and marks the ones of the conversation on screen', async () => {
    sliceState.changes = [
      changeSet(3, {
        toolName: 'save_document_details',
        summary: [
          { table: 'transaction_details', inserted: 1, updated: 0, deleted: 0 },
          { table: 'transaction_detail_links', inserted: 2, updated: 0, deleted: 0 },
          { table: 'transactions', inserted: 0, updated: 2, deleted: 0 },
        ],
      }),
      changeSet(2, { source: 'automation', toolName: 'apply_transaction_classifications', toolCallId: null }),
      changeSet(1, { status: 'undone', toolName: 'delete_transaction', summary: [{ table: 'custom_pack_table', inserted: 0, updated: 0, deleted: 4 }] }),
    ];
    panelState.messages = [assistantMessage(3)];
    renderTab();

    const newest = await screen.findByTestId('ai-change-3');
    expect(within(newest).getByTestId('ai-change-summary')).toHaveTextContent(
      'Document details: 1 added · Document links: 2 added · Transactions: 2 changed'
    );
    expect(within(newest).getByText('This chat')).toBeInTheDocument();
    expect(within(newest).getByRole('button', { name: 'Undo save_document_details' })).toBeEnabled();

    const applied = screen.getByTestId('ai-change-2');
    expect(within(applied).getByText('Applied in Automation')).toBeInTheDocument();
    expect(within(applied).queryByText('This chat')).not.toBeInTheDocument();

    // An undone change stays in the list as a record; a table without a name of its own is shown as it is called.
    const old = screen.getByTestId('ai-change-1');
    expect(within(old).getByText('Undone')).toBeInTheDocument();
    expect(within(old).queryByRole('button', { name: /Undo/ })).not.toBeInTheDocument();
    expect(within(old).getByTestId('ai-change-summary')).toHaveTextContent('custom_pack_table: 4 removed');

    // One change of this chat can be undone: its own Undo is enough, there is no "undo all".
    expect(screen.queryByTestId('ai-changes-undo-chat')).not.toBeInTheDocument();
  });

  it('undoes one change after a confirmation, reports it and leaves a note in the chat', async () => {
    const change = changeSet(5);
    sliceState.changes = [change];
    panelState.messages = [assistantMessage(5)];
    mockUndoAiChangeSet.mockImplementation(async () => {
      sliceState.changes = [{ ...change, status: 'undone' }];
      return undone(change);
    });
    const user = userEvent.setup();
    renderTab();

    await user.click(await screen.findByTestId('ai-change-undo-5'));
    const dialog = await screen.findByTestId('ai-undo-dialog');
    expect(within(dialog).getByText('Undo this change?')).toBeInTheDocument();
    expect(within(dialog).getByTestId('ai-undo-dialog-item-5')).toHaveTextContent('Transactions: 1 changed');
    expect(mockUndoAiChangeSet).not.toHaveBeenCalled();

    await user.click(within(dialog).getByTestId('ai-undo-confirm'));
    await waitFor(() => expect(mockUndoAiChangeSet).toHaveBeenCalledWith(5));
    expect(await screen.findByTestId('ai-change-result')).toHaveTextContent('Undone.');
    // The other window and the tab badge are told to read the log again.
    expect(mockNotifyChangesUpdated).toHaveBeenCalledTimes(1);
    // The model learns with the next message that this change no longer stands.
    const note = panelState.messages[panelState.messages.length - 1];
    expect(note).toMatchObject({
      role: 'system',
      content: 'The user undid the change made by update_transaction (Transactions: 1 changed). That data is back as it was before.',
    });
  });

  it('cancelling the confirmation undoes nothing', async () => {
    sliceState.changes = [changeSet(5)];
    const user = userEvent.setup();
    renderTab();

    await user.click(await screen.findByTestId('ai-change-undo-5'));
    await user.click(within(await screen.findByTestId('ai-undo-dialog')).getByRole('button', { name: 'Cancel' }));

    expect(mockUndoAiChangeSet).not.toHaveBeenCalled();
    expect(panelState.messages).toEqual([]);
  });

  it('undoes every change of the chat, newest first, and leaves the others alone', async () => {
    sliceState.changes = [changeSet(9), changeSet(8, { toolName: 'create_category' }), changeSet(7), changeSet(6, { status: 'undone' })];
    // 7 was made in an earlier conversation: it is not part of this chat.
    panelState.messages = [assistantMessage(8, 9, 6)];
    mockUndoAiChangeSet.mockImplementation(async (id: number) => undone(changeSet(id)));
    const user = userEvent.setup();
    renderTab();

    const undoAll = await screen.findByTestId('ai-changes-undo-chat');
    expect(undoAll).toHaveTextContent('Undo all 2 changes of this chat');
    await user.click(undoAll);

    const dialog = await screen.findByTestId('ai-undo-dialog');
    expect(within(dialog).getByText('Undo 2 changes?')).toBeInTheDocument();
    await user.click(within(dialog).getByTestId('ai-undo-confirm'));

    await waitFor(() => expect(mockUndoAiChangeSet).toHaveBeenCalledTimes(2));
    expect(mockUndoAiChangeSet.mock.calls.map(([id]) => id)).toEqual([9, 8]);
  });

  it('says what was left alone, what blocks an undo, and when an undo fails', async () => {
    const partly = changeSet(4);
    const blocked = changeSet(3, { toolName: 'create_category', summary: [{ table: 'categories', inserted: 1, updated: 0, deleted: 0 }] });
    const untouched = changeSet(2);
    const broken = changeSet(1);
    sliceState.changes = [partly, blocked, untouched, broken];
    panelState.messages = [assistantMessage(4)];
    mockUndoAiChangeSet.mockImplementation(async (id: number) => {
      if (id === 4) {
        return undone(partly, { status: 'partly_undone', reverted: 2, skipped: [{ table: 'transactions', op: 'update', rowId: 12 }] });
      }
      if (id === 3) {
        return undone(blocked, { status: 'blocked', reverted: 0, dependents: [{ table: 'transactions', parent: 'categories', count: 3 }] });
      }
      if (id === 2) {
        return undone(untouched, { status: 'unchanged', reverted: 0, skipped: [{ table: 'transactions', op: 'update', rowId: 2 }] });
      }
      throw new Error('A change is being recorded; undo it once the assistant has finished');
    });
    const user = userEvent.setup();
    renderTab();

    for (const id of [4, 3, 2, 1]) {
      await user.click(await screen.findByTestId(`ai-change-undo-${id}`));
      await user.click(within(await screen.findByTestId('ai-undo-dialog')).getByTestId('ai-undo-confirm'));
      await waitFor(() => expect(mockUndoAiChangeSet).toHaveBeenCalledWith(id));
    }

    expect(await within(screen.getByTestId('ai-change-4')).findByTestId('ai-change-result')).toHaveTextContent(
      'Partly undone: 2 put back, 1 left as they are because they were changed again afterwards.'
    );
    expect(await within(screen.getByTestId('ai-change-3')).findByTestId('ai-change-result')).toHaveTextContent(
      'Not undone, because other records still depend on it: 3 in Transactions refer to Categories.'
    );
    expect(await within(screen.getByTestId('ai-change-2')).findByTestId('ai-change-result')).toHaveTextContent(
      'Nothing was undone: every row was changed again afterwards.'
    );
    expect(await within(screen.getByTestId('ai-change-1')).findByText(/The undo failed: A change is being recorded/)).toBeInTheDocument();

    // Only the partly undone change of this chat left a note; nothing changed for the other three.
    const notes = panelState.messages.filter((message) => message.role === 'system');
    expect(notes).toHaveLength(1);
    expect(notes[0].content).toContain('partly undid the change made by update_transaction');
    expect(notes[0].content).toContain('1 rows had been changed again');
  });

  it('shows why the log could not be read', async () => {
    mockListAiChangeSets.mockRejectedValue(new Error('Database not connected'));
    renderTab();
    expect(await screen.findByText('Database not connected')).toBeInTheDocument();
  });
});
