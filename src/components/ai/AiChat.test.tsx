// @vitest-environment jsdom

import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ThemeProvider, createTheme } from '@mui/material/styles';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AiChatMessage } from '@/types/ai';
import type { AiConsentDecision, AiConsentRequest, AiResolvedTool } from '@/types/aiTools';

const { panelState, providerState, toolsState } = vi.hoisted(() => ({
  panelState: { messages: [] as AiChatMessage[] },
  providerState: {
    kind: 'local' as 'local' | 'anthropic',
    capabilities: null as null | { model: string; source: 'detected'; images: boolean; pdf: boolean; effortLevels: string[] },
  },
  toolsState: {
    verdict: 'ask' as 'ask' | 'allow' | 'deny',
    limits: { maxFilesPerMessage: 10, maxFilesPerConversation: 20, maxTotalMegabytes: 20 },
  },
}));

vi.mock('@/contexts/useAiToolsSlices', () => ({
  useAiToolExecutionSlice: vi.fn(() => ({})),
}));

vi.mock('@/contexts/useWllamaSlices', () => ({
  useAiChatRuntimeSlice: vi.fn(() => ({
    showTokenUsage: false,
    maxOutputTokens: 800,
  })),
}));

vi.mock('@/lib/aiChatService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/aiChatService')>()),
  runAiChatCompletion: vi.fn(),
}));

const mockSetToolConsent = vi.fn().mockResolvedValue(undefined);
const mockApplyDecision = vi.fn((_tool: string, decision: AiConsentDecision) => ({
  verdict: decision === 'deny' ? 'deny' : 'allow',
  persistPolicy: decision === 'allow_always' ? 'always' : undefined,
}));

vi.mock('./AiToolsContext', () => ({
  useAiToolsContext: () => ({
    registry: { enabledTools: [], toChatTools: () => [], getTool: () => undefined },
    evaluateConsent: () => toolsState.verdict,
    consentManager: { applyDecision: mockApplyDecision },
    setToolConsent: mockSetToolConsent,
    toolCallLimit: 3,
    attachmentLimits: toolsState.limits,
  }),
}));

const mockAddAttachments = vi.fn();
const mockAttachmentBase64 = vi.fn(async (id: string) => `base64-of-${id}`);
const mockNotifyChangesUpdated = vi.fn();
const mockRequestUndo = vi.fn();
const changesState = { status: 'applied' as 'applied' | 'undone' | 'partly_undone', busy: false };

// The AI change log as the chat sees it: change set 31 exists, in the state a test sets.
vi.mock('./AiChangesContext', () => ({
  useOptionalAiChanges: () => ({
    findChange: (id: number) => (id === 31 ? { id: 31, status: changesState.status } : undefined),
    requestUndo: mockRequestUndo,
    busy: changesState.busy,
  }),
}));

