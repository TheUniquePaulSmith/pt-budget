'use client';

/** Adds or changes one W-2: the boxes that say what was earned and withheld, nothing that identifies the person. */

import React, { useMemo, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  MenuItem,
  TextField,
  Typography,
} from '@mui/material';
import { useTranslation } from 'react-i18next';

import { AmountField } from '@/components/common/Form';
import { useFormatters } from '@/contexts/useFormatters';
import { todayLocalISO } from '@/lib/dateOnly';
import { logger } from '@/lib/logging';
import { isW2Error, validateW2, W2_DEDUCTION_FIELDS, w2TakeHome, type W2DeductionField } from '@/lib/w2Income';
import type { IncomeSource, User, W2Input, W2Statement } from '@/types/database';

const log = logger.child({ component: 'W2Dialog' });

export interface W2DialogProps {
  /** The W-2 to change, or null for a new one. */
  w2: W2Statement | null;
  /** The year a new one starts with. */
  year: number;
  users: User[];
  sources: IncomeSource[];
  onSave: (input: W2Input) => Promise<void>;
  onClose: () => void;
}

const YEARS_BACK = 10;
const text = (value: number | undefined) => (value ? String(value) : '');
const amount = (value: string) => (value.trim() === '' ? 0 : Number(value));

export function W2Dialog({ w2, year, users, sources, onSave, onClose }: W2DialogProps) {
  const { t } = useTranslation(['budget', 'common']);
  const { money } = useFormatters();
  const today = todayLocalISO();
  const [userId, setUserId] = useState<number | ''>(w2?.user_id ?? (users.length === 1 ? users[0].id : ''));
  const [taxYear, setTaxYear] = useState(w2?.year ?? year);
  const [sourceId, setSourceId] = useState<number | ''>(w2?.income_source_id ?? '');
  const [employer, setEmployer] = useState(w2?.employer_name ?? '');
  const [wages, setWages] = useState(text(w2?.wages));
  const [deductions, setDeductions] = useState(
    () => Object.fromEntries(W2_DEDUCTION_FIELDS.map((field) => [field, text(w2?.[field])])) as Record<W2DeductionField, string>
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const years = useMemo(() => {
    const current = Number(today.slice(0, 4));
    const list = Array.from({ length: YEARS_BACK }, (_, index) => current - index);
    return list.includes(taxYear) ? list : [...list, taxYear].sort((a, b) => b - a);
  }, [taxYear, today]);
  // Only a salary has paychecks to compare with.
  const salaries = sources.filter((source) => source.kind === 'recurring_salary');

  const input: W2Input = {
    user_id: userId === '' ? null : userId,
    income_source_id: sourceId === '' ? null : sourceId,
    year: taxYear,
    employer_name: employer.trim(),
    wages: wages.trim() === '' ? NaN : Number(wages),
    ...(Object.fromEntries(W2_DEDUCTION_FIELDS.map((field) => [field, amount(deductions[field])])) as Record<W2DeductionField, number>),
  };
  const takeHome = Number.isFinite(input.wages) ? w2TakeHome(input) : null;

  const pickSource = (value: string) => {
    const next = value === '' ? '' : Number(value);
    setSourceId(next);
    const source = salaries.find((candidate) => candidate.id === next);
    if (!source) return;
    // The source usually knows both already.
    if (!employer.trim()) setEmployer(source.employer_name || source.name);
    if (userId === '' && source.user_id != null) setUserId(source.user_id);
  };

  const save = async () => {
    const problem = validateW2(input, today);
    if (problem) return setError(t(`w2.errors.${problem}`));
    setSaving(true);
    setError(null);
    try {
      await onSave(input);
      onClose();
    } catch (saveError) {
      const code = saveError instanceof Error ? saveError.message : null;
      if (!isW2Error(code)) log.warn('Saving the W-2 failed', { operation: 'saveW2', error: saveError });
      setError(isW2Error(code) ? t(`w2.errors.${code}`) : t('w2.errors.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const grid = { display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 2 };

  return (
    <Dialog open onClose={() => (saving ? undefined : onClose())} maxWidth="sm" fullWidth data-testid="w2-dialog">
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <DialogTitle>{w2 ? t('w2.editTitle') : t('w2.addTitle')}</DialogTitle>
        <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <DialogContentText>{t('w2.formHelp')}</DialogContentText>
          {error && <Alert severity="error" data-testid="w2-error">{error}</Alert>}
          <Box sx={grid}>
            <TextField
              select
              label={t('w2.source')}
              value={sourceId}
              onChange={(event) => pickSource(String(event.target.value))}
              helperText={salaries.length === 0 ? t('w2.noSources') : t('w2.sourceHelp')}
              slotProps={{ inputLabel: { shrink: true }, select: { displayEmpty: true } }}
              sx={{ gridColumn: '1 / -1' }}
            >
              <MenuItem value="">{t('w2.noSource')}</MenuItem>
              {salaries.map((source) => <MenuItem key={source.id} value={source.id}>{source.name}</MenuItem>)}
            </TextField>
            <TextField select required label={t('w2.person')} value={userId} onChange={(event) => setUserId(Number(event.target.value))}>
              {users.map((user) => <MenuItem key={user.id} value={user.id}>{user.display_name}</MenuItem>)}
            </TextField>
            <TextField select required label={t('w2.year')} value={taxYear} onChange={(event) => setTaxYear(Number(event.target.value))}>
              {years.map((option) => <MenuItem key={option} value={option}>{String(option)}</MenuItem>)}
            </TextField>
            <TextField required label={t('w2.employer')} value={employer} onChange={(event) => setEmployer(event.target.value)} />
            <AmountField required label={t('w2.wages')} value={wages} onValueChange={setWages} slotProps={{ htmlInput: { 'data-testid': 'w2-wages' } }} />
            {W2_DEDUCTION_FIELDS.map((field) => (
              <AmountField
                key={field}
                label={t(`w2.field.${field}`)}
                value={deductions[field]}
                onValueChange={(value) => setDeductions((current) => ({ ...current, [field]: value }))}
                helperText={field === 'other_deductions' ? t('w2.otherHelp') : undefined}
                sx={field === 'other_deductions' ? { gridColumn: '1 / -1' } : undefined}
                slotProps={{ htmlInput: { 'data-testid': `w2-${field}` } }}
              />
            ))}
          </Box>
          <Typography variant="body2" data-testid="w2-take-home">
            {t('w2.takeHomeResult', { amount: takeHome == null ? '—' : money(takeHome) })}
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose} disabled={saving}>{t('common:actions.cancel')}</Button>
          <Button type="submit" variant="contained" disabled={saving} data-testid="w2-save">{t('common:actions.save')}</Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
