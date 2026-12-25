'use client';

/**
 * The parts of "Things to check" that come from staging the rows rather than
 * from the analysis: rows repeated inside the file, and transfers detected
 * between the user's accounts. Both are inline panels (the old dialog opened a
 * second dialog for each).
 */

import React, { useState } from 'react';
import { Alert, Box, Button, Checkbox, Chip, FormControlLabel, Stack, Tooltip, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';

import { useAccountLabels } from '@/components/accounts/useAccountLabels';
import { useFormatters } from '@/contexts/useFormatters';
import { accountLabelText, type AccountLabels } from '@/lib/accountLabels';
import type { TransferLegSummary } from '@/types/classification';
import type { Account } from '@/types/database';

import type { ImportWizardController } from './useImportWizard';
import { excludedTempIds, isStagingFresh, type StatementSession } from './wizardModel';

const LIKELY_ROWS_SHOWN = 5;

interface PanelProps {
  statement: StatementSession;
  accounts: Account[];
  dispatch: ImportWizardController['dispatch'];
}

/**
 * Rows identical to each other in this file (same account, date, amount and
 * description). Every copy is imported unless the user leaves some out: two
 * coffees on one day are two rows, a bank's repeated line is not.
 */
export function DuplicatesPanel({
  statement,
  currency,
  dispatch,
}: Pick<PanelProps, 'statement' | 'dispatch'> & { currency: string | null }) {
  const { t } = useTranslation(['importWizard', 'common']);
  const { money, date } = useFormatters();
  const groups = statement.staging.result?.duplicateGroups ?? [];
  const excluded = new Set(statement.excludedDuplicateRows);
  const rowsByIndex = new Map(statement.report.rows.map((row) => [row.index, row]));

  return (
    <Stack spacing={1.5} data-testid="import-duplicates">
      <Typography variant="body2" color="text.secondary">
        {t('review.duplicates.help')}
      </Typography>
      {groups.map((group, groupIndex) => {
        const first = rowsByIndex.get(group.rowIndexes[0]);
        if (!first) return null;
        return (
          <Box key={group.rowIndexes.join('-')} sx={{ p: 1, borderRadius: 1, bgcolor: 'action.hover', minWidth: 0 }} data-testid="import-duplicate-group">
            <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
              {t('review.duplicates.group', {
                copies: group.rowIndexes.length,
                date: first.date ? date(first.date) : '',
                description: first.description || t('review.noDescription'),
                amount: first.amount !== null ? money(first.amount, currency) : '',
              })}
            </Typography>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 2 }}>
              {group.rowIndexes.map((rowIndex, copyIndex) => {
                const row = rowsByIndex.get(rowIndex);
                return (
                  <FormControlLabel
                    key={rowIndex}
                    control={
                      <Checkbox
                        size="small"
                        checked={!excluded.has(rowIndex)}
                        onChange={(event) => dispatch({ type: 'duplicateExcluded', index: rowIndex, excluded: !event.target.checked })}
                        slotProps={{
                          input: { 'data-testid': `import-duplicate-${groupIndex}-${copyIndex}` } as React.InputHTMLAttributes<HTMLInputElement>,
                        }}
                      />
                    }
                    label={t('review.duplicates.copy', { line: row?.sourceLine ?? rowIndex + 1 })}
                  />
                );
              })}
            </Box>
          </Box>
        );
      })}
    </Stack>
  );
}

/**
 * Rows the account probably has already: same date and amount, and the same
 * thing in other words, because the bank prints a transaction differently in
 * each kind of download. Left out unless ticked.
 */
