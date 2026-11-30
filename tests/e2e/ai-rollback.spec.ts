import { expect, test, type Page } from '@playwright/test';

import { addAnthropicProfile, askAi, blocksOfType, hasToolResult, mockAnthropic, type AnthropicRequestBody } from './helpers/anthropicMock';
import { bootstrapDatabase, runQueryAndReadFirstCell } from './helpers/bootstrap';

// What the assistant changes through a tool is recorded as a change set and can
// be taken back: from the Changes tab and from the tool's badge in the chat.
// The record is kept in the database, so it survives the reopen an export does,
// and the assistant is told about an undo with the next message. The provider
// is mocked on the app's own origin.

const NOTE = 'Tip included in the fare';

/** Everything of a transaction row that a tool may have touched, as one cell. */
const rowSignature = (id: string) =>
  `SELECT COALESCE(comment, '-') || '|' || is_flagged || '|' || updated_at || '|' || transaction_hash || '|' || type || '|' || type_source || '|' || COALESCE(category_id, 0) FROM transactions WHERE id = ${id}`;

function lastTurnText(body: AnthropicRequestBody): string {
  const last = body.messages[body.messages.length - 1];
  if (typeof last.content === 'string') {
    return last.content;
  }
  return (last.content as Array<{ type: string; text?: string }>)
    .filter((block) => block.type === 'text')
    .map((block) => block.text ?? '')
    .join(' ');
}

function lastToolName(body: AnthropicRequestBody): string {
  const calls = blocksOfType(body, 'tool_use');
  return String(calls[calls.length - 1]?.name ?? '');
}

async function allowOnce(page: Page, toolName: string) {
  const card = page.getByTestId('ai-consent-card');
  await expect(card).toContainText(toolName);
  await card.getByRole('button', { name: 'Allow once' }).click();
}

async function confirmUndo(page: Page) {
  const dialog = page.getByTestId('ai-undo-dialog');
  await expect(dialog).toContainText('Undo this change?');
  await page.getByTestId('ai-undo-confirm').click();
  await expect(dialog).toHaveCount(0);
}

const changeRow = (page: Page, toolName: string) =>
  page.locator(`[data-testid^="ai-change-"][data-tool="${toolName}"]`);

