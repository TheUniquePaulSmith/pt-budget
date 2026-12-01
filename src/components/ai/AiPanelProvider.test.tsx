// @vitest-environment jsdom

import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AiChatMessage } from '@/types/ai';

vi.mock('./AiSidePanel', () => ({ default: () => null }));

import { AiPanelProvider, TRANSCRIPT_POST_INTERVAL_MS, useAiPanel, type AiPanelContextValue } from './AiPanelProvider';

/**
 * A BroadcastChannel between the "windows" of one test: every message is
 * copied and delivered to the other channels of the same name in a task of
 * its own, as the real one does.
 */
class FakeBroadcastChannel {
  static channels = new Set<FakeBroadcastChannel>();
  static posted: Array<{ from: FakeBroadcastChannel; data: { type?: string; windowId?: string } }> = [];
  onmessage: ((event: MessageEvent) => void) | null = null;

  constructor(readonly name: string) {
    FakeBroadcastChannel.channels.add(this);
  }

  postMessage(data: unknown) {
    const copy = structuredClone(data) as { type?: string; windowId?: string };
    FakeBroadcastChannel.posted.push({ from: this, data: copy });
    for (const other of FakeBroadcastChannel.channels) {
      if (other !== this && other.name === this.name) {
        setTimeout(() => other.onmessage?.({ data: structuredClone(copy) } as MessageEvent), 0);
      }
    }
  }

  close() {
    FakeBroadcastChannel.channels.delete(this);
  }
}

const tick = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function openWindow() {
  const latest: { panel: AiPanelContextValue | null } = { panel: null };
  function Probe() {
    latest.panel = useAiPanel();
    return null;
  }
  render(
    <AiPanelProvider>
      <Probe />
    </AiPanelProvider>
  );
  return latest;
}

const textOf = (window: { panel: AiPanelContextValue | null }) =>
  window.panel?.messages.find((message) => message.id === 'reply')?.content ?? null;

describe('AiPanelProvider transcript mirroring', () => {
  const realChannel = globalThis.BroadcastChannel;
  const realActFlag = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;

  beforeEach(() => {
    FakeBroadcastChannel.channels.clear();
    FakeBroadcastChannel.posted = [];
    (globalThis as { BroadcastChannel: unknown }).BroadcastChannel = FakeBroadcastChannel;
    // The stream below updates state from timers on purpose, the way tokens arrive.
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  });

  afterEach(() => {
    cleanup();
    (globalThis as { BroadcastChannel: unknown }).BroadcastChannel = realChannel;
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = realActFlag;
  });

  it('keeps every streamed token when a second window mirrors the conversation', async () => {
    const first = openWindow();
    const second = openWindow();
    await tick(20);

    const question: AiChatMessage = { id: 'question', role: 'user', content: 'Check the report', createdAt: '' };
    const reply: AiChatMessage = { id: 'reply', role: 'assistant', content: '', createdAt: '' };
    first.panel!.setMessages([question, reply]);
    await tick(20);

    // Tokens arrive in bursts, faster than the other window can mirror them.
    const tokens = Array.from({ length: 400 }, (_unused, index) => `t${index} `);
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index];
      first.panel!.setMessages((current) =>
        current.map((message) => (message.id === 'reply' ? { ...message, content: `${message.content}${token}` } : message))
      );
      if (index % 3 !== 0) {
        await tick();
      }
    }
    // The writing window lost nothing, and the mirror ends up with the same text.
    await vi.waitFor(() => expect(textOf(second)).toBe(tokens.join('')), { timeout: 5000 });
    await tick(TRANSCRIPT_POST_INTERVAL_MS + 60);
    expect(textOf(first)).toBe(tokens.join(''));
    expect(textOf(second)).toBe(tokens.join(''));
  });

  it('never posts back a transcript it received from another window', async () => {
    const first = openWindow();
    const second = openWindow();
    await tick(20);
    const secondChannel = [...FakeBroadcastChannel.channels][1];

    for (let index = 0; index < 60; index += 1) {
      first.panel!.setMessages([{ id: 'reply', role: 'assistant', content: `version ${index}`, createdAt: '' }]);
      await tick();
    }
    await vi.waitFor(() => expect(textOf(second)).toBe('version 59'), { timeout: 5000 });
    await tick(TRANSCRIPT_POST_INTERVAL_MS + 60);

    expect(textOf(first)).toBe('version 59');
    const echoed = FakeBroadcastChannel.posted.filter((entry) => entry.from === secondChannel && entry.data.type === 'transcript');
    expect(echoed).toEqual([]);
  });

  it('still mirrors what the second window itself adds', async () => {
    const first = openWindow();
    const second = openWindow();
    await tick(20);

    first.panel!.setMessages([{ id: 'reply', role: 'assistant', content: 'Saved.', createdAt: '' }]);
    await vi.waitFor(() => expect(second.panel!.messages.map((message) => message.id)).toEqual(['reply']), { timeout: 5000 });

    // A change made in the mirror (an undo note) is that window's own and goes back.
    second.panel!.setMessages((current) => [...current, { id: 'note', role: 'system', content: 'The user undid the change.', createdAt: '' }]);
    await vi.waitFor(() => expect(first.panel!.messages.map((message) => message.id)).toEqual(['reply', 'note']), { timeout: 5000 });

    expect(first.panel!.messages.map((message) => message.id)).toEqual(['reply', 'note']);
    expect(second.panel!.messages.map((message) => message.id)).toEqual(['reply', 'note']);
  });

  it('sends the last change at once when the window goes away, instead of after the interval', async () => {
    const first = openWindow();
    const second = openWindow();
    await tick(20);
    const firstChannel = [...FakeBroadcastChannel.channels][0];

    first.panel!.setMessages([{ id: 'reply', role: 'assistant', content: 'The last words.', createdAt: '' }]);
    // Long enough for React to run the effect that schedules the post, well short of the interval.
    await tick(20);
    // The post is still waiting for its interval when the page is hidden (a pop-out being closed).
    const sentBefore = FakeBroadcastChannel.posted.filter((entry) => entry.from === firstChannel && entry.data.type === 'transcript');
    expect(sentBefore).toEqual([]);
    window.dispatchEvent(new Event('pagehide'));

    const sent = FakeBroadcastChannel.posted.filter((entry) => entry.from === firstChannel && entry.data.type === 'transcript');
    expect(sent).toHaveLength(1);
    await vi.waitFor(() => expect(textOf(second)).toBe('The last words.'), { timeout: 5000 });
  });
});
