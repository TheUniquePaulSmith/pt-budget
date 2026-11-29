'use client';

import { useEffect, useMemo, useState } from 'react';
import { Add, ManageSearch } from '@mui/icons-material';
import {
  Alert,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  FormControl,
  InputLabel,
  MenuItem,
  Select,
  Stack,
  Switch,
  TextField,
  Typography,
} from '@mui/material';
import { useTranslation } from 'react-i18next';

import AccountOptionContent from '@/components/accounts/AccountOptionContent';
import { useFormatters } from '@/contexts/useFormatters';
import type { IncomeMatchPreviewInput, IncomeSourceInput } from '@/contexts/useDatabaseBudgetSlice';
import { accountLabelText, type AccountLabels } from '@/lib/accountLabels';
import { orderedSplits, validateSplits } from '@/lib/incomeMatching';
import { normalizeDescription } from '@/lib/merchantMatchingService';
import { logger } from '@/lib/logging';
import type { Account, IncomeFrequency, IncomeSource, MerchantRuleMatchType, User } from '@/types/database';
import type { DetectedPayroll, DetectPayrollOptions, IncomeDepositRow } from '@/types/incomeSources';

import { DepositSplitsEditor, newSplitDraft, type SplitDraft, type SplitDraftError } from './DepositSplitsEditor';
import { PayrollDetectPanel } from './PayrollDetectPanel';

const log = logger.child({ component: 'IncomeSourceDialog' });

const FREQUENCIES: IncomeFrequency[] = ['weekly', 'biweekly', 'semi_monthly', 'monthly'];
const MATCH_TYPES: MerchantRuleMatchType[] = ['prefix', 'contains', 'exact'];
const PREVIEW_LIMIT = 6;

interface RuleDraft {
  key: string;
  pattern: string;
  match_type: MerchantRuleMatchType;
}

let ruleCounter = 0;
function newRuleDraft(pattern: string, match_type: MerchantRuleMatchType): RuleDraft {
  ruleCounter += 1;
  return { key: `rule-${ruleCounter}`, pattern, match_type };
}

export interface IncomeSourceDialogProps {
  open: boolean;
  source: IncomeSource | null;
  accounts: Account[];
  users: User[];
  accountLabels: AccountLabels;
  onClose: () => void;
  onSave: (input: IncomeSourceInput) => Promise<void>;
  previewMatches: (input: IncomeMatchPreviewInput) => Promise<IncomeDepositRow[]>;
  detectPayroll: (options: DetectPayrollOptions & { sourceId?: number | null }) => Promise<DetectedPayroll[]>;
}

/**
 * Add or edit an income source. A salary has its net pay and schedule, the
 * employer's direct-deposit split and the descriptions its deposits show on
 * statements (typed, or found with "Find my paychecks"); a linked account
 * counts every income row of one account.
 */
