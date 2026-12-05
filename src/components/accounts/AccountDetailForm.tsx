'use client';

/**
 * The detail pane of the Accounts page: the shared account field set laid
 * out two-up, explicit Save / Reset, and the Cards sub-grid underneath.
 * Remounted per account (`key={account.id}`) so the draft always starts
 * from the selected record.
 */

import React, { useMemo, useState } from 'react';
import { Alert, Box, Button, Chip, Stack, Typography } from '@mui/material';
import { Delete as DeleteIcon, RestartAlt as ResetIcon, Save as SaveIcon } from '@mui/icons-material';
import { useTranslation } from 'react-i18next';

import { FormGrid, FormSection } from '@/components/common/Form';
import { VALUED_ACCOUNT_TYPES } from '@/lib/accountBalances';
import { summarizeReconciliation } from '@/lib/statementReconciliation';
import type { Account, AccountBalance, AccountCard, AccountFreshness, User } from '@/types/database';
import { AccountFormFields } from './AccountFormFields';
import {
  buildAccountDraft,
  buildAccountFormValues,
  createAccountFormState,
  type AccountFormState,
  type AccountFormValues,
} from './accountFormModel';
import { accountTypeLabel, ownerDisplayName } from './accountDisplay';
import AccountCardsTable, { type AccountCardsTableProps } from './AccountCardsTable';
import AccountBalanceSummary from './AccountBalanceSummary';
import AccountImportStatus from './AccountImportStatus';
import AccountLabelPreview from './AccountLabelPreview';
import AccountStatementBalances, { type AccountStatementBalancesController } from './AccountStatementBalances';
import { useSuggestedAccountName } from './useAccountLabels';

export interface AccountDetailFormProps {
  account: Account;
  /** Every account: the preview says when another one already has this name. */
  accounts: readonly Account[];
  users: User[];
  cards: AccountCard[];
  onSave: (accountId: number, values: AccountFormValues) => Promise<void>;
  onRequestDelete: (account: Account) => void;
  onAddCard: AccountCardsTableProps['onAddCard'];
  onUpdateCard: AccountCardsTableProps['onUpdateCard'];
  onRequestDeleteCard: AccountCardsTableProps['onRequestDeleteCard'];
  /** Schema v8: the account's last import, data-through date and newest transaction. */
  freshness?: AccountFreshness;
  /** The account's current balance (`useAccountBalances`); undefined until it is read. */
  balance?: AccountBalance;
  /** Schema v12: the account's statement balances and their writes (`useAccountStatementBalances`). */
  statements?: AccountStatementBalancesController;
}

function isSameState(a: AccountFormState, b: AccountFormState): boolean {
  return (Object.keys(a) as (keyof AccountFormState)[]).every((key) => a[key] === b[key]);
}