vi.mock('./AiProviderContext', () => ({
  useAiProviderContext: () => ({
    provider: {
      id: 'local',
      kind: providerState.kind,
      label: 'Local AI',
      model: '',
      createChatCompletion: vi.fn(),
      createChatCompletionStream: vi.fn(),
      testConnection: vi.fn(),
    },
    isProviderReady: true,
    isLocalProvider: providerState.kind === 'local',
    providerLabel: providerState.kind === 'local' ? 'Local AI' : 'Claude',
    capabilities: providerState.capabilities,
    ensureCapabilities: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock('./AiPanelProvider', () => ({
  useAiPanel: () => ({
    messages: panelState.messages,
    setMessages: (update: AiChatMessage[] | ((current: AiChatMessage[]) => AiChatMessage[])) => {
      panelState.messages = typeof update === 'function' ? update(panelState.messages) : update;
      rerender?.();
    },
    clearTranscript: () => { panelState.messages = []; rerender?.(); },
    attachmentStore: { base64: mockAttachmentBase64 },
    addAttachments: mockAddAttachments,
    notifyChangesUpdated: mockNotifyChangesUpdated,
    writeMode: 'review',
    addClassificationSuggestions: vi.fn(),
    addMerchantRuleSuggestions: vi.fn(),
  }),
}));

import AiChat from './AiChat';
import { runAiChatCompletion } from '@/lib/aiChatService';

const mockedRunAiChatCompletion = vi.mocked(runAiChatCompletion);
const theme = createTheme();
let rerender: (() => void) | null = null;

function Harness() {
  const [, force] = React.useReducer((count: number) => count + 1, 0);
  rerender = force;
  return (
    <ThemeProvider theme={theme}>
      <AiChat />
    </ThemeProvider>
  );
}

const renderAiChat = () => render(<Harness />);

describe('AiChat error rendering', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    panelState.messages = [];
  });

  it('renders a failed model response as a red error bubble', async () => {
    mockedRunAiChatCompletion.mockRejectedValue(
      new Error('request (2001 tokens) exceeds the available context size (1024 tokens), try increasing it')
    );

    const user = userEvent.setup();
    renderAiChat();

    const textbox = screen.getByLabelText('Ask about transactions');
    await user.type(textbox, 'Show me all transactions that involve Amazon');
    await user.click(screen.getByRole('button', { name: 'Send AI prompt' }));

    const errorText = await screen.findByText(
      /Error: request \(2001 tokens\) exceeds the available context size/
    );
    expect(errorText).toBeInTheDocument();

    await waitFor(() => {
      let node: HTMLElement | null = errorText;
      let matched = false;
      while (node) {
        if (getComputedStyle(node).backgroundColor === 'rgb(211, 47, 47)') {
          matched = true;
          break;
        }
        node = node.parentElement;
      }
      expect(matched).toBe(true);
    });
  });
});

describe('AiChat tool-call limit', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    panelState.messages = [];
  });

  it('passes the limit from the Tools tab to the chat loop', async () => {
    mockedRunAiChatCompletion.mockResolvedValue({
      assistantMessage: 'Done.',
      toolCalls: [],
      classificationSuggestions: [],
      merchantRuleSuggestions: [],
      tokenUsage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
    });

    const user = userEvent.setup();
    renderAiChat();

    await user.type(screen.getByLabelText('Ask about transactions'), 'Why is net income negative?');
    await user.click(screen.getByRole('button', { name: 'Send AI prompt' }));

    await waitFor(() => expect(mockedRunAiChatCompletion).toHaveBeenCalledTimes(1));
    expect(mockedRunAiChatCompletion).toHaveBeenCalledWith(expect.objectContaining({ maxToolRounds: 3 }));
  });
});

