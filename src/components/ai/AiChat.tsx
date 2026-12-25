'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  IconButton,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import {
  AttachFile,
  AutoAwesome,
  DeleteSweep,
  Send,
} from '@mui/icons-material';
import { useTranslation } from 'react-i18next';

import OfflineFeatureNotice from '@/components/common/Offline/OfflineFeatureNotice';
import { useOnlineStatus } from '@/components/common/Offline/useOnlineStatus';
import { useAiToolExecutionSlice } from '@/contexts/useAiToolsSlices';
import {
  ATTACHMENT_SNIFF_BYTES,
  attachmentAcceptAttribute,
  decideAttachments,
  type AttachmentCandidate,
  type RejectedAttachment,
} from '@/lib/aiAttachments/attachmentRules';
import { createAttachmentId, readBlobBytes, toAttachmentRef, toMemoryBlob, type StoredAttachment } from '@/lib/aiAttachments/attachmentStore';
import { isCloudKind } from '@/lib/aiProviderConfig';
import { acceptsAttachments } from '@/lib/aiProviders/capabilities';
import { useOptionalLocale } from '@/contexts/LocaleContext';
import { useFormatters } from '@/contexts/useFormatters';
import { useAiChatRuntimeSlice } from '@/contexts/useWllamaSlices';
import { conversationHasAttachments, runAiChatCompletion, type AiAttachmentResolver } from '@/lib/aiChatService';
import { logger } from '@/lib/logging';
import type { AiChatMessage, AiChatTokenUsage, AiToolCallRecord } from '@/types/ai';
import type { AiConsentDecision, AiConsentRequest, AiConsentVerdict, AiResolvedTool } from '@/types/aiTools';
import AiAttachmentChips from './AiAttachmentChips';
import { useOptionalAiChanges } from './AiChangesContext';
import AiConsentCard from './AiConsentCard';
import AiMarkdownMessage from './AiMarkdownMessage';
import { useAiPanel } from './AiPanelProvider';
import { useAiProviderContext } from './AiProviderContext';
import { useAiToolsContext } from './AiToolsContext';
import AiToolCallBadge from './AiToolCallBadge';

const log = logger.child({ component: 'AiChat' });

function createMessageId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function createMessage(
  role: AiChatMessage['role'],
  content: string,
  tokenUsage?: AiChatTokenUsage,
  isError?: boolean
): AiChatMessage {
  return {
    id: createMessageId(),
    role,
    content,
    createdAt: new Date().toISOString(),
    tokenUsage,
    isError,
  };
}

/** Keys under `ai:chat.prompts.*`, in menu order. */
const EXAMPLE_PROMPT_IDS = ['subscriptions', 'categories', 'merchants', 'budget', 'merchantRules'] as const;

function TypingIndicatorIcon() {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 48 18"
      width="42"
      height="18"
      fill="none"
    >
      {[10, 24, 38].map((cx, index) => (
        <circle key={cx} cx={cx} cy="9" r="4" fill="currentColor">
          <animate
            attributeName="opacity"
            values="0.28;1;0.28"
            dur="1.05s"
            begin={`${index * 0.18}s`}
            repeatCount="indefinite"
          />
          <animateTransform
            attributeName="transform"
            type="translate"
            values="0 0;0 -3;0 0"
            dur="1.05s"
            begin={`${index * 0.18}s`}
            repeatCount="indefinite"
          />
        </circle>
      ))}
    </svg>
  );
}

function AnimatedStopIcon() {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 24 24"
      width="24"
      height="24"
      fill="none"
    >
      <circle
        cx="12"
        cy="12"
        r="8.5"
        stroke="currentColor"
        strokeWidth="1.6"
        opacity="0.28"
      />
      <circle
        cx="12"
        cy="12"
        r="8.5"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeDasharray="14 40"
      >
        <animateTransform
          attributeName="transform"
          type="rotate"
          from="0 12 12"
          to="360 12 12"
          dur="1s"
          repeatCount="indefinite"
        />
      </circle>
      <rect x="8" y="8" width="8" height="8" rx="1.4" fill="currentColor">
        <animate
          attributeName="opacity"
          values="1;0.55;1"
          dur="0.9s"
          repeatCount="indefinite"
        />
      </rect>
    </svg>
  );
}

