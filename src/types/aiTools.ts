import type { AiToolConsent } from './database';
import type { TransactionDetailPreview } from './transactionDetails';

/** CRUD class of a tool; drives grouping, consent defaults and the enabled default. */
export type AiToolCrud = 'create' | 'read' | 'update' | 'delete' | 'mixed';

export const AI_TOOL_CRUDS: readonly AiToolCrud[] = ['read', 'create', 'update', 'delete', 'mixed'];

export type AiToolSource = 'builtin' | 'pack';

/** JSON-schema-ish object description used by every tool (OpenAI `parameters` shape). */
export interface AiToolInputSchema {
  type: 'object';
  properties: Record<string, AiToolPropertySchema>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface AiToolPropertySchema {
  type: string | string[];
  description?: string;
  enum?: Array<string | number>;
  items?: unknown;
  properties?: Record<string, AiToolPropertySchema>;
  required?: string[];
  additionalProperties?: boolean;
  [key: string]: unknown;
}

/**
 * One entry of the AI tool registry. Built-in tools are TypeScript; pack
 * tools are declarative JSON (see `AiToolPackDocument`).
 */
export interface AiToolDefinition {
  name: string;
  description: string;
  inputSchema: AiToolInputSchema;
  crud: AiToolCrud;
  /** Display group, e.g. "Transactions", "Budget", or the pack name. */
  group: string;
  /** Consent policy applied when the user has not chosen one. */
  consentDefault: AiToolConsent;
  source: AiToolSource;
  packKey?: string;
  /** Enabled when the user has not chosen; deletes default to off. */
  enabled: boolean;
}

/** Registry entry after per-tool settings have been applied. */
export interface AiResolvedTool extends AiToolDefinition {
  consent: AiToolConsent;
  /** True when the user explicitly stored a setting for this tool. */
  hasUserSetting: boolean;
}

export type AiToolPackResultMode = 'rows' | 'changes';

/** One tool inside a declarative JSON pack. */
export interface AiToolPackToolDocument {
  name: string;
  description: string;
  inputSchema: AiToolInputSchema;
  crud: AiToolCrud;
  consent?: AiToolConsent;
  /** A single SQL statement with `:param` placeholders bound from validated args. */
  sql: string;
  resultMode: AiToolPackResultMode;
}

/** Schema of `public/ai-tool-packs/*.json` and of user-imported packs. */
export interface AiToolPackDocument {
  id: string;
  name: string;
  version: string;
  author?: string;
  description?: string;
  tools: AiToolPackToolDocument[];
}

export interface AiToolPackValidationError {
  packId?: string;
  toolName?: string;
  message: string;
}

/** A pack that failed to load, surfaced in the Tools tab. */
export interface AiToolPackLoadError {
  packKey: string;
  packName?: string;
  errors: AiToolPackValidationError[];
}

export type AiConsentDecision = 'allow_once' | 'allow_session' | 'allow_always' | 'deny';

/** Outcome of evaluating a tool call against policy and session grants. */
export type AiConsentVerdict = 'allow' | 'deny' | 'ask';

/**
 * What a call would do, worked out by the app before the user is asked, so the
 * consent card can show it in words instead of raw arguments alone.
 */
export type AiConsentPreview =
  | {
      /** Document details about to be saved: the items, their charges and the app's check of the sums. */
      type: 'documentDetails';
      records: TransactionDetailPreview[];
    }
  | {
      /** Transactions about to be put on a trip, or (`trip` null) taken off the trip they are on. */
      type: 'tripAssignment';
      trip: AiPreviewTrip | null;
      transactions: AiPreviewTransaction[];
    }
  | {
      /** The business part about to be set on trip expenses; the rest of each charge is personal. */
      type: 'tripSplit';
      items: AiPreviewTripSplit[];
    };

export interface AiPreviewTrip {
  id: number;
  name: string;
}

/** A transaction as a consent preview lists it. */
export interface AiPreviewTransaction {
  transactionId: number;
  date: string | null;
  description: string | null;
  /** Signed, in `currency`: negative is money out. */
  amount: number | null;
  /** The account's currency. */
  currency: string | null;
  /** The trip the transaction is on before the call. */
  currentTripId?: number | null;
  currentTripName?: string | null;
  /** The project it is on before the call: putting it on a trip takes it off the project. */
  currentProjectName?: string | null;
}

export interface AiPreviewTripSplit extends AiPreviewTransaction {
  /** The business part after the call, in the account's currency; 0 = all personal. */
  businessAmount: number;
  /** The business part before the call; null when none was set. */
  previousBusinessAmount: number | null;
  /** The business part was denied: it is stored, but counts as personal until its status changes. */
  denied?: boolean;
}

/** What the chat loop hands the UI while it waits for the user. */
export interface AiConsentRequest {
  id: string;
  toolCallId: string;
  toolName: string;
  crud: AiToolCrud;
  description: string;
  argumentsJson: string;
  source: AiToolSource;
  packKey?: string;
  preview?: AiConsentPreview;
}