export default function AccountDetailForm({
  account,
  accounts,
  users,
  cards,
  onSave,
  onRequestDelete,
  onAddCard,
  onUpdateCard,
  onRequestDeleteCard,
  freshness,
  balance,
  statements,
}: AccountDetailFormProps) {
  const { t } = useTranslation(['accounts', 'common']);
  const initial = useMemo(() => createAccountFormState(account), [account]);
  const [form, setForm] = useState<AccountFormState>(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);

  const dirty = !isSameState(form, initial);
  const reconciliation = useMemo(
    () => (statements?.entries ? summarizeReconciliation(statements.entries) : undefined),
    [statements?.entries]
  );

  // An empty Account Name is saved as the suggestion; the preview shows the label either way.
  const suggestedName = useSuggestedAccountName(form.institution, form.type);
  const draft = useMemo(
    () =>
      buildAccountDraft(form, suggestedName, {
        id: account.id,
        ownerUserId: account.owner_user_id,
        ownerDisplayName: ownerDisplayName(account, users, t),
        cards,
      }),
    [account, cards, form, suggestedName, t, users]
  );

  const handleSave = async () => {
    const built = buildAccountFormValues(form, suggestedName);
    if (!built.ok) {
      setError(t(`validation.${built.error}`));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave(account.id, built.value);
      // A name left empty was saved as the suggestion: show it, so the form matches the record again.
      setForm((current) => (current.name.trim() ? current : { ...current, name: built.value.name }));
      setSavedAt(Date.now());
    } catch (err) {
      setError(err instanceof Error ? err.message : t('detailForm.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const handleReset = () => {
    setForm(initial);
    setError(null);
  };

  return (
    <Box
      component="form"
      data-testid="account-detail-form"
      onSubmit={(event) => {
        event.preventDefault();
        void handleSave();
      }}
      sx={{ p: { xs: 1.5, md: 2 }, display: 'flex', flexDirection: 'column', gap: 2 }}
    >
      <Box sx={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap' }}>
        <Box sx={{ minWidth: 0 }}>
          <Typography variant="h6" component="h2" noWrap data-testid="account-detail-title">
            {account.name}
          </Typography>
          <Stack direction="row" spacing={0.5} sx={{ mt: 0.5, flexWrap: 'wrap' }}>
            <Chip size="small" variant="outlined" label={accountTypeLabel(account.type, t)} />
            <Chip size="small" variant="outlined" label={t('detailForm.ownerChip', { name: ownerDisplayName(account, users, t) })} />
            {account.ownership === 'joint' && <Chip size="small" label={t('common:accountOwnership.joint')} />}
            {(account.is_active ?? 1) === 0 && <Chip size="small" label={t('common:status.closed')} />}
          </Stack>
        </Box>
        <Stack direction="row" spacing={1} sx={{ flexShrink: 0 }}>
          <Button size="small" startIcon={<ResetIcon />} onClick={handleReset} disabled={!dirty || saving}>
            {t('common:actions.reset')}
          </Button>
          <Button
            size="small"
            variant="contained"
            type="submit"
            startIcon={<SaveIcon />}
            disabled={!dirty || saving}
            data-testid="account-save-button"
          >
            {saving ? t('common:status.saving') : t('common:actions.save')}
          </Button>
        </Stack>
      </Box>

      <AccountBalanceSummary account={account} balance={balance} reconciliation={reconciliation} />

      {error && (
        <Alert severity="error" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}
      {savedAt && !dirty && !error && (
        <Alert severity="success" variant="outlined" sx={{ py: 0 }} data-testid="account-saved-alert">
          {t('detailForm.saved')}
        </Alert>
      )}

      <FormSection title={t('detailForm.accountSectionTitle')} description={t('detailForm.accountSectionDescription')}>
        <FormGrid
          columns={2}
          // The shared field set returns a flat fragment: let its balance
          // pair (a Stack) and the Active switch take the full row.
          sx={{ '& > .MuiStack-root, & > .MuiFormControlLabel-root': { gridColumn: '1 / -1' } }}
        >
          <AccountFormFields
            state={form}
            onChange={setForm}
            size="small"
            afterName={<AccountLabelPreview draft={draft} accounts={accounts} users={users} />}
          />
        </FormGrid>
      </FormSection>

      {statements && (
        <FormSection
          title={t('statements.title')}
          description={VALUED_ACCOUNT_TYPES.has(account.type) ? t('statements.descriptionValued') : t('statements.description')}
          divider
        >
          <AccountStatementBalances account={account} statements={statements} />
        </FormSection>
      )}

      <FormSection
        title={t('detailForm.cardsSectionTitle')}
        description={t('detailForm.cardsSectionDescription')}
        divider
      >
        <AccountCardsTable
          cards={cards}
          users={users}
          ownerUserId={account.owner_user_id}
          onAddCard={onAddCard}
          onUpdateCard={onUpdateCard}
          onRequestDeleteCard={onRequestDeleteCard}
        />
      </FormSection>

      <FormSection title={t('importStatus.title')} divider>
        <AccountImportStatus freshness={freshness} />
      </FormSection>

      <FormSection title={t('detailForm.dangerZoneTitle')} divider>
        <Button
          size="small"
          color="error"
          variant="outlined"
          startIcon={<DeleteIcon />}
          onClick={() => onRequestDelete(account)}
          data-testid="account-delete-button"
        >
          {t('detailForm.deleteAccount')}
        </Button>
        <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 0.5 }}>
          {t('detailForm.deleteHint')}
        </Typography>
      </FormSection>
    </Box>
  );
}
