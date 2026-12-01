import { describe, expect, it, vi } from 'vitest';
import type { ChatCompletionChunk } from '@wllama/wllama/esm';

import {
  ANTHROPIC_DEFAULT_MODEL,
  ANTHROPIC_FALLBACK_MAX_TOKENS,
  ANTHROPIC_NON_STREAM_MAX_TOKENS,
  anthropicEventsToChunks,
  buildAnthropicRequestBody,
  createAnthropicProvider,
  toAnthropicMessages,
  toChatCompletionResponse,
} from './anthropicProvider';
import { toDetectedCapabilities } from './capabilities';
import type { AiProviderChatParams, AiProviderChunk, AiProviderMessage, AiProviderProfile } from './types';

const profile: AiProviderProfile = {
  id: 'a1',
  kind: 'anthropic',
  label: 'Claude',
  apiKey: 'sk-ant-test',
  model: '',
  isActive: true,
};

const params: AiProviderChatParams = {
  messages: [
    { role: 'system', content: 'You are helpful.' },
    { role: 'user', content: 'List my accounts' },
    {
      role: 'assistant',
      content: 'Sure.',
      tool_calls: [{ id: 'toolu_1', type: 'function', function: { name: 'list_accounts', arguments: '{"includeInactive":false}' } }],
    },
    { role: 'tool', tool_call_id: 'toolu_1', content: '{"accounts":[]}' },
    { role: 'tool', tool_call_id: 'toolu_2', content: '{"error":"boom"}' },
  ],
  tools: [{ type: 'function', function: { name: 'list_accounts', description: 'List accounts', parameters: { type: 'object', properties: { includeInactive: { type: 'boolean' } } } } }],
  temperature: 0.2,
  max_tokens: 512,
};

async function* events(items: Array<Record<string, unknown>>) {
  for (const item of items) {
    yield { event: item.type as string, data: JSON.stringify(item) };
  }
}

async function collect(iterable: AsyncIterable<ChatCompletionChunk>): Promise<ChatCompletionChunk[]> {
  const chunks: ChatCompletionChunk[] = [];
  for await (const chunk of iterable) {
    chunks.push(chunk);
  }
  return chunks;
}

async function collectProvider(iterable: AsyncIterable<AiProviderChunk>): Promise<AiProviderChunk[]> {
  const chunks: AiProviderChunk[] = [];
  for await (const chunk of iterable) {
    chunks.push(chunk);
  }
  return chunks;
}

describe('toAnthropicMessages', () => {
  it('lifts system prompts, maps tool calls to tool_use and merges tool results into one user turn', () => {
    const { system, messages } = toAnthropicMessages(params.messages);

    expect(system).toBe('You are helpful.');
    expect(messages).toEqual([
      { role: 'user', content: 'List my accounts' },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Sure.' },
          { type: 'tool_use', id: 'toolu_1', name: 'list_accounts', input: { includeInactive: false } },
        ],
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'toolu_1', content: '{"accounts":[]}' },
          { type: 'tool_result', tool_use_id: 'toolu_2', content: '{"error":"boom"}', is_error: true },
        ],
      },
    ]);
  });

  it('ensures the conversation starts with a user turn', () => {
    const { messages } = toAnthropicMessages([{ role: 'assistant', content: 'hi' }]);
    expect(messages[0].role).toBe('user');
  });
});

