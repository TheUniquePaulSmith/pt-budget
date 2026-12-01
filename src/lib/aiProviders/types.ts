import type {
  ChatCompletionChunk,
  ChatCompletionParams,
  ChatCompletionResponse,
  ChatCompletionToolCall,
} from '@wllama/wllama/esm';

import type { AiDetectedModelCapabilities, AiEffortLevel, AiModelCapabilities } from './capabilities';

/**
 * `local` is the in-browser wllama runtime (never stored as a profile);
 * `local_endpoint` is an OpenAI-compatible server on the user's own machine
 * or network (Ollama, LM Studio, vLLM, ...).
 */
export type AiProviderKind = 'local' | 'local_endpoint' | 'anthropic' | 'openai' | 'openai_compatible';

export const AI_PROVIDER_KINDS: readonly AiProviderKind[] = ['local', 'local_endpoint', 'anthropic', 'openai', 'openai_compatible'];

/** Kinds that are stored as profiles (everything except the in-browser runtime). */
export type AiProfileKind = Exclude<AiProviderKind, 'local'>;

/** Profile kinds that talk to a hosted service. */
export type AiCloudProviderKind = Exclude<AiProfileKind, 'local_endpoint'>;

/**
 * A stored provider profile. Profiles (including API keys) live only in the
 * encrypted database under the `ai.provider.config` app_metadata key; they
 * are never mirrored to localStorage and must be passed through
 * `redactProfile()` before logging.
 */
export interface AiProviderProfile {
  id: string;
  kind: AiProviderKind;
  label: string;
  baseUrl?: string;
  apiKey?: string;
  model: string;
  isActive: boolean;
  /**
   * Send requests with `credentials: 'include'` so the browser presents the
   * client certificate (e.g. an imported PFX) the endpoint demands for mTLS.
   * The certificate itself stays in the system store; the app never sees it.
   */
  useClientCertificate?: boolean;
  /**
   * What `model` can read (images, PDF files) and which effort levels it
   * accepts: reported by the provider where it has an API for that, otherwise
   * set by hand. Stale, and ignored, once `model` is another one.
   */
  capabilities?: AiModelCapabilities;
  /** How hard the model should think; unset leaves the model's own default. */
  effort?: AiEffortLevel;
}

export interface AiProviderConfigDocument {
  version: 1;
  profiles: AiProviderProfile[];
}

export interface AiProviderTestResult {
  ok: boolean;
  message: string;
  /** Extra guidance (e.g. how to fix a CORS failure). */
  hint?: string;
  latencyMs?: number;
  /** Model ids the endpoint reports, in the order to offer them; populates the model drop-down. */
  models?: string[];
  /** Display names by model id, when the endpoint reports them (Anthropic). */
  modelLabels?: Record<string, string>;
  /** Capabilities by model id, for the models the endpoint describes (Anthropic). */
  modelCapabilities?: Record<string, AiDetectedModelCapabilities>;
}

/** A file sent with a user message. `data` is base64 without a `data:` prefix. */
export interface AiAttachmentPart {
  type: 'attachment';
  kind: 'image' | 'pdf';
  mediaType: string;
  name: string;
  data: string;
}

export interface AiTextPart {
  type: 'text';
  text: string;
}

/**
 * An assistant turn exactly as the provider returned it (for Anthropic: its
 * content blocks, thinking included). The chat loop never looks inside; it
 * hands the turn back so the provider can replay it unchanged while the same
 * question's tool calls are still running.
 */
export interface AiProviderTurnState {
  provider: 'anthropic';
  blocks: unknown[];
}

/**
 * The messages every provider takes: the OpenAI shape wllama uses, plus
 * attachment parts on user messages and the provider's own copy of an
 * assistant turn. Each provider maps these to its wire format.
 */
export type AiProviderMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | Array<AiTextPart | AiAttachmentPart> }
  | {
      role: 'assistant';
      content?: string | null;
      tool_calls?: ChatCompletionToolCall[];
      providerState?: AiProviderTurnState;
    }
  | { role: 'tool'; tool_call_id: string; content: string };

export type AiProviderChatParams = Omit<ChatCompletionParams, 'messages'> & {
  messages: AiProviderMessage[];
};

/** A completed reply; `providerState` is set when the provider wants the turn replayed verbatim. */
export type AiProviderResponse = ChatCompletionResponse & { providerState?: AiProviderTurnState };

/**
 * One streamed piece of a reply. `status: 'thinking'` marks that the model
 * started reasoning (no text yet); the last chunk may carry `providerState`.
 */
export type AiProviderChunk = ChatCompletionChunk & {
  providerState?: AiProviderTurnState;
  status?: 'thinking';
};

/** The chat-loop seam: OpenAI-shaped requests and replies, mapped by each provider. */
export interface AiProvider {
  id: string;
  kind: AiProviderKind;
  label: string;
  model: string;
  createChatCompletion: (params: AiProviderChatParams) => Promise<AiProviderResponse>;
  createChatCompletionStream: (params: AiProviderChatParams) => Promise<AsyncIterable<AiProviderChunk>>;
  testConnection: () => Promise<AiProviderTestResult>;
}

/** The text of a user message, with each attachment replaced by a line naming it. */
export function userContentToText(content: string | Array<AiTextPart | AiAttachmentPart>): string {
  if (typeof content === 'string') {
    return content;
  }
  return content
    .map((part) => (part.type === 'text' ? part.text : `[Attached file not sent to this model: ${part.name}]`))
    .filter((text) => text !== '')
    .join('\n');
}

/**
 * The plain OpenAI-shaped messages for a runtime that takes text only (the
 * in-browser model): attachments become a placeholder line and the provider's
 * copy of a turn is dropped.
 */
export function toTextOnlyParams(params: AiProviderChatParams): ChatCompletionParams {
  return {
    ...params,
    messages: params.messages.map((message) => {
      if (message.role === 'user') {
        return { role: 'user', content: userContentToText(message.content) };
      }
      if (message.role === 'assistant') {
        return {
          role: 'assistant',
          content: message.content ?? null,
          ...(message.tool_calls ? { tool_calls: message.tool_calls } : {}),
        };
      }
      return message;
    }),
  };
}

export type FetchLike = typeof fetch;

export const AI_PROVIDER_DEFAULT_MODELS: Record<AiProfileKind, string> = {
  anthropic: 'claude-sonnet-5-5',
  openai: 'gpt-4o-mini',
  openai_compatible: '',
  local_endpoint: '',
};

export const AI_PROVIDER_DEFAULT_BASE_URLS: Record<AiProfileKind, string> = {
  anthropic: 'https://api.anthropic.com',
  openai: 'https://api.openai.com/v1',
  openai_compatible: 'http://localhost:11434/v1',
  local_endpoint: 'http://localhost:11434/v1',
};

/** Common OpenAI-compatible local servers, offered as presets in the setup form. */
export const AI_OPENAI_COMPATIBLE_PRESETS: ReadonlyArray<{ label: string; baseUrl: string; model: string }> = [
  { label: 'Ollama', baseUrl: 'http://localhost:11434/v1', model: 'llama3.1' },
  { label: 'LM Studio', baseUrl: 'http://localhost:1234/v1', model: '' },
  { label: 'vLLM', baseUrl: 'http://localhost:8000/v1', model: '' },
];
