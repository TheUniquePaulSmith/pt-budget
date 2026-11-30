import { describe, expect, it } from 'vitest';

import {
  ATTACHMENT_LIMIT_BOUNDS,
  DEFAULT_ATTACHMENT_LIMITS,
  normalizeAttachmentLimit,
  normalizeAttachmentLimits,
} from './attachmentLimits';

describe('attachment limits', () => {
  it('defaults to 10 files per message, 20 per conversation and 20 MB', () => {
    expect(DEFAULT_ATTACHMENT_LIMITS).toEqual({ maxFilesPerMessage: 10, maxFilesPerConversation: 20, maxTotalMegabytes: 20 });
    expect(normalizeAttachmentLimits(null)).toEqual(DEFAULT_ATTACHMENT_LIMITS);
    expect(normalizeAttachmentLimits('lots')).toEqual(DEFAULT_ATTACHMENT_LIMITS);
  });

  it('keeps values inside the bounds and raises the rest to the ceiling', () => {
    expect(normalizeAttachmentLimits({ maxFilesPerMessage: 15, maxFilesPerConversation: 60, maxTotalMegabytes: 48 })).toEqual({
      maxFilesPerMessage: 15,
      maxFilesPerConversation: 60,
      maxTotalMegabytes: 48,
    });
    // The ceilings protect the browser's memory: nothing above them is stored.
    expect(normalizeAttachmentLimits({ maxFilesPerMessage: 999, maxFilesPerConversation: 999, maxTotalMegabytes: 999 })).toEqual({
      maxFilesPerMessage: ATTACHMENT_LIMIT_BOUNDS.maxFilesPerMessage.max,
      maxFilesPerConversation: ATTACHMENT_LIMIT_BOUNDS.maxFilesPerConversation.max,
      maxTotalMegabytes: ATTACHMENT_LIMIT_BOUNDS.maxTotalMegabytes.max,
    });
    expect(ATTACHMENT_LIMIT_BOUNDS.maxTotalMegabytes.max).toBe(64);
    expect(normalizeAttachmentLimits({ maxFilesPerMessage: 0, maxFilesPerConversation: -3, maxTotalMegabytes: 0.4 })).toEqual({
      maxFilesPerMessage: 1,
      maxFilesPerConversation: 1,
      maxTotalMegabytes: 1,
    });
  });

  it('reads typed text, drops fractions and falls back to the default for anything else', () => {
    expect(normalizeAttachmentLimit('maxFilesPerMessage', '7')).toBe(7);
    expect(normalizeAttachmentLimit('maxTotalMegabytes', 12.9)).toBe(12);
    expect(normalizeAttachmentLimit('maxFilesPerConversation', '')).toBe(20);
    expect(normalizeAttachmentLimit('maxFilesPerConversation', Number.NaN)).toBe(20);
    expect(normalizeAttachmentLimit('maxFilesPerConversation', 'abc')).toBe(20);
  });

  it('never lets one message take more files than the conversation may hold', () => {
    expect(normalizeAttachmentLimits({ maxFilesPerMessage: 20, maxFilesPerConversation: 5, maxTotalMegabytes: 20 }).maxFilesPerMessage).toBe(5);
  });
});