describe('AiChat output limit', () => {
  const finished = {
    assistantMessage: 'Done.',
    toolCalls: [],
    classificationSuggestions: [],
    merchantRuleSuggestions: [],
    tokenUsage: {},
  };

  beforeEach(() => {
    vi.clearAllMocks();
    panelState.messages = [];
    providerState.kind = 'local';
  });

  const ask = async () => {
    const user = userEvent.setup();
    renderAiChat();
    await user.type(screen.getByLabelText('Ask about transactions'), 'Hello');
    await user.click(screen.getByRole('button', { name: 'Send AI prompt' }));
    await waitFor(() => expect(mockedRunAiChatCompletion).toHaveBeenCalledTimes(1));
  };

  it('gives the in-browser model its output preset', async () => {
    mockedRunAiChatCompletion.mockResolvedValue(finished);
    await ask();
    expect(mockedRunAiChatCompletion).toHaveBeenCalledWith(expect.objectContaining({ maxOutputTokens: 800 }));
  });

  it('sends no output cap to an HTTP provider', async () => {
    providerState.kind = 'anthropic';
    mockedRunAiChatCompletion.mockResolvedValue(finished);
    await ask();
    expect(mockedRunAiChatCompletion.mock.calls[0][0].maxOutputTokens).toBeUndefined();
  });

  it('says so when the reply was cut off at the output limit', async () => {
    mockedRunAiChatCompletion.mockResolvedValue({ ...finished, assistantMessage: 'The first three charges are', stopReason: 'length' });
    await ask();
    expect(await screen.findByText('The first three charges are')).toBeInTheDocument();
    expect(screen.getByTestId('ai-chat-stop-length')).toHaveTextContent('reached its output limit');
  });

  it('shows a declined reply without inventing an answer', async () => {
    mockedRunAiChatCompletion.mockResolvedValue({ ...finished, assistantMessage: '', stopReason: 'refusal' });
    await ask();
    expect(await screen.findByTestId('ai-chat-stop-refusal')).toHaveTextContent('The model declined to answer this request.');
    expect(screen.queryByText('Done.')).not.toBeInTheDocument();
  });

  it('shows that the model is thinking until its first words arrive', async () => {
    let finish: (() => void) | null = null;
    mockedRunAiChatCompletion.mockImplementation(async (options) => {
      options.onAssistantThinking?.();
      await new Promise<void>((resolve) => { finish = resolve; });
      options.onAssistantDelta?.('Here it is.');
      return { ...finished, assistantMessage: 'Here it is.' };
    });
    await ask();
    expect(await screen.findByTestId('ai-chat-thinking')).toHaveTextContent('Thinking…');
    finish!();
    expect(await screen.findByText('Here it is.')).toBeInTheDocument();
    expect(screen.queryByTestId('ai-chat-thinking')).not.toBeInTheDocument();
  });

  it('keeps every streamed word when the shared transcript is replaced by an older copy mid-reply', async () => {
    let finish: (() => void) | null = null;
    mockedRunAiChatCompletion.mockImplementation(async (options) => {
      options.onAssistantDelta?.('The match found nine ');
      options.onAssistantDelta?.('of ten lines. ');
      // Another window sends back the conversation as it was two tokens ago.
      panelState.messages = panelState.messages.map((message) => (
        message.role === 'assistant' ? { ...message, content: 'The match found nine ' } : message
      ));
      options.onAssistantDelta?.('The one missing is the ride home.');
      await new Promise<void>((resolve) => { finish = resolve; });
      return { ...finished, assistantMessage: '' };
    });
    await ask();

    expect(await screen.findByText('The match found nine of ten lines. The one missing is the ride home.')).toBeInTheDocument();
    finish!();
    // With no final text from the provider, what streamed is what stays.
    await waitFor(() => expect(panelState.messages[panelState.messages.length - 1].content).toBe(
      'The match found nine of ten lines. The one missing is the ride home.'
    ));
  });

  it('starts a new paragraph for what the model says after a tool call', async () => {
    let finish: (() => void) | null = null;
    mockedRunAiChatCompletion.mockImplementation(async (options) => {
      options.onAssistantDelta?.('I will look up the charges.');
      options.onToolCallUpdate?.({ id: 'call-1', name: 'query_transactions', argumentsJson: '{}', status: 'completed', result: { rows: [] } });
      options.onAssistantDelta?.('The match ');
      options.onAssistantDelta?.('found nine lines.');
      await new Promise<void>((resolve) => { finish = resolve; });
      return { ...finished, assistantMessage: 'The match found nine lines.' };
    });
    await ask();

    await waitFor(() => expect(panelState.messages[panelState.messages.length - 1].content).toBe(
      'I will look up the charges.\n\nThe match found nine lines.'
    ));
    finish!();
    // The finished reply keeps what the model said before its tool call: nothing that was shown disappears.
    await waitFor(() => expect(panelState.messages[panelState.messages.length - 1].toolCalls).toBeDefined());
    expect(panelState.messages[panelState.messages.length - 1].content).toBe('I will look up the charges.\n\nThe match found nine lines.');
  });

  it('takes the final text when it is not what streamed', async () => {
    mockedRunAiChatCompletion.mockImplementation(async (options) => {
      options.onAssistantDelta?.('I will look up the charges.');
      return { ...finished, assistantMessage: 'The model did not return a response.' };
    });
    await ask();

    await waitFor(() => expect(panelState.messages[panelState.messages.length - 1].content).toBe('The model did not return a response.'));
  });

  it('stops saying the model is thinking once it has moved on to a tool call', async () => {
    let finish: (() => void) | null = null;
    mockedRunAiChatCompletion.mockImplementation(async (options) => {
      options.onAssistantThinking?.();
      await new Promise<void>((resolve) => { finish = resolve; });
      // The turn ended in a tool call that now waits for the user: no words arrived.
      options.onToolCallUpdate?.({ id: 'call-1', name: 'save_document_details', argumentsJson: '{}', status: 'awaiting-consent' });
      await new Promise<void>((resolve) => { finish = resolve; });
      return { ...finished, assistantMessage: 'Saved.' };
    });
    await ask();
    expect(await screen.findByTestId('ai-chat-thinking')).toBeInTheDocument();
    finish!();
    await waitFor(() => expect(screen.queryByTestId('ai-chat-thinking')).not.toBeInTheDocument());
    finish!();
    expect(await screen.findByText('Saved.')).toBeInTheDocument();
  });
});

