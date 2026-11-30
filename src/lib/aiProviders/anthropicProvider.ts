import type {
  ChatCompletionChunk,
  ChatCompletionTool,
  ChatCompletionToolCall,
} from '@wllama/wllama/esm';

import { logger } from '@/lib/logging';
import {
  effectiveEffort,
  parseAnthropicModelCapabilities,
  resolveModelCapabilities,
  type AiDetectedModelCapabilities,
  type AiEffortLevel,
} from './capabilities';
import {
  AiProviderRequestError,
  describeHttpFailure,
  fetchOrThrow,
  readErrorBody,
  toTestResult,
} from './providerErrors';
import { readSseEvents } from './sse';
import { normalizeBaseUrl } from './openAiCompatibleProvider';
import type {
  AiAttachmentPart,
  AiProvider,
  AiProviderChatParams,
  AiProviderChunk,
  AiProviderMessage,
  AiProviderProfile,
  AiProviderResponse,
  AiProviderTestResult,
  AiProviderTurnState,
  AiTextPart,
  FetchLike,
} from './types';

const log = logger.child({ component: 'AnthropicProvider' });

export const ANTHROPIC_API_BASE_URL = 'https://api.anthropic.com';
export const ANTHROPIC_API_VERSION = '2023-06-01';
export const ANTHROPIC_DEFAULT_MODEL = 'claude-sonnet-5-5';
/**
 * `max_tokens` is required by the API, so "no cap" means the model's own
 * maximum. This is used when the model list did not report one; every current
 * model accepts it.
 */
export const ANTHROPIC_FALLBACK_MAX_TOKENS = 64000;
/** A reply that is not streamed has to finish before the HTTP request times out. */
export const ANTHROPIC_NON_STREAM_MAX_TOKENS = 16000;

// --- Anthropic wire shapes (only the parts this provider uses) -------------

interface AnthropicCacheControl {
  type: 'ephemeral';
}

interface AnthropicTextBlock {
  type: 'text';
  text: string;
}

interface AnthropicImageBlock {
  type: 'image';
  source: { type: 'base64'; media_type: string; data: string };
  cache_control?: AnthropicCacheControl;
}

interface AnthropicDocumentBlock {
  type: 'document';
  source: { type: 'base64'; media_type: 'application/pdf'; data: string };
  title?: string;
  cache_control?: AnthropicCacheControl;
}

interface AnthropicToolUseBlock {
  type: 'tool_use';
  id: string;
  name: string;
  input: Record<string, unknown>;
}

interface AnthropicToolResultBlock {
  type: 'tool_result';
  tool_use_id: string;
  content: string;
  is_error?: boolean;
}

/** Reasoning the model returned; replayed exactly as received, never edited. */
interface AnthropicThinkingBlock {
  type: 'thinking';
  thinking: string;
  signature?: string;
}

interface AnthropicRedactedThinkingBlock {
  type: 'redacted_thinking';
  data: string;
}

type AnthropicContentBlock =
  | AnthropicTextBlock
  | AnthropicImageBlock
  | AnthropicDocumentBlock
  | AnthropicToolUseBlock
  | AnthropicToolResultBlock
  | AnthropicThinkingBlock
  | AnthropicRedactedThinkingBlock;

interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: string | AnthropicContentBlock[];
}

interface AnthropicTool {
  name: string;
  description?: string;
  input_schema: Record<string, unknown>;
}

export interface AnthropicRequestBody {
  model: string;
  max_tokens: number;
  system?: string;
  messages: AnthropicMessage[];
  tools?: AnthropicTool[];
  stream?: boolean;
  output_config?: { effort: AiEffortLevel };
}

interface AnthropicUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
}

interface AnthropicMessageResponse {
  id: string;
  model: string;
  stop_reason: string | null;
  content: Array<{ type: string } & Record<string, unknown>>;
  usage?: AnthropicUsage;
}

/** Block types this provider can hand back to the API unchanged. */
const REPLAYABLE_BLOCK_TYPES = new Set(['text', 'tool_use', 'thinking', 'redacted_thinking']);

// --- Request mapping -------------------------------------------------------

export function toAnthropicTools(tools: ChatCompletionTool[] | undefined): AnthropicTool[] | undefined {
  if (!tools || tools.length === 0) {
    return undefined;
  }

  return tools.map((tool) => ({
    name: tool.function.name,
    description: tool.function.description,
    input_schema: (tool.function.parameters as Record<string, unknown> | undefined) ?? {
      type: 'object',
      properties: {},
    },
  }));
}