describe('buildAnthropicRequestBody', () => {
  it('maps tools to input_schema and never forwards temperature or tool_choice', () => {
    const body = buildAnthropicRequestBody(params, ANTHROPIC_DEFAULT_MODEL, true);

    expect(body.model).toBe('claude-sonnet-5-5');
    expect(body.max_tokens).toBe(512);
    expect(body.stream).toBe(true);
    expect(body.tools).toEqual([
      { name: 'list_accounts', description: 'List accounts', input_schema: { type: 'object', properties: { includeInactive: { type: 'boolean' } } } },
    ]);
    expect(body).not.toHaveProperty('temperature');
    expect(body).not.toHaveProperty('tool_choice');
    expect(body).not.toHaveProperty('output_config');
  });

  it('applies the model\'s own output limit when the caller gives no cap', () => {
    const uncapped: AiProviderChatParams = { messages: [{ role: 'user', content: 'hi' }] };

    // Streamed: the reported limit, or a fallback every current model accepts.
    expect(buildAnthropicRequestBody(uncapped, 'm', true, { maxOutputTokens: 128000 }).max_tokens).toBe(128000);
    expect(buildAnthropicRequestBody(uncapped, 'm', true).max_tokens).toBe(ANTHROPIC_FALLBACK_MAX_TOKENS);
    // Not streamed: kept low enough to finish before the request times out.
    expect(buildAnthropicRequestBody(uncapped, 'm', false, { maxOutputTokens: 128000 }).max_tokens).toBe(ANTHROPIC_NON_STREAM_MAX_TOKENS);
    expect(buildAnthropicRequestBody(uncapped, 'm', false, { maxOutputTokens: 8000 }).max_tokens).toBe(8000);
  });

  it('sends the effort as output_config.effort', () => {
    const body = buildAnthropicRequestBody({ messages: [{ role: 'user', content: 'hi' }] }, 'm', true, { effort: 'xhigh' });
    expect(body.output_config).toEqual({ effort: 'xhigh' });
  });
});

describe('attachments', () => {
  const pdf = { type: 'attachment' as const, kind: 'pdf' as const, mediaType: 'application/pdf', name: 'report.pdf', data: 'UERG' };
  const image = { type: 'attachment' as const, kind: 'image' as const, mediaType: 'image/png', name: 'receipt.png', data: 'UE5H' };

  it('sends files as document and image blocks before the text, each after a line with its name', () => {
    const { messages } = toAnthropicMessages([
      { role: 'user', content: [{ type: 'text', text: 'Check these.' }, pdf, image] },
    ]);

    expect(messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'File: report.pdf' },
          { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'UERG' }, title: 'report.pdf' },
          { type: 'text', text: 'File: receipt.png' },
          // The last file of the conversation is the cache breakpoint.
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'UE5H' }, cache_control: { type: 'ephemeral' } },
          { type: 'text', text: 'Check these.' },
        ],
      },
    ]);
  });

  it('keeps earlier files in the request and moves the cache breakpoint to the newest one', () => {
    const history: AiProviderMessage[] = [
      { role: 'user', content: [pdf, { type: 'text', text: 'First.' }] },
      { role: 'assistant', content: 'Read it.' },
      { role: 'user', content: [image, { type: 'text', text: 'And this one.' }] },
      { role: 'assistant', content: 'Read that too.' },
      { role: 'user', content: 'Now compare them.' },
    ];
    const { messages } = toAnthropicMessages(history);
    const blocks = messages.flatMap((message) => (typeof message.content === 'string' ? [] : message.content));
    const withBreakpoint = blocks.filter((block) => 'cache_control' in block);

    expect(blocks.filter((block) => block.type === 'document')).toHaveLength(1);
    expect(blocks.filter((block) => block.type === 'image')).toHaveLength(1);
    expect(withBreakpoint).toEqual([expect.objectContaining({ type: 'image' })]);
  });

  it('sends a text-only parts list as plain text and adds no breakpoint', () => {
    const { messages } = toAnthropicMessages([{ role: 'user', content: [{ type: 'text', text: 'Just text.' }] }]);
    expect(messages).toEqual([{ role: 'user', content: 'Just text.' }]);
  });
});