describe('AiChat attached files', () => {
  const finished = {
    assistantMessage: 'Read both.',
    toolCalls: [],
    classificationSuggestions: [],
    merchantRuleSuggestions: [],
    tokenUsage: {},
  };
  const pdf = () => new File(['%PDF-1.7 a receipt'], 'receipt.pdf', { type: 'application/pdf' });
  const png = () => new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])], 'photo.png', { type: 'image/png' });
  const readsEverything = { model: 'claude-opus-5-5', source: 'detected' as const, images: true, pdf: true, effortLevels: [] };

  beforeEach(() => {
    vi.clearAllMocks();
    panelState.messages = [];
    providerState.kind = 'anthropic';
    providerState.capabilities = readsEverything;
    toolsState.verdict = 'ask';
    toolsState.limits = { maxFilesPerMessage: 10, maxFilesPerConversation: 20, maxTotalMegabytes: 20 };
  });

  afterAll(() => {
    providerState.kind = 'local';
    providerState.capabilities = null;
  });

  // The picker's `accept` list is a convenience; the bytes decide, so the tests offer files past it.
  const setup = () => userEvent.setup({ applyAccept: false });

  it('attaches picked files, shows them as chips and sends them with the message', async () => {
    mockedRunAiChatCompletion.mockResolvedValue(finished);
    const user = setup();
    renderAiChat();

    await user.upload(screen.getByTestId('ai-attachment-input'), [pdf(), png()]);
    const draft = await screen.findByTestId('ai-draft-attachments');
    expect(within(draft).getAllByTestId('ai-attachment-chip')).toHaveLength(2);
    expect(draft).toHaveTextContent('receipt.pdf · 1 KB');
    expect(screen.getByTestId('ai-attachments-notice')).toHaveTextContent('Files are sent to Claude');

    // A message may consist of files only.
    await user.click(screen.getByRole('button', { name: 'Send AI prompt' }));
    await waitFor(() => expect(mockedRunAiChatCompletion).toHaveBeenCalledTimes(1));

    const options = mockedRunAiChatCompletion.mock.calls[0][0];
    const sent = options.messages[options.messages.length - 1];
    expect(sent.attachments).toEqual([
      { id: expect.any(String), name: 'receipt.pdf', kind: 'pdf', mediaType: 'application/pdf', size: 18 },
      { id: expect.any(String), name: 'photo.png', kind: 'image', mediaType: 'image/png', size: 11 },
    ]);
    expect(options.attachmentSupport).toEqual({ images: true, pdf: true });
    // The bytes went to the panel's store, not into the transcript.
    expect(mockAddAttachments).toHaveBeenCalledTimes(1);
    expect(mockAddAttachments.mock.calls[0][0][0].blob).toBeInstanceOf(Blob);
    expect(JSON.stringify(panelState.messages)).not.toContain('blob');

    await expect(options.resolveAttachment!(sent.attachments![0])).resolves.toEqual({
      type: 'attachment', kind: 'pdf', mediaType: 'application/pdf', name: 'receipt.pdf', data: `base64-of-${sent.attachments![0].id}`,
    });

    // Sent: the draft is empty and the bubble shows the files.
    expect(screen.queryByTestId('ai-draft-attachments')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('ai-message-attachments')).getAllByTestId('ai-attachment-chip')).toHaveLength(2);
  });

  it('lets a file be removed before sending', async () => {
    const user = setup();
    renderAiChat();

    await user.upload(screen.getByTestId('ai-attachment-input'), [pdf(), png()]);
    const draft = await screen.findByTestId('ai-draft-attachments');
    await user.click(within(within(draft).getAllByTestId('ai-attachment-chip')[0]).getByTestId('CancelIcon'));

    expect(within(screen.getByTestId('ai-draft-attachments')).getAllByTestId('ai-attachment-chip')).toHaveLength(1);
    expect(screen.getByTestId('ai-draft-attachments')).toHaveTextContent('photo.png');
  });

  it('says why a file was not attached', async () => {
    providerState.capabilities = { ...readsEverything, images: false };
    toolsState.limits = { maxFilesPerMessage: 1, maxFilesPerConversation: 20, maxTotalMegabytes: 20 };
    const user = setup();
    renderAiChat();

    await user.upload(screen.getByTestId('ai-attachment-input'), [
      png(),
      pdf(),
      new File(['%PDF-1.7 another'], 'second.pdf', { type: 'application/pdf' }),
      new File(['Date,Amount'], 'statement.csv', { type: 'text/csv' }),
    ]);

    const rejected = await screen.findByTestId('ai-attachments-rejected');
    expect(rejected).toHaveTextContent('photo.png: the active model does not read images.');
    expect(rejected).toHaveTextContent('second.pdf: a message can carry 1 files. Change the limit in the Tools tab.');
    expect(rejected).toHaveTextContent('statement.csv: only PDF, JPEG, PNG, GIF and WebP files can be attached.');
    expect(within(screen.getByTestId('ai-draft-attachments')).getAllByTestId('ai-attachment-chip')).toHaveLength(1);
  });

  it('keeps the attach button off when the model reads no files', () => {
    providerState.capabilities = null;
    renderAiChat();
    expect(screen.getByTestId('ai-attach-button')).toBeDisabled();
  });

  it('asks for every change while the conversation carries files, whatever was granted before', async () => {
    toolsState.verdict = 'allow';
    const request: AiConsentRequest = {
      id: 'req-1', toolCallId: 'call-1', toolName: 'update_transaction', crud: 'update',
      description: 'Update fields of an existing transaction.', argumentsJson: '{"transactionId":5}', source: 'builtin',
    };
    let release: (() => void) | null = null;
    mockedRunAiChatCompletion.mockImplementation(async (options) => {
      void options.requestConsent!(request);
      await new Promise<void>((resolve) => { release = resolve; });
      return finished;
    });

    const user = setup();
    renderAiChat();
    await user.upload(screen.getByTestId('ai-attachment-input'), [pdf()]);
    await screen.findByTestId('ai-draft-attachments');
    await user.type(screen.getByLabelText('Ask about transactions'), 'Fix it');
    await user.click(screen.getByRole('button', { name: 'Send AI prompt' }));
    await waitFor(() => expect(mockedRunAiChatCompletion).toHaveBeenCalledTimes(1));

    const { evaluateConsent } = mockedRunAiChatCompletion.mock.calls[0][0];
    const tool = (crud: string) => ({ name: 't', crud } as unknown as AiResolvedTool);
    expect(evaluateConsent!(tool('update'))).toBe('ask');
    expect(evaluateConsent!(tool('delete'))).toBe('ask');
    expect(evaluateConsent!(tool('read'))).toBe('allow');

    // The card offers no grant that would outlive this one call.
    const card = await screen.findByTestId('ai-consent-card');
    expect(within(card).getByRole('button', { name: 'Allow once' })).toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: 'Always allow' })).not.toBeInTheDocument();
    release!();
  });

  it('leaves standing grants alone in a conversation without files', async () => {
    toolsState.verdict = 'allow';
    mockedRunAiChatCompletion.mockResolvedValue(finished);
    const user = setup();
    renderAiChat();
    await user.type(screen.getByLabelText('Ask about transactions'), 'Fix it');
    await user.click(screen.getByRole('button', { name: 'Send AI prompt' }));
    await waitFor(() => expect(mockedRunAiChatCompletion).toHaveBeenCalledTimes(1));

    const { evaluateConsent } = mockedRunAiChatCompletion.mock.calls[0][0];
    expect(evaluateConsent!({ name: 't', crud: 'update' } as unknown as AiResolvedTool)).toBe('allow');
  });
});

