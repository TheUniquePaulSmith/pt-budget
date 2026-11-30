'use client';

import React, { useEffect, useState } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, TextField } from '@mui/material';
import { useTranslation } from 'react-i18next';

export interface TransactionCommentDialogProps {
  open: boolean;
  /** The row's current comment; the draft starts from it each time the dialog opens. */
  initialComment: string | null | undefined;
  onClose: () => void;
  /** Saves the draft; the dialog closes when it resolves and shows the error when it throws. */
  onSave: (comment: string) => Promise<void>;
}

/**
 * Edits one transaction's comment. Shared by the Transactions page (row
 * button), the row menu and the trip's Transactions tab.
 */
export default function TransactionCommentDialog({ open, initialComment, onClose, onSave }: TransactionCommentDialogProps) {
  const { t } = useTranslation(['transactions', 'common']);
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setDraft(initialComment ?? '');
      setError(null);
    }
  }, [open, initialComment]);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await onSave(draft);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('rowActions.changeFailed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onClose={() => (saving ? undefined : onClose())} maxWidth="sm" fullWidth>
      <DialogTitle>{t('report.editComment')}</DialogTitle>
      <DialogContent>
        {error && (
          <Alert severity="error" sx={{ mb: 2 }}>
            {error}
          </Alert>
        )}
        <TextField
          label={t('common:fields.comment')}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          fullWidth
          multiline
          minRows={3}
          autoFocus
          sx={{ mt: 1 }}
          inputProps={{ 'data-testid': 'transaction-comment-input' }}
        />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={saving}>{t('common:actions.cancel')}</Button>
        <Button variant="contained" onClick={() => { void save(); }} disabled={saving} data-testid="transaction-comment-save">
          {saving ? t('common:status.saving') : t('common:actions.save')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