function parseToolArguments(toolCall: ChatCompletionToolCall): Record<string, unknown> {
  const raw = toolCall.function.arguments?.trim();
  if (!raw) {
    return {};
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function attachmentBlock(part: AiAttachmentPart): AnthropicImageBlock | AnthropicDocumentBlock {
  if (part.kind === 'pdf') {
    return {
      type: 'document',
      source: { type: 'base64', media_type: 'application/pdf', data: part.data },
      title: part.name,
    };
  }
  return { type: 'image', source: { type: 'base64', media_type: part.mediaType, data: part.data } };
}

/**
 * A user turn as Anthropic content: every file first (each after a line with
 * its name, so the model can say which document it means), then the text.
 */
function toUserContent(content: string | Array<AiTextPart | AiAttachmentPart>): string | AnthropicContentBlock[] {
  if (typeof content === 'string') {
    return content || '(empty)';
  }

  const blocks: AnthropicContentBlock[] = [];
  for (const part of content) {
    if (part.type === 'attachment') {
      blocks.push({ type: 'text', text: `File: ${part.name}` }, attachmentBlock(part));
    }
  }
  const hasAttachment = blocks.length > 0;
  for (const part of content) {
    if (part.type === 'text' && part.text.trim()) {
      blocks.push({ type: 'text', text: part.text });
    }
  }

  if (blocks.length === 0) {
    return '(empty)';
  }
  if (!hasAttachment) {
    return blocks.map((block) => (block as AnthropicTextBlock).text).join('\n');
  }
  return blocks;
}

/**
 * The provider's own copy of an assistant turn, ready to send back. Thinking
 * blocks go back exactly as received; only empty text blocks (which the API
 * rejects) are left out. `null` when the copy cannot be replayed.
 */
function replayBlocks(state: AiProviderTurnState | undefined): AnthropicContentBlock[] | null {
  if (!state || state.provider !== 'anthropic' || !Array.isArray(state.blocks) || state.blocks.length === 0) {
    return null;
  }
  const blocks: AnthropicContentBlock[] = [];
  for (const block of state.blocks) {
    const type = (block as { type?: unknown } | null)?.type;
    if (typeof type !== 'string' || !REPLAYABLE_BLOCK_TYPES.has(type)) {
      return null;
    }
    if (type === 'text' && !String((block as AnthropicTextBlock).text ?? '').trim()) {
      continue;
    }
    blocks.push(block as AnthropicContentBlock);
  }
  return blocks.length > 0 ? blocks : null;
}

/**
 * Marks the last file of the conversation as a cache breakpoint: the files are
 * sent again on every round of tool calls, and from the second round on they
 * are read from the cache instead of being processed again.
 */
function markAttachmentCacheBreakpoint(messages: AnthropicMessage[]): void {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const content = messages[index].content;
    if (messages[index].role !== 'user' || typeof content === 'string') {
      continue;
    }
    for (let position = content.length - 1; position >= 0; position -= 1) {
      const block = content[position];
      if (block.type === 'image' || block.type === 'document') {
        block.cache_control = { type: 'ephemeral' };
        return;
      }
    }
  }
}

/**
 * Converts the OpenAI-shaped conversation to Anthropic's `system` + `messages`.
 * Tool results (role `tool`) become `tool_result` blocks inside a user turn;
 * consecutive results are merged into one turn as the API expects.
 */
export function toAnthropicMessages(messages: AiProviderMessage[]): {
  system?: string;
  messages: AnthropicMessage[];
} {
  const systemParts: string[] = [];
  const out: AnthropicMessage[] = [];

  const pushToolResult = (block: AnthropicToolResultBlock) => {
    const last = out[out.length - 1];
    if (last && last.role === 'user' && Array.isArray(last.content) && last.content.some((item) => item.type === 'tool_result')) {
      last.content.push(block);
    } else {
      out.push({ role: 'user', content: [block] });
    }
  };

  for (const message of messages) {
    if (message.role === 'system') {
      systemParts.push(message.content);
      continue;
    }

    if (message.role === 'user') {
      out.push({ role: 'user', content: toUserContent(message.content) });
      continue;
    }

    if (message.role === 'assistant') {
      const replayed = replayBlocks(message.providerState);
      if (replayed) {
        out.push({ role: 'assistant', content: replayed });
        continue;
      }

      const blocks: AnthropicContentBlock[] = [];
      const text = message.content ?? '';
      if (text.trim()) {
        blocks.push({ type: 'text', text });
      }
      for (const toolCall of message.tool_calls ?? []) {
        blocks.push({
          type: 'tool_use',
          id: toolCall.id,
          name: toolCall.function.name,
          input: parseToolArguments(toolCall),
        });
      }
      if (blocks.length === 0) {
        continue;
      }
      out.push({ role: 'assistant', content: blocks });
      continue;
    }

    if (message.role === 'tool') {
      let isError = false;
      try {
        const parsed = JSON.parse(message.content) as { error?: unknown };
        isError = typeof parsed === 'object' && parsed !== null && 'error' in parsed;
      } catch {
        // Plain-text tool output.
      }
      pushToolResult({
        type: 'tool_result',
        tool_use_id: message.tool_call_id,
        content: message.content,
        ...(isError ? { is_error: true } : {}),
      });
    }
  }

  // Anthropic requires the first message to be a user turn.
  if (out.length === 0 || out[0].role !== 'user') {
    out.unshift({ role: 'user', content: '(conversation start)' });
  }

  markAttachmentCacheBreakpoint(out);

  return {
    system: systemParts.length > 0 ? systemParts.join('\n\n') : undefined,
    messages: out,
  };
}

export interface AnthropicRequestOptions {
  /** The model's own `max_tokens` limit, when the model list reported it. */
  maxOutputTokens?: number;
  /** Sent as `output_config.effort`; unset leaves the model's default. */
  effort?: AiEffortLevel;
}

export function buildAnthropicRequestBody(
  params: AiProviderChatParams,
  model: string,
  stream: boolean,
  options: AnthropicRequestOptions = {}
): AnthropicRequestBody {
  const { system, messages } = toAnthropicMessages(params.messages);
  const modelLimit = options.maxOutputTokens && options.maxOutputTokens > 0
    ? options.maxOutputTokens
    : ANTHROPIC_FALLBACK_MAX_TOKENS;
  // No cap from the caller means the model's own limit: reasoning counts
  // against `max_tokens`, so a small value cuts replies off mid-thought.
  const uncapped = stream ? modelLimit : Math.min(modelLimit, ANTHROPIC_NON_STREAM_MAX_TOKENS);
  const body: AnthropicRequestBody = {
    model,
    max_tokens: typeof params.max_tokens === 'number' && params.max_tokens > 0 ? params.max_tokens : uncapped,
    messages,
  };
  if (system) {
    body.system = system;
  }
  const tools = toAnthropicTools(params.tools);
  if (tools) {
    body.tools = tools;
  }
  if (stream) {
    body.stream = true;
  }
  if (options.effort) {
    body.output_config = { effort: options.effort };
  }
  // `temperature` and forced `tool_choice` are deliberately not forwarded:
  // current Claude models reject non-default sampling and forced tool use.
  return body;
}

// --- Response mapping ------------------------------------------------------

function toFinishReason(stopReason: string | null): 'stop' | 'length' | 'tool_calls' | 'content_filter' | null {
  switch (stopReason) {
    case 'tool_use':
      return 'tool_calls';
    case 'max_tokens':
      return 'length';
    case 'refusal':
      return 'content_filter';
    case null:
      return null;
    default:
      return 'stop';
  }
}

/** Everything the request read: `input_tokens` alone leaves out what came from or went into the cache. */
function inputTokensOf(usage: AnthropicUsage | undefined, fallback = 0): number {
  if (!usage || typeof usage.input_tokens !== 'number') {
    return fallback;
  }
  return usage.input_tokens + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);
}

