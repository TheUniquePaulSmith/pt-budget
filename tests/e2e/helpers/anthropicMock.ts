import { expect, type BrowserContext, type Page } from '@playwright/test';

/**
 * A stand-in for the Anthropic API, served on the app's own origin (the
 * profile's Base URL points at it), so no key or request leaves the browser.
 * `GET /v1/models` reports capabilities per model the way the real API does;
 * `POST /v1/messages` answers with a scripted SSE stream and records the
 * request body for assertions.
 */

export const ANTHROPIC_MOCK_PATH = '/__mock-anthropic';
export const ANTHROPIC_PLACEHOLDER_KEY = 'e2e-placeholder-key';

export interface MockModel {
  id: string;
  display_name: string;
  max_tokens?: number;
  /** `null` = the API reports nothing for this model. */
  capabilities?: Record<string, unknown> | null;
}

const supported = { supported: true };
const unsupported = { supported: false };

export function modelCapabilities(options: { images?: boolean; pdf?: boolean; effort?: string[] } = {}): Record<string, unknown> {
  const { images = true, pdf = true, effort = ['low', 'medium', 'high', 'xhigh', 'max'] } = options;
  return {
    image_input: images ? supported : unsupported,
    pdf_input: pdf ? supported : unsupported,
    effort: {
      supported: effort.length > 0,
      ...Object.fromEntries(['low', 'medium', 'high', 'xhigh', 'max'].map((level) => [level, effort.includes(level) ? supported : unsupported])),
    },
  };
}

export const DEFAULT_MOCK_MODELS: MockModel[] = [
  { id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5', max_tokens: 128000, capabilities: modelCapabilities() },
  { id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5', max_tokens: 128000, capabilities: modelCapabilities() },
  { id: 'claude-haiku-4-5', display_name: 'Claude Haiku 4.5', max_tokens: 64000, capabilities: modelCapabilities({ pdf: false, effort: [] }) },
];

export interface MockToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface MockReply {
  text?: string;
  toolCalls?: MockToolCall[];
  /** Emits a thinking block (with a signature) before anything else. */
  thinking?: boolean;
  /** Defaults to `tool_use` when the reply calls tools, else `end_turn`. */
  stopReason?: string;
  usage?: Record<string, number>;
}

export interface AnthropicRequestBody {
  model: string;
  max_tokens: number;
  system?: string;
  messages: Array<{ role: string; content: unknown }>;
  tools?: Array<{ name: string }>;
  stream?: boolean;
  output_config?: { effort?: string };
}

export interface AnthropicMock {
  /** Bodies of every `POST /v1/messages`, oldest first. */
  messageRequests: AnthropicRequestBody[];
  modelRequests: Array<{ url: URL; apiKey: string | undefined; version: string | undefined }>;
  baseUrl: (page: Page) => string;
}

function sse(events: Array<Record<string, unknown>>): string {
  return events.map((event) => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`).join('');
}

/** The SSE stream the Messages API would send for `reply`. */
export function anthropicSse(reply: MockReply, model: string): string {
  const events: Array<Record<string, unknown>> = [
    {
      type: 'message_start',
      message: { id: `msg_${Date.now()}`, type: 'message', role: 'assistant', model, usage: { input_tokens: 25, output_tokens: 1, ...reply.usage } },
    },
  ];
  let index = 0;
  if (reply.thinking) {
    events.push(
      { type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '' } },
      { type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: 'mock-signature' } },
      { type: 'content_block_stop', index }
    );
    index += 1;
  }
  if (reply.text) {
    events.push(
      { type: 'content_block_start', index, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index, delta: { type: 'text_delta', text: reply.text } },
      { type: 'content_block_stop', index }
    );
    index += 1;
  }
  for (const toolCall of reply.toolCalls ?? []) {
    events.push(
      { type: 'content_block_start', index, content_block: { type: 'tool_use', id: toolCall.id, name: toolCall.name, input: {} } },
      { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(toolCall.input) } },
      { type: 'content_block_stop', index }
    );
    index += 1;
  }
  const stopReason = reply.stopReason ?? ((reply.toolCalls ?? []).length > 0 ? 'tool_use' : 'end_turn');
  events.push(
    { type: 'message_delta', delta: { stop_reason: stopReason }, usage: { output_tokens: 12 } },
    { type: 'message_stop' }
  );
  return sse(events);
}

/** True when the request's last message carries tool results (the model already called a tool). */
export function hasToolResult(body: AnthropicRequestBody): boolean {
  const last = body.messages[body.messages.length - 1];
  return Array.isArray(last?.content) && last.content.some((block) => (block as { type?: string }).type === 'tool_result');
}

/** Content blocks of one type across the whole request. */
export function blocksOfType(body: AnthropicRequestBody, type: string): Array<Record<string, unknown>> {
  return body.messages.flatMap((message) =>
    Array.isArray(message.content)
      ? (message.content as Array<Record<string, unknown>>).filter((block) => block.type === type)
      : []
  );
}

/** The text of the request's last turn: what the user just typed, on the first request of a turn. */
export function lastTurnText(body: AnthropicRequestBody): string {
  const last = body.messages[body.messages.length - 1];
  if (typeof last?.content === 'string') {
    return last.content;
  }
  return ((last?.content ?? []) as Array<{ type: string; text?: string }>)
    .filter((block) => block.type === 'text')
    .map((block) => block.text ?? '')
    .join(' ');
}

/** The tool the model called last, so a scripted reply can follow up on its result. */
export function lastToolName(body: AnthropicRequestBody): string {
  const calls = blocksOfType(body, 'tool_use');
  return String(calls[calls.length - 1]?.name ?? '');
}

/** What the app sent back for the tool calls of the previous turn, as text. */
export function toolResultText(body: AnthropicRequestBody): string {
  const last = body.messages[body.messages.length - 1];
  if (!Array.isArray(last?.content)) {
    return '';
  }
  return (last.content as Array<{ type?: string; content?: unknown }>)
    .filter((block) => block.type === 'tool_result')
    .map((block) => (typeof block.content === 'string' ? block.content : JSON.stringify(block.content)))
    .join('\n');
}

/** Answers the consent card for `toolName` with "Allow once". */
export async function allowToolOnce(page: Page, toolName: string): Promise<void> {
  const card = page.getByTestId('ai-consent-card');
  await expect(card).toContainText(toolName);
  await card.getByRole('button', { name: 'Allow once' }).click();
}

/** Confirms the "Undo this change?" dialog. */
export async function confirmUndoDialog(page: Page): Promise<void> {
  const dialog = page.getByTestId('ai-undo-dialog');
  await expect(dialog).toContainText('Undo this change?');
  await page.getByTestId('ai-undo-confirm').click();
  await expect(dialog).toHaveCount(0);
}

/** The row of the Changes tab for a tool's change. */
export function changeRow(page: Page, toolName: string) {
  return page.locator(`[data-testid^="ai-change-"][data-tool="${toolName}"]`);
}

export async function mockAnthropic(
  context: BrowserContext,
  options: {
    models?: MockModel[];
    /** Decides the reply for each chat request; `index` counts requests from 0. */
    reply?: (body: AnthropicRequestBody, index: number) => MockReply;
  } = {}
): Promise<AnthropicMock> {
  const models = options.models ?? DEFAULT_MOCK_MODELS;
  const reply = options.reply ?? (() => ({ text: 'Hello from the mock.' }));
  const mock: AnthropicMock = {
    messageRequests: [],
    modelRequests: [],
    baseUrl: (page) => `${new URL(page.url()).origin}${ANTHROPIC_MOCK_PATH}`,
  };

  await context.route(`**${ANTHROPIC_MOCK_PATH}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.endsWith('/v1/models') && request.method() === 'GET') {
      mock.modelRequests.push({ url, apiKey: request.headers()['x-api-key'], version: request.headers()['anthropic-version'] });
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: models.map((model) => ({ type: 'model', ...model })),
          has_more: false,
          first_id: models[0]?.id ?? null,
          last_id: models[models.length - 1]?.id ?? null,
        }),
      });
      return;
    }
    if (url.pathname.endsWith('/v1/messages') && request.method() === 'POST') {
      const body = request.postDataJSON() as AnthropicRequestBody;
      const index = mock.messageRequests.length;
      mock.messageRequests.push(body);
      await route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: anthropicSse(reply(body, index), body.model),
      });
      return;
    }
    await route.fulfill({ status: 404, body: 'not mocked' });
  });

  return mock;
}

