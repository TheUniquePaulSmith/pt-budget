'use client';

import React, { useState } from 'react';
import { Box, Button, Chip, Collapse, Stack, Typography } from '@mui/material';
import { ExpandLess, ExpandMore, Undo } from '@mui/icons-material';
import { useTranslation } from 'react-i18next';

import type { AiToolCallRecord } from '@/types/ai';

function formatArguments(argumentsJson: string): string {
  if (!argumentsJson.trim()) {
    return '{}';
  }

  try {
    return JSON.stringify(JSON.parse(argumentsJson), null, 2);
  } catch {
    return argumentsJson;
  }
}

function formatResult(result: unknown): string {
  if (result === undefined) {
    return '—';
  }

  try {
    return JSON.stringify(result, null, 2);
  } catch {
    return String(result);
  }
}

interface AiToolCallBadgeProps {
  toolCall: AiToolCallRecord;
  /**
   * State of the change set this call recorded in the AI change log:
   * `applied` shows Undo, the other two say what happened. Left out when the
   * call wrote nothing or its record is gone.
   */
  changeStatus?: 'applied' | 'undone' | 'partly_undone';
  onUndo?: () => void;
  undoDisabled?: boolean;
}

export default function AiToolCallBadge({ toolCall, changeStatus, onUndo, undoDisabled = false }: AiToolCallBadgeProps) {
  const { t } = useTranslation(['ai', 'common']);
  const [expanded, setExpanded] = useState(false);
  const failed = toolCall.status === 'failed';
  const denied = toolCall.status === 'denied';

  const badgeLabel = (): string => {
    switch (toolCall.status) {
      case 'awaiting-consent':
        return t('toolCallBadge.awaitingConsent', { name: toolCall.name });
      case 'running':
        return t('toolCallBadge.running', { name: toolCall.name });
      case 'denied':
        return t('toolCallBadge.denied', { name: toolCall.name });
      case 'failed':
        return t('toolCallBadge.failed', { name: toolCall.name });
      default:
        return t('toolCallBadge.used', { name: toolCall.name });
    }
  };

  return (
    <Box>
      <Stack direction="row" spacing={0.5} alignItems="center" flexWrap="wrap" useFlexGap>
        <Chip
          size="small"
          variant="outlined"
          clickable
          color={failed ? 'error' : denied ? 'warning' : 'default'}
          onClick={() => setExpanded((current) => !current)}
          icon={expanded ? <ExpandLess fontSize="small" /> : <ExpandMore fontSize="small" />}
          label={badgeLabel()}
          sx={{ fontFamily: 'monospace', fontSize: '0.7rem' }}
          aria-expanded={expanded}
          data-testid={`ai-tool-call-${toolCall.name}`}
          data-status={toolCall.status}
        />
        {changeStatus === 'applied' && onUndo && (
          <Button
            size="small"
            color="warning"
            startIcon={<Undo sx={{ fontSize: '0.9rem !important' }} />}
            onClick={onUndo}
            disabled={undoDisabled}
            sx={{ minWidth: 0, py: 0, fontSize: '0.7rem', textTransform: 'none' }}
            data-testid={`ai-tool-call-undo-${toolCall.name}`}
          >
            {t('toolCallBadge.undo')}
          </Button>
        )}
        {(changeStatus === 'undone' || changeStatus === 'partly_undone') && (
          <Chip
            size="small"
            variant="outlined"
            color={changeStatus === 'undone' ? 'default' : 'warning'}
            label={changeStatus === 'undone' ? t('toolCallBadge.undone') : t('toolCallBadge.partlyUndone')}
            sx={{ fontSize: '0.7rem' }}
            data-testid={`ai-tool-call-change-${toolCall.name}`}
          />
        )}
      </Stack>
      <Collapse in={expanded} unmountOnExit>
        <Box
          sx={{
            mt: 0.75,
            p: 1,
            border: 1,
            borderColor: 'divider',
            borderRadius: 1,
            bgcolor: 'action.hover',
          }}
        >
          <Typography variant="caption" sx={{ display: 'block', fontWeight: 600, mb: 0.25 }}>
            {t('toolCallBadge.input')}
          </Typography>
          <Box
            component="pre"
            sx={{ m: 0, mb: 1, fontFamily: 'monospace', fontSize: '0.72rem', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}
          >
            {formatArguments(toolCall.argumentsJson)}
          </Box>
          <Typography
            variant="caption"
            sx={{ display: 'block', fontWeight: 600, mb: 0.25, color: failed || denied ? 'error.main' : 'text.primary' }}
          >
            {failed || denied ? t('common:status.error') : t('toolCallBadge.output')}
          </Typography>
          <Box
            component="pre"
            sx={{
              m: 0,
              fontFamily: 'monospace',
              fontSize: '0.72rem',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              color: failed || denied ? 'error.main' : 'text.primary',
            }}
          >
            {failed || denied ? toolCall.error ?? t('toolCallBadge.unknownError') : formatResult(toolCall.result)}
          </Box>
        </Box>
      </Collapse>
    </Box>
  );
}
