'use client';

/**
 * Automation tab: staged category/company suggestions, grouped by proposal
 * (or by merchant when nothing matched; see groupClassificationSuggestions).
 * Matched groups start selected; a group with no match starts unselected
 * with its pickers open, and becomes selected once the user picks a value.
 * Applying removes only the applied rows, so undecided groups stay staged.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Checkbox,
  Chip,
  Collapse,
  Divider,
  IconButton,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import { Check, Clear, Edit, ExpandLess, ExpandMore } from '@mui/icons-material';
import { useTranslation } from 'react-i18next';

import { useFormatters } from '@/contexts/useFormatters';
import {
  groupClassificationSuggestions,
  hasProposedValues,
  suggestedCompanyName,
  type ClassificationSuggestionGroup,
} from '@/lib/aiClassificationSuggestions';
import type {
  ApplyTransactionClassificationInput,
  TransactionClassificationSuggestion,
} from '@/types/ai';
import type { Category, Company, Project, Trip } from '@/types/database';

interface AiClassificationReviewProps {
  suggestions: TransactionClassificationSuggestion[];
  categories: Category[];
  companies: Company[];
  /** For the name of a project or trip a classification assigns; without them its number is shown. */
  projects?: ReadonlyArray<Pick<Project, 'id' | 'name'>>;
  trips?: ReadonlyArray<Pick<Trip, 'id' | 'name'>>;
  onApply: (classifications: ApplyTransactionClassificationInput[]) => Promise<void>;
  onClear: () => void;
  /** Drops applied rows from the staging list. */
  onRemove: (transactionIds: number[]) => void;
}

interface GroupEdit {
  /** undefined = keep the proposal; null = do not set a category. */
  category?: Category | null;
  /** undefined = keep the proposal; '' = do not set a company. */
  companyName?: string;
}

interface EffectiveValues {
  categoryId?: number;
  categoryName?: string;
  companyId?: number;
  companyName?: string;
  projectId?: number | null;
  tripId?: number | null;
  isNewCategory: boolean;
}

function effectiveValues(
  group: ClassificationSuggestionGroup,
  edit: GroupEdit | undefined,
  companies: Company[]
): EffectiveValues {
  const first = group.suggestions[0];
  let categoryId = group.categoryId ?? undefined;
  let categoryName = group.categoryName ?? undefined;
  if (edit?.category !== undefined) {
    categoryId = edit.category?.id;
    categoryName = edit.category?.name;
  }

  let companyId = group.companyId ?? undefined;
  let companyName = group.companyName ?? undefined;
  if (edit?.companyName !== undefined) {
    const typed = edit.companyName.trim();
    const existing = companies.find((company) => company.name.trim().toLowerCase() === typed.toLowerCase());
    companyId = existing?.id;
    companyName = typed ? existing?.name ?? typed : undefined;
  }

  return {
    categoryId,
    categoryName,
    companyId,
    companyName,
    projectId: first?.projectId,
    tripId: first?.tripId,
    isNewCategory: Boolean(categoryName) && categoryId === undefined,
  };
}

function hasValues(values: EffectiveValues): boolean {
  return Boolean(
    values.categoryId !== undefined ||
    values.categoryName ||
    values.companyId !== undefined ||
    values.companyName ||
    values.projectId != null ||
    values.tripId != null
  );
}

function toApplyInput(
  suggestion: TransactionClassificationSuggestion,
  group: ClassificationSuggestionGroup,
  values: EffectiveValues
): ApplyTransactionClassificationInput {
  return {
    transactionId: suggestion.transactionId,
    categoryId: values.categoryId,
    categoryName: values.categoryId === undefined ? values.categoryName : undefined,
    categoryType: group.categoryType,
    companyId: values.companyId,
    companyName: values.companyId === undefined ? values.companyName : undefined,
    projectId: values.projectId ?? undefined,
    tripId: values.tripId ?? undefined,
  };
}

