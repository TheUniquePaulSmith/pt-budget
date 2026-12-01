// @vitest-environment jsdom

import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockSetToolCallLimit = vi.fn().mockResolvedValue(undefined);
const mockSetAttachmentLimits = vi.fn().mockResolvedValue(undefined);
const storedAttachmentLimits = { maxFilesPerMessage: 10, maxFilesPerConversation: 20, maxTotalMegabytes: 20 };

vi.mock('./AiToolsContext', () => ({
  useAiToolsContext: () => ({
    registry: { tools: [], packs: [], failedPacks: [] },
    shippedPackErrors: [],
    error: null,
    bypassAllConsent: false,
    sessionGrants: [],
    toolCallLimit: 8,
    setToolCallLimit: mockSetToolCallLimit,
    attachmentLimits: storedAttachmentLimits,
    setAttachmentLimits: mockSetAttachmentLimits,
  }),
}));

import AiToolsTab from './AiToolsTab';

function renderTab() {
  return render(
    <ThemeProvider theme={createTheme()}>
      <AiToolsTab />
    </ThemeProvider>
  );
}

describe('AiToolsTab tool-call limit', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows the stored limit', () => {
    renderTab();

    expect(screen.getByTestId('ai-tool-call-limit')).toHaveValue(8);
  });

  it('saves a new limit when the field loses focus', async () => {
    const user = userEvent.setup();
    renderTab();

    const input = screen.getByTestId('ai-tool-call-limit');
    await user.clear(input);
    await user.type(input, '12');
    await user.tab();

    expect(mockSetToolCallLimit).toHaveBeenCalledWith(12);
  });

  it('clamps an out-of-range value instead of saving it as typed', async () => {
    const user = userEvent.setup();
    renderTab();

    const input = screen.getByTestId('ai-tool-call-limit');
    await user.clear(input);
    await user.type(input, '999');
    await user.tab();

    expect(mockSetToolCallLimit).toHaveBeenCalledWith(25);
    expect(input).toHaveValue(25);
  });

  it('does not save when the value is unchanged', async () => {
    const user = userEvent.setup();
    renderTab();

    const input = screen.getByTestId('ai-tool-call-limit');
    await user.click(input);
    await user.tab();

    expect(mockSetToolCallLimit).not.toHaveBeenCalled();
  });
});

describe('AiToolsTab attached-file limits', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows the stored limits and the ceilings', () => {
    renderTab();

    expect(screen.getByLabelText('Files per message')).toHaveValue(10);
    expect(screen.getByLabelText('Files per conversation')).toHaveValue(20);
    expect(screen.getByLabelText('Total size (MB)')).toHaveValue(20);
    expect(screen.getByTestId('ai-attachment-limits-setting')).toHaveTextContent(
      'the highest values are 25 per message, 100 per conversation and 64 MB in total'
    );
  });

  it('saves a changed limit together with the others', async () => {
    const user = userEvent.setup();
    renderTab();

    const input = screen.getByTestId('ai-attachment-limit-maxTotalMegabytes');
    await user.clear(input);
    await user.type(input, '48');
    await user.tab();

    expect(mockSetAttachmentLimits).toHaveBeenCalledWith({ maxFilesPerMessage: 10, maxFilesPerConversation: 20, maxTotalMegabytes: 48 });
  });

  it('holds a typed value to its ceiling', async () => {
    const user = userEvent.setup();
    renderTab();

    const input = screen.getByTestId('ai-attachment-limit-maxTotalMegabytes');
    await user.clear(input);
    await user.type(input, '5000');
    await user.tab();

    expect(input).toHaveValue(64);
    expect(mockSetAttachmentLimits).toHaveBeenCalledWith(expect.objectContaining({ maxTotalMegabytes: 64 }));
  });

  it('does not save when nothing changed', async () => {
    const user = userEvent.setup();
    renderTab();

    await user.click(screen.getByTestId('ai-attachment-limit-maxFilesPerMessage'));
    await user.tab();

    expect(mockSetAttachmentLimits).not.toHaveBeenCalled();
  });
});
