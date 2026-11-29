'use client';

import { Chip } from '@mui/material';
import { useTranslation } from 'react-i18next';

import { useFormatters } from '@/contexts/useFormatters';
import type { IncomePaycheck } from '@/types/incomeSources';

const COLORS = {
  as_expected: 'success',
  above: 'info',
  below: 'warning',
  extra: 'secondary',
  missing: 'error',
} as const;

/** How a paycheck compared with the expected net pay. */
export function PaycheckStatusChip({ paycheck }: { paycheck: Pick<IncomePaycheck, 'status' | 'difference' | 'kind'> }) {
  const { t } = useTranslation('budget');
  const { money } = useFormatters();
  const label = paycheck.status === 'above' || paycheck.status === 'below'
    ? t(`incomeSources.paycheckStatus.${paycheck.status}`, { amount: money(Math.abs(paycheck.difference ?? 0)) })
    : paycheck.status === 'extra'
      ? t(`incomeSources.history.kindOption.${paycheck.kind}`)
      : t(`incomeSources.paycheckStatus.${paycheck.status}`);
  return <Chip size="small" variant="outlined" color={COLORS[paycheck.status]} label={label} data-testid={`paycheck-status-${paycheck.status}`} />;
}
