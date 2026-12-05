'use client';

import { useState } from 'react';
import { Add, Delete, Edit, ReceiptLong } from '@mui/icons-material';
import {
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  IconButton,
  Paper,
  Stack,
  Tooltip,
  Typography,
} from '@mui/material';
import { useTranslation } from 'react-i18next';

import { useAccountLabels } from '@/components/accounts/useAccountLabels';
import { useFormatters } from '@/contexts/useFormatters';
import type { IncomeMatchPreviewInput, IncomeSourceInput } from '@/contexts/useDatabaseBudgetSlice';
import { accountLabelText } from '@/lib/accountLabels';
import { orderedSplits } from '@/lib/incomeMatching';
import { logger } from '@/lib/logging';
import type { Account, IncomeDepositKind, IncomeSource, User } from '@/types/database';
import type {
  DetectedPayroll,
  DetectPayrollOptions,
  IncomeDepositRow,
  IncomePaycheck,
  IncomeSourcePaycheckSummary,
} from '@/types/incomeSources';

import { IncomeSourceDialog } from './IncomeSourceDialog';
import { PaycheckHistoryDialog } from './PaycheckHistoryDialog';
import { PaycheckStatusChip } from './PaycheckStatusChip';

interface IncomeSourcesManagerProps {
  accounts: Account[];
  users: User[];
  sources: IncomeSource[];
  summaries: Record<number, IncomeSourcePaycheckSummary>;
  onAdd: (input: IncomeSourceInput) => Promise<void>;
  onUpdate: (id: number, input: IncomeSourceInput) => Promise<void>;
  onDelete: (id: number) => Promise<void>;
  onUpdateAmount: (id: number, amount: number) => Promise<void>;
  previewMatches: (input: IncomeMatchPreviewInput) => Promise<IncomeDepositRow[]>;
  detectPayroll: (options: DetectPayrollOptions & { sourceId?: number | null }) => Promise<DetectedPayroll[]>;
  getPaychecks: (source: IncomeSource) => Promise<IncomePaycheck[]>;
  setPaycheckKind: (sourceId: number, payDate: string, fromKind: IncomeDepositKind, toKind: IncomeDepositKind) => Promise<void>;
  excludeDeposit: (transactionId: number) => Promise<void>;
}

const log = logger.child({ component: 'IncomeSourcesManager' });

const FREQUENCIES = ['weekly', 'biweekly', 'semi_monthly', 'monthly'] as const;
type Frequency = (typeof FREQUENCIES)[number];

function isFrequency(value: unknown): value is Frequency {
  return typeof value === 'string' && (FREQUENCIES as ReadonlyArray<string>).includes(value);
}

function monthlyEquivalent(source: IncomeSource) {
  if (source.amount == null) return null;
  if (source.kind === 'linked_account' && !source.frequency) return source.amount;
  switch (source.frequency) {
    case 'weekly':
      return source.amount * 52 / 12;
    case 'biweekly':
      return source.amount * 26 / 12;
    case 'semi_monthly':
      return source.amount * 2;
    case 'monthly':
      return source.amount;
    default:
      return null;
  }
}

