'use client';

import { useCallback, useEffect, useState } from 'react';
import { LinkOff } from '@mui/icons-material';
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  IconButton,
  MenuItem,
  Paper,
  Select,
  Stack,
  Tooltip,
  Typography,
} from '@mui/material';
import { useTranslation } from 'react-i18next';

import { useFormatters } from '@/contexts/useFormatters';
import { accountLabelText, type AccountLabels } from '@/lib/accountLabels';
import { logger } from '@/lib/logging';
import type { IncomeDepositKind, IncomeSource } from '@/types/database';
import type { IncomePaycheck } from '@/types/incomeSources';

import { PaycheckStatusChip } from './PaycheckStatusChip';

const log = logger.child({ component: 'PaycheckHistoryDialog' });

const KINDS: IncomeDepositKind[] = ['regular', 'bonus', 'reimbursement', 'other'];

export interface PaycheckHistoryDialogProps {
  source: IncomeSource | null;
  accountLabels: AccountLabels;
  onClose: () => void;
  getPaychecks: (source: IncomeSource) => Promise<IncomePaycheck[]>;
  setPaycheckKind: (sourceId: number, payDate: string, fromKind: IncomeDepositKind, toKind: IncomeDepositKind) => Promise<void>;
  excludeDeposit: (transactionId: number) => Promise<void>;
}

/**
 * The paychecks matched to a salary source, newest first: each payday's
 * deposits across the split accounts, compared with the expected net pay,
 * with the missed paydays. A share that goes to an account not in this app,
 * or to an account whose data ends before the payday, is listed and left
 * out of the comparison. The user can say what a paycheck was (a bonus is
 * extra pay, not a raise) or take a deposit that is not this pay off it.
 */
