import { describe, expect, it } from 'vitest';

import {
  acceptsAttachments,
  effectiveEffort,
  normalizeEffort,
  normalizeModelCapabilities,
  offeredEffortLevels,
  parseAnthropicModelCapabilities,
  resolveModelCapabilities,
  toDetectedCapabilities,
  toManualCapabilities,
  type AiModelCapabilities,
} from './capabilities';

/** One entry of `GET /v1/models`, trimmed to the fields the app reads. */
function anthropicModel(overrides: Record<string, unknown> = {}) {
  return {
    id: 'claude-opus-5-5',
    display_name: 'Claude Opus 5.5',
    max_input_tokens: 1000000,
    max_tokens: 128000,
    capabilities: {
      image_input: { supported: true },
      pdf_input: { supported: true },
      effort: {
        supported: true,
        low: { supported: true },
        medium: { supported: true },
        high: { supported: true },
        xhigh: { supported: true },
        max: { supported: true },
      },
      thinking: { supported: true },
    },
    ...overrides,
  };
}

describe('parseAnthropicModelCapabilities', () => {
  it('reads image and PDF input, the effort levels and the output limit', () => {
    expect(parseAnthropicModelCapabilities(anthropicModel())).toEqual({
      images: true,
      pdf: true,
      effortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
      maxOutputTokens: 128000,
    });
  });

  it('keeps only the effort levels the model supports, and none when effort itself is unsupported', () => {
    const partial = anthropicModel({
      capabilities: {
        image_input: { supported: true },
        pdf_input: { supported: false },
        effort: { supported: true, low: { supported: true }, medium: { supported: true }, high: { supported: true }, xhigh: null, max: { supported: false } },
      },
    });
    expect(parseAnthropicModelCapabilities(partial)).toMatchObject({ pdf: false, effortLevels: ['low', 'medium', 'high'] });

    const noEffort = anthropicModel({
      max_tokens: null,
      capabilities: { image_input: { supported: true }, pdf_input: { supported: true }, effort: { supported: false, low: { supported: true } } },
    });
    expect(parseAnthropicModelCapabilities(noEffort)).toEqual({ images: true, pdf: true, effortLevels: [] });
  });

  it('returns null when the API reports nothing for the model', () => {
    expect(parseAnthropicModelCapabilities(anthropicModel({ capabilities: null }))).toBeNull();
    expect(parseAnthropicModelCapabilities({ id: 'proxy-model' })).toBeNull();
    expect(parseAnthropicModelCapabilities('claude-opus-5-5')).toBeNull();
  });
});

describe('normalizeModelCapabilities', () => {
  it('keeps a well-formed value and puts effort levels in canonical order', () => {
    expect(normalizeModelCapabilities({
      model: 'm1',
      source: 'detected',
      images: true,
      pdf: false,
      effortLevels: ['high', 'low', 'bogus'],
      maxOutputTokens: 64000,
      extra: 'dropped',
    })).toEqual({ model: 'm1', source: 'detected', images: true, pdf: false, effortLevels: ['low', 'high'], maxOutputTokens: 64000 });
  });

  it('drops anything malformed', () => {
    expect(normalizeModelCapabilities(null)).toBeUndefined();
    expect(normalizeModelCapabilities({ model: '', source: 'manual' })).toBeUndefined();
    expect(normalizeModelCapabilities({ model: 'm1', source: 'guessed', images: true })).toBeUndefined();
    expect(normalizeModelCapabilities({ model: 'm1', source: 'manual', images: 'yes', maxOutputTokens: -5 })).toEqual({
      model: 'm1', source: 'manual', images: false, pdf: false, effortLevels: [],
    });
  });

  it('normalizeEffort accepts only the five levels', () => {
    expect(normalizeEffort('xhigh')).toBe('xhigh');
    expect(normalizeEffort('extreme')).toBeUndefined();
    expect(normalizeEffort(3)).toBeUndefined();
  });
});

describe('resolveModelCapabilities', () => {
  const capabilities: AiModelCapabilities = toDetectedCapabilities('claude-opus-5-5', {
    images: true, pdf: true, effortLevels: ['low', 'medium', 'high'], maxOutputTokens: 128000,
  });

  it('returns the stored capabilities while the model is the one they belong to', () => {
    expect(resolveModelCapabilities({ model: ' claude-opus-5-5 ', capabilities })).toBe(capabilities);
  });

  it('treats capabilities of another model as unknown', () => {
    expect(resolveModelCapabilities({ model: 'claude-haiku-4-5', capabilities })).toBeNull();
    expect(resolveModelCapabilities({ model: 'claude-opus-5-5' })).toBeNull();
    expect(resolveModelCapabilities(null)).toBeNull();
  });
});

describe('effort', () => {
  const detected = toDetectedCapabilities('m1', { images: false, pdf: false, effortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] });
  const noEffort = toDetectedCapabilities('m1', { images: true, pdf: true, effortLevels: [] });

  it('offers what the provider reported, the three common levels when nothing is known, and none in the browser', () => {
    expect(offeredEffortLevels('anthropic', detected)).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    expect(offeredEffortLevels('anthropic', noEffort)).toEqual([]);
    expect(offeredEffortLevels('anthropic', null)).toEqual(['low', 'medium', 'high']);
    expect(offeredEffortLevels('openai', toManualCapabilities('m1', { images: true, pdf: false }))).toEqual(['low', 'medium', 'high']);
    expect(offeredEffortLevels('local', null)).toEqual([]);
  });

  it('sends an effort only when the model offers that level', () => {
    expect(effectiveEffort({ kind: 'anthropic', model: 'm1', effort: 'xhigh', capabilities: detected })).toBe('xhigh');
    expect(effectiveEffort({ kind: 'anthropic', model: 'm1', effort: 'high', capabilities: noEffort })).toBeUndefined();
    // Capabilities of another model are stale: only the common levels are offered.
    expect(effectiveEffort({ kind: 'anthropic', model: 'm2', effort: 'max', capabilities: detected })).toBeUndefined();
    expect(effectiveEffort({ kind: 'anthropic', model: 'm2', effort: 'medium', capabilities: detected })).toBe('medium');
    expect(effectiveEffort({ kind: 'openai', model: 'gpt', effort: undefined })).toBeUndefined();
  });
});

describe('manual capabilities', () => {
  it('carries the switches and knows nothing about effort or limits', () => {
    const manual = toManualCapabilities(' llava ', { images: true, pdf: false });
    expect(manual).toEqual({ model: 'llava', source: 'manual', images: true, pdf: false, effortLevels: [] });
    expect(acceptsAttachments(manual)).toBe(true);
    expect(acceptsAttachments(toManualCapabilities('m', { images: false, pdf: false }))).toBe(false);
    expect(acceptsAttachments(null)).toBe(false);
  });
});
