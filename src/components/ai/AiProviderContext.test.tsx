// @vitest-environment jsdom

import React from 'react';
import { act, render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AiProviderProfile, AiProviderTestResult } from '@/lib/aiProviders';

const slice = vi.hoisted(() => ({
  isDatabaseLoaded: true,
  getAiProviderConfig: vi.fn(),
  setAiProviderConfig: vi.fn(),
}));
const testConnection = vi.hoisted(() => vi.fn());

vi.mock('@/contexts/useAiToolsSlices', () => ({
  useAiProviderSlice: () => slice,
}));

vi.mock('@/contexts/useWllamaSlices', () => ({
  useAiChatRuntimeSlice: () => ({
    isModelLoaded: false,
    loadedModel: null,
    createChatCompletion: vi.fn(),
    createChatCompletionStream: vi.fn(),
  }),
}));

vi.mock('@/lib/aiProviders', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/aiProviders')>();
  return {
    ...actual,
    createProviderFromProfile: (profile: AiProviderProfile) => ({
      id: profile.id,
      kind: profile.kind,
      label: profile.label,
      model: profile.model,
      createChatCompletion: vi.fn(),
      createChatCompletionStream: vi.fn(),
      testConnection,
    }),
  };
});

import { AiProviderContextProvider, useAiProviderContext, type AiProviderContextValue } from './AiProviderContext';

const anthropic = (overrides: Partial<AiProviderProfile> = {}): AiProviderProfile => ({
  id: 'p1',
  kind: 'anthropic',
  label: 'Claude',
  model: 'claude-test-model',
  apiKey: 'placeholder',
  isActive: true,
  ...overrides,
});

const reported = { images: true, pdf: true, effortLevels: ['low' as const, 'high' as const], maxOutputTokens: 64000 };

function renderContext() {
  const latest: { value: AiProviderContextValue | null } = { value: null };
  function Probe() {
    latest.value = useAiProviderContext();
    return null;
  }
  render(
    <AiProviderContextProvider>
      <Probe />
    </AiProviderContextProvider>
  );
  return latest;
}

describe('AiProviderContext capability lookup', () => {
  beforeEach(() => {
    slice.getAiProviderConfig.mockReset();
    slice.setAiProviderConfig.mockReset().mockResolvedValue(undefined);
    testConnection.mockReset();
  });

  it('learns what an older profile\'s model can do and saves it on the profile', async () => {
    slice.getAiProviderConfig.mockResolvedValue({ version: 1, profiles: [anthropic({ id: 'lookup-1' })] });
    testConnection.mockResolvedValue({ ok: true, message: 'Connected', modelCapabilities: { 'claude-test-model': reported } } satisfies AiProviderTestResult);
    const context = renderContext();
    await waitFor(() => expect(context.value?.activeProfile?.id).toBe('lookup-1'));
    expect(context.value?.capabilities).toBeNull();

    await act(async () => {
      await context.value!.ensureCapabilities();
    });

    expect(slice.setAiProviderConfig).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(context.value?.capabilities).toMatchObject({ source: 'detected', images: true, pdf: true, model: 'claude-test-model' }));
  });

  it('does not write over a profile that was saved while the lookup was on its way', async () => {
    slice.getAiProviderConfig.mockResolvedValue({ version: 1, profiles: [anthropic({ id: 'lookup-2' })] });
    let answer: (result: AiProviderTestResult) => void = () => undefined;
    testConnection.mockReturnValue(new Promise<AiProviderTestResult>((resolve) => { answer = resolve; }));
    const context = renderContext();
    await waitFor(() => expect(context.value?.activeProfile?.id).toBe('lookup-2'));

    let lookup: Promise<void> = Promise.resolve();
    act(() => {
      lookup = context.value!.ensureCapabilities();
    });
    // The user adds another profile before the provider has answered.
    await act(async () => {
      await context.value!.saveProfile(anthropic({ id: 'added', label: 'Second', model: 'other-model', isActive: false }));
    });
    await waitFor(() => expect(context.value?.profiles.map((profile) => profile.id)).toEqual(['lookup-2', 'added']));

    await act(async () => {
      answer({ ok: true, message: 'Connected', modelCapabilities: { 'claude-test-model': reported } });
      await lookup;
    });

    const saved = slice.setAiProviderConfig.mock.calls[slice.setAiProviderConfig.mock.calls.length - 1][0] as { profiles: AiProviderProfile[] };
    expect(saved.profiles.map((profile) => profile.id)).toEqual(['lookup-2', 'added']);
    expect(saved.profiles[0].capabilities).toMatchObject({ source: 'detected', model: 'claude-test-model' });
    expect(saved.profiles[1]).toMatchObject({ label: 'Second', model: 'other-model' });
  });

  it('leaves the profile alone when its model was changed before the answer came', async () => {
    slice.getAiProviderConfig.mockResolvedValue({ version: 1, profiles: [anthropic({ id: 'lookup-3' })] });
    let answer: (result: AiProviderTestResult) => void = () => undefined;
    testConnection.mockReturnValue(new Promise<AiProviderTestResult>((resolve) => { answer = resolve; }));
    const context = renderContext();
    await waitFor(() => expect(context.value?.activeProfile?.id).toBe('lookup-3'));

    let lookup: Promise<void> = Promise.resolve();
    act(() => {
      lookup = context.value!.ensureCapabilities();
    });
    await act(async () => {
      await context.value!.saveProfile(anthropic({ id: 'lookup-3', model: 'another-model' }));
    });
    await waitFor(() => expect(context.value?.activeProfile?.model).toBe('another-model'));
    const savesBefore = slice.setAiProviderConfig.mock.calls.length;

    await act(async () => {
      answer({ ok: true, message: 'Connected', modelCapabilities: { 'claude-test-model': reported } });
      await lookup;
    });

    // What was reported belongs to the old model: nothing is saved for the new one.
    expect(slice.setAiProviderConfig.mock.calls.length).toBe(savesBefore);
    expect(context.value?.activeProfile).toMatchObject({ model: 'another-model' });
    expect(context.value?.activeProfile?.capabilities).toBeUndefined();
  });
});
