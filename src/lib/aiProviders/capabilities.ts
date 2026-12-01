/**
 * What a model can take as input and how hard it may think. Pure: no fetch, no
 * storage. Anthropic reports these per model (`GET /v1/models`); other
 * providers do not, so the user sets them by hand in the setup form.
 */
import type { AiProviderKind } from './types';

export const AI_EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type AiEffortLevel = (typeof AI_EFFORT_LEVELS)[number];

/** Levels offered when the provider does not say which ones a model accepts. */
export const AI_GENERIC_EFFORT_LEVELS: readonly AiEffortLevel[] = ['low', 'medium', 'high'];

/** What the provider reported for one model. */
export interface AiDetectedModelCapabilities {
  /** The model accepts image content. */
  images: boolean;
  /** The model accepts a PDF file as it is (no conversion on our side). */
  pdf: boolean;
  /** Effort levels the model accepts, weakest first; empty when it has no effort control. */
  effortLevels: AiEffortLevel[];
  /** Largest `max_tokens` the model accepts, when reported. */
  maxOutputTokens?: number;
}

/** Capabilities stored on a profile. They belong to `model`: another model makes them stale. */
export interface AiModelCapabilities extends AiDetectedModelCapabilities {
  model: string;
  /** `detected` came from the provider's API; `manual` was set by the user. */
  source: 'detected' | 'manual';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function supported(node: unknown): boolean {
  return isRecord(node) && node.supported === true;
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}

export function isEffortLevel(value: unknown): value is AiEffortLevel {
  return typeof value === 'string' && (AI_EFFORT_LEVELS as readonly string[]).includes(value);
}

function normalizeEffortLevels(value: unknown): AiEffortLevel[] {
  if (!Array.isArray(value)) {
    return [];
  }
  // Keep the canonical order whatever order was stored.
  return AI_EFFORT_LEVELS.filter((level) => value.includes(level));
}

/**
 * Reads one entry of Anthropic's model list. `capabilities` is `null` for a
 * model the API knows nothing about (and absent behind some proxies): that is
 * "not reported", which is different from "supports nothing".
 */
export function parseAnthropicModelCapabilities(entry: unknown): AiDetectedModelCapabilities | null {
  if (!isRecord(entry) || !isRecord(entry.capabilities)) {
    return null;
  }
  const capabilities = entry.capabilities;
  const effort = capabilities.effort;
  const effortLevels = supported(effort) && isRecord(effort)
    ? AI_EFFORT_LEVELS.filter((level) => supported(effort[level]))
    : [];
  const maxOutputTokens = positiveInteger(entry.max_tokens);

  return {
    images: supported(capabilities.image_input),
    pdf: supported(capabilities.pdf_input),
    effortLevels,
    ...(maxOutputTokens ? { maxOutputTokens } : {}),
  };
}

/** Accepts whatever was stored on a profile; anything malformed is dropped. */
export function normalizeModelCapabilities(raw: unknown): AiModelCapabilities | undefined {
  if (!isRecord(raw) || typeof raw.model !== 'string' || !raw.model.trim()) {
    return undefined;
  }
  if (raw.source !== 'detected' && raw.source !== 'manual') {
    return undefined;
  }
  const maxOutputTokens = positiveInteger(raw.maxOutputTokens);
  return {
    model: raw.model,
    source: raw.source,
    images: raw.images === true,
    pdf: raw.pdf === true,
    effortLevels: normalizeEffortLevels(raw.effortLevels),
    ...(maxOutputTokens ? { maxOutputTokens } : {}),
  };
}

export function normalizeEffort(raw: unknown): AiEffortLevel | undefined {
  return isEffortLevel(raw) ? raw : undefined;
}

/** The profile's capabilities, or `null` when none are stored or they belong to another model. */
export function resolveModelCapabilities(
  profile: { model: string; capabilities?: AiModelCapabilities } | null | undefined
): AiModelCapabilities | null {
  const capabilities = profile?.capabilities;
  if (!profile || !capabilities) {
    return null;
  }
  return capabilities.model.trim() === profile.model.trim() ? capabilities : null;
}

/** Builds the stored form from what the provider reported for `model`. */
export function toDetectedCapabilities(model: string, detected: AiDetectedModelCapabilities): AiModelCapabilities {
  return { ...detected, effortLevels: [...detected.effortLevels], model: model.trim(), source: 'detected' };
}

/** Builds the stored form from the user's switches; effort levels and limits are unknown. */
export function toManualCapabilities(model: string, values: { images: boolean; pdf: boolean }): AiModelCapabilities {
  return { model: model.trim(), source: 'manual', images: values.images, pdf: values.pdf, effortLevels: [] };
}

/**
 * The effort levels the setup form offers. A detected list is authoritative
 * (an empty one means the model has no effort control); without one the three
 * levels every effort-capable API accepts are offered. The in-browser model
 * has no effort control.
 */
export function offeredEffortLevels(
  kind: AiProviderKind,
  capabilities: AiModelCapabilities | null
): readonly AiEffortLevel[] {
  if (kind === 'local') {
    return [];
  }
  if (capabilities?.source === 'detected') {
    return capabilities.effortLevels;
  }
  return AI_GENERIC_EFFORT_LEVELS;
}

/** The effort to send for a profile, or `undefined` to leave the model's own default. */
export function effectiveEffort(
  profile: { kind: AiProviderKind; model: string; effort?: AiEffortLevel; capabilities?: AiModelCapabilities }
): AiEffortLevel | undefined {
  if (!profile.effort) {
    return undefined;
  }
  const offered = offeredEffortLevels(profile.kind, resolveModelCapabilities(profile));
  return offered.includes(profile.effort) ? profile.effort : undefined;
}

/** True when the model can take at least one kind of file. */
export function acceptsAttachments(capabilities: AiModelCapabilities | null): boolean {
  return Boolean(capabilities && (capabilities.images || capabilities.pdf));
}