function toUsage(usage: AnthropicUsage | undefined) {
  const promptTokens = inputTokensOf(usage);
  const completionTokens = usage?.output_tokens ?? 0;
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: promptTokens + completionTokens,
  };
}

/** The turn to replay while its tool calls run, or nothing when it has none or cannot be replayed. */
function turnStateOf(blocks: unknown[]): AiProviderTurnState | undefined {
  const types = blocks.map((block) => (block as { type?: unknown } | null)?.type);
  if (!types.includes('tool_use') || types.some((type) => typeof type !== 'string' || !REPLAYABLE_BLOCK_TYPES.has(type))) {
    return undefined;
  }
  return { provider: 'anthropic', blocks };
}

export function toChatCompletionResponse(response: AnthropicMessageResponse): AiProviderResponse {
  const textParts: string[] = [];
  const toolCalls: ChatCompletionToolCall[] = [];

  for (const block of response.content ?? []) {
    if (block.type === 'text') {
      textParts.push((block as unknown as AnthropicTextBlock).text);
    } else if (block.type === 'tool_use') {
      const toolUse = block as unknown as AnthropicToolUseBlock;
      toolCalls.push({
        id: toolUse.id,
        type: 'function',
        function: {
          name: toolUse.name,
          arguments: JSON.stringify(toolUse.input ?? {}),
        },
      });
    }
  }

  const providerState = turnStateOf(response.content ?? []);

  return {
    id: response.id,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: response.model,
    usage: toUsage(response.usage),
    choices: [
      {
        index: 0,
        finish_reason: toFinishReason(response.stop_reason),
        logprobs: null,
        message: {
          role: 'assistant',
          content: textParts.join('') || null,
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        },
      },
    ],
    ...(providerState ? { providerState } : {}),
  };
}