export async function openAiPanel(page: Page): Promise<void> {
  if (!(await page.getByTestId('ai-tab-chat').isVisible().catch(() => false))) {
    await page.getByTestId('ai-launcher-button').click();
  }
  await expect(page.getByTestId('ai-tab-chat')).toBeVisible();
}

/**
 * Adds an Anthropic profile that talks to the mock, asks it what the model can
 * do (the Test button) and saves it. The first profile becomes the active one.
 */
export async function addAnthropicProfile(
  page: Page,
  mock: AnthropicMock,
  options: { model?: string; effort?: string } = {}
): Promise<void> {
  const model = options.model ?? 'claude-opus-5-5';
  await openAiPanel(page);
  await page.getByTestId('ai-tab-setup').click();
  await page.getByTestId('ai-setup-tab-cloud').click();
  await page.getByTestId('ai-provider-add').click();

  await page.getByTestId('ai-provider-base-url').fill(mock.baseUrl(page));
  await page.getByTestId('ai-provider-api-key').fill(ANTHROPIC_PLACEHOLDER_KEY);
  await page.getByTestId('ai-provider-model').fill(model);
  await page.getByTestId('ai-provider-test').click();
  await expect(page.getByTestId('ai-provider-test-status')).toHaveAttribute('data-ok', 'true');

  if (options.effort) {
    await page.getByRole('combobox', { name: 'Effort' }).click();
    await page.getByRole('option', { name: options.effort, exact: true }).click();
  }

  await page.getByTestId('ai-provider-save').click();
  await expect(page.getByTestId('ai-provider-list')).toContainText(model);
}

/** Sends a prompt from the Chat tab; does not wait for the reply. */
export async function askAi(page: Page, prompt: string): Promise<void> {
  await page.getByTestId('ai-tab-chat').click();
  await page.getByLabel('Ask about transactions').fill(prompt);
  await page.getByRole('button', { name: 'Send AI prompt' }).click();
}
