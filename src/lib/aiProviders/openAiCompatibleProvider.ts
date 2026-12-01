import type {
  ChatCompletionChunk,
  ChatCompletionResponse,
} from '@wllama/wllama/esm';

import { logger } from '@/lib/logging';
import { effectiveEffort, type AiEffortLevel } from './capabilities';
import {
  AiProviderRequestError,
  describeHttpFailure,
  fetchOrThrow,
  readErrorBody,
  toTestResult,
} from './providerErrors';
import { readSseEvents } from './sse';
import type {
  AiAttachmentPart,
  AiProvider,
  AiProviderChatParams,
  AiProviderMessage,
  AiProviderProfile,
  AiProviderTestResult,
  FetchLike,
} from './types';

const log = logger.child({ component: 'OpenAiCompatibleProvider' });

export interface OpenAiCompatibleProviderOptions {
  fetchImpl?: FetchLike;
}

export function normalizeBaseUrl(baseUrl: string | undefined, fallback: string): string {
  const value = (baseUrl ?? '').trim() || fallback;
  return value.replace(/\/+$/, '');
}

function attachmentPart(part: AiAttachmentPart): Record<string, unknown> {
  const dataUrl = `data:${part.mediaType};base64,${part.data}`;
  if (part.kind === 'pdf') {
    return { type: 'file', file: { filename: part.name, file_data: dataUrl } };
  }
  return { type: 'image_url', image_url: { url: dataUrl } };
}

/**
 * The conversation in OpenAI's wire shape: attachment parts become `image_url`
 * / `file` parts (each after a line with the file's name) and the copy of a
 * turn another provider kept is dropped.
 */
export function toOpenAiMessages(messages: AiProviderMessage[]): Array<Record<string, unknown>> {
  return messages.map((message) => {
    if (message.role === 'user') {
      if (typeof message.content === 'string') {
        return { role: 'user', content: message.content };
      }
      if (!message.content.some((part) => part.type === 'attachment')) {
        return { role: 'user', content: message.content.map((part) => (part.type === 'text' ? part.text : '')).join('\n') };
      }
      const parts: Array<Record<string, unknown>> = [];
      for (const part of message.content) {
        if (part.type === 'attachment') {
          parts.push({ type: 'text', text: `File: ${part.name}` }, attachmentPart(part));
        }
      }
      for (const part of message.content) {
        if (part.type === 'text' && part.text.trim()) {
          parts.push({ type: 'text', text: part.text });
        }
      }
      return { role: 'user', content: parts };
    }
    if (message.role === 'assistant') {
      return {
        role: 'assistant',
        content: message.content ?? null,
        ...(message.tool_calls ? { tool_calls: message.tool_calls } : {}),
      };
    }
    return { ...message };
  });
}

function hasAttachments(messages: AiProviderMessage[]): boolean {
  return messages.some(
    (message) => message.role === 'user' && typeof message.content !== 'string' && message.content.some((part) => part.type === 'attachment')
  );
}

/** `reasoning_effort` knows three levels; the two above "high" are sent as "high". */
function toReasoningEffort(effort: AiEffortLevel): 'low' | 'medium' | 'high' {
  return effort === 'low' || effort === 'medium' ? effort : 'high';
}

export interface OpenAiRequestOptions {
  /** Sent as `reasoning_effort`; unset leaves the model's default. */
  effort?: AiEffortLevel;
}

/**
 * Builds the JSON body for `POST {baseUrl}/chat/completions`. No output cap is
 * sent unless the caller gives one: the server's own limit applies.
 */
export function buildOpenAiChatBody(
  params: AiProviderChatParams,
  model: string,
  stream: boolean,
  options: OpenAiRequestOptions = {}
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model,
    messages: toOpenAiMessages(params.messages),
    stream,
  };

  if (params.tools && params.tools.length > 0) {
    body.tools = params.tools;
    body.tool_choice = params.tool_choice ?? 'auto';
  }
  if (typeof params.temperature === 'number') {
    body.temperature = params.temperature;
  }
  if (typeof params.max_tokens === 'number') {
    body.max_tokens = params.max_tokens;
  }
  if (options.effort) {
    body.reasoning_effort = toReasoningEffort(options.effort);
  }
  if (stream) {
    body.stream_options = { include_usage: true };
  }

  return body;
}