export default function AiClassificationReview({
  suggestions,
  categories,
  companies,
  projects = [],
  trips = [],
  onApply,
  onClear,
  onRemove,
}: AiClassificationReviewProps) {
  const { t } = useTranslation(['ai', 'common']);
  const { money, date } = useFormatters();
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());
  const [edits, setEdits] = useState<Record<string, GroupEdit>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [editing, setEditing] = useState<Record<string, boolean>>({});
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seenSuggestions = useRef(new WeakSet<TransactionClassificationSuggestion>());

  const groups = useMemo(() => groupClassificationSuggestions(suggestions), [suggestions]);

  // A newly staged suggestion with values starts selected; rows that left the
  // list drop out of the selection; the user's other choices are kept.
  // The seen-set is updated here, outside the state updater, which React may
  // call more than once and must stay pure.
  useEffect(() => {
    const present = new Set(suggestions.map((suggestion) => suggestion.transactionId));
    const toSelect = new Set<number>();
    const toDeselect = new Set<number>();
    for (const suggestion of suggestions) {
      if (seenSuggestions.current.has(suggestion)) continue;
      seenSuggestions.current.add(suggestion);
      if (hasProposedValues(suggestion)) toSelect.add(suggestion.transactionId);
      else toDeselect.add(suggestion.transactionId);
    }
    setSelectedIds((current) => {
      const next = new Set([...current].filter((id) => present.has(id) && !toDeselect.has(id)));
      for (const id of toSelect) next.add(id);
      return next;
    });
  }, [suggestions]);

  const valuesByGroup = useMemo(() => {
    const result = new Map<string, EffectiveValues>();
    for (const group of groups) result.set(group.key, effectiveValues(group, edits[group.key], companies));
    return result;
  }, [companies, edits, groups]);

  const applicable = useMemo(() => {
    const inputs: ApplyTransactionClassificationInput[] = [];
    for (const group of groups) {
      const values = valuesByGroup.get(group.key);
      if (!values || !hasValues(values)) continue;
      for (const suggestion of group.suggestions) {
        if (selectedIds.has(suggestion.transactionId)) inputs.push(toApplyInput(suggestion, group, values));
      }
    }
    return inputs;
  }, [groups, selectedIds, valuesByGroup]);

  if (suggestions.length === 0) {
    return null;
  }

  const matchedGroups = groups.filter((group) => group.matched);
  const unmatchedGroups = groups.filter((group) => !group.matched);

  const setGroupSelected = (group: ClassificationSuggestionGroup, selected: boolean) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      for (const suggestion of group.suggestions) {
        if (selected) next.add(suggestion.transactionId);
        else next.delete(suggestion.transactionId);
      }
      return next;
    });
  };

  const toggleRow = (transactionId: number) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(transactionId)) next.delete(transactionId);
      else next.add(transactionId);
      return next;
    });
  };

  const updateEdit = (group: ClassificationSuggestionGroup, patch: GroupEdit) => {
    const nextEdit = { ...edits[group.key], ...patch };
    setEdits((current) => ({ ...current, [group.key]: nextEdit }));
    // Picking a value for a group is the user's decision to apply it.
    if (hasValues(effectiveValues(group, nextEdit, companies))) setGroupSelected(group, true);
  };

  const handleApply = async () => {
    setApplying(true);
    setError(null);
    try {
      await onApply(applicable);
      onRemove(applicable.map((input) => input.transactionId));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('classificationReview.applyFailed'));
    } finally {
      setApplying(false);
    }
  };

  const sourceText = (group: ClassificationSuggestionGroup): string | null => {
    switch (group.source) {
      case 'history':
        return t('classificationReview.source.history', { count: group.evidenceCount ?? 1 });
      case 'merchantRule':
        return t('classificationReview.source.merchantRule');
      case 'catalog':
        return t('classificationReview.source.catalog');
      case 'model':
        return group.reason
          ? t('classificationReview.source.modelWithReason', { reason: group.reason })
          : t('classificationReview.source.model');
      default:
        return null;
    }
  };

  const projectLabel = (id: number): string => {
    const name = projects.find((project) => project.id === id)?.name;
    return name ? t('classificationReview.projectNamed', { name }) : t('classificationReview.project', { id });
  };
  const tripLabel = (id: number): string => {
    const name = trips.find((trip) => trip.id === id)?.name;
    return name ? t('classificationReview.tripNamed', { name }) : t('classificationReview.trip', { id });
  };

  const groupTotal = (group: ClassificationSuggestionGroup): string | null => {
    const currencies = new Set(group.suggestions.map((suggestion) => suggestion.transaction?.account_currency ?? ''));
    if (currencies.size !== 1) return null;
    const total = group.suggestions.reduce((sum, suggestion) => sum + (suggestion.transaction?.amount ?? 0), 0);
    return money(total, [...currencies][0] || undefined);
  };

  const renderGroup = (group: ClassificationSuggestionGroup) => {
    const values = valuesByGroup.get(group.key) ?? { isNewCategory: false };
    const canApply = hasValues(values);
    const selectedCount = group.suggestions.filter((suggestion) => selectedIds.has(suggestion.transactionId)).length;
    const allSelected = canApply && selectedCount === group.suggestions.length;
    const someSelected = canApply && selectedCount > 0 && !allSelected;
    const isEditing = editing[group.key] ?? !group.matched;
    const isExpanded = expanded[group.key] ?? false;
    const total = groupTotal(group);
    const source = sourceText(group);
    const typedCategories = categories.filter((category) => category.type === group.categoryType);
    const companySuggestion = suggestedCompanyName(group.merchantKey);
    const companyOptions = [
      ...(companySuggestion && !companies.some((company) => company.name.toLowerCase() === companySuggestion.toLowerCase())
        ? [companySuggestion]
        : []),
      ...companies.map((company) => company.name),
    ];
    const selectedCategory = values.categoryId !== undefined
      ? typedCategories.find((category) => category.id === values.categoryId) ?? null
      : null;

    return (
      <Box key={group.key} data-testid="ai-classification-group">
        <Stack direction="row" alignItems="flex-start" spacing={0.5}>
          <Checkbox
            size="small"
            checked={allSelected}
            indeterminate={someSelected}
            disabled={!canApply}
            onChange={(event) => setGroupSelected(group, event.target.checked)}
            inputProps={{ 'aria-label': t('classificationReview.selectGroup', { name: group.label }) }}
            sx={{ mt: -0.5 }}
          />
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography variant="body2" fontWeight={600} noWrap title={group.label}>
              {group.label}
            </Typography>
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
              {t('classificationReview.transactionCount', { count: group.suggestions.length })}
              {total ? ` · ${total}` : ''}
            </Typography>

            {canApply ? (
              <Stack direction="row" spacing={0.5} useFlexGap flexWrap="wrap" sx={{ mt: 0.5 }}>
                {values.categoryName && (
                  <Chip
                    size="small"
                    label={t('classificationReview.category', { name: values.categoryName })}
                    color={values.isNewCategory ? 'warning' : 'default'}
                  />
                )}
                {values.isNewCategory && (
                  <Chip size="small" variant="outlined" color="warning" label={t('classificationReview.newCategory')} />
                )}
                {values.companyName && (
                  <Chip size="small" label={t('classificationReview.company', { name: values.companyName })} />
                )}
                {values.projectId != null && (
                  <Chip size="small" label={projectLabel(values.projectId)} data-testid="ai-classification-project" />
                )}
                {values.tripId != null && (
                  <Chip size="small" label={tripLabel(values.tripId)} data-testid="ai-classification-trip" />
                )}
              </Stack>
            ) : (
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
                {t('classificationReview.noMatch')}
              </Typography>
            )}

            {source && (
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
                {source}
              </Typography>
            )}

            <Collapse in={isEditing} unmountOnExit>
              <Stack spacing={1} sx={{ mt: 1 }}>
                <Autocomplete
                  size="small"
                  options={typedCategories}
                  value={selectedCategory}
                  getOptionLabel={(option) => option.name}
                  isOptionEqualToValue={(option, value) => option.id === value.id}
                  onChange={(_event, category) => updateEdit(group, { category })}
                  renderInput={(params) => (
                    <TextField
                      {...params}
                      label={t('classificationReview.categoryLabel')}
                      placeholder={values.isNewCategory ? values.categoryName : undefined}
                    />
                  )}
                />
                <Autocomplete
                  size="small"
                  freeSolo
                  options={companyOptions}
                  inputValue={edits[group.key]?.companyName ?? values.companyName ?? ''}
                  onInputChange={(_event, companyName, reason) => {
                    if (reason !== 'reset') updateEdit(group, { companyName });
                  }}
                  onChange={(_event, companyName) => updateEdit(group, { companyName: companyName ?? '' })}
                  renderInput={(params) => (
                    <TextField {...params} label={t('classificationReview.companyLabel')} />
                  )}
                />
              </Stack>
            </Collapse>

            <Collapse in={isExpanded} unmountOnExit>
              <Stack spacing={0.25} sx={{ mt: 1 }}>
                {group.suggestions.map((suggestion) => (
                  <Stack key={suggestion.transactionId} direction="row" alignItems="center" spacing={0.5}>
                    <Checkbox
                      size="small"
                      checked={canApply && selectedIds.has(suggestion.transactionId)}
                      disabled={!canApply}
                      onChange={() => toggleRow(suggestion.transactionId)}
                      inputProps={{ 'aria-label': suggestion.transaction?.description ?? String(suggestion.transactionId) }}
                      sx={{ p: 0.5 }}
                    />
                    <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>
                      {suggestion.transaction?.date ? date(suggestion.transaction.date) : ''}
                    </Typography>
                    <Typography variant="caption" noWrap sx={{ flex: 1, minWidth: 0 }} title={suggestion.transaction?.description}>
                      {suggestion.transaction?.description}
                    </Typography>
                    <Typography variant="caption" sx={{ whiteSpace: 'nowrap' }}>
                      {suggestion.transaction ? money(suggestion.transaction.amount, suggestion.transaction.account_currency) : ''}
                    </Typography>
                  </Stack>
                ))}
              </Stack>
            </Collapse>
          </Box>
          <Stack direction="row" sx={{ mt: -0.5 }}>
            {group.matched && (
              <Tooltip title={t(isEditing ? 'classificationReview.doneEditing' : 'classificationReview.change')}>
                <IconButton
                  size="small"
                  aria-label={t(isEditing ? 'classificationReview.doneEditing' : 'classificationReview.change')}
                  onClick={() => setEditing((current) => ({ ...current, [group.key]: !isEditing }))}
                >
                  {isEditing ? <Check fontSize="small" /> : <Edit fontSize="small" />}
                </IconButton>
              </Tooltip>
            )}
            <Tooltip title={t(isExpanded ? 'classificationReview.hideTransactions' : 'classificationReview.showTransactions')}>
              <IconButton
                size="small"
                aria-label={t(isExpanded ? 'classificationReview.hideTransactions' : 'classificationReview.showTransactions')}
                aria-expanded={isExpanded}
                onClick={() => setExpanded((current) => ({ ...current, [group.key]: !isExpanded }))}
              >
                {isExpanded ? <ExpandLess fontSize="small" /> : <ExpandMore fontSize="small" />}
              </IconButton>
            </Tooltip>
          </Stack>
        </Stack>
      </Box>
    );
  };

  const renderSection = (title: string, sectionGroups: ClassificationSuggestionGroup[], testId: string) => {
    if (sectionGroups.length === 0) return null;
    const rowCount = sectionGroups.reduce((sum, group) => sum + group.suggestions.length, 0);
    return (
      <Box data-testid={testId} sx={{ mb: 2 }}>
        <Typography variant="overline" color="text.secondary" sx={{ display: 'block', lineHeight: 2 }}>
          {title} · {t('classificationReview.transactionCount', { count: rowCount })}
        </Typography>
        <Stack spacing={1} divider={<Divider flexItem />}>
          {sectionGroups.map(renderGroup)}
        </Stack>
      </Box>
    );
  };

  return (
    <Box sx={{ p: 2, borderTop: 1, borderColor: 'divider' }}>
      <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 1 }}>
        <Typography variant="subtitle2" fontWeight={600}>
          {t('classificationReview.title')}
        </Typography>
        <Chip size="small" label={t('classificationReview.staged', { count: suggestions.length })} />
      </Stack>

      {error && (
        <Alert severity="error" sx={{ mb: 1 }}>
          {error}
        </Alert>
      )}

      {renderSection(t('classificationReview.readyTitle'), matchedGroups, 'ai-classification-ready')}
      {renderSection(t('classificationReview.needsChoiceTitle'), unmatchedGroups, 'ai-classification-needs-choice')}

      <Stack direction="row" spacing={1}>
        <Button
          variant="contained"
          size="small"
          startIcon={<Check />}
          onClick={() => void handleApply()}
          disabled={applying || applicable.length === 0}
        >
          {t('classificationReview.applyCount', { count: applicable.length })}
        </Button>
        <Button
          variant="outlined"
          size="small"
          startIcon={<Clear />}
          onClick={onClear}
          disabled={applying}
        >
          {t('common:actions.clear')}
        </Button>
      </Stack>
    </Box>
  );
}