describe('AiChat and the change log', () => {
  const wroteSomething = {
    assistantMessage: 'Updated the comment.',
    toolCalls: [
      { id: 'call-w', name: 'update_transaction', argumentsJson: '{"transactionId":5}', status: 'completed' as const, result: { updated: true }, changeSetId: 31 },
      { id: 'call-r', name: 'query_transactions', argumentsJson: '{}', status: 'completed' as const, result: { rows: [] } },
    ],
    classificationSuggestions: [],
    merchantRuleSuggestions: [],
    tokenUsage: {},
  };

  beforeEach(() => {
    vi.clearAllMocks();
    panelState.messages = [];
    providerState.kind = 'local';
    providerState.capabilities = null;
    toolsState.verdict = 'ask';
    changesState.status = 'applied';
    changesState.busy = false;
  });

  const ask = async () => {
    const user = userEvent.setup();
    renderAiChat();
    await user.type(screen.getByLabelText('Ask about transactions'), 'Note the tip');
    await user.click(screen.getByRole('button', { name: 'Send AI prompt' }));
    await screen.findByText('Updated the comment.');
    return user;
  };

  it('ties the run to its chat message and has the log read again when a call wrote something', async () => {
    mockedRunAiChatCompletion.mockImplementation(async (options) => {
      options.onToolCallUpdate?.(wroteSomething.toolCalls[1]);
      expect(mockNotifyChangesUpdated).not.toHaveBeenCalled();
      options.onToolCallUpdate?.(wroteSomething.toolCalls[0]);
      return wroteSomething;
    });
    await ask();

    const options = mockedRunAiChatCompletion.mock.calls[0][0];
    // The reply's own message: the change sets of this run are stored under its id.
    expect(options.messageId).toBe(panelState.messages[panelState.messages.length - 1].id);
    expect(mockNotifyChangesUpdated).toHaveBeenCalledTimes(1);
  });

  it('offers Undo on the badge of a call that changed data, and only there', async () => {
    mockedRunAiChatCompletion.mockResolvedValue(wroteSomething);
    const user = await ask();

    expect(screen.getAllByRole('button', { name: 'Undo' })).toHaveLength(1);
    await user.click(screen.getByTestId('ai-tool-call-undo-update_transaction'));
    expect(mockRequestUndo).toHaveBeenCalledWith(31);
  });

  it('shows that a change was undone instead of offering it again', async () => {
    changesState.status = 'undone';
    mockedRunAiChatCompletion.mockResolvedValue(wroteSomething);
    await ask();

    expect(screen.getByTestId('ai-tool-call-change-update_transaction')).toHaveTextContent('Undone');
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
  });

  it('shows a note the app left in the conversation apart from what was said', () => {
    panelState.messages = [
      { id: 'u1', role: 'user', content: 'Note the tip', createdAt: '' },
      { id: 'n1', role: 'system', content: 'The user undid the change made by update_transaction (Transactions: 1 changed).', createdAt: '' },
    ];
    renderAiChat();
    expect(screen.getByTestId('ai-chat-note')).toHaveTextContent('The user undid the change made by update_transaction');
  });
});

