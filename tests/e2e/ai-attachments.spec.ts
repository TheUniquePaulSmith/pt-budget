import { expect, test } from '@playwright/test';

import { addAnthropicProfile, askAi, blocksOfType, mockAnthropic } from './helpers/anthropicMock';
import { bootstrapDatabase } from './helpers/bootstrap';

// Files attached in the AI chat go to the provider as native document / image
// blocks, stay in every later request of the conversation, obey the limits set
// in the Tools tab and reach the pop-out window. The provider is mocked on the
// app's own origin, so nothing leaves the browser.

const pdf = (name: string, text: string) => ({
  name,
  mimeType: 'application/pdf',
  buffer: Buffer.from(`%PDF-1.4\n% ${text}\n`),
});

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

test('attached files are sent as document blocks, kept for later requests, limited, and shared with the pop-out', async ({ page, context }) => {
  const mock = await mockAnthropic(context, { reply: (_body, index) => ({ text: `Reply ${index + 1}.` }) });

  await page.setViewportSize({ width: 1700, height: 900 });
  await bootstrapDatabase(page);
  await addAnthropicProfile(page, mock);
  await page.getByTestId('ai-tab-chat').click();

  // Two PDFs in one message.
  await page.getByTestId('ai-attachment-input').setInputFiles([
    pdf('ride-receipt.pdf', 'CityRide fare 28.12 tip 6.00'),
    pdf('expense-report.pdf', 'Ground transport 34.12'),
  ]);
  const draft = page.getByTestId('ai-draft-attachments');
  await expect(draft.getByTestId('ai-attachment-chip')).toHaveCount(2);
  await expect(draft).toContainText('ride-receipt.pdf');
  await expect(page.getByTestId('ai-attachments-notice')).toContainText('They are not saved in the database.');

  await askAi(page, 'Check the receipt against the report.');
  await expect(page.getByText('Reply 1.')).toBeVisible();
  await expect(draft).toHaveCount(0);
  await expect(page.getByTestId('ai-message-attachments').getByTestId('ai-attachment-chip')).toHaveCount(2);

  const first = mock.messageRequests[0];
  const documents = blocksOfType(first, 'document');
  expect(documents.map((block) => block.title)).toEqual(['ride-receipt.pdf', 'expense-report.pdf']);
  expect(documents[0].source).toMatchObject({ type: 'base64', media_type: 'application/pdf' });
  expect(Buffer.from((documents[0].source as { data: string }).data, 'base64').toString()).toContain('CityRide fare 28.12');
  // The last file is the cache breakpoint; the question follows the files.
  expect(documents[0]).not.toHaveProperty('cache_control');
  expect(documents[1].cache_control).toEqual({ type: 'ephemeral' });
  const firstTurn = first.messages[0].content as Array<{ type: string; text?: string }>;
  expect(firstTurn[firstTurn.length - 1]).toEqual({ type: 'text', text: 'Check the receipt against the report.' });

  // A later question still carries both files.
  await askAi(page, 'Which line is the tip?');
  await expect(page.getByText('Reply 2.')).toBeVisible();
  expect(blocksOfType(mock.messageRequests[1], 'document')).toHaveLength(2);

  // Anything that is not a PDF or an image is refused by its bytes, whatever it is called.
  await page.getByTestId('ai-attachment-input').setInputFiles([
    { name: 'statement.pdf', mimeType: 'application/pdf', buffer: Buffer.from('Date,Amount\n2026-11-01,-4.50\n') },
  ]);
  await expect(page.getByTestId('ai-attachments-rejected')).toContainText(
    'statement.pdf: only PDF, JPEG, PNG, GIF and WebP files can be attached.'
  );
  await expect(draft).toHaveCount(0);

  // Lower the conversation limit to three files: of two more, one fits.
  await page.getByTestId('ai-tab-tools').click();
  const conversationLimit = page.getByTestId('ai-attachment-limit-maxFilesPerConversation');
  await conversationLimit.fill('3');
  await conversationLimit.blur();
  await expect(conversationLimit).toHaveValue('3');
  await page.getByTestId('ai-tab-chat').click();

  await page.getByTestId('ai-attachment-input').setInputFiles([
    { name: 'photo.png', mimeType: 'image/png', buffer: PNG_BYTES },
    pdf('one-too-many.pdf', 'extra'),
  ]);
  await expect(draft.getByTestId('ai-attachment-chip')).toHaveCount(1);
  await expect(draft).toContainText('photo.png');
  await expect(page.getByTestId('ai-attachments-rejected')).toContainText(
    'one-too-many.pdf: this conversation can hold 3 files. Change the limit in the Tools tab.'
  );

  await askAi(page, 'And this photo?');
  await expect(page.getByText('Reply 3.')).toBeVisible();
  const third = mock.messageRequests[2];
  expect(blocksOfType(third, 'document')).toHaveLength(2);
  const images = blocksOfType(third, 'image');
  expect(images).toHaveLength(1);
  expect(images[0].source).toMatchObject({ type: 'base64', media_type: 'image/png' });
  // The breakpoint moved to the newest file.
  expect(images[0].cache_control).toEqual({ type: 'ephemeral' });
  expect(blocksOfType(third, 'document').some((block) => 'cache_control' in block)).toBe(false);

  // The pop-out window gets the transcript and the files, and sends them itself.
  const popupPromise = context.waitForEvent('page');
  await page.getByTestId('ai-mode-popout').click();
  const popup = await popupPromise;
  await popup.waitForLoadState('domcontentloaded');
  await expect(popup.getByTestId('ai-popout-page')).toBeVisible();
  await expect(popup.getByTestId('ai-panel')).toContainText('Reply 3.');
  await expect(popup.getByTestId('ai-message-attachments').first().getByTestId('ai-attachment-chip')).toHaveCount(2);

  await askAi(popup, 'Still there?');
  await expect(popup.getByText('Reply 4.')).toBeVisible();
  const fromPopup = mock.messageRequests[3];
  expect(blocksOfType(fromPopup, 'document').map((block) => block.title)).toEqual(['ride-receipt.pdf', 'expense-report.pdf']);
  expect(blocksOfType(fromPopup, 'image')).toHaveLength(1);
  // No "file no longer available" note: the bytes arrived.
  expect(JSON.stringify(fromPopup.messages)).not.toContain('no longer available');

  // Clearing the conversation lets go of the files too: the limit counts from zero again.
  await popup.getByRole('button', { name: 'Clear conversation' }).click();
  await popup.getByTestId('ai-attachment-input').setInputFiles([pdf('fresh.pdf', 'new conversation')]);
  await expect(popup.getByTestId('ai-draft-attachments').getByTestId('ai-attachment-chip')).toHaveCount(1);
  await popup.close();
});

test('a model that reads no files keeps the attach button off', async ({ page, context }) => {
  const mock = await mockAnthropic(context, {
    models: [{ id: 'claude-text-only', display_name: 'Text only', capabilities: { image_input: { supported: false }, pdf_input: { supported: false }, effort: { supported: false } } }],
  });

  await page.setViewportSize({ width: 1700, height: 900 });
  await bootstrapDatabase(page);
  await addAnthropicProfile(page, mock, { model: 'claude-text-only' });
  await page.getByTestId('ai-tab-chat').click();

  await expect(page.getByLabel('Ask about transactions')).toBeEnabled();
  await expect(page.getByTestId('ai-attach-button')).toBeDisabled();
});