interface AnthropicStreamEvent {
  type: string;
  index?: number;
  message?: { id?: string; model?: string; usage?: AnthropicUsage };
  content_block?: { type: string; id?: string; name?: string; text?: string } & Record<string, unknown>;
  delta?: {
    type?: string;
    text?: string;
    partial_json?: string;
    thinking?: string;
    signature?: string;
    stop_reason?: string | null;
  };
  usage?: AnthropicUsage;
  error?: { type?: string; message?: string };
}

interface StreamedBlock {
  block: Record<string, unknown>;
  /** `input_json_delta` fragments of a tool-use block, parsed when the block ends. */
  inputJson: string;
}

/**
 * Turns Anthropic's SSE event stream into OpenAI-shaped chunks. Tool-use
 * blocks map to `tool_calls` deltas keyed by their content-block index, with
 * `input_json_delta` fragments forwarded as `function.arguments`. The content
 * blocks are also rebuilt as the API sent them (thinking and its signature
 * included) and handed over on the last chunk, so a turn that calls tools can
 * be replayed unchanged.
 */
export async function* anthropicEventsToChunks(
  events: AsyncIterable<{ event?: string; data: string }>,
  model: string
): AsyncGenerator<AiProviderChunk> {
  let messageId = `msg-${Date.now()}`;
  let responseModel = model;
  let inputTokens = 0;
  let outputTokens = 0;
  const toolCallIndexByBlock = new Map<number, number>();
  let nextToolCallIndex = 0;
  const streamedBlocks = new Map<number, StreamedBlock>();

  const makeChunk = (
    delta: ChatCompletionChunk['choices'][number]['delta'],
    finishReason: ChatCompletionChunk['choices'][number]['finish_reason'] = null,
    includeUsage = false
  ): AiProviderChunk => ({
    id: messageId,
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model: responseModel,
    choices: [{ index: 0, delta, finish_reason: finishReason, logprobs: null }],
    ...(includeUsage
      ? {
          usage: {
            prompt_tokens: inputTokens,
            completion_tokens: outputTokens,
            total_tokens: inputTokens + outputTokens,
          },
        }
      : {}),
  });

  const finishedBlocks = (): unknown[] =>
    Array.from(streamedBlocks.entries())
      .sort(([left], [right]) => left - right)
      .map(([, streamed]) => {
        if (streamed.block.type !== 'tool_use') {
          return streamed.block;
        }
        let input: unknown = {};
        try {
          input = streamed.inputJson.trim() ? JSON.parse(streamed.inputJson) : {};
        } catch {
          // Cut off mid-arguments; the chat loop does not run such a call.
        }
        return { ...streamed.block, input };
      });

  for await (const sseEvent of events) {
    let event: AnthropicStreamEvent;
    try {
      event = JSON.parse(sseEvent.data) as AnthropicStreamEvent;
    } catch {
      continue;
    }

    switch (event.type) {
      case 'message_start':
        messageId = event.message?.id ?? messageId;
        responseModel = event.message?.model ?? responseModel;
        inputTokens = inputTokensOf(event.message?.usage, inputTokens);
        outputTokens = event.message?.usage?.output_tokens ?? outputTokens;
        yield makeChunk({ role: 'assistant', content: '' });
        break;

      case 'content_block_start': {
        const block = event.content_block;
        if (block && typeof event.index === 'number') {
          streamedBlocks.set(event.index, { block: { ...block }, inputJson: '' });
        }
        if (block?.type === 'tool_use' && typeof event.index === 'number') {
          const toolCallIndex = nextToolCallIndex;
          nextToolCallIndex += 1;
          toolCallIndexByBlock.set(event.index, toolCallIndex);
          yield makeChunk({
            tool_calls: [
              {
                index: toolCallIndex,
                id: block.id,
                type: 'function',
                function: { name: block.name, arguments: '' },
              },
            ],
          });
        } else if (block?.type === 'text' && block.text) {
          yield makeChunk({ content: block.text });
        } else if (block?.type === 'thinking' || block?.type === 'redacted_thinking') {
          yield { ...makeChunk({}), status: 'thinking' };
        }
        break;
      }

      case 'content_block_delta': {
        const delta = event.delta;
        if (!delta) {
          break;
        }
        const streamed = typeof event.index === 'number' ? streamedBlocks.get(event.index) : undefined;
        if (delta.type === 'text_delta' && delta.text) {
          if (streamed) {
            streamed.block.text = `${String(streamed.block.text ?? '')}${delta.text}`;
          }
          yield makeChunk({ content: delta.text });
        } else if (delta.type === 'input_json_delta' && typeof event.index === 'number') {
          if (streamed) {
            streamed.inputJson += delta.partial_json ?? '';
          }
          const toolCallIndex = toolCallIndexByBlock.get(event.index);
          if (toolCallIndex !== undefined) {
            yield makeChunk({
              tool_calls: [
                { index: toolCallIndex, function: { arguments: delta.partial_json ?? '' } },
              ],
            });
          }
        } else if (delta.type === 'thinking_delta' && streamed) {
          streamed.block.thinking = `${String(streamed.block.thinking ?? '')}${delta.thinking ?? ''}`;
        } else if (delta.type === 'signature_delta' && streamed) {
          streamed.block.signature = `${String(streamed.block.signature ?? '')}${delta.signature ?? ''}`;
        }
        break;
      }

      case 'message_delta': {
        outputTokens = event.usage?.output_tokens ?? outputTokens;
        inputTokens = inputTokensOf(event.usage, inputTokens);
        const providerState = turnStateOf(finishedBlocks());
        yield {
          ...makeChunk({}, toFinishReason(event.delta?.stop_reason ?? null), true),
          ...(providerState ? { providerState } : {}),
        };
        break;
      }

      case 'error':
        throw new AiProviderRequestError(event.error?.message ?? 'The Anthropic stream reported an error');

      default:
        break;
    }
  }
}

