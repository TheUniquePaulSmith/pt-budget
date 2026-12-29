'use client';

/**
 * Quick entry of one statement balance from the reconciliation overview: the
 * date is proposed, so usually only the balance is typed, and "Save and next"
 * goes on to the account's next month without a statement.
 */

import React, { useEffect, useRef, useState, type FormEvent } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, TextField } from '@mui/material';
import { useTranslation } from 'react-i18next';

import { AmountField } from '@/components/common/Form';
import { OWED_ACCOUNT_TYPES } from '@/lib/accountBalances';
import { isStatementBalanceError } from '@/lib/databaseServiceStatementBalances';
import { todayLocalISO } from '@/lib/dateOnly';
import { printedStatementBalance } from '@/lib/statementReconciliation';
import type { Account, StatementBalanceInput } from '@/types/database';

export interface StatementEntryDialogProps {
  account: Account;
  accountLabel: string;
  /** The proposed statement date; a new one starts a new entry. */
  date: string;
  /** Said above the fields: why this balance is asked for. */
  hint: string;
  /** Another month of this account still needs a statement. */
  hasNext: boolean;
  onSave: (input: StatementBalanceInput) => Promise<unknown>;
  /** After a save; `next` asks for the account's next month. */
  onSaved: (next: boolean) => void;
  onClose: () => void;
}

export default function StatementEntryDialog({ account, accountLabel, date, hint, hasNext, onSave, onSaved, onClose }: StatementEntryDialogProps) {
  const { t } = useTranslation(['accounts', 'common']);
  const owedAccount = OWED_ACCOUNT_TYPES.has(account.type);
  const [draftDate, setDraftDate] = useState(date);
  const [balance, setBalance] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The balance is what gets typed. The dialog takes the focus while it opens, so it is set once it is open.
  const form = useRef<HTMLFormElement>(null);
  const focusBalance = () => form.current?.querySelector<HTMLInputElement>('[data-testid="statement-entry-balance"]')?.focus();

  useEffect(() => {
    setDraftDate(date);
    setBalance('');
    setError(null);
    focusBalance();
  }, [date]);

  const save = async (next: boolean) => {
    const typed = balance.trim() === '' ? NaN : Number(balance);
    if (!draftDate) return setError(t('statements.errors.STATEMENT_BALANCE_DATE_INVALID'));
    if (!Number.isFinite(typed)) return setError(t('statements.errors.STATEMENT_BALANCE_AMOUNT_INVALID'));
    setSaving(true);
    setError(null);
    try {
      await onSave({ account_id: account.id, as_of_date: draftDate, balance: printedStatementBalance(account.type, typed), note: null });
      onSaved(next);
    } catch (err) {
      const code = err instanceof Error ? err.message : null;
      setError(isStatementBalanceError(code) ? t(`statements.errors.${code}`) : t('statements.errors.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void save(hasNext);
  };

  return (
    <Dialog open onClose={() => (saving ? undefined : onClose())} maxWidth="xs" fullWidth slotProps={{ transition: { onEntered: focusBalance } }} data-testid="statement-entry-dialog">
      <form ref={form} onSubmit={handleSubmit} noValidate>
        <DialogTitle>{t('statements.add')}</DialogTitle>
        <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <DialogContentText component="div">
            <strong>{accountLabel}</strong>
            <br />
            {hint}
          </DialogContentText>
          {error && (
            <Alert severity="error" data-testid="statement-entry-error">
              {error}
            </Alert>
          )}
          <TextField
            size="small"
            type="date"
            label={t('statements.dateLabel')}
            value={draftDate}
            onChange={(event) => setDraftDate(event.target.value)}
            required
            slotProps={{ inputLabel: { shrink: true }, htmlInput: { max: todayLocalISO(), 'data-testid': 'statement-entry-date' } }}
          />
          <AmountField
            size="small"
            label={owedAccount ? t('statements.owedLabel') : t('statements.balanceLabel')}
            helperText={owedAccount ? t('statements.owedHelp') : undefined}
            value={balance}
            onValueChange={setBalance}
            currency={account.currency ?? 'USD'}
            allowNegative
            required
            slotProps={{ htmlInput: { 'data-testid': 'statement-entry-balance' } }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose} disabled={saving}>
            {t('common:actions.cancel')}
          </Button>
          {/* Enter does the button on the right. */}
          <Button
            type={hasNext ? 'button' : 'submit'}
            variant={hasNext ? 'text' : 'contained'}
            onClick={hasNext ? () => void save(false) : undefined}
            disabled={saving}
            data-testid="statement-entry-save"
          >
            {t('common:actions.save')}
          </Button>
          {hasNext && (
            <Button type="submit" variant="contained" disabled={saving} data-testid="statement-entry-next">
              {t('overview.saveNext')}
            </Button>
          )}
        </DialogActions>
      </form>
    </Dialog>
  );
}
