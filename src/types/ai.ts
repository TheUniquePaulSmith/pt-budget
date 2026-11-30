import type { AiChatAttachmentRef } from '@/lib/aiAttachments/attachmentStore';
import type { Category, MerchantRuleKind, MerchantRuleMatchType, Transaction } from './database';

export type { AiChatAttachmentRef };

export type AiWriteMode = 'review' | 'autoApply';

export const AI_SETTING_PRESET_IDS = [
  'extra-small',
  'small',
  'medium',
  'large',
  'extra-large',
] as const;

export type AiSettingPreset = (typeof AI_SETTING_PRESET_IDS)[number];

export interface AiTokenPreset {
  id: AiSettingPreset;
  label: string;
  tokens: number;
}

export const AI_CONTEXT_SIZE_PRESETS: Record<AiSettingPreset, AiTokenPreset> = {
  'extra-small': { id: 'extra-small', label: 'Extra Small', tokens: 1024 },
  small: { id: 'small', label: 'Small', tokens: 2048 },
  medium: { id: 'medium', label: 'Medium', tokens: 4096 },
  large: { id: 'large', label: 'Large', tokens: 8192 },
  'extra-large': { id: 'extra-large', label: 'Extra Large', tokens: 16384 },
};

export const AI_OUTPUT_LIMIT_PRESETS: Record<AiSettingPreset, AiTokenPreset> = {
  'extra-small': { id: 'extra-small', label: 'Extra Small', tokens: 256 },
  small: { id: 'small', label: 'Small', tokens: 512 },
  medium: { id: 'medium', label: 'Medium', tokens: 800 },
  large: { id: 'large', label: 'Large', tokens: 1200 },
  'extra-large': { id: 'extra-large', label: 'Extra Large', tokens: 2000 },
};

export const AI_HIGH_RESOURCE_PRESET_IDS: readonly AiSettingPreset[] = [
  'large',
  'extra-large',
] as const;

export interface AiModelLoadParams {
  n_ctx?: number;
  n_batch?: number;
  n_gpu_layers?: number;
  n_threads?: number;
  useCache?: boolean;
}

export interface AiSelectedModelFile {
  name: string;
  sizeBytes?: number;
  lastModified?: number;
}

export type AiModelValidationStatus = 'idle' | 'validating' | 'valid' | 'warning' | 'invalid';

export interface AiModelValidationIssue {
  severity: 'error' | 'warning';
  message: string;
}

export interface AiModelFileStats {
  name: string;
  sizeBytes?: number;
  formatVersion?: number;
  tensorCount?: number;
  metadataCount?: number;
}

export interface AiModelInspectionStats {
  modelName?: string;
  architecture?: string;
  quantization?: string;
  contextLength?: number;
  embeddingLength?: number;
  layerCount?: number;
  vocabularySize?: number;
  tensorCount?: number;
  metadataCount?: number;
  formatVersion?: number;
}

export interface AiModelInspectionResult {
  status: AiModelValidationStatus;
  files: AiModelFileStats[];
  totalSizeBytes: number;
  stats: AiModelInspectionStats;
  issues: AiModelValidationIssue[];
}

export type AiModelLoadState =
  | 'idle'
  | 'loading-model'
  | 'loaded'
  | 'error';

export interface AiRuntimeCapabilities {
  webGpuSupported: boolean;
  crossOriginIsolated: boolean;
  sharedArrayBufferAvailable: boolean;
  hardwareConcurrency?: number;
  deviceMemoryGb?: number;
  jsHeapSizeLimitBytes?: number;
  jsHeapTotalBytes?: number;
  jsHeapUsedBytes?: number;
  webGpuAdapterName?: string;
  webGpuAdapterVendor?: string;
  webGpuAdapterArchitecture?: string;
  webGpuAdapterDescription?: string;
  webGpuLimits?: AiWebGpuLimits;
  webGpuProbeError?: string;
  capabilityProbeComplete?: boolean;
}

