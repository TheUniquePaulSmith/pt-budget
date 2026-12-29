'use client';

/**
 * W-2s per person on the Budget page: what each one leads to as take-home
 * pay, next to the paychecks that arrived that year (src/lib/w2Income.ts).
 */

import React, { useEffect, useMemo, useState } from 'react';
import { Add, Delete, Edit } from '@mui/icons-material';
import {
  Alert,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  IconButton,
  MenuItem,
  Paper,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import { useTranslation } from 'react-i18next';

import { useW2Slice } from '@/contexts/useDatabaseSlices';
import { useFormatters } from '@/contexts/useFormatters';
import { todayLocalISO } from '@/lib/dateOnly';
import { logger } from '@/lib/logging';
import type { W2Comparison, W2Overview, W2Status } from '@/lib/w2Income';
import type { IncomeSource, W2Statement } from '@/types/database';

import { W2Dialog } from './W2Dialog';

const log = logger.child({ component: 'W2Section' });

const STATUS_COLOR: Record<W2Status, 'success' | 'warning' | 'default'> = {
  matches: 'success',
  below: 'warning',
  above: 'warning',
  noPay: 'default',
  unlinked: 'default',
};

export interface W2SectionProps {
  sources: IncomeSource[];
  /** Changes when the page linked paychecks to their sources again. */
  syncKey: number;
}

export function W2Section({ sources, syncKey }: W2SectionProps) {
  const { t } = useTranslation(['budget', 'common']);
  const { money } = useFormatters();
  const { users, dataVersion, getW2s, getW2Overview, saveW2, deleteW2 } = useW2Slice();
  const thisYear = Number(todayLocalISO().slice(0, 4));

  const [w2s, setW2s] = useState<W2Statement[] | null>(null);
  /** The user's choice; until then the newest year with a W-2. */
  const [chosenYear, setChosenYear] = useState<number | null>(null);
  const [overview, setOverview] = useState<W2Overview | null>(null);
  const [failed, setFailed] = useState(false);
  const [dialog, setDialog] = useState<{ w2: W2Statement | null } | null>(null);
  const [deleting, setDeleting] = useState<W2Statement | null>(null);

  const years = useMemo(() => [...new Set((w2s ?? []).map((w2) => w2.year))].sort((a, b) => b - a), [w2s]);
  // W-2s come in January for the year before.
  const year = chosenYear != null && years.includes(chosenYear) ? chosenYear : years[0] ?? thisYear - 1;

  useEffect(() => {
    let cancelled = false;
    getW2s()
      .then((rows) => { if (!cancelled) { setW2s(rows); setFailed(false); } })
      .catch((error) => {
        log.error('Loading the W-2s failed', { operation: 'getW2s', error });
        if (!cancelled) setFailed(true);
      });
    return () => { cancelled = true; };
  }, [dataVersion, getW2s]);

  useEffect(() => {
    if (!w2s?.length) {
      setOverview(null);
      return;
    }
    let cancelled = false;
    getW2Overview(year)
      .then((next) => { if (!cancelled) setOverview(next); })
      .catch((error) => {
        log.error('Comparing the W-2s failed', { operation: 'getW2Overview', error });
        if (!cancelled) setFailed(true);
      });
    return () => { cancelled = true; };
  }, [w2s, year, syncKey, getW2Overview]);

  const signed = (value: number) => `${value > 0 ? '+' : ''}${money(value)}`;

  const figures = (row: Pick<W2Comparison, 'takeHome' | 'received' | 'estimated' | 'difference'>) => (
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr 1fr', sm: 'repeat(4, 1fr)' }, gap: 1, mt: 1 }}>
      {([
        [t('w2.takeHome'), money(row.takeHome)],
        [t('w2.received'), money(row.received)],
        [t('w2.estimated'), money(row.estimated)],
        [t('w2.difference'), row.difference == null ? '—' : signed(row.difference)],
      ] as const).map(([label, value]) => (
        <Box key={label}>
          <Typography variant="caption" color="text.secondary" component="div">{label}</Typography>
          <Typography variant="body2" sx={{ fontVariantNumeric: 'tabular-nums' }}>{value}</Typography>
        </Box>
      ))}
    </Box>
  );

  const rows = overview?.rows ?? [];

  return (
    <Paper sx={{ p: 3 }} data-testid="w2-section">
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 2, flexWrap: 'wrap', mb: 1 }}>
        <Typography variant="h6">{t('w2.title')}</Typography>
        <Stack direction="row" spacing={1} alignItems="center">
          {years.length > 0 && (
            <TextField select size="small" label={t('w2.year')} value={year} onChange={(event) => setChosenYear(Number(event.target.value))} sx={{ minWidth: 100 }}>
              {years.map((option) => <MenuItem key={option} value={option}>{String(option)}</MenuItem>)}
            </TextField>
          )}
          <Button size="small" startIcon={<Add />} onClick={() => setDialog({ w2: null })} data-testid="w2-add">{t('w2.add')}</Button>
        </Stack>
      </Box>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>{t('w2.description')}</Typography>
      {failed && <Alert severity="error" sx={{ mb: 2 }}>{t('w2.loadFailed')}</Alert>}
      {w2s?.length === 0 && <Typography variant="body2" color="text.secondary">{t('w2.empty')}</Typography>}

      <Stack spacing={2}>
        {rows.map((row) => (
          <Box key={row.w2.id} sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 2 }} data-testid="w2-row" data-status={row.status}>
            <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 1 }}>
              <Box sx={{ minWidth: 0 }}>
                <Typography variant="body2" fontWeight={700} sx={{ overflowWrap: 'anywhere' }}>
                  {row.w2.user_display_name ?? t('incomeSources.unassigned')} · {row.w2.employer_name}
                </Typography>
                <Chip size="small" variant="outlined" color={STATUS_COLOR[row.status]} label={t(`w2.status.${row.status}`)} sx={{ mt: 0.5 }} />
              </Box>
              <Box sx={{ display: 'flex', flexShrink: 0 }}>
                <Tooltip title={t('w2.editTitle')}>
                  <IconButton size="small" aria-label={t('w2.editNamed', { name: row.w2.employer_name })} onClick={() => setDialog({ w2: row.w2 })}>
                    <Edit fontSize="small" />
                  </IconButton>
                </Tooltip>
                <Tooltip title={t('w2.deleteTitle')}>
                  <IconButton size="small" color="error" aria-label={t('w2.deleteNamed', { name: row.w2.employer_name })} onClick={() => setDeleting(row.w2)}>
                    <Delete fontSize="small" />
                  </IconButton>
                </Tooltip>
              </Box>
            </Box>
            {figures(row)}
            {row.status !== 'matches' && (
              <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>{t(`w2.hint.${row.status}`)}</Typography>
            )}
          </Box>
        ))}
        {overview && overview.totals.compared > 1 && (
          <Box sx={{ px: 2 }} data-testid="w2-totals">
            <Typography variant="body2" fontWeight={700}>{t('w2.household')}</Typography>
            {figures(overview.totals)}
          </Box>
        )}
        {overview && overview.totals.compared > 0 && (
          <Typography variant="body2" color="text.secondary" sx={{ px: 2 }} data-testid="w2-other-income">
            {t('w2.otherIncome', { year: String(overview.year), amount: money(overview.otherIncome) })}
          </Typography>
        )}
      </Stack>

      {dialog && (
        <W2Dialog
          w2={dialog.w2}
          year={year}
          users={users}
          sources={sources}
          onSave={async (input) => {
            await saveW2(input, dialog.w2?.id ?? null);
            setChosenYear(input.year);
          }}
          onClose={() => setDialog(null)}
        />
      )}
      <Dialog open={deleting != null} onClose={() => setDeleting(null)} maxWidth="xs" fullWidth>
        <DialogTitle>{t('w2.deleteTitle')}</DialogTitle>
        <DialogContent>
          <DialogContentText>
            {t('w2.deleteBody', { name: deleting?.employer_name ?? '', year: String(deleting?.year ?? '') })}
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleting(null)}>{t('common:actions.cancel')}</Button>
          <Button
            color="error"
            variant="contained"
            onClick={() => {
              const target = deleting;
              setDeleting(null);
              if (target) {
                deleteW2(target.id).catch((error) => {
                  log.error('Deleting the W-2 failed', { operation: 'deleteW2', error });
                  setFailed(true);
                });
              }
            }}
          >
            {t('common:actions.delete')}
          </Button>
        </DialogActions>
      </Dialog>
    </Paper>
  );
}