export function PaycheckHistoryDialog({ source, accountLabels, onClose, getPaychecks, setPaycheckKind, excludeDeposit }: PaycheckHistoryDialogProps) {
  const { t } = useTranslation(['budget', 'common']);
  const { money, date } = useFormatters();
  const [paychecks, setPaychecks] = useState<IncomePaycheck[] | null>(null);
  const [error, setError] = useState(false);
  const [actionFailed, setActionFailed] = useState(false);

  const load = useCallback(async (target: IncomeSource) => {
    try {
      setPaychecks(await getPaychecks(target));
      setError(false);
    } catch (loadError) {
      log.error('Failed to load paychecks', { operation: 'getPaychecks', error: loadError });
      setError(true);
    }
  }, [getPaychecks]);

  useEffect(() => {
    setPaychecks(null);
    if (source) void load(source);
  }, [load, source]);

  const runAction = async (operation: string, action: () => Promise<void>) => {
    if (!source) return;
    setActionFailed(false);
    try {
      await action();
    } catch (actionError) {
      log.error('Paycheck change failed', { operation, error: actionError });
      setActionFailed(true);
    }
    await load(source);
  };

  const changeKind = (paycheck: IncomePaycheck, kind: IncomeDepositKind) => {
    if (!source || kind === paycheck.kind) return Promise.resolve();
    return runAction('setPaycheckKind', () => setPaycheckKind(source.id, paycheck.pay_date, paycheck.kind, kind));
  };

  const removeDeposit = (transactionId: number) => runAction('excludeDeposit', () => excludeDeposit(transactionId));

  return (
    <Dialog open={source != null} onClose={onClose} maxWidth="md" fullWidth>
      <DialogTitle>{t('incomeSources.history.title', { name: source?.name ?? '' })}</DialogTitle>
      <DialogContent>
        {error && <Alert severity="error" sx={{ mb: 2 }}>{t('incomeSources.history.loadFailed')}</Alert>}
        {actionFailed && <Alert severity="error" sx={{ mb: 2 }}>{t('incomeSources.history.actionFailed')}</Alert>}
        {paychecks == null && !error && <Typography variant="body2" color="text.secondary">{t('incomeSources.rules.checking')}</Typography>}
        {paychecks?.length === 0 && <Typography variant="body2" color="text.secondary">{t('incomeSources.history.empty')}</Typography>}
        <Stack spacing={1.5} data-testid="paycheck-history">
          {paychecks?.map((paycheck) => (
            <Paper key={`${paycheck.pay_date}:${paycheck.kind}:${paycheck.status}`} variant="outlined" sx={{ p: 1.5 }} data-testid="paycheck-row">
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} justifyContent="space-between" alignItems={{ sm: 'flex-start' }}>
                <Box sx={{ minWidth: 0 }}>
                  <Stack direction="row" spacing={1} alignItems="center" useFlexGap flexWrap="wrap">
                    <Typography variant="body2" fontWeight={700}>{date(paycheck.pay_date)}</Typography>
                    <PaycheckStatusChip paycheck={paycheck} />
                    {paycheck.status !== 'missing' && (
                      <Typography variant="body2" fontWeight={600}>{money(paycheck.received)}</Typography>
                    )}
                  </Stack>
                  {paycheck.expected != null && paycheck.status !== 'missing' && (
                    <Typography variant="body2" color="text.secondary" data-testid="paycheck-expected">
                      {paycheck.expectedCovered != null && paycheck.expectedCovered !== paycheck.expected
                        ? t('incomeSources.history.expectedOfNet', { amount: money(paycheck.expectedCovered), net: money(paycheck.expected) })
                        : t('incomeSources.history.expected', { amount: money(paycheck.expected) })}
                    </Typography>
                  )}
                  {paycheck.pending.map((share) => (
                    <Typography key={share.account_id} variant="body2" color="text.secondary" data-testid="paycheck-pending-share">
                      {share.data_through
                        ? t('incomeSources.history.pendingShare', {
                          amount: money(share.amount),
                          account: accountLabelText(accountLabels, share.account_id, t('incomeSources.unknownAccount')),
                          date: date(share.data_through),
                        })
                        : t('incomeSources.history.pendingShareNoData', {
                          amount: money(share.amount),
                          account: accountLabelText(accountLabels, share.account_id, t('incomeSources.unknownAccount')),
                        })}
                    </Typography>
                  ))}
                  {paycheck.untracked > 0 && paycheck.status !== 'missing' && (
                    <Typography variant="body2" color="text.secondary" data-testid="paycheck-untracked-share">
                      {t('incomeSources.history.untrackedShare', { amount: money(paycheck.untracked) })}
                    </Typography>
                  )}
                  {paycheck.reimbursement > 0 && (
                    <Typography variant="body2" color="text.secondary">{t('incomeSources.history.includesReimbursement', { amount: money(paycheck.reimbursement) })}</Typography>
                  )}
                  {paycheck.status === 'missing' && (
                    <Typography variant="body2" color="text.secondary">{t('incomeSources.history.missingDetail')}</Typography>
                  )}
                  {paycheck.deposits.map((deposit) => (
                    <Stack key={deposit.id} direction="row" spacing={0.5} alignItems="center">
                      <Typography variant="body2" color="text.secondary" sx={{ wordBreak: 'break-word' }}>
                        {t('incomeSources.history.deposit', {
                          amount: money(deposit.amount, deposit.account_currency),
                          account: accountLabelText(accountLabels, deposit.account_id, deposit.account_name),
                          description: deposit.description,
                        })}
                      </Typography>
                      <Tooltip title={t('incomeSources.history.removeDeposit')}>
                        <IconButton size="small" aria-label={t('incomeSources.history.removeDeposit')} onClick={() => { void removeDeposit(deposit.id); }}>
                          <LinkOff fontSize="inherit" />
                        </IconButton>
                      </Tooltip>
                    </Stack>
                  ))}
                </Box>
                {paycheck.status !== 'missing' && (
                  <FormControl size="small" sx={{ minWidth: 170, flexShrink: 0 }}>
                    <Select<IncomeDepositKind>
                      value={paycheck.kind}
                      onChange={(event) => { void changeKind(paycheck, event.target.value as IncomeDepositKind); }}
                      inputProps={{ 'aria-label': t('incomeSources.history.kind'), 'data-testid': 'paycheck-kind' }}
                    >
                      {KINDS.map((kind) => <MenuItem key={kind} value={kind}>{t(`incomeSources.history.kindOption.${kind}`)}</MenuItem>)}
                    </Select>
                  </FormControl>
                )}
              </Stack>
            </Paper>
          ))}
        </Stack>
        {paychecks && paychecks.length > 0 && (
          <Typography variant="caption" color="text.secondary" display="block" sx={{ mt: 2 }}>
            {t('incomeSources.history.kindHelp')}
          </Typography>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('common:actions.close')}</Button>
      </DialogActions>
    </Dialog>
  );
}
