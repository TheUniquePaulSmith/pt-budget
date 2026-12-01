'use client';

import React from 'react';
import { Box, Stack, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';

import TransactionDetailsCard from '@/components/transactions/details/TransactionDetailsCard';
import { useFormatters } from '@/contexts/useFormatters';
import type { AiConsentPreview, AiPreviewTransaction } from '@/types/aiTools';

/** One transaction a call touches: when, what, how much, and a line for each thing that changes for it. */
function PreviewTransactionRow({ transaction, notes = [] }: { transaction: AiPreviewTransaction; notes?: string[] }) {
  const { money, date } = useFormatters();
  const idText = `#${transaction.transactionId}`;

  return (
    <Box
      component="li"
      sx={{ py: 0.5, borderBottom: 1, borderColor: 'divider', '&:last-of-type': { borderBottom: 0 } }}
      data-testid={`ai-consent-preview-transaction-${transaction.transactionId}`}
    >
      <Stack direction="row" spacing={1} alignItems="baseline">
        <Typography variant="caption" color="text.secondary" sx={{ flexShrink: 0 }}>
          {transaction.date ? date(transaction.date) : idText}
        </Typography>
        <Typography variant="body2" sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
          {transaction.description || idText}
        </Typography>
        {transaction.amount !== null && (
          <Typography variant="body2" sx={{ flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>
            {money(transaction.amount, transaction.currency)}
          </Typography>
        )}
      </Stack>
      {notes.map((note) => (
        <Typography key={note} variant="caption" color="text.secondary" sx={{ display: 'block' }} data-testid="ai-consent-preview-note">
          {note}
        </Typography>
      ))}
    </Box>
  );
}

function PreviewList({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Box sx={{ mb: 1 }} data-testid="ai-consent-preview">
      <Typography variant="body2" sx={{ mb: 0.5 }}>
        {title}
      </Typography>
      <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, maxHeight: 320, overflow: 'auto', pr: 0.5 }}>
        {children}
      </Box>
    </Box>
  );
}

/**
 * What a tool call would do, in words, on the consent card. The app worked it
 * out from the call's arguments and the database before asking: for a save of
 * document details, the items as they will be stored, the transactions each
 * covers and whether the amounts add up; for the trip tools, the transactions
 * that go on (or off) a trip and the business part each expense gets.
 */
export default function AiConsentPreviewView({ preview }: { preview: AiConsentPreview }) {
  const { t } = useTranslation('ai');
  const { money } = useFormatters();

  if (preview.type === 'tripAssignment') {
    const { trip, transactions } = preview;
    return (
      <PreviewList
        title={trip
          ? t('consentCard.previewTripAssign', { count: transactions.length, trip: trip.name })
          : t('consentCard.previewTripUnassign', { count: transactions.length })}
      >
        {transactions.map((transaction) => {
          const notes: string[] = [];
          // Worth saying when the transaction leaves a trip: taken off it, or moved to another one.
          if (transaction.currentTripId != null && transaction.currentTripId !== trip?.id && transaction.currentTripName) {
            notes.push(t('consentCard.previewTripMoves', { trip: transaction.currentTripName }));
          }
          // A transaction is on a trip or on a project: putting it on a trip takes it off its project.
          if (trip && transaction.currentProjectName) {
            notes.push(t('consentCard.previewTripLeavesProject', { project: transaction.currentProjectName }));
          }
          return <PreviewTransactionRow key={transaction.transactionId} transaction={transaction} notes={notes} />;
        })}
      </PreviewList>
    );
  }

  if (preview.type === 'tripSplit') {
    return (
      <PreviewList title={t('consentCard.previewTripSplit', { count: preview.items.length })}>
        {preview.items.map((item) => {
          const amount = money(item.businessAmount, item.currency);
          const changed = item.previousBusinessAmount !== null && item.previousBusinessAmount !== item.businessAmount;
          const notes = [
            changed
              ? t('consentCard.previewTripBusinessWas', { amount, previous: money(item.previousBusinessAmount, item.currency) })
              : t('consentCard.previewTripBusiness', { amount }),
          ];
          if (item.denied) {
            // Saved as asked, but the app keeps counting a denied part as personal.
            notes.push(t('consentCard.previewTripDenied'));
          }
          return <PreviewTransactionRow key={item.transactionId} transaction={item} notes={notes} />;
        })}
      </PreviewList>
    );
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
