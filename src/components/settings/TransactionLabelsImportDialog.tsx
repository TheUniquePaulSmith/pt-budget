'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  MenuItem,
  Select,
  Stack,
  Typography,
} from '@mui/material';
import { useTranslation } from 'react-i18next';

import AccountOptionContent from '@/components/accounts/AccountOptionContent';
import { useAccountLabels } from '@/components/accounts/useAccountLabels';
import { accountLabelText } from '@/lib/accountLabels';
import type { Account, User } from '@/types/database';
import type {
  LabelsAccountMapping,
  LabelsFile,
  LabelsFileTransaction,
  LabelsImportPreview,
  LabelsImportResult,
  LabelsMatchCounts,
} from '@/types/labelsBackup';

const SKIP = 'skip';

interface TransactionLabelsImportDialogProps {
  preview: LabelsImportPreview & { rejected: number };
  accounts: Account[];
  users: User[];
  countMatches: (file: LabelsFile, mapping: LabelsAccountMapping) => Promise<LabelsMatchCounts>;
  onImport: (file: LabelsFile, mapping: LabelsAccountMapping) => Promise<LabelsImportResult>;
  onDownloadUnmatched: (entries: LabelsFileTransaction[]) => void;
  onClose: () => void;
}

export default function TransactionLabelsImportDialog({
  preview,
  accounts,
  users,
  countMatches,
  onImport,
  onDownloadUnmatched,
  onClose,
}: TransactionLabelsImportDialogProps) {
  const { t } = useTranslation(['settings', 'common']);
  const accountLabels = useAccountLabels(accounts, users);
  const [mapping, setMapping] = useState<LabelsAccountMapping>(() =>
    Object.fromEntries(preview.accounts.map((proposal) => [proposal.ref, proposal.accountId]))
  );
  const [counts, setCounts] = useState<LabelsMatchCounts | null>(null);
  const [counting, setCounting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<LabelsImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Only the accounts with labelled transactions need a choice; rules scoped
  // to the others are left out when they stay unpaired.
  const proposals = useMemo(
    () => [...preview.accounts].sort((left, right) => right.transactionCount - left.transactionCount),
    [preview.accounts]
  );

  useEffect(() => {
    let cancelled = false;
    setCounting(true);
    countMatches(preview.file, mapping)
      .then((next) => {
        if (!cancelled) setCounts(next);
      })
      .catch(() => {
        if (!cancelled) setCounts(null);
      })
      .finally(() => {
        if (!cancelled) setCounting(false);
      });
    return () => {
      cancelled = true;
    };
  }, [countMatches, mapping, preview.file]);

  const handleImport = async () => {
    setImporting(true);
    setError(null);
    try {
      setResult(await onImport(preview.file, mapping));
    } catch {
      setError(t('labelsBackup.errors.importFailed'));
    } finally {
      setImporting(false);
    }
  };

  const fileCounts = preview.counts;
  const exact = counts ? counts.bankId + counts.fingerprint : 0;
  const matched = counts ? exact + counts.loose : 0;

  return (
    <Dialog open onClose={importing ? undefined : onClose} maxWidth="md" fullWidth data-testid="labels-import-dialog">
      <DialogTitle>{result ? t('labelsBackup.result.title') : t('labelsBackup.dialog.title')}</DialogTitle>
      <DialogContent dividers>
        {result ? (
          <Stack spacing={1.5} data-testid="labels-import-result">
            <Typography>{t('labelsBackup.result.updated', { count: result.updated })}</Typography>
            {result.created.categories > 0 && (
              <Typography variant="body2">{t('labelsBackup.result.createdCategories', { count: result.created.categories })}</Typography>
            )}
            {result.created.companies > 0 && (
              <Typography variant="body2">{t('labelsBackup.result.createdCompanies', { count: result.created.companies })}</Typography>
            )}
            {result.created.projects > 0 && (
              <Typography variant="body2">{t('labelsBackup.result.createdProjects', { count: result.created.projects })}</Typography>
            )}
            {result.created.trips > 0 && (
              <Typography variant="body2">{t('labelsBackup.result.createdTrips', { count: result.created.trips })}</Typography>
            )}
            {result.rules.classification > 0 && (
              <Typography variant="body2">{t('labelsBackup.result.typeRules', { count: result.rules.classification })}</Typography>
            )}
            {result.rules.merchant > 0 && (
              <Typography variant="body2">{t('labelsBackup.result.merchantRules', { count: result.rules.merchant })}</Typography>
            )}
            {result.transferGroups > 0 && (
              <Typography variant="body2">{t('labelsBackup.result.transferPairs', { count: result.transferGroups })}</Typography>
            )}
            {result.unmatched.length > 0 ? (
              <Alert
                severity="warning"
                action={
                  <Button color="inherit" size="small" onClick={() => onDownloadUnmatched(result.unmatched)} data-testid="labels-import-download-unmatched">
                    {t('labelsBackup.result.downloadUnmatched')}
                  </Button>
                }
              >
                {t('labelsBackup.result.unmatched', { count: result.unmatched.length })}
              </Alert>
            ) : (
              result.matches.accountSkipped === 0 && <Alert severity="success">{t('labelsBackup.result.allMatched')}</Alert>
            )}
          </Stack>
        ) : (
          <Stack spacing={2.5}>
            <Typography variant="body2">
              {t('labelsBackup.dialog.fileSummary', {
                count: fileCounts.transactions,
                categories: fileCounts.categories,
                companies: fileCounts.companies,
                projects: fileCounts.projects,
                trips: fileCounts.trips,
                rules: fileCounts.classificationRules + fileCounts.merchantRules,
              })}
            </Typography>
            {preview.rejected > 0 && <Alert severity="warning">{t('labelsBackup.dialog.rejected', { count: preview.rejected })}</Alert>}

            <Box>
              <Typography variant="subtitle1" gutterBottom>
                {t('labelsBackup.dialog.accountsTitle')}
              </Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
                {t('labelsBackup.dialog.accountsHelp')}
              </Typography>
              <Stack spacing={1.5}>
                {proposals.map((proposal) => {
                  const selected = mapping[proposal.ref];
                  const details = [proposal.institution, t(`common:accountType.${proposal.type}`, { defaultValue: proposal.type })]
                    .concat(proposal.lastFours.map((lastFour) => `•${lastFour}`))
                    .filter(Boolean)
                    .join(' · ');
                  return (
                    <Box
                      key={proposal.ref}
                      sx={{ display: 'flex', gap: 2, alignItems: 'center', flexWrap: 'wrap' }}
                      data-testid={`labels-import-account-${proposal.ref}`}
                    >
                      <Box sx={{ flex: '1 1 220px', minWidth: 0 }}>
                        <Typography variant="body2" fontWeight={600} noWrap>
                          {proposal.name}
                        </Typography>
                        <Typography variant="caption" color="text.secondary" component="div" noWrap>
                          {details}
                        </Typography>
                        <Typography variant="caption" color="text.secondary" component="div">
                          {t('labelsBackup.dialog.accountTransactions', { count: proposal.transactionCount })}
                          {' · '}
                          {selected != null && selected === proposal.accountId
                            ? t(`labelsBackup.dialog.reason.${proposal.reason}`)
                            : selected == null
                              ? t('labelsBackup.dialog.reason.none')
                              : t('labelsBackup.dialog.reason.chosen')}
                        </Typography>
                      </Box>
                      <FormControl size="small" sx={{ flex: '1 1 260px', minWidth: 0 }}>
                        <Select
                          value={selected == null ? SKIP : String(selected)}
                          onChange={(event) => {
                            const value = String(event.target.value);
                            setMapping((current) => ({ ...current, [proposal.ref]: value === SKIP ? null : Number(value) }));
                          }}
                          renderValue={(value) =>
                            value === SKIP
                              ? t('labelsBackup.dialog.skipAccount')
                              : accountLabelText(accountLabels, Number(value), accounts.find((account) => account.id === Number(value))?.name)
                          }
                          inputProps={{
                            'aria-label': t('labelsBackup.dialog.accountFor', { name: proposal.name }),
                            'data-testid': `labels-import-account-select-${proposal.ref}`,
                          }}
                        >
                          <MenuItem value={SKIP}>{t('labelsBackup.dialog.skipAccount')}</MenuItem>
                          {accounts.map((account) => (
                            <MenuItem key={account.id} value={String(account.id)}>
                              <AccountOptionContent label={accountLabels.get(account.id)} fallback={account.name} />
                            </MenuItem>
                          ))}
                        </Select>
                      </FormControl>
                    </Box>
                  );
                })}
              </Stack>
            </Box>

            <Box data-testid="labels-import-counts" aria-busy={counting}>
              <Typography variant="subtitle1" gutterBottom>
                {t('labelsBackup.dialog.matchTitle')}
              </Typography>
              {counts == null ? (
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                  <CircularProgress size={16} />
                  <Typography variant="body2">{t('labelsBackup.dialog.counting')}</Typography>
                </Box>
              ) : (
                <Stack spacing={0.5}>
                  <Typography variant="body2" data-testid="labels-import-count-exact">
                    {t('labelsBackup.dialog.matchExact', { count: exact })}
                  </Typography>
                  {counts.loose > 0 && (
                    <Typography variant="body2" data-testid="labels-import-count-loose">
                      {t('labelsBackup.dialog.matchLoose', { count: counts.loose })}
                    </Typography>
                  )}
                  {counts.unmatched > 0 && (
                    <Typography variant="body2" color="warning.main" data-testid="labels-import-count-unmatched">
                      {t('labelsBackup.dialog.matchNone', { count: counts.unmatched })}
                    </Typography>
                  )}
                  {counts.accountSkipped > 0 && (
                    <Typography variant="body2" color="text.secondary" data-testid="labels-import-count-skipped">
                      {t('labelsBackup.dialog.matchSkipped', { count: counts.accountSkipped })}
                    </Typography>
                  )}
                </Stack>
              )}
            </Box>

            <Typography variant="body2" color="text.secondary">
              {t('labelsBackup.dialog.keepNote')}
            </Typography>
            {error && <Alert severity="error">{error}</Alert>}
          </Stack>
        )}
      </DialogContent>
      <DialogActions>
        {result ? (
          <Button onClick={onClose} variant="contained" data-testid="labels-import-done">
            {t('common:actions.close')}
          </Button>
        ) : (
          <>
            <Button onClick={onClose} disabled={importing}>
              {t('common:actions.cancel')}
            </Button>
            <Button
              onClick={handleImport}
              variant="contained"
              disabled={importing || counting || (counts != null && matched === 0 && preview.file.classification_rules.length + preview.file.merchant_rules.length === 0)}
              startIcon={importing ? <CircularProgress size={18} color="inherit" /> : undefined}
              data-testid="labels-import-apply"
            >
              {importing ? t('labelsBackup.dialog.applying') : t('labelsBackup.dialog.apply')}
            </Button>
          </>
        )}
      </DialogActions>
    </Dialog>
  );
}
