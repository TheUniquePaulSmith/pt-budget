'use client';

/**
 * Changes tab: everything the assistant wrote to the database, newest first,
 * with an Undo per change and one for all changes of the conversation on
 * screen. The list comes from the AI change log (schema v11).
 */

import React from 'react';
import { Alert, Box, Button, Chip, CircularProgress, Stack, Typography } from '@mui/material';
import { Undo } from '@mui/icons-material';
import { useTranslation } from 'react-i18next';

import { useFormatters } from '@/contexts/useFormatters';
import { AI_CHANGE_LOG_RETENTION_DAYS } from '@/lib/databaseServiceAiChangeLog';
import type { AiChangeSet } from '@/types/aiChangeLog';
import { useChangeSummary, useChangeTableLabel } from './AiChangeSummary';
import { useAiChanges, type AiChangeUndoReport } from './AiChangesContext';

function UndoReport({ report }: { report: AiChangeUndoReport }) {
  const { t } = useTranslation('ai');
  const { number } = useFormatters();
  const tableLabel = useChangeTableLabel();

  if ('error' in report) {
    return <Alert severity="error" sx={{ mt: 1 }}>{t('changes.result.failed', { message: report.error })}</Alert>;
  }
  const { result } = report;
  switch (result.status) {
    case 'undone':
      return <Alert severity="success" sx={{ mt: 1 }} data-testid="ai-change-result" data-status="undone">{t('changes.result.undone')}</Alert>;
    case 'partly_undone':
      return (
        <Alert severity="warning" sx={{ mt: 1 }} data-testid="ai-change-result" data-status="partly_undone">
          {t('changes.result.partlyUndone', { reverted: number(result.reverted), skipped: number(result.skipped.length) })}
        </Alert>
      );
    case 'unchanged':
      return <Alert severity="info" sx={{ mt: 1 }} data-testid="ai-change-result" data-status="unchanged">{t('changes.result.unchanged')}</Alert>;
    default:
      return (
        <Alert severity="warning" sx={{ mt: 1 }} data-testid="ai-change-result" data-status="blocked">
          {t('changes.result.blocked', {
            details: result.dependents
              .map((dependent) => t('changes.result.dependents', {
                n: number(dependent.count),
                table: tableLabel(dependent.table),
                parent: tableLabel(dependent.parent),
              }))
              .join('; '),
          })}
        </Alert>
      );
  }
}

function ChangeRow({ change }: { change: AiChangeSet }) {
  const { t } = useTranslation('ai');
  const { dateTime } = useFormatters();
  const { chatChangeIds, reports, busy, requestUndo } = useAiChanges();
  const summarize = useChangeSummary();
  const report = reports[change.id];
  const inChat = chatChangeIds.has(change.id);

  return (
    <Box
      sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 1.25, bgcolor: 'background.paper' }}
      data-testid={`ai-change-${change.id}`}
      data-status={change.status}
      data-tool={change.toolName}
    >
      <Stack direction="row" spacing={1} alignItems="flex-start">
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography variant="body2" sx={{ fontFamily: 'monospace', fontSize: '0.8rem', wordBreak: 'break-all' }}>
            {change.toolName}
          </Typography>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
            {dateTime(change.createdAt)}
          </Typography>
        </Box>
        {change.status === 'applied' ? (
          <Button
            size="small"
            variant="outlined"
            color="warning"
            startIcon={<Undo fontSize="small" />}
            onClick={() => requestUndo(change.id)}
            disabled={busy}
            aria-label={t('changes.undoAria', { tool: change.toolName })}
            data-testid={`ai-change-undo-${change.id}`}
          >
            {t('changes.undo')}
          </Button>
        ) : (
          <Chip
            size="small"
            color={change.status === 'undone' ? 'default' : 'warning'}
            variant="outlined"
            label={t(`changes.status.${change.status === 'undone' ? 'undone' : 'partly_undone'}`)}
          />
        )}
      </Stack>

      <Typography variant="body2" sx={{ mt: 0.75 }} data-testid="ai-change-summary">
        {summarize(change)}
      </Typography>

      {(inChat || change.source === 'automation') && (
        <Stack direction="row" spacing={0.5} sx={{ mt: 0.75 }}>
          {inChat && <Chip size="small" variant="outlined" color="primary" label={t('changes.thisChat')} />}
          {change.source === 'automation' && <Chip size="small" variant="outlined" label={t('changes.source.automation')} />}
        </Stack>
      )}

      {report && <UndoReport report={report} />}
    </Box>
  );
}

export default function AiChangesTab() {
  const { t } = useTranslation('ai');
  const { changes, isLoading, error, undoableInChat, busy, requestUndo } = useAiChanges();

  return (
    <Box sx={{ p: 2, overflow: 'auto', flex: 1, minHeight: 0 }} data-testid="ai-changes-tab">
      <Stack spacing={2}>
        <Box>
          <Typography variant="subtitle1" fontWeight={600}>
            {t('changes.title')}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {t('changes.subtitle')}
          </Typography>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
            {t('changes.scopeHelp', { days: AI_CHANGE_LOG_RETENTION_DAYS })}
          </Typography>
        </Box>

        {error && <Alert severity="error">{error}</Alert>}

        {/* With one change the entry's own Undo is the same thing. */}
        {undoableInChat.length > 1 && (
          <Button
            variant="outlined"
            color="warning"
            startIcon={<Undo fontSize="small" />}
            onClick={() => requestUndo('chat')}
            disabled={busy}
            sx={{ alignSelf: 'flex-start' }}
            data-testid="ai-changes-undo-chat"
          >
            {t('changes.undoAllInChat', { count: undoableInChat.length })}
          </Button>
        )}

        {isLoading && changes.length === 0 && (
          <Stack direction="row" spacing={1} alignItems="center">
            <CircularProgress size={16} />
          </Stack>
        )}

        {!isLoading && changes.length === 0 && !error && (
          <Alert severity="info" data-testid="ai-changes-empty">{t('changes.empty')}</Alert>
        )}

        {changes.map((change) => (
          <ChangeRow key={change.id} change={change} />
        ))}
      </Stack>
    </Box>
  );
}