export function LikelyImportedPanel({
  statement,
  currency,
  onKeep,
}: Pick<PanelProps, 'statement'> & { currency: string | null; onKeep: ImportWizardController['keepLikelyRows'] }) {
  const { t } = useTranslation(['importWizard', 'common']);
  const { money, date } = useFormatters();
  const [showAll, setShowAll] = useState(false);
  const likely = statement.staging.result?.likelyImported ?? [];
  const kept = new Set(statement.keptLikelyRows);
  const rowsByIndex = new Map(statement.report.rows.map((row) => [row.index, row]));
  const shown = showAll ? likely : likely.slice(0, LIKELY_ROWS_SHOWN);
  const allKept = likely.every((row) => kept.has(row.rowIndex));

  return (
    <Stack spacing={1.5} data-testid="import-likely">
      <Typography variant="body2" color="text.secondary">
        {t('review.likely.help')}
      </Typography>
      {shown.map(({ rowIndex, storedDescription }, position) => {
        const row = rowsByIndex.get(rowIndex);
        if (!row) return null;
        return (
          <Box key={rowIndex} sx={{ p: 1, borderRadius: 1, bgcolor: 'action.hover', minWidth: 0 }} data-testid="import-likely-row">
            <Box sx={{ display: 'flex', gap: 1, justifyContent: 'space-between' }}>
              <Typography variant="body2" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                {row.date ? date(row.date) : ''} · {row.description || t('review.noDescription')}
              </Typography>
              <Typography variant="body2" sx={{ flexShrink: 0 }}>
                {row.amount !== null ? money(row.amount, currency) : ''}
              </Typography>
            </Box>
            <Typography variant="caption" color="text.secondary" component="p" sx={{ overflowWrap: 'anywhere' }}>
              {t('review.likely.storedAs', { description: storedDescription })}
            </Typography>
            <FormControlLabel
              control={
                <Checkbox
                  size="small"
                  checked={kept.has(rowIndex)}
                  onChange={(event) => onKeep([rowIndex], event.target.checked)}
                  slotProps={{
                    input: { 'data-testid': `import-likely-${position}` } as React.InputHTMLAttributes<HTMLInputElement>,
                  }}
                />
              }
              label={t('review.likely.keep')}
            />
          </Box>
        );
      })}
      <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
        {likely.length > LIKELY_ROWS_SHOWN && (
          <Button size="small" onClick={() => setShowAll((current) => !current)}>
            {showAll ? t('common:actions.showLess') : t('review.showAllRows', { total: likely.length })}
          </Button>
        )}
        {likely.length > 1 && (
          <Button
            size="small"
            onClick={() => onKeep(likely.map((row) => row.rowIndex), !allKept)}
            data-testid="import-likely-all"
          >
            {allKept ? t('review.skipAll', { total: likely.length }) : t('review.likely.keepAll', { total: likely.length })}
          </Button>
        )}
      </Box>
    </Stack>
  );
}

/** Another account already has most of this file: it, or the earlier import, went into the wrong account. */
export function OtherAccountAlert({ statement, accounts, dispatch }: PanelProps) {
  const { t } = useTranslation(['importWizard', 'common']);
  const labels = useAccountLabels(accounts);
  const other = isStagingFresh(statement) ? statement.staging.result?.otherAccount : null;
  if (!other) return null;
  return (
    <Alert
      severity="warning"
      data-testid="import-other-account"
      action={
        <Button color="inherit" size="small" onClick={() => dispatch({ type: 'goToStep', step: 'account' })}>
          {t('review.otherAccount.change')}
        </Button>
      }
    >
      {t('review.otherAccount.text', {
        matched: other.count,
        total: other.total,
        account: accountLabelText(labels, other.accountId, ''),
      })}
    </Alert>
  );
}

function confidenceColor(confidence: number): 'success' | 'warning' | 'default' {
  if (confidence >= 0.8) return 'success';
  if (confidence >= 0.6) return 'warning';
  return 'default';
}