describe('thinking blocks', () => {
  const thinking = { type: 'thinking', thinking: '', signature: 'sig-abc' };
  const toolUse = { type: 'tool_use', id: 'toolu_1', name: 'list_accounts', input: { includeInactive: false } };

  it('replays the provider\'s own copy of a turn unchanged, leaving out only empty text', () => {
    const { messages } = toAnthropicMessages([
      { role: 'user', content: 'List my accounts' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'toolu_1', type: 'function', function: { name: 'list_accounts', arguments: '{"includeInactive":false}' } }],
        providerState: { provider: 'anthropic', blocks: [thinking, { type: 'text', text: '' }, toolUse] },
      },
      { role: 'tool', tool_call_id: 'toolu_1', content: '{"accounts":[]}' },
    ]);

    expect(messages[1]).toEqual({ role: 'assistant', content: [thinking, toolUse] });
    // The very same objects go back: nothing is rebuilt.
    expect((messages[1].content as unknown[])[0]).toBe(thinking);
  });

  it('rebuilds the turn from text and tool calls when the copy holds a block it cannot replay', () => {
    const { messages } = toAnthropicMessages([
      { role: 'user', content: 'hi' },
      {
        role: 'assistant',
        content: 'Looking.',
        tool_calls: [{ id: 'toolu_1', type: 'function', function: { name: 'list_accounts', arguments: '{}' } }],
        providerState: { provider: 'anthropic', blocks: [{ type: 'server_tool_use', id: 'x' }, toolUse] },
      },
    ]);
    expect(messages[1].content).toEqual([
      { type: 'text', text: 'Looking.' },
      { type: 'tool_use', id: 'toolu_1', name: 'list_accounts', input: {} },
    ]);
  });

  it('collects the streamed blocks, signature included, and hands them over with a turn that calls tools', async () => {
    const chunks = await collectProvider(anthropicEventsToChunks(events([
      { type: 'message_start', message: { id: 'msg_1', model: 'm', usage: { input_tokens: 5, output_tokens: 1 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Sum the ' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'fares.' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig-' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'abc' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Checking.' } },
      { type: 'content_block_stop', index: 1 },
      { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'toolu_1', name: 'sum_amounts', input: {} } },
      { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"amounts":[28.12,' } },
      { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '6]}' } },
      { type: 'content_block_stop', index: 2 },
      { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 40 } },
    ]), 'm'));

    expect(chunks.filter((chunk) => chunk.status === 'thinking')).toHaveLength(1);
    expect(chunks[chunks.length - 1].providerState).toEqual({
      provider: 'anthropic',
      blocks: [
        { type: 'thinking', thinking: 'Sum the fares.', signature: 'sig-abc' },
        { type: 'text', text: 'Checking.' },
        { type: 'tool_use', id: 'toolu_1', name: 'sum_amounts', input: { amounts: [28.12, 6] } },
      ],
    });
  });

  it('hands nothing over for a turn that only answers', async () => {
    const chunks = await collectProvider(anthropicEventsToChunks(events([
      { type: 'message_start', message: { id: 'msg_1', model: 'm' } },
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: 's' } },
      { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Done.' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } },
    ]), 'm'));
    expect(chunks.every((chunk) => chunk.providerState === undefined)).toBe(true);
  });

  it('keeps a non-streamed reply\'s blocks exactly as received', () => {
    const content = [thinking, toolUse];
    const response = toChatCompletionResponse({ id: 'msg_1', model: 'm', stop_reason: 'tool_use', content, usage: {} });
    expect(response.providerState).toEqual({ provider: 'anthropic', blocks: content });
    expect(toChatCompletionResponse({ id: 'msg_2', model: 'm', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Hi' }] }).providerState).toBeUndefined();
  });
});

describe('usage and stop reasons', () => {
  it('counts what was read from and written to the cache as input', async () => {
    const response = toChatCompletionResponse({
      id: 'msg_1',
      model: 'm',
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: 'ok' }],
      usage: { input_tokens: 20, cache_creation_input_tokens: 300, cache_read_input_tokens: 5000, output_tokens: 7 },
    });
    expect(response.usage).toEqual({ prompt_tokens: 5320, completion_tokens: 7, total_tokens: 5327 });

    const chunks = await collectProvider(anthropicEventsToChunks(events([
      { type: 'message_start', message: { id: 'msg_1', model: 'm', usage: { input_tokens: 20, cache_read_input_tokens: 5000, output_tokens: 1 } } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 9 } },
    ]), 'm'));
    expect(chunks[chunks.length - 1].usage).toEqual({ prompt_tokens: 5020, completion_tokens: 9, total_tokens: 5029 });
  });

  it('reports the output limit and a refusal as finish reasons', async () => {
    const finishOf = async (stopReason: string) => {
      const chunks = await collectProvider(anthropicEventsToChunks(events([
        { type: 'message_start', message: { id: 'msg_1', model: 'm' } },
        { type: 'message_delta', delta: { stop_reason: stopReason }, usage: { output_tokens: 1 } },
      ]), 'm'));
      return chunks[chunks.length - 1].choices[0].finish_reason;
    };
    expect(await finishOf('max_tokens')).toBe('length');
    expect(await finishOf('refusal')).toBe('content_filter');
  });
});