// --- Provider --------------------------------------------------------------

export interface AnthropicProviderOptions {
  fetchImpl?: FetchLike;
}

export function buildAnthropicHeaders(apiKey: string | undefined): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'x-api-key': (apiKey ?? '').trim(),
    'anthropic-version': ANTHROPIC_API_VERSION,
    // The app is client-only, so the key is sent straight from the browser.
    'anthropic-dangerous-direct-browser-access': 'true',
  };
}

interface AnthropicModelInfo {
  id?: unknown;
  display_name?: unknown;
  capabilities?: unknown;
  max_tokens?: unknown;
}

interface AnthropicModelListPage {
  data?: AnthropicModelInfo[];
  has_more?: boolean;
  last_id?: string | null;
}

export type AnthropicModelListResult =
  | {
      ok: true;
      models: string[];
      modelLabels: Record<string, string>;
      /** Only the models whose capabilities the API reported. */
      modelCapabilities: Record<string, AiDetectedModelCapabilities>;
    }
  | { ok: false; status: number; body: string };

/** The API's page size cap; one page covers every model today. */
const MODEL_LIST_PAGE_LIMIT = 1000;
/** A guard against a proxy that never stops reporting `has_more`. */
const MODEL_LIST_MAX_PAGES = 10;

/**
 * Lists the models the key can use (`GET /v1/models`), newest first as the API
 * returns them, following `after_id` pagination. `modelLabels` maps an id to its
 * display name ("Claude Sonnet 5.5"); `modelCapabilities` says what each model
 * reads (images, PDF files), which effort levels it takes and its output limit.
 */