interface PendingConsent {
  request: AiConsentRequest;
  resolve: (decision: AiConsentDecision) => void;
}

interface AiChatProps {
  onReviewableAutomation?: () => void;
  onOpenSetup?: () => void;
}

export default function AiChat({ onReviewableAutomation, onOpenSetup }: AiChatProps) {
  const { t } = useTranslation('ai');
  const { number, defaultCurrency } = useFormatters();
  const languageName = useOptionalLocale()?.definition.nativeLabel ?? 'English';
  const {
    messages,
    setMessages,
    clearTranscript,
    attachmentStore,
    addAttachments,
    notifyChangesUpdated,
    writeMode,
    addClassificationSuggestions,
    addMerchantRuleSuggestions,
  } = useAiPanel();
  // The AI change log: which tool calls of this chat wrote something, and their undo.
  const changes = useOptionalAiChanges();
  const { provider, isProviderReady, isLocalProvider, providerLabel, capabilities, ensureCapabilities } = useAiProviderContext();
  const online = useOnlineStatus();

  // A profile saved before capabilities existed learns them the first time the chat is shown.
  useEffect(() => {
    if (online) {
      void ensureCapabilities();
    }
  }, [ensureCapabilities, online]);
  const { registry, evaluateConsent, consentManager, setToolConsent, toolCallLimit, attachmentLimits } = useAiToolsContext();
  const { showTokenUsage, maxOutputTokens } = useAiChatRuntimeSlice();
  const databaseToolContext = useAiToolExecutionSlice(writeMode);
  // A run outlives renders: its later tool calls must see what the earlier ones created.
  const databaseToolContextRef = useRef(databaseToolContext);
  useEffect(() => {
    databaseToolContextRef.current = databaseToolContext;
  }, [databaseToolContext]);
  const [input, setInput] = useState('');
  // Files picked for the message being written; they join the conversation when it is sent.
  const [draftAttachments, setDraftAttachments] = useState<StoredAttachment[]>([]);
  const [rejectedAttachments, setRejectedAttachments] = useState<RejectedAttachment[]>([]);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [running, setRunning] = useState(false);
  // True from the moment the model starts reasoning until its first words arrive.
  const [thinking, setThinking] = useState(false);
  const [pendingConsent, setPendingConsent] = useState<PendingConsent | null>(null);
  const [suggestionsAnchorEl, setSuggestionsAnchorEl] = useState<HTMLElement | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const pendingConsentRef = useRef<PendingConsent | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const suggestionsOpen = Boolean(suggestionsAnchorEl);

  // Only the model that runs in this browser is given an output cap (its
  // preset). Every HTTP provider applies the model's own limit: reasoning
  // counts against a cap, and a small one cuts replies off.
  const effectiveMaxOutputTokens = useMemo(
    () => (isLocalProvider ? maxOutputTokens : undefined),
    [isLocalProvider, maxOutputTokens]
  );

  const getTokenCaption = (message: AiChatMessage): string | null => {
    if (message.role === 'user') {
      const promptTokens = message.tokenUsage?.promptTokens;
      return promptTokens && promptTokens > 0 ? t('chat.inputContext', { tokens: number(promptTokens) }) : null;
    }

    if (message.role === 'assistant') {
      const completionTokens = message.tokenUsage?.completionTokens;
      return completionTokens && completionTokens > 0 ? t('chat.outputTokens', { tokens: number(completionTokens) }) : null;
    }

    return null;
  };

  const updateMessage = useCallback(
    (id: string, updater: (message: AiChatMessage) => AiChatMessage) => {
      setMessages((current) => current.map((message) => (message.id === id ? updater(message) : message)));
    },
    [setMessages]
  );

  const requestConsent = useCallback(
    (request: AiConsentRequest) =>
      new Promise<AiConsentDecision>((resolve) => {
        const pending: PendingConsent = { request, resolve };
        pendingConsentRef.current = pending;
        setPendingConsent(pending);
      }),
    []
  );

  const settleConsent = useCallback(
    (decision: AiConsentDecision) => {
      const pending = pendingConsentRef.current;
      if (!pending) {
        return;
      }
      pendingConsentRef.current = null;
      setPendingConsent(null);

      const { persistPolicy } = consentManager.applyDecision(pending.request.toolName, decision);
      if (persistPolicy) {
        void Promise.resolve()
          .then(() => setToolConsent(pending.request.toolName, persistPolicy))
          .catch((err) => {
            log.error('Failed to persist consent policy', { operation: 'settleConsent', error: err });
          });
      }
      log.info('Consent decision', { operation: 'settleConsent', tool: pending.request.toolName, decision });
      pending.resolve(decision);
    },
    [consentManager, setToolConsent]
  );

  const canAttach = acceptsAttachments(capabilities);
  // A document is text from outside: while the conversation carries one, every change is asked for, one at a time.
  const hasAttachments = conversationHasAttachments(messages) || draftAttachments.length > 0;

  /** Offers picked, dropped or pasted files; those the model can read and that fit the limits join the draft. */
  const offerFiles = async (files: File[]) => {
    if (files.length === 0) {
      return;
    }
    let candidates: AttachmentCandidate[];
    try {
      candidates = await Promise.all(files.map(async (file) => ({
        name: file.name,
        size: file.size,
        head: await readBlobBytes(file.slice(0, ATTACHMENT_SNIFF_BYTES)),
      })));
    } catch (err) {
      log.warn('Could not read the offered files', { operation: 'offerFiles', error: err });
      setRejectedAttachments(files.map((file, index) => ({ index, name: file.name, reason: 'unreadable' })));
      return;
    }
    const sent = messages.flatMap((message) => message.attachments ?? []);
    const held = [...sent, ...draftAttachments];
    const decision = decideAttachments(candidates, {
      capabilities: capabilities ? { images: capabilities.images, pdf: capabilities.pdf } : null,
      limits: attachmentLimits,
      draftCount: draftAttachments.length,
      conversationCount: held.length,
      conversationBytes: held.reduce((total, attachment) => total + attachment.size, 0),
    });
    // The bytes are copied into memory now: the picked file itself may be moved or changed later.
    const taken: StoredAttachment[] = [];
    const unreadable: RejectedAttachment[] = [];
    for (const accepted of decision.accepted) {
      try {
        taken.push({
          id: createAttachmentId(),
          name: accepted.name,
          kind: accepted.kind,
          mediaType: accepted.mediaType,
          size: accepted.size,
          blob: await toMemoryBlob(files[accepted.index], accepted.mediaType),
        });
      } catch (err) {
        log.warn('Could not read an offered file', { operation: 'offerFiles', error: err });
        unreadable.push({ index: accepted.index, name: accepted.name, reason: 'unreadable' });
      }
    }
    setDraftAttachments((current) => [...current, ...taken]);
    setRejectedAttachments([...decision.rejected, ...unreadable].sort((left, right) => left.index - right.index));
  };

  const resolveAttachment: AiAttachmentResolver = async (attachment) => {
    const data = await attachmentStore.base64(attachment.id);
    return data
      ? { type: 'attachment', kind: attachment.kind, mediaType: attachment.mediaType, name: attachment.name, data }
      : null;
  };

  const submitPrompt = async (prompt: string) => {
    const trimmed = prompt.trim();
    const attachments = draftAttachments;
    if ((!trimmed && attachments.length === 0) || running || cloudOffline) {
      return;
    }

    if (!isProviderReady) {
      setMessages((current) => [
        ...current,
        createMessage('assistant', t('chat.notReady'), undefined, true),
      ]);
      return;
    }

    const userMessage: AiChatMessage = {
      ...createMessage('user', trimmed),
      ...(attachments.length > 0 ? { attachments: attachments.map(toAttachmentRef) } : {}),
    };
    const pendingAssistantMessage = createMessage('assistant', '...');
    const requestMessages = [...messages, userMessage];
    // The bytes go to the store (and once to the other windows) before the transcript refers to them.
    addAttachments(attachments);
    setMessages([...requestMessages, pendingAssistantMessage]);
    setInput('');
    setDraftAttachments([]);
    setRejectedAttachments([]);
    setRunning(true);

    const carriesFiles = conversationHasAttachments(requestMessages);
    const evaluateConsentForRun = (tool: AiResolvedTool): AiConsentVerdict => {
      const verdict = evaluateConsent(tool);
      // Grants for the session or for good, and the bypass switch, do not apply next to attached files.
      return carriesFiles && verdict === 'allow' && tool.crud !== 'read' ? 'ask' : verdict;
    };

    // What has streamed so far, kept here and written out whole on every token:
    // the transcript is shared with the other windows, and appending to
    // whatever it holds would lose text whenever it is replaced from outside.
    let streamedText = '';
    // True after a tool call: what the model says next is a new paragraph.
    let afterToolCall = false;

    const abortController = new AbortController();
    abortControllerRef.current = abortController;
    const opLog = log.withOperation('chat');
    opLog.info('Chat turn started', { provider: provider.kind, tools: registry.enabledTools.length });

    try {
      const result = await runAiChatCompletion({
        messages: requestMessages,
        createChatCompletion: provider.createChatCompletion,
        createChatCompletionStream: provider.createChatCompletionStream,
        databaseToolContext,
        getDatabaseToolContext: () => databaseToolContextRef.current,
        locale: { languageName, defaultCurrency },
        registry,
        evaluateConsent: evaluateConsentForRun,
        requestConsent,
        abortSignal: abortController.signal,
        maxToolRounds: toolCallLimit,
        maxOutputTokens: effectiveMaxOutputTokens,
        resolveAttachment,
        attachmentSupport: capabilities ? { images: capabilities.images, pdf: capabilities.pdf } : null,
        messageId: pendingAssistantMessage.id,
        onToolCallUpdate: (record: AiToolCallRecord) => {
          // The model has moved on from thinking to a tool: while a call runs
          // or waits for consent, the bubble must not say it is still thinking.
          setThinking(false);
          afterToolCall = true;
          if (record.changeSetId !== undefined) {
            // The call wrote something: the Changes tab (here and in the other window) reads the log again.
            notifyChangesUpdated();
          }
          updateMessage(pendingAssistantMessage.id, (message) => {
            const existing = message.toolCalls ?? [];
            const index = existing.findIndex((toolCall) => toolCall.id === record.id);
            const toolCalls = index === -1
              ? [...existing, record]
              : existing.map((toolCall, position) => (position === index ? record : toolCall));
            return { ...message, toolCalls };
          });
        },
        onAssistantThinking: () => setThinking(true),
        onAssistantDelta: (delta) => {
          setThinking(false);
          if (afterToolCall && streamedText.trim()) {
            streamedText = `${streamedText.trimEnd()}\n\n`;
          }
          afterToolCall = false;
          streamedText += delta;
          const content = streamedText;
          updateMessage(pendingAssistantMessage.id, (message) => ({ ...message, content }));
        },
      });

      if (result.classificationSuggestions.length > 0) {
        addClassificationSuggestions(result.classificationSuggestions);
        onReviewableAutomation?.();
      }
      if (result.merchantRuleSuggestions.length > 0) {
        addMerchantRuleSuggestions(result.merchantRuleSuggestions);
        onReviewableAutomation?.();
      }
      setMessages((current) => current.map((message) => {
        if (message.id === userMessage.id) {
          return {
            ...message,
            tokenUsage: {
              promptTokens: result.tokenUsage.promptTokens,
              totalTokens: result.tokenUsage.totalTokens,
            },
          };
        }

        if (message.id === pendingAssistantMessage.id) {
          // A reply that ended early with nothing written gets no "Done": the notice below it says why.
          const fallback = result.stopReason ? '' : t('chat.done');
          // The result holds only the last round's text; what streamed also has what the
          // model wrote before its tool calls, and ends with that last round when it streamed.
          const finalText = result.assistantMessage.trim();
          const keepStreamed = streamedText.trim() !== '' && (!finalText || streamedText.trimEnd().endsWith(finalText));
          return {
            ...message,
            content: keepStreamed ? streamedText : result.assistantMessage || streamedText || fallback,
            toolCalls: result.toolCalls,
            providerLabel,
            ...(result.stopReason ? { stopReason: result.stopReason } : {}),
            tokenUsage: {
              completionTokens: result.tokenUsage.completionTokens,
              totalTokens: result.tokenUsage.totalTokens,
            },
          };
        }

        return message;
      }));
      opLog.info('Chat turn finished', { toolCalls: result.toolCalls.length });
    } catch (err) {
      if (!abortController.signal.aborted) {
        const errorMessage = err instanceof Error ? err.message : t('chat.requestFailed');
        opLog.error('Chat turn failed', { error: err });
        updateMessage(pendingAssistantMessage.id, (message) => ({ ...message, content: t('chat.errorPrefix', { message: errorMessage }), isError: true }));
      } else {
        updateMessage(pendingAssistantMessage.id, (message) => (
          message.content === '...' ? { ...message, content: t('chat.stopped') } : message
        ));
      }
    } finally {
      setRunning(false);
      setThinking(false);
      abortControllerRef.current = null;
      if (pendingConsentRef.current) {
        settleConsent('deny');
      }
    }
  };

  useEffect(() => {
    const chatScroll = chatScrollRef.current;
    if (!chatScroll || messages.length === 0) {
      return;
    }

    chatScroll.scrollTop = chatScroll.scrollHeight;
  }, [messages, pendingConsent]);

  const stopGeneration = () => {
    if (pendingConsentRef.current) {
      settleConsent('deny');
    }
    abortControllerRef.current?.abort();
  };

  const handleSuggestionSelect = (prompt: string) => {
    setSuggestionsAnchorEl(null);
    void submitPrompt(prompt);
  };

  // A cloud provider cannot answer without a connection; a model in this browser (or a local endpoint) can.
  const cloudOffline = !online && isCloudKind(provider.kind);
  const inputDisabled = !isProviderReady || running || cloudOffline;

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 }}>
      <Box ref={chatScrollRef} sx={{ p: 2, overflowY: 'auto', overflowX: 'hidden', flex: 1, minHeight: 0 }}>
        {!isProviderReady && (
          <Alert
            severity="info"
            sx={{ mb: 2 }}
            action={onOpenSetup ? (
              <Button color="inherit" size="small" onClick={onOpenSetup}>
                {t('chat.openSetup')}
              </Button>
            ) : undefined}
          >
            {isLocalProvider ? t('chat.localNotReady') : t('chat.providerNotReady')}
          </Alert>
        )}

        <Stack spacing={1.5}>
          {messages.map((message) => {
            if (message.role === 'system') {
              // A note from the app (a change was undone): shown apart from what was said.
              return (
                <Typography
                  key={message.id}
                  variant="caption"
                  color="text.secondary"
                  sx={{ alignSelf: 'center', textAlign: 'center', fontStyle: 'italic', maxWidth: '88%' }}
                  data-testid="ai-chat-note"
                >
                  {message.content}
                </Typography>
              );
            }
            const tokenCaption = showTokenUsage ? getTokenCaption(message) : null;
            const isPendingAssistant = message.role === 'assistant' && message.content === '...';

            return (
              <Box
                key={message.id}
                sx={{
                  alignSelf: message.role === 'user' ? 'flex-end' : 'flex-start',
                  maxWidth: '88%',
                  minWidth: 0,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: message.role === 'user' ? 'flex-end' : 'flex-start',
                }}
              >
                <Box
                  sx={{
                  bgcolor: message.isError
                    ? 'error.main'
                    : message.role === 'user' ? 'primary.main' : 'background.paper',
                  color: message.isError
                    ? 'error.contrastText'
                    : message.role === 'user' ? 'primary.contrastText' : 'text.primary',
                  border: 1,
                  borderColor: message.isError
                    ? 'error.main'
                    : message.role === 'user' ? 'primary.main' : 'divider',
                  borderRadius: 1,
                  px: 1.5,
                  py: 1,
                  minWidth: 0,
                  maxWidth: '100%',
                }}
              >
                {message.toolCalls && message.toolCalls.length > 0 && (
                  <Stack spacing={0.5} sx={{ mb: 1 }}>
                    {message.toolCalls.map((toolCall) => {
                      const changeSetId = toolCall.changeSetId;
                      const change = changeSetId === undefined ? undefined : changes?.findChange(changeSetId);
                      return (
                        <AiToolCallBadge
                          key={toolCall.id}
                          toolCall={toolCall}
                          changeStatus={change && change.status !== 'open' ? change.status : undefined}
                          onUndo={changeSetId === undefined ? undefined : () => changes?.requestUndo(changeSetId)}
                          undoDisabled={running || changes?.busy}
                        />
                      );
                    })}
                  </Stack>
                )}
                {isPendingAssistant ? (
                  <Box
                    sx={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 1,
                      color: 'text.secondary',
                      height: 24,
                    }}
                  >
                    <TypingIndicatorIcon />
                    {thinking && (
                      <Typography variant="caption" data-testid="ai-chat-thinking">
                        {t('chat.thinking')}
                      </Typography>
                    )}
                  </Box>
                ) : message.role === 'assistant' ? (
                  <>
                    {message.content && <AiMarkdownMessage content={message.content} />}
                    {message.stopReason && (
                      <Alert
                        severity="warning"
                        variant="outlined"
                        data-testid={`ai-chat-stop-${message.stopReason}`}
                        sx={{ mt: message.content ? 1 : 0, py: 0, '& .MuiAlert-message': { fontSize: '0.8rem' } }}
                      >
                        {message.stopReason === 'length' ? t('chat.stoppedAtLimit') : t('chat.declined')}
                      </Alert>
                    )}
                  </>
                ) : (
                  <>
                    {message.attachments && message.attachments.length > 0 && (
                      <Box sx={{ mb: message.content ? 0.75 : 0 }}>
                        <AiAttachmentChips attachments={message.attachments} onBubble testId="ai-message-attachments" />
                      </Box>
                    )}
                    {message.content && (
                      <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>
                        {message.content}
                      </Typography>
                    )}
                  </>
                )}
                </Box>
                {tokenCaption && (
                  <Typography
                    variant="caption"
                    sx={{
                      display: 'block',
                      mt: 0.35,
                      px: 0.5,
                      color: 'text.secondary',
                      fontSize: '0.68rem',
                      fontStyle: 'italic',
                      lineHeight: 1.25,
                    }}
                  >
                    {tokenCaption}
                  </Typography>
                )}
              </Box>
            );
          })}

          {pendingConsent && (
            <Box sx={{ alignSelf: 'stretch' }}>
              <AiConsentCard request={pendingConsent.request} onDecision={settleConsent} onceOnly={hasAttachments} />
            </Box>
          )}
        </Stack>
      </Box>

      <Box
        sx={{
          p: 2,
          borderTop: 1,
          borderColor: draggingFiles ? 'primary.main' : 'divider',
          bgcolor: draggingFiles ? 'action.hover' : undefined,
        }}
        data-testid="ai-chat-composer"
        onDragOver={(event) => {
          if (canAttach && !inputDisabled && event.dataTransfer.types.includes('Files')) {
            event.preventDefault();
            setDraggingFiles(true);
          }
        }}
        onDragLeave={() => setDraggingFiles(false)}
        onDrop={(event) => {
          setDraggingFiles(false);
          if (canAttach && !inputDisabled && event.dataTransfer.files.length > 0) {
            event.preventDefault();
            void offerFiles(Array.from(event.dataTransfer.files));
          }
        }}
      >
        {cloudOffline && <OfflineFeatureNotice feature="cloudAi" sx={{ mb: 1.5 }} />}
        {rejectedAttachments.length > 0 && (
          <Alert severity="warning" sx={{ mb: 1 }} onClose={() => setRejectedAttachments([])} data-testid="ai-attachments-rejected">
            {rejectedAttachments.map((rejected) => (
              <Typography key={`${rejected.index}-${rejected.name}`} variant="body2">
                {t(`attachments.rejected.${rejected.reason}`, {
                  name: rejected.name,
                  perMessage: attachmentLimits.maxFilesPerMessage,
                  perConversation: attachmentLimits.maxFilesPerConversation,
                  megabytes: attachmentLimits.maxTotalMegabytes,
                })}
              </Typography>
            ))}
          </Alert>
        )}
        {draftAttachments.length > 0 && (
          <Box sx={{ mb: 1 }}>
            <AiAttachmentChips
              attachments={draftAttachments}
              onRemove={(id) => setDraftAttachments((current) => current.filter((attachment) => attachment.id !== id))}
              testId="ai-draft-attachments"
            />
            {isCloudKind(provider.kind) && (
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }} data-testid="ai-attachments-notice">
                {t('attachments.sentTo', { provider: providerLabel })}
              </Typography>
            )}
          </Box>
        )}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          accept={attachmentAcceptAttribute(capabilities)}
          data-testid="ai-attachment-input"
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            // The same file can be picked again after it was removed.
            event.target.value = '';
            void offerFiles(files);
          }}
        />
        <Stack direction="row" spacing={1} alignItems="flex-end">
          <TextField
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                void submitPrompt(input);
              }
            }}
            onPaste={(event) => {
              const files = Array.from(event.clipboardData.files);
              if (canAttach && files.length > 0) {
                event.preventDefault();
                void offerFiles(files);
              }
            }}
            label={t('chat.askLabel')}
            multiline
            minRows={2}
            maxRows={5}
            fullWidth
            disabled={inputDisabled}
          />
          <Stack spacing={0.5} alignItems="center">
            <Tooltip
              title={canAttach
                ? t('attachments.attachTooltip')
                : isLocalProvider ? t('attachments.cannotAttachLocal') : t('attachments.cannotAttach')}
            >
              <span>
                <IconButton
                  color="inherit"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={inputDisabled || !canAttach}
                  aria-label={t('attachments.attach')}
                  size="small"
                  data-testid="ai-attach-button"
                >
                  <AttachFile />
                </IconButton>
              </span>
            </Tooltip>
            <Tooltip title={t('chat.suggestionsTooltip')}>
              <span>
                <IconButton
                  color="inherit"
                  onClick={(event) => setSuggestionsAnchorEl(event.currentTarget)}
                  disabled={inputDisabled}
                  aria-label={t('chat.showSuggestions')}
                  aria-controls={suggestionsOpen ? 'ai-prompt-suggestions-menu' : undefined}
                  aria-haspopup="menu"
                  aria-expanded={suggestionsOpen ? 'true' : undefined}
                  size="small"
                >
                  <AutoAwesome />
                </IconButton>
              </span>
            </Tooltip>
            {running ? (
              <IconButton color="inherit" onClick={stopGeneration} aria-label={t('chat.stop')}>
                <AnimatedStopIcon />
              </IconButton>
            ) : (
              <IconButton color="primary" onClick={() => void submitPrompt(input)} disabled={!isProviderReady || cloudOffline || (!input.trim() && draftAttachments.length === 0)} aria-label={t('chat.send')}>
                <Send />
              </IconButton>
            )}
          </Stack>
        </Stack>
        <Stack direction="row" justifyContent="flex-end" sx={{ mt: 0.5 }}>
          <Tooltip title={t('chat.clearTooltip')}>
            <span>
              <IconButton size="small" onClick={clearTranscript} disabled={running || messages.length === 0} aria-label={t('chat.clearConversation')}>
                <DeleteSweep fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>
        </Stack>
        <Menu
          id="ai-prompt-suggestions-menu"
          anchorEl={suggestionsAnchorEl}
          open={suggestionsOpen}
          onClose={() => setSuggestionsAnchorEl(null)}
          anchorOrigin={{ vertical: 'top', horizontal: 'right' }}
          transformOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        >
          {EXAMPLE_PROMPT_IDS.map((promptId) => {
            const prompt = t(`chat.prompts.${promptId}`);
            return (
              <MenuItem key={promptId} onClick={() => handleSuggestionSelect(prompt)}>
                <ListItemIcon>
                  <AutoAwesome fontSize="small" />
                </ListItemIcon>
                <ListItemText primary={prompt} />
              </MenuItem>
            );
          })}
        </Menu>
      </Box>
    </Box>
  );
}
