'use client';

import { Box, Button, Chip, Paper, Stack, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';

import { useFormatters } from '@/contexts/useFormatters';
import { accountLabelText, type AccountLabels } from '@/lib/accountLabels';
import type { DetectedPayroll } from '@/types/incomeSources';

interface PayrollDetectPanelProps {
  candidates: DetectedPayroll[] | null;
  searching: boolean;
  accountLabels: AccountLabels;
  onUse: (candidate: DetectedPayroll) => void;
}

/**
 * What "Find my paychecks" found: up to three payroll-looking deposit
 * families, each with how often it was paid, its usual total and the
 * accounts it went to. "Use this" fills the form; nothing is saved yet.
 */
export function PayrollDetectPanel({ candidates, searching, accountLabels, onUse }: PayrollDetectPanelProps) {
  const { t } = useTranslation('budget');
  const { money, date, percent } = useFormatters();

  if (searching) {
    return <Typography variant="body2" color="text.secondary">{t('incomeSources.detect.searching')}</Typography>;
  }
  if (candidates == null) return null;
  if (candidates.length === 0) {
    return <Typography variant="body2" color="text.secondary" data-testid="payroll-detect-none">{t('incomeSources.detect.none')}</Typography>;
  }

  return (
    <Stack spacing={1} data-testid="payroll-detect-results">
      <Typography variant="subtitle2">{t('incomeSources.detect.title')}</Typography>
      {candidates.map((candidate) => {
        const seen = candidate.frequency
          ? t('incomeSources.detect.seen', {
              count: candidate.occurrences,
              frequency: t(`incomeSources.frequency.${candidate.frequency}`),
              amount: money(candidate.typicalNet),
            })
          : t('incomeSources.detect.seenNoFrequency', { count: candidate.occurrences, amount: money(candidate.typicalNet) });
        return (
          <Paper key={`${candidate.match_type}:${candidate.pattern}`} variant="outlined" sx={{ p: 1.5 }} data-testid="payroll-detect-candidate">
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} justifyContent="space-between" alignItems={{ sm: 'flex-start' }}>
              <Box sx={{ minWidth: 0 }}>
                <Stack direction="row" spacing={1} alignItems="center" useFlexGap flexWrap="wrap">
                  <Typography variant="body2" fontWeight={700} sx={{ wordBreak: 'break-word' }}>{candidate.pattern}</Typography>
                  {candidate.employerMatched && <Chip size="small" color="success" variant="outlined" label={t('incomeSources.detect.employerMatched')} />}
                </Stack>
                <Typography variant="body2" color="text.secondary">{seen}</Typography>
                <Typography variant="body2" color="text.secondary">
                  {t('incomeSources.detect.lastSeen', { date: date(candidate.lastDate) })}
                </Typography>
                <Stack direction="row" spacing={0.5} useFlexGap flexWrap="wrap" sx={{ mt: 0.5 }}>
                  {candidate.splits.map((split) => {
                    const account = accountLabelText(accountLabels, split.account_id, '') || t('incomeSources.unknownAccount');
                    const label = split.allocation === 'fixed'
                      ? t('incomeSources.splits.summaryFixed', { amount: money(Number(split.value)), account })
                      : split.allocation === 'percent'
                        ? t('incomeSources.splits.summaryPercent', { percent: percent(split.value, { fromPercent: true, maximumFractionDigits: 2 }), account })
                        : t('incomeSources.splits.summaryRemainder', { account });
                    return <Chip key={`${split.allocation}:${split.account_id}`} size="small" label={label} />;
                  })}
                </Stack>
              </Box>
              <Button size="small" variant="outlined" onClick={() => onUse(candidate)} sx={{ flexShrink: 0 }} data-testid="payroll-detect-use">
                {t('incomeSources.detect.use')}
              </Button>
            </Stack>
          </Paper>
        );
      })}
    </Stack>
  );
}