describe('toChatCompletionResponse', () => {
  it('maps text and tool_use blocks to an OpenAI-shaped response', () => {
    const response = toChatCompletionResponse({
      id: 'msg_1',
      model: 'claude-sonnet-5-5',
      stop_reason: 'tool_use',
      content: [
        { type: 'text', text: 'Looking that up.' },
        { type: 'tool_use', id: 'toolu_9', name: 'list_accounts', input: { includeInactive: true } },
      ],
      usage: { input_tokens: 10, output_tokens: 4 },
    });

    expect(response.choices[0].finish_reason).toBe('tool_calls');
    expect(response.choices[0].message.content).toBe('Looking that up.');
    expect(response.choices[0].message.tool_calls).toEqual([
      { id: 'toolu_9', type: 'function', function: { name: 'list_accounts', arguments: '{"includeInactive":true}' } },
    ]);
    expect(response.usage).toEqual({ prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 });
  });
});

describe('anthropicEventsToChunks', () => {
  it('turns the SSE event stream into text and tool-call deltas with usage', async () => {
    const chunks = await collect(anthropicEventsToChunks(events([
      { type: 'message_start', message: { id: 'msg_1', model: 'claude-sonnet-5-5', usage: { input_tokens: 12, output_tokens: 1 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_1', name: 'list_accounts' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"inclu' } },
      { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: 'deInactive":true}' } },
      { type: 'content_block_stop', index: 1 },
      { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 20 } },
      { type: 'message_stop' },
    ]), 'claude-sonnet-5-5'));

    expect(chunks[0].choices[0].delta.role).toBe('assistant');
    expect(chunks[1].choices[0].delta.content).toBe('Hello');
    expect(chunks[2].choices[0].delta.tool_calls?.[0]).toMatchObject({ index: 0, id: 'toolu_1', function: { name: 'list_accounts', arguments: '' } });
    expect(chunks[3].choices[0].delta.tool_calls?.[0].function?.arguments).toBe('{"inclu');
    expect(chunks[4].choices[0].delta.tool_calls?.[0].function?.arguments).toBe('deInactive":true}');
    const last = chunks[chunks.length - 1];
    expect(last.choices[0].finish_reason).toBe('tool_calls');
    expect(last.usage).toEqual({ prompt_tokens: 12, completion_tokens: 20, total_tokens: 32 });
  });

  it('throws on an error event', async () => {
    await expect(collect(anthropicEventsToChunks(events([
      { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } },
    ]), 'm'))).rejects.toThrow('Overloaded');
  });
});

