'use client';

/**
 * The AI change log as the panel sees it: the list of change sets (read from
 * the database, where the worker's journal records them), which of them were
 * made by the conversation on screen, and the undo with its confirmation.
 * Mounted once per AI window, inside the panel provider.
 */

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Stack,
  Typography,
} from '@mui/material';
import { useTranslation } from 'react-i18next';

import { useAiChangeLogSlice } from '@/contexts/useAiToolsSlices';
import { logger } from '@/lib/logging';
import type { AiChatMessage } from '@/types/ai';
import type { AiChangeSet, AiChangeUndoResult } from '@/types/aiChangeLog';
import { useChangeSummary } from './AiChangeSummary';
import { useAiPanel } from './AiPanelProvider';

const log = logger.child({ component: 'AiChangesContext' });

/** What the last undo of a change set did, or why it failed. */
export type AiChangeUndoReport = { result: AiChangeUndoResult } | { error: string };

export interface AiChangesContextValue {
  /** Closed change sets, newest first. */
  changes: AiChangeSet[];
  isLoading: boolean;
  error: string | null;
  /** Ids of the change sets made by tool calls of the conversation on screen. */
  chatChangeIds: ReadonlySet<number>;
  /** Those of them that can still be undone, newest first. */
  undoableInChat: AiChangeSet[];
  /** The outcome of each undo run in this window. */
  reports: Record<number, AiChangeUndoReport>;
  /** True while an undo is running. */
  busy: boolean;
  findChange: (id: number) => AiChangeSet | undefined;
  /** Opens the confirmation for one change set, or for every undoable one of the chat. */
  requestUndo: (target: number | 'chat') => void;
  reload: () => Promise<void>;
}

const AiChangesContext = createContext<AiChangesContextValue | null>(null);

