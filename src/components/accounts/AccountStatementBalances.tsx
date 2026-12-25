'use client';

/**
 * The Statement balances sub-grid of the account detail form: what each
 * statement says the account held (schema v12), with inline add / edit /
 * delete. On a transacted account every balance carries its check against
 * the one before it (`src/lib/statementReconciliation.ts`); the check opens
 * the transactions of that period. On a card or loan the amount owed is
 * typed and shown the way a statement prints it, as a positive number.
 */

import React, { useState } from 'react';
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
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import {
  Add as AddIcon,
  Check as SaveIcon,
  CheckCircleOutline as ReconciledIcon,
  Close as CancelIcon,
  Delete as DeleteIcon,
  Edit as EditIcon,
  ErrorOutline as DifferenceIcon,
} from '@mui/icons-material';
import { useTranslation } from 'react-i18next';

import { useFormatters } from '@/contexts/useFormatters';
import { OWED_ACCOUNT_TYPES, VALUED_ACCOUNT_TYPES } from '@/lib/accountBalances';
import { isStatementBalanceError } from '@/lib/databaseServiceStatementBalances';
import { todayLocalISO } from '@/lib/dateOnly';
import { printedStatementBalance } from '@/lib/statementReconciliation';
import type { Account, StatementBalanceEntry, StatementBalanceInput, StatementPeriodTransaction } from '@/types/database';
import StatementPeriodDialog from './StatementPeriodDialog';
import { AmountField } from '@/components/common/Form';

/** What `useAccountStatementBalances` hands the page. */
export interface AccountStatementBalancesController {
  /** Newest first; null until the first read answers. */
  entries: StatementBalanceEntry[] | null;
  addStatementBalance: (input: StatementBalanceInput) => Promise<number>;
  updateStatementBalance: (
    id: number,
    input: Pick<StatementBalanceInput, 'as_of_date' | 'balance' | 'note'>
  ) => Promise<void>;
  removeStatementBalance: (id: number) => Promise<void>;
  getStatementPeriodTransactions: (
    entry: Pick<StatementBalanceEntry, 'account_id' | 'as_of_date' | 'check'>
  ) => Promise<{ rows: StatementPeriodTransaction[]; truncated: boolean }>;
}

export interface AccountStatementBalancesProps {
  account: Account;
  statements: AccountStatementBalancesController;
}

interface StatementDraft {
  date: string;
  balance: string;
  note: string;
}

const EMPTY_DRAFT: StatementDraft = { date: '', balance: '', note: '' };

/** Rows shown before "Show all": a year of monthly statements is twelve. */
const ROWS_BEFORE_SHOW_ALL = 6;