export async function listAnthropicModels(
  fetchImpl: FetchLike,
  baseUrl: string,
  apiKey: string | undefined
): Promise<AnthropicModelListResult> {
  const models: string[] = [];
  const modelLabels: Record<string, string> = {};
  const modelCapabilities: Record<string, AiDetectedModelCapabilities> = {};
  let afterId: string | null = null;

  for (let page = 0; page < MODEL_LIST_MAX_PAGES; page += 1) {
    const query = new URLSearchParams({ limit: String(MODEL_LIST_PAGE_LIMIT) });
    if (afterId) {
      query.set('after_id', afterId);
    }
    const response = await fetchOrThrow(fetchImpl, `${baseUrl}/v1/models?${query.toString()}`, {
      method: 'GET',
      headers: buildAnthropicHeaders(apiKey),
    });
    if (!response.ok) {
      return { ok: false, status: response.status, body: await readErrorBody(response) };
    }

    const json = (await response.json()) as AnthropicModelListPage;
    for (const entry of json.data ?? []) {
      if (typeof entry.id !== 'string' || !entry.id || modelLabels[entry.id] !== undefined) {
        continue;
      }
      models.push(entry.id);
      modelLabels[entry.id] = typeof entry.display_name === 'string' && entry.display_name ? entry.display_name : entry.id;
      const capabilities = parseAnthropicModelCapabilities(entry);
      if (capabilities) {
        modelCapabilities[entry.id] = capabilities;
      }
    }

    if (!json.has_more || !json.last_id || json.last_id === afterId) {
      break;
    }
    afterId = json.last_id;
  }

  return { ok: true, models, modelLabels, modelCapabilities };
}

export function createAnthropicProvider(
  profile: AiProviderProfile,
  options: AnthropicProviderOptions = {}
): AiProvider {
  const fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  const baseUrl = normalizeBaseUrl(profile.baseUrl, ANTHROPIC_API_BASE_URL);
  const model = profile.model.trim() || ANTHROPIC_DEFAULT_MODEL;
  const requestOptions: AnthropicRequestOptions = {
    maxOutputTokens: resolveModelCapabilities(profile)?.maxOutputTokens,
    effort: effectiveEffort(profile),
  };

  const post = async (params: AiProviderChatParams, stream: boolean): Promise<Response> => {
    const response = await fetchOrThrow(fetchImpl, `${baseUrl}/v1/messages`, {
      method: 'POST',
      headers: buildAnthropicHeaders(profile.apiKey),
      body: JSON.stringify(buildAnthropicRequestBody(params, model, stream, requestOptions)),
      signal: params.abortSignal,
    });

    if (!response.ok) {
      const body = await readErrorBody(response);
      throw new AiProviderRequestError(describeHttpFailure(response.status, body), { status: response.status });
    }

    return response;
  };

  return {
    id: profile.id,
    kind: 'anthropic',
    label: profile.label,
    model,

    async createChatCompletion(params) {
      const response = await post(params, false);
      const json = (await response.json()) as AnthropicMessageResponse;
      return toChatCompletionResponse(json);
    },

    async createChatCompletionStream(params) {
      const response = await post(params, true);
      return anthropicEventsToChunks(readSseEvents(response.body, params.abortSignal), model);
    },

    async testConnection(): Promise<AiProviderTestResult> {
      const startedAt = performance.now();
      const elapsedMs = () => Math.round(performance.now() - startedAt);
      try {
        const listed = await listAnthropicModels(fetchImpl, baseUrl, profile.apiKey);
        if (!listed.ok) {
          return { ok: false, message: describeHttpFailure(listed.status, listed.body), latencyMs: elapsedMs() };
        }
        const { models, modelLabels, modelCapabilities } = listed;
        const latencyMs = elapsedMs();
        const typedModel = profile.model.trim();
        if (!typedModel) {
          // Run without a model: the test is how the list is discovered.
          return { ok: true, message: 'Connected', models, modelLabels, modelCapabilities, latencyMs };
        }
        // The list is authoritative for the key: a model it does not include cannot be used.
        // An empty list (an unusual proxy) proves nothing, so only a listed miss fails.
        if (models.length > 0 && !models.includes(typedModel)) {
          return { ok: false, message: `Model "${typedModel}" was not found`, models, modelLabels, modelCapabilities, latencyMs };
        }
        return { ok: true, message: `Connected (${typedModel})`, models, modelLabels, modelCapabilities, latencyMs };
      } catch (error) {
        log.warn('Provider test failed', { operation: 'testConnection', provider: 'anthropic', error });
        return toTestResult(error, baseUrl, startedAt);
      }
    },
  };
}