function createNoteId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `note-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** Change sets recorded by the tool calls of these messages. */
function changeSetIdsOf(messages: AiChatMessage[]): Set<number> {
  const ids = new Set<number>();
  for (const message of messages) {
    for (const toolCall of message.toolCalls ?? []) {
      if (typeof toolCall.changeSetId === 'number') {
        ids.add(toolCall.changeSetId);
      }
    }
  }
  return ids;
}

export function AiChangesProvider({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation(['ai', 'common']);
  const slice = useAiChangeLogSlice();
  const { isDatabaseLoaded, listAiChangeSets, undoAiChangeSet } = slice;
  const panel = useAiPanel();
  const { messages, setMessages, changesVersion, notifyChangesUpdated } = panel;
  const summarize = useChangeSummary();
  const [changes, setChanges] = useState<AiChangeSet[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reports, setReports] = useState<Record<number, AiChangeUndoReport>>({});
  const [pendingIds, setPendingIds] = useState<number[] | null>(null);
  const [busy, setBusy] = useState(false);
  const loadRunRef = useRef(0);

  const reload = useCallback(async () => {
    if (!isDatabaseLoaded) {
      return;
    }
    const runId = loadRunRef.current + 1;
    loadRunRef.current = runId;
    setIsLoading(true);
    try {
      const listed = await listAiChangeSets();
      if (loadRunRef.current === runId) {
        setChanges(listed);
        setError(null);
      }
    } catch (err) {
      log.error('Failed to load the AI change log', { operation: 'reload', error: err });
      if (loadRunRef.current === runId) {
        setError(err instanceof Error ? err.message : t('changes.loadFailed'));
      }
    } finally {
      if (loadRunRef.current === runId) {
        setIsLoading(false);
      }
    }
  }, [isDatabaseLoaded, listAiChangeSets, t]);

  // Read again whenever a window says the log changed.
  useEffect(() => {
    void reload();
  }, [reload, changesVersion]);

  const chatChangeIds = useMemo(() => {
    const ids = changeSetIdsOf(messages);
    // A set also belongs to the chat when its message is on screen (the record of a
    // call that is still streaming may not carry the id yet).
    const messageIds = new Set(messages.map((message) => message.id));
    for (const change of changes) {
      if (change.messageId && messageIds.has(change.messageId)) {
        ids.add(change.id);
      }
    }
    return ids;
  }, [changes, messages]);

  const undoableInChat = useMemo(
    () => changes.filter((change) => change.status === 'applied' && chatChangeIds.has(change.id)),
    [changes, chatChangeIds]
  );

  const findChange = useCallback((id: number) => changes.find((change) => change.id === id), [changes]);

  const requestUndo = useCallback(
    (target: number | 'chat') => {
      const ids = target === 'chat' ? undoableInChat.map((change) => change.id) : [target];
      if (ids.length > 0) {
        setPendingIds(ids);
      }
    },
    [undoableInChat]
  );

  /** Tells the model, with the next message, that a change of this chat no longer stands. */
  const addUndoNote = useCallback(
    (change: AiChangeSet, result: AiChangeUndoResult) => {
      const summary = summarize(change);
      const content = result.status === 'undone'
        ? t('changes.note.undone', { tool: change.toolName, summary })
        : t('changes.note.partlyUndone', { tool: change.toolName, summary, skipped: result.skipped.length });
      setMessages((current) => [
        ...current,
        { id: createNoteId(), role: 'system', content, createdAt: new Date().toISOString() },
      ]);
    },
    [setMessages, summarize, t]
  );

  const confirmUndo = useCallback(async () => {
    const ids = pendingIds ?? [];
    setPendingIds(null);
    if (ids.length === 0) {
      return;
    }
    setBusy(true);
    try {
      // Newest first: a later change may build on an earlier one.
      for (const id of [...ids].sort((left, right) => right - left)) {
        const change = changes.find((candidate) => candidate.id === id);
        try {
          const result = await undoAiChangeSet(id);
          setReports((current) => ({ ...current, [id]: { result } }));
          if (change && chatChangeIds.has(id) && (result.status === 'undone' || result.status === 'partly_undone')) {
            addUndoNote(change, result);
          }
        } catch (err) {
          log.error('Failed to undo an AI change set', { operation: 'confirmUndo', changeSetId: id, error: err });
          setReports((current) => ({ ...current, [id]: { error: err instanceof Error ? err.message : String(err) } }));
        }
      }
    } finally {
      setBusy(false);
      notifyChangesUpdated();
    }
  }, [addUndoNote, changes, chatChangeIds, notifyChangesUpdated, pendingIds, undoAiChangeSet]);

  const value = useMemo<AiChangesContextValue>(
    () => ({ changes, isLoading, error, chatChangeIds, undoableInChat, reports, busy, findChange, requestUndo, reload }),
    [busy, changes, chatChangeIds, error, findChange, isLoading, reload, reports, requestUndo, undoableInChat]
  );

  const pendingChanges = (pendingIds ?? [])
    .map((id) => changes.find((change) => change.id === id))
    .filter((change): change is AiChangeSet => Boolean(change));

  return (
    <AiChangesContext.Provider value={value}>
      {children}
      <Dialog open={pendingIds !== null} onClose={() => setPendingIds(null)} maxWidth="xs" fullWidth data-testid="ai-undo-dialog">
        <DialogTitle>
          {pendingChanges.length === 1 ? t('changes.dialog.titleOne') : t('changes.dialog.titleMany', { count: pendingChanges.length })}
        </DialogTitle>
        <DialogContent>
          <DialogContentText sx={{ mb: 1.5 }}>{t('changes.dialog.body')}</DialogContentText>
          <Stack spacing={1}>
            {pendingChanges.map((change) => (
              <Box key={change.id} data-testid={`ai-undo-dialog-item-${change.id}`}>
                <Typography variant="body2" sx={{ fontFamily: 'monospace', fontSize: '0.78rem' }}>
                  {change.toolName}
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  {summarize(change)}
                </Typography>
              </Box>
            ))}
          </Stack>
          {pendingChanges.length === 0 && <Alert severity="info">{t('changes.empty')}</Alert>}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setPendingIds(null)}>{t('common:actions.cancel')}</Button>
          <Button variant="contained" color="warning" onClick={() => void confirmUndo()} data-testid="ai-undo-confirm">
            {t('changes.dialog.confirm')}
          </Button>
        </DialogActions>
      </Dialog>
    </AiChangesContext.Provider>
  );
}

export function useAiChanges(): AiChangesContextValue {
  const value = useContext(AiChangesContext);
  if (!value) {
    throw new Error('useAiChanges must be used within an AiChangesProvider');
  }
  return value;
}

/** For components that also render outside the panel (tests, previews): no change log there. */
export function useOptionalAiChanges(): AiChangesContextValue | null {
  return useContext(AiChangesContext);
}