describe('createAnthropicProvider', () => {
  it('posts to /v1/messages with the browser-access headers and the default model', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      id: 'msg_1',
      model: 'claude-sonnet-5-5',
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: 'Done' }],
      usage: { input_tokens: 1, output_tokens: 1 },
    }), { status: 200 }));

    const provider = createAnthropicProvider(profile, { fetchImpl: fetchImpl as unknown as typeof fetch });
    const response = await provider.createChatCompletion({ messages: [{ role: 'user', content: 'hi' }], max_tokens: 64 });

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(headers['x-api-key']).toBe('sk-ant-test');
    expect(headers['anthropic-version']).toBe('2023-06-01');
    expect(headers['anthropic-dangerous-direct-browser-access']).toBe('true');
    expect(JSON.parse(init.body as string).model).toBe('claude-sonnet-5-5');
    expect(response.choices[0].message.content).toBe('Done');
  });

  it('testConnection lists the models the key can use, with display names, following pagination', async () => {
    const pages = [
      { data: [{ id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' }, { id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5' }], has_more: true, last_id: 'claude-sonnet-5-5' },
      { data: [{ id: 'claude-haiku-5-5', display_name: 'Claude Haiku 5.5' }, { id: 'claude-opus-5-5' }], has_more: false, last_id: 'claude-haiku-5-5' },
    ];
    const listFetch = vi.fn(async () => new Response(JSON.stringify(pages.shift()), { status: 200 }));
    const provider = createAnthropicProvider({ ...profile, model: 'claude-sonnet-5-5' }, { fetchImpl: listFetch as unknown as typeof fetch });
    const result = await provider.testConnection();

    const urls = (listFetch.mock.calls as unknown as Array<[string, RequestInit]>).map(([url]) => url);
    expect(urls).toEqual([
      'https://api.anthropic.com/v1/models?limit=1000',
      'https://api.anthropic.com/v1/models?limit=1000&after_id=claude-sonnet-5-5',
    ]);
    const headers = (listFetch.mock.calls[0] as unknown as [string, RequestInit])[1].headers as Record<string, string>;
    expect(headers['x-api-key']).toBe('sk-ant-test');
    expect(result).toMatchObject({
      ok: true,
      message: 'Connected (claude-sonnet-5-5)',
      models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
      modelLabels: { 'claude-opus-5-5': 'Claude Opus 5.5', 'claude-haiku-5-5': 'Claude Haiku 5.5' },
    });
  });

  it('testConnection reports what each model can read, its effort levels and its output limit', async () => {
    const page = {
      data: [
        {
          id: 'claude-opus-5-5',
          display_name: 'Claude Opus 5.5',
          max_tokens: 128000,
          capabilities: {
            image_input: { supported: true },
            pdf_input: { supported: true },
            effort: { supported: true, low: { supported: true }, medium: { supported: true }, high: { supported: true }, xhigh: { supported: true }, max: { supported: true } },
          },
        },
        { id: 'claude-legacy', display_name: 'Claude Legacy', capabilities: null },
      ],
      has_more: false,
    };
    const provider = createAnthropicProvider(profile, {
      fetchImpl: vi.fn(async () => new Response(JSON.stringify(page), { status: 200 })) as unknown as typeof fetch,
    });
    const result = await provider.testConnection();

    expect(result.modelCapabilities).toEqual({
      'claude-opus-5-5': { images: true, pdf: true, effortLevels: ['low', 'medium', 'high', 'xhigh', 'max'], maxOutputTokens: 128000 },
    });
  });

  it('sends the profile\'s effort and the model\'s output limit with a streamed request', async () => {
    const fetchImpl = vi.fn(async () => new Response('', { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    const withCapabilities: AiProviderProfile = {
      ...profile,
      model: 'claude-opus-5-5',
      effort: 'high',
      capabilities: toDetectedCapabilities('claude-opus-5-5', { images: true, pdf: true, effortLevels: ['low', 'medium', 'high'], maxOutputTokens: 128000 }),
    };
    const provider = createAnthropicProvider(withCapabilities, { fetchImpl: fetchImpl as unknown as typeof fetch });
    await provider.createChatCompletionStream({ messages: [{ role: 'user', content: 'hi' }] });

    const body = JSON.parse((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body.max_tokens).toBe(128000);
    expect(body.output_config).toEqual({ effort: 'high' });

    // An effort level the model does not offer is left out.
    const unsupported = createAnthropicProvider({ ...withCapabilities, effort: 'max' }, { fetchImpl: fetchImpl as unknown as typeof fetch });
    await unsupported.createChatCompletionStream({ messages: [{ role: 'user', content: 'hi' }] });
    expect(JSON.parse((fetchImpl.mock.calls[1] as unknown as [string, RequestInit])[1].body as string)).not.toHaveProperty('output_config');
  });

  it('testConnection fails for a model the list does not include and passes without a model', async () => {
    const list = () => new Response(JSON.stringify({ data: [{ id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5' }], has_more: false }), { status: 200 });
    const missing = await createAnthropicProvider({ ...profile, model: 'claude-typo' }, { fetchImpl: vi.fn(async () => list()) as unknown as typeof fetch }).testConnection();
    expect(missing).toMatchObject({ ok: false, message: 'Model "claude-typo" was not found', models: ['claude-opus-5-5'] });

    const blank = await createAnthropicProvider(profile, { fetchImpl: vi.fn(async () => list()) as unknown as typeof fetch }).testConnection();
    expect(blank).toMatchObject({ ok: true, models: ['claude-opus-5-5'] });

    const unauthorized = await createAnthropicProvider({ ...profile, model: 'claude-sonnet-5-5' }, {
      fetchImpl: vi.fn(async () => new Response('{"error":{"message":"invalid x-api-key"}}', { status: 401 })) as unknown as typeof fetch,
    }).testConnection();
    expect(unauthorized.ok).toBe(false);
    expect(unauthorized.models).toBeUndefined();
  });

  it('testConnection explains network failures', async () => {

    const failingFetch = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    const failingProvider = createAnthropicProvider(profile, { fetchImpl: failingFetch as unknown as typeof fetch });
    const failed = await failingProvider.testConnection();
    expect(failed.ok).toBe(false);
    expect(failed.hint).toMatch(/CORS/);
  });
});