export function IncomeSourcesManager({
  accounts,
  users,
  sources,
  summaries,
  onAdd,
  onUpdate,
  onDelete,
  onUpdateAmount,
  previewMatches,
  detectPayroll,
  getPaychecks,
  setPaycheckKind,
  excludeDeposit,
}: IncomeSourcesManagerProps) {
  const { t } = useTranslation(['budget', 'common']);
  const accountLabels = useAccountLabels(accounts, users);
  // Income-source amounts are in the default currency.
  const { money, date, percent } = useFormatters();
  const formatCurrency = (value: number | null | undefined) => (value == null ? t('incomeSources.notSet') : money(value));
  const frequencyWord = (frequency: IncomeSource['frequency'] | undefined, fallback?: Frequency) => {
    const key = isFrequency(frequency) ? frequency : fallback;
    return key ? t(`incomeSources.frequency.${key}`) : '';
  };

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingSource, setEditingSource] = useState<IncomeSource | null>(null);
  const [historySource, setHistorySource] = useState<IncomeSource | null>(null);
  const [deletingSource, setDeletingSource] = useState<IncomeSource | null>(null);

  const splitAccount = (accountId: number | null) => (
    accountId == null
      ? t('incomeSources.splits.untracked')
      : accountLabelText(accountLabels, accountId, '') || t('incomeSources.unknownAccount')
  );

  const renderSalaryDetails = (source: IncomeSource) => {
    const summary = summaries[source.id];
    // The newest paycheck's shares for accounts whose data ends before it.
    const pendingTotal = (summary?.last?.pending ?? []).reduce((sum, share) => sum + share.amount, 0);
    const splits = orderedSplits(source.splits ?? []);
    const hasRules = (source.match_rules ?? []).some((rule) => rule.enabled);
    return (
      <Stack spacing={0.5}>
        <Typography variant="body2" color="text.secondary">
          {t('incomeSources.summary', {
            amount: formatCurrency(source.amount),
            frequency: frequencyWord(source.frequency),
            monthly: formatCurrency(monthlyEquivalent(source)),
          })}
        </Typography>
        {splits.length > 0 && (
          <Stack direction="row" spacing={0.5} useFlexGap flexWrap="wrap" data-testid="income-source-splits">
            {splits.map((split) => (
              <Chip
                key={`${split.sort_order}:${split.account_id}`}
                size="small"
                variant="outlined"
                label={split.allocation === 'fixed'
                  ? t('incomeSources.splits.summaryFixed', { amount: money(Number(split.value)), account: splitAccount(split.account_id) })
                  : split.allocation === 'percent'
                    ? t('incomeSources.splits.summaryPercent', { percent: percent(split.value, { fromPercent: true, maximumFractionDigits: 2 }), account: splitAccount(split.account_id) })
                    : t('incomeSources.splits.summaryRemainder', { account: splitAccount(split.account_id) })}
              />
            ))}
          </Stack>
        )}
        {!hasRules ? (
          <Typography variant="body2" color="text.secondary">{t('incomeSources.noRulesHint')}</Typography>
        ) : summary?.last ? (
          <Stack direction="row" spacing={1} alignItems="center" useFlexGap flexWrap="wrap">
            <Typography variant="body2" color="text.secondary">
              {t('incomeSources.lastPaycheck', { date: date(summary.last.pay_date), amount: money(summary.last.received) })}
            </Typography>
            <PaycheckStatusChip paycheck={summary.last} />
          </Stack>
        ) : (
          <Typography variant="body2" color="text.secondary">{t('incomeSources.noPaychecksYet')}</Typography>
        )}
        {hasRules && pendingTotal > 0 && (
          <Typography variant="body2" color="text.secondary" data-testid="income-source-pending">
            {t('incomeSources.pendingSummary', { amount: money(pendingTotal) })}
          </Typography>
        )}
        {summary && summary.extraCount > 0 && (
          <Typography variant="body2" color="text.secondary">
            {t('incomeSources.extraSummary', { count: summary.extraCount, amount: money(summary.extraTotal) })}
          </Typography>
        )}
        {summary && summary.missingCount > 0 && (
          <Typography variant="body2" color="warning.main">
            {t('incomeSources.missingSummary', { count: summary.missingCount })}
          </Typography>
        )}
        {summary?.suggestedAmount != null && (
          <Stack direction="row" spacing={1} alignItems="center" useFlexGap flexWrap="wrap" data-testid="income-source-suggestion">
            <Typography variant="body2" color="info.main">
              {t('incomeSources.suggestion', { amount: money(summary.suggestedAmount) })}
            </Typography>
            <Button
              size="small"
              onClick={() => {
                onUpdateAmount(source.id, summary.suggestedAmount!).catch((error) => {
                  log.error('Updating the expected pay failed', { operation: 'updateIncomeSourceAmount', error });
                });
              }}
            >
              {t('incomeSources.suggestionAction')}
            </Button>
          </Stack>
        )}
      </Stack>
    );
  };

  return (
    <Paper sx={{ p: 3 }}>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 2, mb: 2 }}>
        <Typography variant="h6">{t('incomeSources.title')}</Typography>
        <Button size="small" startIcon={<Add />} onClick={() => { setEditingSource(null); setDialogOpen(true); }}>{t('common:actions.add')}</Button>
      </Box>
      <Stack spacing={2}>
        {sources.map((source) => (
          <Box key={source.id} sx={{ display: 'flex', justifyContent: 'space-between', gap: 2, alignItems: 'flex-start' }} data-testid="income-source-row">
            <Box sx={{ minWidth: 0 }}>
              <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 0.25 }}>
                <Typography variant="body2" fontWeight={700} noWrap>{source.name}</Typography>
                {source.is_active !== 1 && <Chip label={t('common:status.inactive')} size="small" />}
              </Stack>
              <Typography variant="body2" color="text.secondary" noWrap>
                {t('incomeSources.user', { name: source.user_display_name || source.owner_display_name || t('incomeSources.unassigned') })}
              </Typography>
              {source.kind === 'linked_account' ? (
                <Stack spacing={0.25}>
                  <Typography variant="body2" color="text.secondary" noWrap>
                    {t('incomeSources.linkedAccount', {
                      name: accountLabelText(accountLabels, source.account_id, source.account_name) || t('incomeSources.unknownAccount'),
                    })}
                  </Typography>
                  {source.amount != null && (
                    <Typography variant="body2" color="text.secondary">
                      {t('incomeSources.expectedSummary', {
                        amount: formatCurrency(source.amount),
                        frequency: frequencyWord(source.frequency, 'monthly'),
                        monthly: formatCurrency(monthlyEquivalent(source)),
                      })}
                    </Typography>
                  )}
                </Stack>
              ) : renderSalaryDetails(source)}
            </Box>
            <Box sx={{ display: 'flex', gap: 0.5, flexShrink: 0 }}>
              {source.kind === 'recurring_salary' && (
                <Tooltip title={t('incomeSources.paychecksTooltip')}>
                  <IconButton size="small" aria-label={t('incomeSources.paychecksTooltip')} onClick={() => setHistorySource(source)} data-testid="income-source-paychecks">
                    <ReceiptLong fontSize="small" />
                  </IconButton>
                </Tooltip>
              )}
              <Tooltip title={t('incomeSources.editTooltip')}>
                <IconButton size="small" aria-label={t('incomeSources.editTooltip')} onClick={() => { setEditingSource(source); setDialogOpen(true); }}>
                  <Edit fontSize="small" />
                </IconButton>
              </Tooltip>
              <Tooltip title={t('incomeSources.deleteTooltip')}>
                <IconButton size="small" color="error" aria-label={t('incomeSources.deleteTooltip')} onClick={() => setDeletingSource(source)}>
                  <Delete fontSize="small" />
                </IconButton>
              </Tooltip>
            </Box>
          </Box>
        ))}
        {sources.length === 0 && <Typography variant="body2" color="text.secondary">{t('incomeSources.empty')}</Typography>}
      </Stack>

      <IncomeSourceDialog
        open={dialogOpen}
        source={editingSource}
        accounts={accounts}
        users={users}
        accountLabels={accountLabels}
        onClose={() => setDialogOpen(false)}
        onSave={async (input) => {
          if (editingSource) await onUpdate(editingSource.id, input);
          else await onAdd(input);
        }}
        previewMatches={previewMatches}
        detectPayroll={detectPayroll}
      />

      <PaycheckHistoryDialog
        source={historySource}
        accountLabels={accountLabels}
        onClose={() => setHistorySource(null)}
        getPaychecks={getPaychecks}
        setPaycheckKind={setPaycheckKind}
        excludeDeposit={excludeDeposit}
      />

      <Dialog open={deletingSource != null} onClose={() => setDeletingSource(null)} maxWidth="xs" fullWidth>
        <DialogTitle>{t('incomeSources.deleteConfirm.title', { name: deletingSource?.name ?? '' })}</DialogTitle>
        <DialogContent>
          <DialogContentText>{t('incomeSources.deleteConfirm.body')}</DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeletingSource(null)}>{t('common:actions.cancel')}</Button>
          <Button
            color="error"
            variant="contained"
            onClick={() => {
              const target = deletingSource;
              setDeletingSource(null);
              if (target) void onDelete(target.id);
            }}
          >
            {t('common:actions.delete')}
          </Button>
        </DialogActions>
      </Dialog>
    </Paper>
  );
}