describe('AiChat tool call rendering', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    panelState.messages = [];
  });

  it('shows the tool calls the model made inline in the chat as an expandable action badge', async () => {
    mockedRunAiChatCompletion.mockResolvedValue({
      assistantMessage: 'Here are the Amazon transactions I found.',
      toolCalls: [
        {
          id: 'call-1',
          name: 'query_transactions',
          argumentsJson: '{"merchant":"Amazon"}',
          status: 'completed',
          result: { count: 3 },
        },
      ],
      classificationSuggestions: [],
      merchantRuleSuggestions: [],
      tokenUsage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    });

    const user = userEvent.setup();
    renderAiChat();

    const textbox = screen.getByLabelText('Ask about transactions');
    await user.type(textbox, 'Show me all transactions that involve Amazon');
    await user.click(screen.getByRole('button', { name: 'Send AI prompt' }));

    await screen.findByText('Here are the Amazon transactions I found.');

    const badge = screen.getByText('Used query_transactions');
    expect(badge).toBeInTheDocument();
    expect(screen.queryByText('Input')).not.toBeInTheDocument();

    await user.click(badge);

    expect(screen.getByText('Input')).toBeInTheDocument();
    expect(screen.getByText(/"merchant": "Amazon"/)).toBeInTheDocument();
    expect(screen.getByText('Output')).toBeInTheDocument();
    expect(screen.getByText(/"count": 3/)).toBeInTheDocument();
  });
});

describe('AiChat consent flow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSetToolConsent.mockResolvedValue(undefined);
    panelState.messages = [];
  });

  it('renders the consent card while the loop waits and forwards the decision', async () => {
    const request: AiConsentRequest = {
      id: 'req-1',
      toolCallId: 'call-1',
      toolName: 'create_category',
      crud: 'create',
      description: 'Create a new income or expense category.',
      argumentsJson: '{"name":"Fuel","type":"expense"}',
      source: 'builtin',
    };
    let decision: AiConsentDecision | null = null;

    mockedRunAiChatCompletion.mockImplementation(async (options) => {
      decision = await options.requestConsent!(request);
      return {
        assistantMessage: decision === 'deny' ? 'Okay, not creating it.' : 'Created.',
        toolCalls: [],
        classificationSuggestions: [],
        merchantRuleSuggestions: [],
        tokenUsage: {},
      };
    });

    const user = userEvent.setup();
    renderAiChat();

    await user.type(screen.getByLabelText('Ask about transactions'), 'Add a Fuel category');
    await user.click(screen.getByRole('button', { name: 'Send AI prompt' }));

    const card = await screen.findByTestId('ai-consent-card');
    expect(card).toHaveTextContent('create_category');
    expect(card).toHaveTextContent('"name": "Fuel"');

    await user.click(screen.getByRole('button', { name: 'Always allow' }));

    await screen.findByText('Created.');
    expect(decision).toBe('allow_always');
    expect(mockApplyDecision).toHaveBeenCalledWith('create_category', 'allow_always');
    expect(mockSetToolConsent).toHaveBeenCalledWith('create_category', 'always');
    expect(screen.queryByTestId('ai-consent-card')).not.toBeInTheDocument();
  });
});