/**
 * Extracts the model ids from a `GET /models` body (`{ data: [{ id }] }`, or a
 * bare array). Returns `null` when the body is not a model list at all, which
 * is how a plain web server answering 200 gives itself away.
 */
export function parseModelIds(body: unknown): string[] | null {
  const list = Array.isArray(body) ? body : (body as { data?: unknown } | null)?.data;
  if (!Array.isArray(list)) {
    return null;
  }

  const ids = list
    .map((entry) => (typeof entry === 'string' ? entry : (entry as { id?: unknown } | null)?.id))
    .filter((id): id is string => typeof id === 'string' && id.trim() !== '');
  return [...new Set(ids)].sort((a, b) => a.localeCompare(b));
}

function buildHeaders(apiKey: string | undefined): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey && apiKey.trim()) {
    headers.Authorization = `Bearer ${apiKey.trim()}`;
  }
  return headers;
}

async function* parseOpenAiStream(
  response: Response,
  abortSignal?: AbortSignal
): AsyncGenerator<ChatCompletionChunk> {
  for await (const event of readSseEvents(response.body, abortSignal)) {
    const data = event.data.trim();
    if (!data || data === '[DONE]') {
      continue;
    }

    let chunk: ChatCompletionChunk;
    try {
      chunk = JSON.parse(data) as ChatCompletionChunk;
    } catch {
      log.warn('Skipping malformed SSE chunk', { operation: 'stream' });
      continue;
    }

    if (!chunk || typeof chunk !== 'object') {
      continue;
    }
    if (!Array.isArray(chunk.choices)) {
      chunk.choices = [];
    }
    yield chunk;
  }
}

/**
 * Provider for any OpenAI-shaped `/chat/completions` endpoint: OpenAI itself,
 * and local Ollama / LM Studio / vLLM servers. Requests go straight from the
 * browser, so the server must allow this origin (CORS). When the profile asks
 * for a client certificate, requests carry `credentials: 'include'`: that is
 * what makes the browser present the certificate installed in the system store
 * on a cross-origin request.
 */
