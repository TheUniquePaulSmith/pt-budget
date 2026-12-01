'use client';

import React from 'react';
import { Box, Stack, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';

import TransactionDetailsCard from '@/components/transactions/details/TransactionDetailsCard';
import type { AiConsentPreview } from '@/types/aiTools';

/**
 * What a tool call would do, in words, on the consent card. The app worked it
 * out from the call's arguments and the database before asking: for a save of
 * document details, the items as they will be stored, the transactions each
 * covers and whether the amounts add up.
 */
export default function AiConsentPreviewView({ preview }: { preview: AiConsentPreview }) {
  const { t } = useTranslation('ai');

  if (preview.type !== 'documentDetails') {
    return null;
  }

  return (
    <Box sx={{ mb: 1 }} data-testid="ai-consent-preview">
      <Typography variant="body2" sx={{ mb: 0.75 }}>
        {t('consentCard.previewSave', { count: preview.records.length })}
      </Typography>
      <Stack spacing={1} sx={{ maxHeight: 360, overflow: 'auto', pr: 0.5 }}>
        {preview.records.map((record, index) => {
          const writesComment = Boolean(record.comment) && record.commentTargets.length > 0;
          return (
            <TransactionDetailsCard key={`${record.kind}-${record.title}-${index}`} detail={record}>
              {(record.replacesId !== null || writesComment) && (
                <Box sx={{ mt: 1 }}>
                  {record.replacesId !== null && (
                    <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }} data-testid="ai-consent-preview-updates">
                      {t('consentCard.previewUpdates')}
                    </Typography>
                  )}
                  {writesComment && (
                    <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }} data-testid="ai-consent-preview-comment">
                      {t('consentCard.previewComment', { count: record.commentTargets.length, comment: record.comment })}
                    </Typography>
                  )}
                </Box>
              )}
            </TransactionDetailsCard>
          );
        })}
      </Stack>
    </Box>
  );
}