export function IncomeSourceDialog({
  open,
  source,
  accounts,
  users,
  accountLabels,
  onClose,
  onSave,
  previewMatches,
  detectPayroll,
}: IncomeSourceDialogProps) {
  const { t } = useTranslation(['budget', 'common']);
  const { money, date: formatDate } = useFormatters();

  const [kind, setKind] = useState<IncomeSource['kind']>('recurring_salary');
  const [name, setName] = useState('');
  const [employer, setEmployer] = useState('');
  const [accountId, setAccountId] = useState<number | ''>('');
  const [userId, setUserId] = useState<number | ''>('');
  const [amount, setAmount] = useState('');
  const [frequency, setFrequency] = useState<IncomeFrequency>('biweekly');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [notes, setNotes] = useState('');
  const [splits, setSplits] = useState<SplitDraft[]>([]);
  const [rules, setRules] = useState<RuleDraft[]>([]);
  const [patternDraft, setPatternDraft] = useState('');
  const [matchTypeDraft, setMatchTypeDraft] = useState<MerchantRuleMatchType>('prefix');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<IncomeDepositRow[] | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [candidates, setCandidates] = useState<DetectedPayroll[] | null>(null);
  const [searching, setSearching] = useState(false);

  // Load the form whenever the dialog opens.
  useEffect(() => {
    if (!open) return;
    setKind(source?.kind ?? 'recurring_salary');
    setName(source?.name ?? '');
    setEmployer(source?.employer_name ?? '');
    setAccountId(source?.account_id ?? '');
    setUserId(source?.user_id ?? '');
    setAmount(source?.amount == null ? '' : String(source.amount));
    setFrequency(source?.frequency ?? (source?.kind === 'linked_account' ? 'monthly' : 'biweekly'));
    setStartDate(source?.start_date ?? '');
    setEndDate(source?.end_date ?? '');
    setIsActive(source ? source.is_active === 1 : true);
    setNotes(source?.notes ?? '');
    setSplits(orderedSplits(source?.splits ?? []).map((split) => newSplitDraft({
      account: split.account_id ?? 'untracked',
      allocation: split.allocation,
      value: split.value == null ? '' : String(split.value),
    })));
    setRules((source?.match_rules ?? []).map((rule) => newRuleDraft(rule.pattern, rule.match_type)));
    setPatternDraft('');
    setMatchTypeDraft('prefix');
    setError(null);
    setPreview(null);
    setCandidates(null);
  }, [open, source]);

  const isSalary = kind === 'recurring_salary';
  const netPay = amount === '' ? null : Number(amount);

  const splitErrors = useMemo<SplitDraftError[]>(() => {
    const codes: SplitDraftError[] = validateSplits(splits.map((split) => ({
      account_id: null,
      allocation: split.allocation,
      value: split.value === '' ? null : Number(split.value),
    })));
    if (splits.some((split) => split.account === '')) codes.push('missingAccount');
    return codes;
  }, [splits]);

  const trackedAccountIds = useMemo(
    () => splits.map((split) => split.account).filter((account): account is number => typeof account === 'number'),
    [splits]
  );

  // Preview the deposits the descriptions would claim as they settle.
  const ruleKey = rules.map((rule) => `${rule.match_type}:${rule.pattern}`).join('|');
  const accountKey = trackedAccountIds.join(',');
  useEffect(() => {
    if (!open || !isSalary || rules.length === 0) {
      setPreview(null);
      return;
    }
    let cancelled = false;
    setPreviewing(true);
    const timer = setTimeout(() => {
      previewMatches({
        rules: rules.map(({ pattern, match_type }) => ({ pattern, match_type })),
        accountIds: trackedAccountIds,
        sourceId: source?.id ?? null,
      })
        .then((rows) => { if (!cancelled) setPreview(rows); })
        .catch((previewError) => {
          log.warn('Preview of income matches failed', { operation: 'previewMatches', error: previewError });
          if (!cancelled) setPreview(null);
        })
        .finally(() => { if (!cancelled) setPreviewing(false); });
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // ruleKey / accountKey stand for rules / trackedAccountIds.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, isSalary, ruleKey, accountKey, previewMatches, source?.id]);

  const addRule = (pattern: string, matchType: MerchantRuleMatchType) => {
    const normalized = normalizeDescription(pattern);
    if (!normalized) return;
    setRules((current) => (
      current.some((rule) => normalizeDescription(rule.pattern) === normalized && rule.match_type === matchType)
        ? current
        : [...current, newRuleDraft(normalized, matchType)]
    ));
  };

  const handleAddRule = () => {
    addRule(patternDraft, matchTypeDraft);
    setPatternDraft('');
  };

  const handleDetect = async () => {
    setSearching(true);
    try {
      setCandidates(await detectPayroll({
        employerName: employer || name || null,
        expectedNet: netPay,
        frequency: isSalary ? frequency : null,
        sourceId: source?.id ?? null,
      }));
    } catch (detectError) {
      log.warn('Payroll detection failed', { operation: 'detectPayroll', error: detectError });
      setCandidates([]);
    } finally {
      setSearching(false);
    }
  };

  const applyCandidate = (candidate: DetectedPayroll) => {
    addRule(candidate.pattern, candidate.match_type);
    if (candidate.frequency) setFrequency(candidate.frequency);
    if (amount === '') setAmount(String(candidate.typicalNet));
    if (!startDate) setStartDate(candidate.firstDate);
    if (candidate.splits.length > 0) {
      setSplits(candidate.splits.map((split) => newSplitDraft({
        account: split.account_id ?? 'untracked',
        allocation: split.allocation,
        value: split.value == null ? '' : String(split.value),
      })));
    }
    setCandidates(null);
  };

  const missingSalaryFields = isSalary && (netPay == null || !(netPay > 0));
  const canSave = !saving
    && name.trim() !== ''
    && !missingSalaryFields
    && (isSalary ? splitErrors.length === 0 : accountId !== '');

  const buildInput = (): IncomeSourceInput => ({
    name: name.trim(),
    kind,
    user_id: userId === '' ? null : Number(userId),
    account_id: isSalary ? null : Number(accountId),
    amount: amount === '' ? null : Number(amount),
    frequency: isSalary || amount !== '' ? frequency : null,
    start_date: startDate || null,
    end_date: endDate || null,
    is_active: isActive ? 1 : 0,
    notes: notes || null,
    employer_name: isSalary ? employer.trim() || null : null,
    splits: isSalary
      ? splits.map((split) => ({
          account_id: typeof split.account === 'number' ? split.account : null,
          allocation: split.allocation,
          value: split.allocation === 'remainder' || split.value === '' ? null : Number(split.value),
        }))
      : [],
    match_rules: isSalary ? rules.map(({ pattern, match_type }) => ({ pattern, match_type })) : [],
  });

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    try {
      await onSave(buildInput());
      onClose();
    } catch (saveError) {
      log.warn('Saving the income source failed', { operation: 'saveIncomeSource', error: saveError });
      setError(t('incomeSources.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const frequencyOptions = FREQUENCIES.map((value) => (
    <MenuItem key={value} value={value}>{t(`incomeSources.frequencyOption.${value}`)}</MenuItem>
  ));

  return (
    <Dialog open={open} onClose={onClose} maxWidth="md" fullWidth>
      <DialogTitle>{source ? t('incomeSources.editTitle') : t('incomeSources.addTitle')}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ mt: 1 }}>
          {error && <Alert severity="error">{error}</Alert>}
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
            <TextField label={t('common:fields.name')} value={name} onChange={(event) => setName(event.target.value)} fullWidth />
            <FormControl fullWidth>
              <InputLabel>{t('incomeSources.kind')}</InputLabel>
              <Select value={kind} label={t('incomeSources.kind')} onChange={(event) => setKind(event.target.value as IncomeSource['kind'])}>
                <MenuItem value="recurring_salary">{t('incomeSources.kindOption.recurring_salary')}</MenuItem>
                <MenuItem value="linked_account">{t('incomeSources.kindOption.linked_account')}</MenuItem>
              </Select>
            </FormControl>
          </Stack>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
            {isSalary && (
              <TextField
                label={t('incomeSources.employer')}
                value={employer}
                onChange={(event) => setEmployer(event.target.value)}
                helperText={t('incomeSources.employerHelp')}
                fullWidth
              />
            )}
            <FormControl fullWidth>
              <InputLabel>{t('common:fields.user')}</InputLabel>
              <Select<number | ''> value={userId} label={t('common:fields.user')} onChange={(event) => setUserId(event.target.value === '' ? '' : Number(event.target.value))}>
                <MenuItem value="">{t('incomeSources.unassigned')}</MenuItem>
                {users.map((user) => <MenuItem key={user.id} value={user.id}>{user.display_name}</MenuItem>)}
              </Select>
            </FormControl>
          </Stack>

          {isSalary ? (
            <>
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
                <TextField
                  label={t('incomeSources.netPay')}
                  type="number"
                  value={amount}
                  onChange={(event) => setAmount(event.target.value)}
                  helperText={t('incomeSources.netPayHelp')}
                  fullWidth
                  slotProps={{ htmlInput: { min: 0, step: 0.01, 'data-testid': 'income-net-pay' } }}
                />
                <FormControl fullWidth>
                  <InputLabel>{t('incomeSources.frequencyLabel')}</InputLabel>
                  <Select value={frequency} label={t('incomeSources.frequencyLabel')} onChange={(event) => setFrequency(event.target.value as IncomeFrequency)}>
                    {frequencyOptions}
                  </Select>
                </FormControl>
              </Stack>
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
                <TextField
                  label={t('incomeSources.firstPayday')}
                  type="date"
                  value={startDate}
                  onChange={(event) => setStartDate(event.target.value)}
                  helperText={t('incomeSources.firstPaydayHelp')}
                  fullWidth
                  slotProps={{ inputLabel: { shrink: true } }}
                />
                <TextField label={t('incomeSources.endDate')} type="date" value={endDate} onChange={(event) => setEndDate(event.target.value)} fullWidth slotProps={{ inputLabel: { shrink: true } }} />
              </Stack>

              <Divider />
              <DepositSplitsEditor
                splits={splits}
                onChange={setSplits}
                accounts={accounts}
                accountLabels={accountLabels}
                netPay={netPay}
                errors={splitErrors}
              />

              <Divider />
              <Stack spacing={1.5} data-testid="income-rules">
                <Box>
                  <Typography variant="subtitle2">{t('incomeSources.rules.title')}</Typography>
                  <Typography variant="body2" color="text.secondary">{t('incomeSources.rules.help')}</Typography>
                </Box>
                {rules.length === 0 ? (
                  <Typography variant="body2" color="text.secondary">{t('incomeSources.rules.empty')}</Typography>
                ) : (
                  <Stack direction="row" spacing={0.5} useFlexGap flexWrap="wrap">
                    {rules.map((rule) => (
                      <Chip
                        key={rule.key}
                        label={t('incomeSources.rules.chip', { matchType: t(`incomeSources.rules.matchTypeOption.${rule.match_type}`), pattern: rule.pattern })}
                        onDelete={() => setRules((current) => current.filter((item) => item.key !== rule.key))}
                        data-testid="income-rule-chip"
                      />
                    ))}
                  </Stack>
                )}
                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ sm: 'flex-start' }}>
                  <TextField
                    size="small"
                    label={t('incomeSources.rules.pattern')}
                    value={patternDraft}
                    onChange={(event) => setPatternDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        handleAddRule();
                      }
                    }}
                    helperText={patternDraft.trim() ? t('incomeSources.rules.savedAs', { pattern: normalizeDescription(patternDraft) }) : ' '}
                    sx={{ flex: 2 }}
                    slotProps={{ htmlInput: { 'data-testid': 'income-rule-pattern' } }}
                  />
                  <FormControl size="small" sx={{ flex: 1, minWidth: 140 }}>
                    <InputLabel>{t('incomeSources.rules.matchType')}</InputLabel>
                    <Select value={matchTypeDraft} label={t('incomeSources.rules.matchType')} onChange={(event) => setMatchTypeDraft(event.target.value as MerchantRuleMatchType)}>
                      {MATCH_TYPES.map((value) => (
                        <MenuItem key={value} value={value}>{t(`incomeSources.rules.matchTypeOption.${value}`)}</MenuItem>
                      ))}
                    </Select>
                  </FormControl>
                  <Button startIcon={<Add />} onClick={handleAddRule} disabled={!normalizeDescription(patternDraft)} data-testid="income-rule-add">
                    {t('incomeSources.rules.add')}
                  </Button>
                </Stack>
                <Box>
                  <Button size="small" variant="outlined" startIcon={<ManageSearch />} onClick={() => { void handleDetect(); }} disabled={searching} data-testid="payroll-detect">
                    {t('incomeSources.detect.button')}
                  </Button>
                  <Typography variant="caption" color="text.secondary" display="block" sx={{ mt: 0.5 }}>
                    {t('incomeSources.detect.help')}
                  </Typography>
                </Box>
                <PayrollDetectPanel candidates={candidates} searching={searching} accountLabels={accountLabels} onUse={applyCandidate} />
                {rules.length > 0 && (
                  <Box>
                    {previewing ? (
                      <Typography variant="body2" color="text.secondary">{t('incomeSources.rules.checking')}</Typography>
                    ) : preview == null ? null : preview.length === 0 ? (
                      <Typography variant="body2" color="text.secondary">{t('incomeSources.rules.noMatches')}</Typography>
                    ) : (
                      <>
                        <Typography variant="body2" fontWeight={600}>{t('incomeSources.rules.wouldMatch', { count: preview.length })}</Typography>
                        <Box component="ul" sx={{ m: 0, pl: 2, maxHeight: 180, overflowY: 'auto' }} data-testid="income-rule-preview">
                          {preview.slice(0, PREVIEW_LIMIT).map((row) => (
                            <Typography component="li" variant="body2" key={row.id} sx={{ wordBreak: 'break-word' }}>
                              {t('incomeSources.rules.previewRow', {
                                date: formatDate(row.date),
                                description: row.description,
                                amount: money(row.amount, row.account_currency),
                                account: accountLabelText(accountLabels, row.account_id, row.account_name),
                              })}
                            </Typography>
                          ))}
                          {preview.length > PREVIEW_LIMIT && (
                            <Typography component="li" variant="body2" color="text.secondary">
                              {t('incomeSources.rules.andMore', { count: preview.length - PREVIEW_LIMIT })}
                            </Typography>
                          )}
                        </Box>
                      </>
                    )}
                  </Box>
                )}
              </Stack>
            </>
          ) : (
            <>
              <FormControl fullWidth>
                <InputLabel>{t('common:fields.account')}</InputLabel>
                <Select
                  value={accountId}
                  label={t('common:fields.account')}
                  onChange={(event) => setAccountId(Number(event.target.value))}
                  // The open menu shows each account's second line; the closed field its compact name.
                  renderValue={(value) => accountLabels.get(Number(value))?.text ?? ''}
                >
                  {accounts.map((account) => (
                    <MenuItem key={account.id} value={account.id}>
                      <AccountOptionContent label={accountLabels.get(account.id)} fallback={account.name} />
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
              <TextField label={t('incomeSources.expectedAmount')} type="number" value={amount} onChange={(event) => setAmount(event.target.value)} fullWidth helperText={t('incomeSources.expectedAmountHelp')} />
              <FormControl fullWidth disabled={!amount}>
                <InputLabel>{t('incomeSources.frequencyLabel')}</InputLabel>
                <Select value={frequency} label={t('incomeSources.frequencyLabel')} onChange={(event) => setFrequency(event.target.value as IncomeFrequency)}>
                  {frequencyOptions}
                </Select>
              </FormControl>
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
                <TextField label={t('incomeSources.startDate')} type="date" value={startDate} onChange={(event) => setStartDate(event.target.value)} fullWidth slotProps={{ inputLabel: { shrink: true } }} />
                <TextField label={t('incomeSources.endDate')} type="date" value={endDate} onChange={(event) => setEndDate(event.target.value)} fullWidth slotProps={{ inputLabel: { shrink: true } }} />
              </Stack>
            </>
          )}

          <TextField label={t('common:fields.notes')} value={notes} onChange={(event) => setNotes(event.target.value)} fullWidth multiline minRows={2} />
          <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <Typography variant="body2">{t('common:status.active')}</Typography>
            <Switch checked={isActive} onChange={(event) => setIsActive(event.target.checked)} />
          </Box>
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('common:actions.cancel')}</Button>
        <Button variant="contained" onClick={() => { void handleSave(); }} disabled={!canSave}>
          {saving ? t('incomeSources.saving') : source ? t('common:actions.save') : t('common:actions.add')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