test('a change the assistant made can be undone from the Changes tab and from the chat, also after an export', async ({ page, context }) => {
  const target = { noteId: '', flagId: '' };
  const mock = await mockAnthropic(context, {
    reply: (body) => {
      if (hasToolResult(body)) {
        return { text: lastToolName(body) === 'flag_transaction' ? 'Flagged it.' : 'Saved the note.' };
      }
      const prompt = lastTurnText(body);
      if (prompt.includes('Note the tip')) {
        return { toolCalls: [{ id: 'toolu_note', name: 'update_transaction', input: { transactionId: Number(target.noteId), comment: NOTE } }] };
      }
      if (prompt.includes('Flag the last charge')) {
        return { toolCalls: [{ id: 'toolu_flag', name: 'flag_transaction', input: { transactionId: Number(target.flagId), flagged: true } }] };
      }
      return { text: 'Nothing to do.' };
    },
  });

  await page.setViewportSize({ width: 1700, height: 900 });
  await bootstrapDatabase(page);

  target.noteId = await runQueryAndReadFirstCell(page, 'SELECT MIN(id) FROM transactions');
  target.flagId = await runQueryAndReadFirstCell(page, 'SELECT MAX(id) FROM transactions');
  expect(target.noteId).not.toBe(target.flagId);
  const noteRowBefore = await runQueryAndReadFirstCell(page, rowSignature(target.noteId));
  const flagRowBefore = await runQueryAndReadFirstCell(page, rowSignature(target.flagId));
  expect(noteRowBefore).not.toContain(NOTE);
  expect(flagRowBefore.split('|')[1]).toBe('0');

  await addAnthropicProfile(page, mock);

  // A built-in write tool, allowed once.
  await askAi(page, 'Note the tip on the first charge.');
  await allowOnce(page, 'update_transaction');
  await expect(page.getByText('Saved the note.')).toBeVisible();
  await expect(page.getByTestId('ai-tool-call-update_transaction')).toHaveAttribute('data-status', 'completed');
  await expect(page.getByTestId('ai-tool-call-undo-update_transaction')).toBeVisible();
  expect(await runQueryAndReadFirstCell(page, `SELECT comment FROM transactions WHERE id = ${target.noteId}`)).toBe(NOTE);

  // The Changes tab lists it as a change of this chat that can be undone.
  await expect(page.getByTestId('ai-tab-changes')).toHaveText(/Changes\s*1/);
  await page.getByTestId('ai-tab-changes').click();
  const noteChange = changeRow(page, 'update_transaction');
  await expect(noteChange).toHaveCount(1);
  await expect(noteChange).toHaveAttribute('data-status', 'applied');
  await expect(noteChange.getByTestId('ai-change-summary')).toContainText('Transactions: 1 changed');
  await expect(noteChange).toContainText('This chat');

  // An export closes and reopens the database. The record of the change is in
  // the database, so the change can still be undone afterwards.
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('tab', { name: 'Data & Backup' }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: /Export Database/i }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/\.zip$/);
  // Settings is a full-screen page: back to the shell, the AI panel stays open.
  await page.getByRole('button', { name: 'Close settings' }).click();

  await noteChange.getByRole('button', { name: 'Undo update_transaction' }).click();
  await confirmUndo(page);
  await expect(noteChange).toHaveAttribute('data-status', 'undone');
  await expect(noteChange.getByTestId('ai-change-result')).toHaveAttribute('data-status', 'undone');
  await expect(page.getByTestId('ai-tab-changes')).toHaveText(/^Changes$/);
  // The whole row is back, its modification time included.
  expect(await runQueryAndReadFirstCell(page, rowSignature(target.noteId))).toBe(noteRowBefore);

  // The chat shows the undo on the tool's badge and as a note from the app.
  await page.getByTestId('ai-tab-chat').click();
  await expect(page.getByTestId('ai-tool-call-change-update_transaction')).toHaveText('Undone');
  await expect(page.getByTestId('ai-tool-call-undo-update_transaction')).toHaveCount(0);
  await expect(page.getByTestId('ai-chat-note')).toContainText('The user undid the change made by update_transaction');

  // A tool of a shipped pack, after the reopen: its boolean argument is stored
  // as 1, the change is recorded, and the assistant has been told about the undo.
  await askAi(page, 'Flag the last charge for review.');
  await allowOnce(page, 'flag_transaction');
  await expect(page.getByText('Flagged it.')).toBeVisible();
  expect(await runQueryAndReadFirstCell(page, `SELECT is_flagged FROM transactions WHERE id = ${target.flagId}`)).toBe('1');

  const flagRequest = mock.messageRequests.find((body) => !hasToolResult(body) && lastTurnText(body).includes('Flag the last charge'));
  expect(JSON.stringify(flagRequest?.messages)).toContain(
    '[Note from the app, not typed by the user: The user undid the change made by update_transaction'
  );
  // The change log is not among the tables the assistant is shown.
  expect(flagRequest?.system ?? '').not.toContain('ai_change_');

  // Undo from the badge in the conversation.
  await page.getByTestId('ai-tab-chat').click();
  await page.getByTestId('ai-tool-call-undo-flag_transaction').click();
  await confirmUndo(page);
  await expect(page.getByTestId('ai-tool-call-change-flag_transaction')).toHaveText('Undone');
  expect(await runQueryAndReadFirstCell(page, rowSignature(target.flagId))).toBe(flagRowBefore);

  // Both changes stay in the list, marked undone; nothing is left to undo.
  await page.getByTestId('ai-tab-changes').click();
  await expect(changeRow(page, 'flag_transaction')).toHaveAttribute('data-status', 'undone');
  await expect(noteChange).toHaveAttribute('data-status', 'undone');
  await expect(page.getByTestId('ai-changes-undo-chat')).toHaveCount(0);
  expect(await runQueryAndReadFirstCell(page, "SELECT COUNT(*) FROM ai_change_sets WHERE status = 'undone'")).toBe('2');
});
