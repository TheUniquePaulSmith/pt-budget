'use client';

import React from 'react';
import { Chip, Stack } from '@mui/material';
import { Image as ImageIcon, PictureAsPdf } from '@mui/icons-material';
import { useTranslation } from 'react-i18next';

import { useFormatters } from '@/contexts/useFormatters';
import type { AiChatAttachmentRef } from '@/lib/aiAttachments/attachmentStore';

const BYTES_PER_KILOBYTE = 1024;
const BYTES_PER_MEGABYTE = 1024 * 1024;

export interface AiAttachmentChipsProps {
  attachments: AiChatAttachmentRef[];
  /** Given for the files of a message that is still being written. */
  onRemove?: (id: string) => void;
  /** On the coloured bubble of a sent message the chips take the bubble's text colour. */
  onBubble?: boolean;
  testId?: string;
}

/** The files of a chat message: one chip per file with its kind, name and size. */
export default function AiAttachmentChips({ attachments, onRemove, onBubble = false, testId }: AiAttachmentChipsProps) {
  const { t } = useTranslation('ai');
  const { number } = useFormatters();

  if (attachments.length === 0) {
    return null;
  }

  const sizeLabel = (size: number): string =>
    size >= BYTES_PER_MEGABYTE
      ? t('attachments.size', { value: number(size / BYTES_PER_MEGABYTE, { maximumFractionDigits: 1 }), unit: 'MB' })
      : t('attachments.size', { value: number(Math.max(1, Math.round(size / BYTES_PER_KILOBYTE))), unit: 'KB' });

  return (
    <Stack direction="row" spacing={0.5} flexWrap="wrap" useFlexGap data-testid={testId}>
      {attachments.map((attachment) => (
        <Chip
          key={attachment.id}
          size="small"
          variant="outlined"
          icon={attachment.kind === 'pdf' ? <PictureAsPdf /> : <ImageIcon />}
          label={t('attachments.chip', { name: attachment.name, size: sizeLabel(attachment.size) })}
          title={attachment.name}
          onDelete={onRemove ? () => onRemove(attachment.id) : undefined}
          data-testid="ai-attachment-chip"
          data-kind={attachment.kind}
          sx={{
            maxWidth: '100%',
            ...(onBubble
              ? { color: 'inherit', borderColor: 'currentColor', '& .MuiChip-icon': { color: 'inherit' } }
              : {}),
          }}
        />
      ))}
    </Stack>
  );
}