export default function AccountStatementBalances({ account, statements }: AccountStatementBalancesProps) {
  const { t } = useTranslation(['accounts', 'common']);
  const { money, date } = useFormatters();
  const { entries } = statements;
  const currency = account.currency ?? 'USD';
  const owedAccount = OWED_ACCOUNT_TYPES.has(account.type);
  const checked = !VALUED_ACCOUNT_TYPES.has(account.type);

  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState<StatementDraft>(EMPTY_DRAFT);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState<StatementDraft>(EMPTY_DRAFT);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<StatementBalanceEntry | null>(null);
  const [periodEntry, setPeriodEntry] = useState<StatementBalanceEntry | null>(null);

  const today = todayLocalISO();
  const columnCount = checked ? 5 : 4;
  const balanceText = (value: number) =>
    owedAccount && value < 0 ? t('balance.owed', { amount: money(-value, currency) }) : money(value, currency);

  const errorText = (err: unknown, fallback: string) => {
    const code = err instanceof Error ? err.message : null;
    return isStatementBalanceError(code) ? t(`statements.errors.${code}`) : err instanceof Error ? err.message : fallback;
  };

  /** The draft as the service takes it, or null after showing why it cannot be saved. */
  const read = (candidate: StatementDraft): Pick<StatementBalanceInput, 'as_of_date' | 'balance' | 'note'> | null => {
    if (!candidate.date) {
      setError(t('statements.errors.STATEMENT_BALANCE_DATE_INVALID'));
      return null;
    }
    const typed = candidate.balance.trim() === '' ? NaN : Number(candidate.balance);
    if (!Number.isFinite(typed)) {
      setError(t('statements.errors.STATEMENT_BALANCE_AMOUNT_INVALID'));
      return null;
    }
    return {
      as_of_date: candidate.date,
      balance: printedStatementBalance(account.type, typed),
      note: candidate.note.trim() || null,
    };
  };

  const run = async (work: () => Promise<unknown>, fallback: string): Promise<boolean> => {
    setSaving(true);
    setError(null);
    try {
      await work();
      return true;
    } catch (err) {
      setError(errorText(err, fallback));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleAdd = async () => {
    const values = read(draft);
    if (!values) return;
    const ok = await run(
      () => statements.addStatementBalance({ account_id: account.id, ...values }),
      t('statements.errors.saveFailed')
    );
    if (ok) {
      setDraft(EMPTY_DRAFT);
      setAdding(false);
    }
  };

  const startEdit = (entry: StatementBalanceEntry) => {
    setError(null);
    setAdding(false);
    setEditingId(entry.id);
    setEditDraft({
      date: entry.as_of_date,
      balance: String(printedStatementBalance(account.type, entry.balance)),
      note: entry.note ?? '',
    });
  };

  const handleSaveEdit = async (entry: StatementBalanceEntry) => {
    const values = read(editDraft);
    if (!values) return;
    const ok = await run(() => statements.updateStatementBalance(entry.id, values), t('statements.errors.saveFailed'));
    if (ok) setEditingId(null);
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    const ok = await run(() => statements.removeStatementBalance(deleteTarget.id), t('statements.errors.deleteFailed'));
    if (ok) setDeleteTarget(null);
  };

  const noteText = (entry: StatementBalanceEntry): string | null => {
    if (entry.source === 'import') {
      return entry.import_file_name
        ? t('statements.source.importFile', { file: entry.import_file_name })
        : t('statements.source.import');
    }
    if (entry.source === 'loan') return t('statements.source.loan');
    return entry.note || null;
  };

  const renderCheck = (entry: StatementBalanceEntry) => {
    const { check } = entry;
    if (check.status === 'reconciled' || check.status === 'difference') {
      const reconciled = check.status === 'reconciled';
      return (
        <Tooltip title={t('statements.check.open')}>
          <Chip
            size="small"
            variant="outlined"
            color={reconciled ? 'success' : 'warning'}
            icon={reconciled ? <ReconciledIcon /> : <DifferenceIcon />}
            label={
              reconciled
                ? t('statements.check.reconciled')
                : t('statements.check.difference', { amount: money(Math.abs(check.difference ?? 0), currency) })
            }
            onClick={() => setPeriodEntry(entry)}
            data-testid={`statement-check-${entry.id}`}
          />
        </Tooltip>
      );
    }
    if (check.status === 'baseline') {
      return (
        <Tooltip title={t('statements.check.baselineHelp')}>
          <Typography variant="body2" color="text.secondary" component="span" data-testid={`statement-check-${entry.id}`}>
            {t('statements.check.baseline')}
          </Typography>
        </Tooltip>
      );
    }
    return (
      <Typography variant="caption" color="text.secondary">
        —
      </Typography>
    );
  };

  const renderEditorCells = (value: StatementDraft, onChange: (next: StatementDraft) => void, kind: 'add' | 'edit') => (
    <>
      <TableCell sx={{ minWidth: 160 }}>
        <TextField
          size="small"
          fullWidth
          type="date"
          label={t('statements.dateLabel')}
          value={value.date}
          onChange={(event) => onChange({ ...value, date: event.target.value })}
          autoFocus
          required
          slotProps={{
            inputLabel: { shrink: true },
            htmlInput: { max: today, 'data-testid': `statement-${kind}-date` },
          }}
        />
      </TableCell>
      <TableCell sx={{ minWidth: 150 }}>
        <AmountField
          size="small"
          fullWidth
          label={owedAccount ? t('statements.owedLabel') : t('statements.balanceLabel')}
          value={value.balance}
          onValueChange={(balance) => onChange({ ...value, balance })}
          currency={currency}
          allowNegative
          required
          slotProps={{ htmlInput: { 'data-testid': `statement-${kind}-balance` } }}
        />
      </TableCell>
      <TableCell colSpan={columnCount - 3} sx={{ minWidth: 160 }}>
        <TextField
          size="small"
          fullWidth
          label={t('statements.noteLabel')}
          value={value.note}
          onChange={(event) => onChange({ ...value, note: event.target.value })}
          slotProps={{ htmlInput: { maxLength: 200, 'data-testid': `statement-${kind}-note` } }}
        />
      </TableCell>
    </>
  );

  const all = entries ?? [];
  const visible = showAll ? all : all.slice(0, ROWS_BEFORE_SHOW_ALL);

  return (
    <Box data-testid="account-statement-balances">
      {error && (
        <Alert severity="error" sx={{ mb: 1 }} onClose={() => setError(null)} data-testid="statement-error">
          {error}
        </Alert>
      )}
      {/* Five columns do not fit a phone: the table scrolls inside its own box, never the page. */}
      <Box sx={{ overflowX: 'auto' }}>
      <Table size="small" aria-label={t('statements.tableLabel')}>
        <TableHead>
          <TableRow>
            <TableCell>{t('statements.columnDate')}</TableCell>
            <TableCell>{t('statements.columnBalance')}</TableCell>
            {checked && <TableCell>{t('statements.columnCheck')}</TableCell>}
            <TableCell>{t('statements.columnNote')}</TableCell>
            <TableCell align="right" sx={{ width: 96 }} />
          </TableRow>
        </TableHead>
        <TableBody>
          {all.length === 0 && !adding && (
            <TableRow>
              <TableCell colSpan={columnCount}>
                <Typography variant="body2" color="text.secondary" sx={{ fontStyle: 'italic' }}>
                  {entries == null ? t('common:status.loading') : t('statements.empty')}
                </Typography>
              </TableCell>
            </TableRow>
          )}
          {visible.map((entry) =>
            editingId === entry.id ? (
              <TableRow key={entry.id} data-testid={`statement-row-${entry.id}`}>
                {renderEditorCells(editDraft, setEditDraft, 'edit')}
                <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                  <IconButton
                    size="small"
                    color="primary"
                    onClick={() => void handleSaveEdit(entry)}
                    disabled={saving}
                    aria-label={t('statements.save')}
                    title={t('statements.save')}
                  >
                    <SaveIcon fontSize="small" />
                  </IconButton>
                  <IconButton
                    size="small"
                    onClick={() => {
                      setEditingId(null);
                      setError(null);
                    }}
                    disabled={saving}
                    aria-label={t('statements.cancelEdit')}
                    title={t('common:actions.cancel')}
                  >
                    <CancelIcon fontSize="small" />
                  </IconButton>
                </TableCell>
              </TableRow>
            ) : (
              <TableRow key={entry.id} hover data-testid={`statement-row-${entry.id}`}>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>{date(entry.as_of_date)}</TableCell>
                <TableCell sx={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{balanceText(entry.balance)}</TableCell>
                {checked && <TableCell>{renderCheck(entry)}</TableCell>}
                <TableCell sx={{ overflowWrap: 'anywhere' }}>
                  {noteText(entry) ?? (
                    <Typography variant="caption" color="text.secondary">
                      —
                    </Typography>
                  )}
                </TableCell>
                <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                  {/* A balance the loan ledger keeps is written again on the loan's next change: nothing to edit. */}
                  {entry.source !== 'loan' && (
                    <IconButton
                      size="small"
                      onClick={() => startEdit(entry)}
                      disabled={saving}
                      aria-label={t('statements.edit')}
                      title={t('statements.edit')}
                    >
                      <EditIcon fontSize="small" />
                    </IconButton>
                  )}
                  <IconButton
                    size="small"
                    color="error"
                    onClick={() => {
                      setError(null);
                      setDeleteTarget(entry);
                    }}
                    disabled={saving}
                    aria-label={t('statements.delete')}
                    title={t('statements.delete')}
                  >
                    <DeleteIcon fontSize="small" />
                  </IconButton>
                </TableCell>
              </TableRow>
            )
          )}
          {adding && (
            <TableRow data-testid="statement-add-row">
              {renderEditorCells(draft, setDraft, 'add')}
              <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                <IconButton
                  size="small"
                  color="primary"
                  onClick={() => void handleAdd()}
                  disabled={saving}
                  aria-label={t('statements.saveNew')}
                  title={t('statements.saveNew')}
                >
                  <SaveIcon fontSize="small" />
                </IconButton>
                <IconButton
                  size="small"
                  onClick={() => {
                    setAdding(false);
                    setDraft(EMPTY_DRAFT);
                    setError(null);
                  }}
                  disabled={saving}
                  aria-label={t('statements.cancelNew')}
                  title={t('common:actions.cancel')}
                >
                  <CancelIcon fontSize="small" />
                </IconButton>
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
      </Box>
      {adding && owedAccount && (
        <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 0.5 }}>
          {t('statements.owedHelp')}
        </Typography>
      )}
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 0.5, flexWrap: 'wrap' }}>
        {!adding && (
          <Button
            size="small"
            startIcon={<AddIcon />}
            onClick={() => {
              setEditingId(null);
              setError(null);
              setAdding(true);
            }}
            data-testid="add-statement-button"
          >
            {t('statements.add')}
          </Button>
        )}
        {all.length > ROWS_BEFORE_SHOW_ALL && (
          <Button size="small" onClick={() => setShowAll((current) => !current)} data-testid="statement-show-all">
            {showAll ? t('statements.showFewer') : t('statements.showAll', { count: all.length })}
          </Button>
        )}
      </Box>

      <Dialog open={deleteTarget != null} onClose={() => (saving ? undefined : setDeleteTarget(null))} maxWidth="xs" fullWidth>
        <DialogTitle>{t('statements.deleteDialog.title')}</DialogTitle>
        <DialogContent>
          <DialogContentText>
            {deleteTarget && t('statements.deleteDialog.question', { date: date(deleteTarget.as_of_date) })}
          </DialogContentText>
          <DialogContentText variant="body2" sx={{ mt: 1 }}>
            {t('statements.deleteDialog.hint')}
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteTarget(null)} disabled={saving}>
            {t('common:actions.cancel')}
          </Button>
          <Button color="error" variant="contained" onClick={() => void handleDelete()} disabled={saving} data-testid="statement-delete-confirm">
            {t('common:actions.delete')}
          </Button>
        </DialogActions>
      </Dialog>

      {periodEntry && (
        <StatementPeriodDialog
          account={account}
          entry={periodEntry}
          getStatementPeriodTransactions={statements.getStatementPeriodTransactions}
          onClose={() => setPeriodEntry(null)}
        />
      )}
    </Box>
  );
}