export function createOpenAiCompatibleProvider(
  profile: AiProviderProfile,
  options: OpenAiCompatibleProviderOptions = {}
): AiProvider {
  const baseFetch: FetchLike = options.fetchImpl ?? ((input, init) => fetch(input, init));
  const clientCertificate = profile.useClientCertificate === true;
  const fetchImpl: FetchLike = clientCertificate
    ? (input, init) => baseFetch(input, { ...init, credentials: 'include' })
    : baseFetch;
  const baseUrl = normalizeBaseUrl(
    profile.baseUrl,
    profile.kind === 'openai' ? 'https://api.openai.com/v1' : 'http://localhost:11434/v1'
  );
  const model = profile.model.trim();
  const requestOptions: OpenAiRequestOptions = { effort: effectiveEffort(profile) };

  const post = async (params: AiProviderChatParams, stream: boolean): Promise<Response> => {
    const response = await fetchOrThrow(fetchImpl, `${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: buildHeaders(profile.apiKey),
      body: JSON.stringify(buildOpenAiChatBody(params, model, stream, requestOptions)),
      signal: params.abortSignal,
    });

    if (!response.ok) {
      const body = await readErrorBody(response);
      const failure = describeHttpFailure(response.status, body);
      // The file switches of this profile are set by hand; a server that rejects the parts says so here.
      const hint = response.status === 400 && hasAttachments(params.messages)
        ? ' The request included attached files: if this model cannot read them, turn off "Images" or "PDF files" for this profile in Setup.'
        : '';
      throw new AiProviderRequestError(`${failure}${hint}`, { status: response.status });
    }

    return response;
  };

  return {
    id: profile.id,
    kind: profile.kind,
    label: profile.label,
    model,

    async createChatCompletion(params) {
      const response = await post(params, false);
      const json = (await response.json()) as ChatCompletionResponse;
      if (!json || !Array.isArray(json.choices)) {
        throw new AiProviderRequestError('The endpoint returned an unexpected response shape');
      }
      return json;
    },

    async createChatCompletionStream(params) {
      const response = await post(params, true);
      const contentType = response.headers.get('content-type') ?? '';
      if (!contentType.includes('text/event-stream')) {
        // Some servers ignore `stream: true`; fall back to a single chunk.
        const json = (await response.json()) as ChatCompletionResponse;
        return (async function* singleChunk() {
          const message = json.choices?.[0]?.message;
          yield {
            id: json.id,
            object: 'chat.completion.chunk',
            created: json.created,
            model: json.model,
            usage: json.usage,
            choices: [
              {
                index: 0,
                finish_reason: json.choices?.[0]?.finish_reason ?? 'stop',
                logprobs: null,
                delta: {
                  role: 'assistant',
                  content: message?.content ?? '',
                  tool_calls: message?.tool_calls?.map((toolCall, index) => ({
                    index,
                    id: toolCall.id,
                    type: 'function' as const,
                    function: toolCall.function,
                  })),
                },
              },
            ],
          } satisfies ChatCompletionChunk;
        })();
      }
      return parseOpenAiStream(response, params.abortSignal);
    },

    /**
     * Validates that the endpoint really is an OpenAI-compatible LLM server
     * and, when it lists models, returns them for the model drop-down. A bare
     * 200 is not enough (any web server answers one), so a response that is
     * not a model list falls back to a one-token completion.
     */
    async testConnection(): Promise<AiProviderTestResult> {
      const startedAt = performance.now();
      const elapsedMs = () => Math.round(performance.now() - startedAt);

      // Used when /models cannot vouch for the server: prove it answers chat completions.
      const verifyWithCompletion = async (): Promise<AiProviderTestResult> => {
        if (!model) {
          return {
            ok: false,
            message: 'The endpoint did not return a model list',
            hint: 'Check that the base URL ends with the API version (e.g. …/v1), or enter a model name so the test can use a chat request instead.',
            latencyMs: elapsedMs(),
          };
        }
        await post({ messages: [{ role: 'user', content: 'ping' }], max_tokens: 1 }, false);
        return { ok: true, message: 'Connected', latencyMs: elapsedMs() };
      };

      try {
        const response = await fetchOrThrow(fetchImpl, `${baseUrl}/models`, {
          method: 'GET',
          headers: buildHeaders(profile.apiKey),
        });
        const latencyMs = elapsedMs();

        if (response.ok) {
          let models: string[] | null = null;
          try {
            models = parseModelIds(await response.json());
          } catch {
            // Not JSON: handled below as "not a model list".
          }
          if (models === null) {
            return await verifyWithCompletion();
          }
          if (models.length === 0) {
            return {
              ok: true,
              message: 'Connected, but the server reports no models',
              hint: 'Pull or load a model on the server, then test again.',
              models,
              latencyMs,
            };
          }
          if (model && !models.includes(model)) {
            return {
              ok: true,
              message: `Connected, but the server did not list model "${model}"`,
              hint: 'Pick one of the listed models, or check the name; some servers pull or load models on first use.',
              models,
              latencyMs,
            };
          }
          return { ok: true, message: 'Connected', models, latencyMs };
        }

        if (response.status === 404 || response.status === 405) {
          // No /models route: try a tiny completion instead.
          return await verifyWithCompletion();
        }

        const body = await readErrorBody(response);
        return { ok: false, message: describeHttpFailure(response.status, body), latencyMs };
      } catch (error) {
        log.warn('Provider test failed', { operation: 'testConnection', provider: profile.kind, error });
        return toTestResult(error, baseUrl, startedAt, { clientCertificate });
      }
    },
  };
}
