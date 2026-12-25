'use client';

import { Add, ArrowDownward, ArrowUpward, Delete } from '@mui/icons-material';
import {
  Alert,
  Box,
  Button,
  Chip,
  FormControl,
  IconButton,
  InputAdornment,
  InputLabel,
  MenuItem,
  Select,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import { useTranslation } from 'react-i18next';

import AccountOptionContent from '@/components/accounts/AccountOptionContent';
import type { AccountLabels } from '@/lib/accountLabels';
import { useFormatters } from '@/contexts/useFormatters';
import { allocatePaycheck, type SplitValidationCode } from '@/lib/incomeMatching';
import type { Account, IncomeSplitAllocation } from '@/types/database';
import { AmountField } from '@/components/common/Form';

/** A split line as the form holds it: '' = no account chosen yet, 'untracked' = an account the app does not track. */
export interface SplitDraft {
  key: string;
  account: number | '' | 'untracked';
  allocation: IncomeSplitAllocation;
  value: string;
}

export type SplitDraftError = SplitValidationCode | 'missingAccount';

const ALLOCATIONS: IncomeSplitAllocation[] = ['fixed', 'percent', 'remainder'];

let draftCounter = 0;
export function newSplitDraft(partial: Partial<Omit<SplitDraft, 'key'>> = {}): SplitDraft {
  draftCounter += 1;
  return { key: `split-${draftCounter}`, account: '', allocation: 'fixed', value: '', ...partial };
}

interface DepositSplitsEditorProps {
  splits: SplitDraft[];
  onChange: (splits: SplitDraft[]) => void;
  accounts: Account[];
  accountLabels: AccountLabels;
  /** The expected net pay, for the "On a … paycheck" preview. */
  netPay: number | null;
  errors: SplitDraftError[];
}

/**
 * The direct-deposit split of a salary: ordered lines of a fixed amount, a
 * percent of the net pay or the remainder, each to an account. Lines apply
 * top to bottom, the remainder gets what is left.
 */
export function DepositSplitsEditor({ splits, onChange, accounts, accountLabels, netPay, errors }: DepositSplitsEditorProps) {
  const { t } = useTranslation(['budget', 'common']);
  const { money } = useFormatters();

  const update = (index: number, patch: Partial<SplitDraft>) => {
    onChange(splits.map((split, position) => (position === index ? { ...split, ...patch } : split)));
  };
  const move = (index: number, offset: number) => {
    const next = [...splits];
    const [moved] = next.splice(index, 1);
    next.splice(index + offset, 0, moved);
    onChange(next);
  };
  const add = () => {
    // The first line takes the rest of the pay; later ones usually take a set amount.
    const hasRemainder = splits.some((split) => split.allocation === 'remainder');
    onChange([...splits, newSplitDraft({ allocation: hasRemainder ? 'fixed' : 'remainder' })]);
  };

  const accountName = (account: SplitDraft['account']) => (
    account === 'untracked'
      ? t('incomeSources.splits.untracked')
      : account === ''
        ? t('incomeSources.splits.noAccount')
        : accountLabels.get(account)?.text ?? t('incomeSources.unknownAccount')
  );

  const preview = netPay != null && netPay > 0 && errors.length === 0 && splits.length > 0
    ? allocatePaycheck(netPay, splits.map((split) => ({ account_id: null, allocation: split.allocation, value: split.value === '' ? null : Number(split.value) })))
    : null;

  return (
    <Stack spacing={1.5} data-testid="income-splits">
      <Box>
        <Typography variant="subtitle2">{t('incomeSources.splits.title')}</Typography>
        <Typography variant="body2" color="text.secondary">{t('incomeSources.splits.help')}</Typography>
      </Box>
      {splits.length === 0 && (
        <Typography variant="body2" color="text.secondary">{t('incomeSources.splits.empty')}</Typography>
      )}
      {splits.map((split, index) => (
        <Stack
          key={split.key}
          direction={{ xs: 'column', sm: 'row' }}
          spacing={1}
          alignItems={{ xs: 'stretch', sm: 'center' }}
          data-testid="income-split-row"
        >
          <FormControl size="small" sx={{ flex: 2, minWidth: 0 }}>
            <InputLabel>{t('common:fields.account')}</InputLabel>
            <Select<SplitDraft['account']>
              value={split.account}
              label={t('common:fields.account')}
              onChange={(event) => {
                const value = event.target.value;
                update(index, { account: value === 'untracked' || value === '' ? value : Number(value) });
              }}
              renderValue={(value) => accountName(value)}
              inputProps={{ 'data-testid': `income-split-account-${index}` }}
            >
              {accounts.map((account) => (
                <MenuItem key={account.id} value={account.id}>
                  <AccountOptionContent label={accountLabels.get(account.id)} fallback={account.name} />
                </MenuItem>
              ))}
              <MenuItem value="untracked">{t('incomeSources.splits.untracked')}</MenuItem>
            </Select>
          </FormControl>
          <FormControl size="small" sx={{ flex: 1.4, minWidth: 0 }}>
            <InputLabel>{t('incomeSources.splits.allocation')}</InputLabel>
            <Select<IncomeSplitAllocation>
              value={split.allocation}
              label={t('incomeSources.splits.allocation')}
              onChange={(event) => update(index, { allocation: event.target.value as IncomeSplitAllocation })}
              inputProps={{ 'data-testid': `income-split-allocation-${index}` }}
            >
              {ALLOCATIONS.map((allocation) => (
                <MenuItem key={allocation} value={allocation}>{t(`incomeSources.splits.allocationOption.${allocation}`)}</MenuItem>
              ))}
            </Select>
          </FormControl>
          {split.allocation === 'fixed' ? (
            <AmountField
              size="small"
              label={t('common:fields.amount')}
              value={split.value}
              onValueChange={(value) => update(index, { value })}
              sx={{ flex: 1, minWidth: 0 }}
              slotProps={{ htmlInput: { 'data-testid': `income-split-value-${index}` } }}
            />
          ) : split.allocation === 'percent' ? (
            <TextField
              size="small"
              type="number"
              label={t('incomeSources.splits.percent')}
              value={split.value}
              onChange={(event) => update(index, { value: event.target.value })}
              sx={{ flex: 1, minWidth: 0 }}
              slotProps={{
                htmlInput: { min: 0, step: 0.1, 'data-testid': `income-split-value-${index}` },
                input: { endAdornment: <InputAdornment position="end">%</InputAdornment> },
              }}
            />
          ) : (
            <Typography variant="body2" color="text.secondary" sx={{ flex: 1, minWidth: 0 }}>
              {t('incomeSources.splits.remainderHint')}
            </Typography>
          )}
          <Box sx={{ display: 'flex', flexShrink: 0, justifyContent: 'flex-end' }}>
            <Tooltip title={t('incomeSources.splits.moveUp')}>
              <span>
                <IconButton size="small" aria-label={t('incomeSources.splits.moveUp')} disabled={index === 0} onClick={() => move(index, -1)}>
                  <ArrowUpward fontSize="small" />
                </IconButton>
              </span>
            </Tooltip>
            <Tooltip title={t('incomeSources.splits.moveDown')}>
              <span>
                <IconButton size="small" aria-label={t('incomeSources.splits.moveDown')} disabled={index === splits.length - 1} onClick={() => move(index, 1)}>
                  <ArrowDownward fontSize="small" />
                </IconButton>
              </span>
            </Tooltip>
            <Tooltip title={t('incomeSources.splits.remove')}>
              <IconButton size="small" aria-label={t('incomeSources.splits.remove')} onClick={() => onChange(splits.filter((_, position) => position !== index))}>
                <Delete fontSize="small" />
              </IconButton>
            </Tooltip>
          </Box>
        </Stack>
      ))}
      <Box>
        <Button size="small" startIcon={<Add />} onClick={add} data-testid="income-split-add">{t('incomeSources.splits.add')}</Button>
      </Box>
      {errors.length > 0 && (
        <Alert severity="warning" data-testid="income-split-errors">
          {errors.map((code) => <div key={code}>{t(`incomeSources.splits.errors.${code}`)}</div>)}
        </Alert>
      )}
      {preview && netPay != null && (
        <Box data-testid="income-split-preview">
          <Typography variant="body2" color="text.secondary" sx={{ mb: 0.5 }}>
            {t('incomeSources.splits.preview', { amount: money(netPay) })}
          </Typography>
          <Stack direction="row" spacing={0.5} useFlexGap flexWrap="wrap">
            {splits.map((split, index) => (
              <Chip key={split.key} size="small" variant="outlined" label={t('incomeSources.splits.previewPart', { amount: money(preview[index]), account: accountName(split.account) })} />
            ))}
          </Stack>
        </Box>
      )}
    </Stack>
  );
}
