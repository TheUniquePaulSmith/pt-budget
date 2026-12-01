'use client';

import React, { useState } from 'react';
import {
  Alert,
  Box,
  FormControlLabel,
  Stack,
  Switch,
  Typography,
} from '@mui/material';
import { useTranslation } from 'react-i18next';

import { useAiDatabaseToolsSlice } from '@/contexts/useDatabaseSlices';
import type {
  AiWriteMode,
  ApplyTransactionClassificationInput,
  MerchantRuleSuggestion,
  TransactionClassificationSuggestion,
} from '@/types/ai';
import AiClassificationReview from './AiClassificationReview';
import AiMerchantRuleReview from './AiMerchantRuleReview';
import { useAiPanel } from './AiPanelProvider';

interface AiAutomationPanelProps {
  writeMode: AiWriteMode;
  onWriteModeChange: (mode: AiWriteMode) => void;
  classificationSuggestions: TransactionClassificationSuggestion[];
  onClearClassifications: () => void;
  onRemoveClassifications: (transactionIds: number[]) => void;
  merchantRuleSuggestions: MerchantRuleSuggestion[];
  onClearMerchantRuleSuggestions: () => void;
}

export default function AiAutomationPanel({
  writeMode,
  onWriteModeChange,
  classificationSuggestions,
  onClearClassifications,
  onRemoveClassifications,
  merchantRuleSuggestions,
  onClearMerchantRuleSuggestions,
}: AiAutomationPanelProps) {
  const { t } = useTranslation('ai');
  const databaseTools = useAiDatabaseToolsSlice();
  const { notifyChangesUpdated } = useAiPanel();
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  // What is applied here was proposed by the assistant, so it goes into the AI
  // change log like a tool call does and can be undone from the Changes tab.
  const applyClassifications = async (
    classifications: ApplyTransactionClassificationInput[]
  ) => {
    try {
      const { value: result } = await databaseTools.runInAiChangeSet(
        { source: 'automation', toolName: 'apply_transaction_classifications' },
        () => databaseTools.applyTransactionClassifications(classifications)
      );
      setStatusMessage(t('automation.appliedClassifications', { count: result.appliedCount }));
    } finally {
      notifyChangesUpdated();
    }
  };

  const applyMerchantRules = async (rules: MerchantRuleSuggestion[]) => {
    try {
      await databaseTools.runInAiChangeSet({ source: 'automation', toolName: 'create_merchant_rules' }, async () => {
        for (const rule of rules) {
          await databaseTools.addMerchantRule({
            pattern: rule.pattern,
            match_type: rule.match_type,
            merchant_name: rule.merchant_name,
            service_name: rule.service_name ?? null,
            default_kind: rule.default_kind,
          });
        }
        // Re-scan so the new rules take effect immediately
        await databaseTools.runSubscriptionScan();
      });
      setStatusMessage(t('automation.createdRules', { count: rules.length }));
    } finally {
      notifyChangesUpdated();
    }
  };

  const hasSuggestions = classificationSuggestions.length > 0 || merchantRuleSuggestions.length > 0;

  return (
    <Box sx={{ p: 2, overflow: 'auto', flex: 1 }}>
      <Stack spacing={2}>
        <Box>
          <Typography variant="subtitle1" fontWeight={600}>
            {t('automation.title')}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {t('automation.subtitle')}
          </Typography>
        </Box>

        <FormControlLabel
          control={
            <Switch
              checked={writeMode === 'autoApply'}
              onChange={(event) => onWriteModeChange(event.target.checked ? 'autoApply' : 'review')}
            />
          }
          label={t('automation.autoApply')}
        />

        {statusMessage && (
          <Alert severity="success" onClose={() => setStatusMessage(null)}>
            {statusMessage}
          </Alert>
        )}

        {!hasSuggestions && (
          <Alert severity="info">
            {t('automation.empty')}
          </Alert>
        )}

        <AiClassificationReview
          suggestions={classificationSuggestions}
          onApply={applyClassifications}
          onClear={onClearClassifications}
          onRemove={onRemoveClassifications}
          categories={databaseTools.categories}
          companies={databaseTools.companies}
          projects={databaseTools.projects}
          trips={databaseTools.trips}
        />

        <AiMerchantRuleReview
          suggestions={merchantRuleSuggestions}
          onApply={applyMerchantRules}
          onClear={onClearMerchantRuleSuggestions}
        />
      </Stack>
    </Box>
  );
}