function Leg({ leg, labels }: { leg: TransferLegSummary; labels: AccountLabels }) {
  const { t } = useTranslation('importWizard');
  const { date } = useFormatters();
  // Two accounts with one name get the detail that tells them apart, as everywhere else.
  const values = { account: accountLabelText(labels, leg.account_id, leg.account_name), date: date(leg.date) };
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
        {leg.description}
      </Typography>
      <Typography variant="caption" color="text.secondary">
        {leg.isNew ? t('review.transfers.leg', values) : t('review.transfers.legExisting', values)}
      </Typography>
    </Box>
  );
}

/**
 * Transfers the classifier found among the staged rows (and against rows
 * already stored). A checked pair is imported as a transfer, so it counts as
 * neither income nor spending; recommended pairs start checked.
 */
export function TransfersPanel({ statement, accounts, dispatch }: PanelProps) {
  const { t } = useTranslation(['importWizard', 'common']);
  const { money, percent } = useFormatters();
  const labels = useAccountLabels(accounts);
  const classification = statement.staging.classification;
  if (!classification) return null;
  const selected = new Set(statement.selectedPairIds);
  const excluded = new Set(excludedTempIds(statement));
  const currencyOf = (accountId: number) => accounts.find((account) => account.id === accountId)?.currency;

  return (
    <Stack spacing={1.5} data-testid="import-transfers">
      {classification.pairs.length > 0 && (
        <Typography variant="body2" color="text.secondary">
          {t('review.transfers.help')}
        </Typography>
      )}
      {classification.pairs.map((pair, index) => {
        const legLeftOut =
          (pair.out.tempId != null && excluded.has(pair.out.tempId)) || (pair.in.tempId != null && excluded.has(pair.in.tempId));
        const confidence = percent(pair.confidence, { maximumFractionDigits: 0 });
        return (
          <Box
            key={pair.pairId}
            sx={{ p: 1, borderRadius: 1, bgcolor: 'action.hover', display: 'flex', alignItems: 'flex-start', gap: 1, minWidth: 0 }}
            data-testid="import-transfer-pair"
          >
            <Checkbox
              size="small"
              checked={selected.has(pair.pairId) && !legLeftOut}
              disabled={legLeftOut}
              onChange={(event) => dispatch({ type: 'pairToggled', pairId: pair.pairId, selected: event.target.checked })}
              slotProps={{
                input: {
                  'aria-label': t('review.transfers.importAsTransfer', { description: pair.out.description }),
                  'data-testid': `import-transfer-${index}`,
                } as React.InputHTMLAttributes<HTMLInputElement>,
              }}
            />
            <Box sx={{ flex: 1, minWidth: 0, display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))' }, gap: 1 }}>
              <Leg leg={pair.out} labels={labels} />
              <Leg leg={pair.in} labels={labels} />
            </Box>
            <Box sx={{ textAlign: 'right', flexShrink: 0 }}>
              <Typography variant="body2">{money(Math.abs(pair.out.amount), currencyOf(pair.out.account_id))}</Typography>
              <Tooltip title={pair.reasons.join(' · ')}>
                <Chip
                  size="small"
                  color={confidenceColor(pair.confidence)}
                  variant={pair.recommended ? 'filled' : 'outlined'}
                  label={
                    pair.recommended
                      ? t('review.transfers.match', { percent: confidence })
                      : t('review.transfers.possible', { percent: confidence })
                  }
                />
              </Tooltip>
            </Box>
          </Box>
        );
      })}
      {classification.summary.transfersAwaiting > 0 && (
        <Typography variant="body2" data-testid="import-transfers-awaiting">
          {t('review.transfers.awaiting', { count: classification.summary.transfersAwaiting })}
        </Typography>
      )}
      {classification.summary.refundsInferred > 0 && (
        <Typography variant="body2" data-testid="import-refunds">
          {t('review.transfers.refunds', { count: classification.summary.refundsInferred })}
        </Typography>
      )}
      {classification.summary.ruleMatches > 0 && (
        <Typography variant="body2" data-testid="import-rule-typed">
          {t('review.transfers.ruleTyped', { count: classification.summary.ruleMatches })}
        </Typography>
      )}
    </Stack>
  );
}
