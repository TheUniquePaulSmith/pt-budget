/**
 * How many files, and how much data, a chat may carry. The user sets the
 * limits in the Tools tab; the ceilings are fixed, because every attached file
 * is held in the browser's memory and sent again with each request of the
 * conversation.
 */

export interface AiAttachmentLimits {
  /** Files that can be attached to one message. */
  maxFilesPerMessage: number;
  /** Files one conversation can hold in total. */
  maxFilesPerConversation: number;
  /** Combined size of a conversation's files, in megabytes. */
  maxTotalMegabytes: number;
}

export type AiAttachmentLimitKey = keyof AiAttachmentLimits;

export const DEFAULT_ATTACHMENT_LIMITS: AiAttachmentLimits = {
  maxFilesPerMessage: 10,
  maxFilesPerConversation: 20,
  maxTotalMegabytes: 20,
};

/**
 * The highest values a user can set. 64 MB of files is about 85 MB once
 * encoded for the request, and that copy exists twice while a request is
 * built: beyond this a browser tab can run out of memory.
 */
export const ATTACHMENT_LIMIT_BOUNDS: Record<AiAttachmentLimitKey, { min: number; max: number }> = {
  maxFilesPerMessage: { min: 1, max: 25 },
  maxFilesPerConversation: { min: 1, max: 100 },
  maxTotalMegabytes: { min: 1, max: 64 },
};

export const ATTACHMENT_LIMIT_KEYS: readonly AiAttachmentLimitKey[] = [
  'maxFilesPerMessage',
  'maxFilesPerConversation',
  'maxTotalMegabytes',
];

export const BYTES_PER_MEGABYTE = 1024 * 1024;

/** Clamps one stored or typed value to a whole number in range; anything else becomes the default. */
export function normalizeAttachmentLimit(key: AiAttachmentLimitKey, value: unknown): number {
  const parsed = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof parsed !== 'number' || !Number.isFinite(parsed)) {
    return DEFAULT_ATTACHMENT_LIMITS[key];
  }
  const { min, max } = ATTACHMENT_LIMIT_BOUNDS[key];
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
}

/**
 * Accepts whatever was stored and returns limits inside the bounds. A message
 * can never take more files than the conversation may hold.
 */
export function normalizeAttachmentLimits(value: unknown): AiAttachmentLimits {
  const raw = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  const limits: AiAttachmentLimits = {
    maxFilesPerMessage: normalizeAttachmentLimit('maxFilesPerMessage', raw.maxFilesPerMessage),
    maxFilesPerConversation: normalizeAttachmentLimit('maxFilesPerConversation', raw.maxFilesPerConversation),
    maxTotalMegabytes: normalizeAttachmentLimit('maxTotalMegabytes', raw.maxTotalMegabytes),
  };
  limits.maxFilesPerMessage = Math.min(limits.maxFilesPerMessage, limits.maxFilesPerConversation);
  return limits;
}