export interface AiWebGpuLimits {
  maxBufferSize?: number;
  maxStorageBufferBindingSize?: number;
  maxUniformBufferBindingSize?: number;
  maxComputeWorkgroupStorageSize?: number;
  maxBindGroups?: number;
}

export type AiChatRole = 'system' | 'user' | 'assistant' | 'tool';

export interface AiChatMessage {
  id: string;
  role: AiChatRole;
  content: string;
  createdAt: string;
  tokenUsage?: AiChatTokenUsage;
  isError?: boolean;
  toolCalls?: AiToolCallRecord[];
  /** Label of the provider that produced an assistant message. */
  providerLabel?: string;
  /** Set when the reply ended early: the output limit was reached, or the model declined. */
  stopReason?: AiChatStopReason;
  /**
   * Files sent with a user message. Only a reference: the bytes are held by
   * the AI panel's attachment store for as long as the conversation lasts.
   */
  attachments?: AiChatAttachmentRef[];
}

/** Why a reply ended before the model was done. */
export type AiChatStopReason = 'length' | 'refusal';

export interface AiChatTokenUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface AiToolCallRecord {
  id: string;
  name: string;
  argumentsJson: string;
  status: 'pending' | 'awaiting-consent' | 'running' | 'completed' | 'failed' | 'denied';
  result?: unknown;
  error?: string;
  /** The AI change log's set holding what this call wrote; unset when it wrote nothing. */
  changeSetId?: number;
}

export interface AiChatRunResult {
  assistantMessage: string;
  toolCalls: AiToolCallRecord[];
  classificationSuggestions: TransactionClassificationSuggestion[];
  merchantRuleSuggestions: MerchantRuleSuggestion[];
  tokenUsage: AiChatTokenUsage;
  stopReason?: AiChatStopReason;
}

// A merchant rule proposed by the local model for an unmatched description
// cluster. Always staged for user review; never written automatically.
export interface MerchantRuleSuggestion {
  pattern: string;
  match_type: MerchantRuleMatchType;
  merchant_name: string;
  service_name?: string | null;
  default_kind: MerchantRuleKind;
  confidence?: number;
  reason?: string;
  occurrences?: number;
  average_amount?: number;
}

/**
 * Where a staged classification came from, strongest first: the user's own
 * earlier classifications of the same merchant, a merchant rule, a catalog
 * name found in the description, or the model's judgement.
 */
export type ClassificationSuggestionSource = 'history' | 'merchantRule' | 'catalog' | 'model';

export interface TransactionClassificationSuggestion {
  transactionId: number;
  categoryId?: number | null;
  categoryName?: string | null;
  categoryType?: Category['type'];
  companyId?: number | null;
  companyName?: string | null;
  projectId?: number | null;
  tripId?: number | null;
  confidence?: number;
  /** Free text from the model; the app's own matches are explained by `source`. */
  reason?: string;
  /** Unset when nothing matched: the row waits for the model's or the user's choice. */
  source?: ClassificationSuggestionSource;
  /** For `history`: how many earlier transactions of this merchant back the proposal. */
  evidenceCount?: number;
  /** normalizeDescription() of the description; rows of one merchant share it. */
  merchantKey?: string;
  transaction?: Pick<Transaction, 'id' | 'date' | 'amount' | 'description' | 'category_name' | 'company_name' | 'project_name' | 'trip_name' | 'account_currency'> & {
    type?: Transaction['type'];
  };
}

export interface ApplyTransactionClassificationInput {
  transactionId: number;
  categoryId?: number | null;
  categoryName?: string | null;
  categoryType?: Category['type'];
  companyId?: number | null;
  companyName?: string | null;
  projectId?: number | null;
  tripId?: number | null;
}

export interface ApplyTransactionClassificationsResult {
  appliedCount: number;
  transactionIds: number[];
}