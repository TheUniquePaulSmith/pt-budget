'use client';

import { useEffect, useMemo, useState } from 'react';
import { Box, Button, Stack, Typography } from '@mui/material';
import { Edit } from '@mui/icons-material';
import { useTranslation } from 'react-i18next';

import { useBudgetFundsSlice, useBudgetPageSlice } from '@/contexts/useDatabaseSlices';
import { asCarryStatus, currentMonthKey, periodMonthBounds } from '@/lib/budgetCarry';
import { logger } from '@/lib/logging';
import type { BudgetFundStatus, BudgetStatusWithCarry } from '@/types/budgetCarry';
import type { BudgetPeriod, BudgetPlanWithCategories, BudgetStatus, IncomeSource } from '@/types/database';
import type { IncomeSourcePaycheckSummary } from '@/types/incomeSources';

import { BudgetFundsCard } from './BudgetFundsCard';
import { BudgetHistoryList } from './BudgetHistoryList';
import { BudgetPeriodSelector } from './BudgetPeriodSelector';
import { BudgetPlanEditor } from './BudgetPlanEditor';
import { BudgetStatusPanel } from './BudgetStatusPanel';
import { IncomeSourcesManager } from './IncomeSourcesManager';
import { W2Section } from './W2Section';

const log = logger.child({ component: 'BudgetPage' });

function previousMonths(count: number): BudgetPeriod[] {
  const now = new Date();
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(Date.UTC(now.getFullYear(), now.getMonth() - index, 1));
    return { type: 'month', key: `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}` };
  });
}

export default function BudgetPage() {
  const { t } = useTranslation('budget');
  const {
    categories,
    accounts,
    users,
    budgetVersion,
    transactionVersion,
    getBudgetPlans,
    saveBudgetPlan,
    deleteBudgetPlan,
    getBudgetStatus,
    getIncomeSources,
    addIncomeSource,
    updateIncomeSource,
    deleteIncomeSource,
    syncIncomeDeposits,
    getIncomePaychecks,
    getIncomePaycheckSummaries,
    previewIncomeMatches,
    detectPayroll,
    setIncomePaycheckKind,
    excludeIncomeDeposit,
    updateIncomeSourceAmount,
  } = useBudgetPageSlice();
  const { getFundStatus } = useBudgetFundsSlice();
  const [period, setPeriod] = useState<BudgetPeriod>({ type: 'month', key: currentMonthKey() });
  const [status, setStatus] = useState<BudgetStatusWithCarry | null>(null);
  const [plans, setPlans] = useState<BudgetPlanWithCategories[]>([]);
  const [incomeSources, setIncomeSources] = useState<IncomeSource[]>([]);
  const [paycheckSummaries, setPaycheckSummaries] = useState<Record<number, IncomeSourcePaycheckSummary>>({});
  const [history, setHistory] = useState<BudgetStatus[]>([]);
  const [funds, setFunds] = useState<BudgetFundStatus[]>([]);
  const [editorOpen, setEditorOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [incomeSyncKey, setIncomeSyncKey] = useState(0);

  const historyPeriods = useMemo(() => previousMonths(12), []);
  const fundsAsOfMonth = useMemo(() => periodMonthBounds(period).end, [period]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    // Once the page has its figures, paychecks are linked to their sources, so
    // rows edited, imported or deleted since the last visit are matched. It
    // runs after the load (the page and its plan editor never wait on it);
    // nothing changed (the usual case) writes nothing, and when links changed
    // the income figures are read again.
    const sync = () => syncIncomeDeposits().catch((error) => {
      log.warn('Failed to match income deposits', { operation: 'syncIncomeDeposits', error });
      return false;
    });
    const loadIncome = async (sources: IncomeSource[]) => {
      const summaries = await getIncomePaycheckSummaries(sources);
      if (!cancelled) setPaycheckSummaries(summaries);
    };
    Promise.all([
      getBudgetStatus(period),
      getBudgetPlans(),
      getIncomeSources(),
      Promise.all(historyPeriods.map((historyPeriod) => getBudgetStatus(historyPeriod))),
      getFundStatus(fundsAsOfMonth),
    ]).then(async ([nextStatus, nextPlans, nextSources, nextHistory, nextFunds]) => {
      if (cancelled) return;
      setStatus(asCarryStatus(nextStatus));
      setPlans(nextPlans);
      setIncomeSources(nextSources);
      setHistory(nextHistory);
      setFunds(nextFunds);
      setLoading(false);
      // Only the status panel shows income; the history list is spending.
      if (await sync()) {
        const refreshedStatus = await getBudgetStatus(period);
        if (cancelled) return;
        setStatus(asCarryStatus(refreshedStatus));
        setIncomeSyncKey((key) => key + 1);
      }
      await loadIncome(nextSources);
    }).catch((error) => {
      log.error('Failed to load budget page', { operation: 'loadBudgetPage', error });
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [budgetVersion, transactionVersion, period, fundsAsOfMonth, getBudgetPlans, getBudgetStatus, getFundStatus, getIncomePaycheckSummaries, getIncomeSources, historyPeriods, syncIncomeDeposits]);

  return (
    <Box sx={{ flexGrow: 1, p: { xs: 2, sm: 3 } }}>
      <Stack direction={{ xs: 'column', md: 'row' }} justifyContent="space-between" spacing={2} sx={{ mb: 3 }}>
        <Box>
          <Typography variant="h4" fontWeight={700}>{t('page.title')}</Typography>
          <Typography variant="body2" color="text.secondary">{t('page.subtitle')}</Typography>
        </Box>
        <Button variant="contained" startIcon={<Edit />} onClick={() => setEditorOpen(true)}>{t('page.managePlan')}</Button>
      </Stack>

      <Stack spacing={3}>
        <BudgetPeriodSelector period={period} onChange={setPeriod} />
        <BudgetStatusPanel status={status} loading={loading} />
        <Stack direction={{ xs: 'column', lg: 'row' }} spacing={3}>
          <Box flex={2}><BudgetHistoryList statuses={history} onSelect={setPeriod} /></Box>
          <Box flex={1}>
            <Stack spacing={3}>
              <BudgetFundsCard funds={funds} loading={loading} asOfMonth={fundsAsOfMonth} />
              <IncomeSourcesManager
                accounts={accounts}
                users={users}
                sources={incomeSources}
                summaries={paycheckSummaries}
                onAdd={async (input) => { await addIncomeSource(input); }}
                onUpdate={async (id, input) => { await updateIncomeSource(id, input); }}
                onDelete={async (id) => { await deleteIncomeSource(id); }}
                onUpdateAmount={updateIncomeSourceAmount}
                previewMatches={previewIncomeMatches}
                detectPayroll={detectPayroll}
                getPaychecks={getIncomePaychecks}
                setPaycheckKind={setIncomePaycheckKind}
                excludeDeposit={excludeIncomeDeposit}
              />
            </Stack>
          </Box>
        </Stack>
        <W2Section sources={incomeSources} syncKey={incomeSyncKey} />
      </Stack>

      <BudgetPlanEditor
        open={editorOpen}
        onClose={() => setEditorOpen(false)}
        categories={categories}
        plans={plans}
        onSave={async (input) => { await saveBudgetPlan(input); }}
        onDelete={async (id) => { await deleteBudgetPlan(id); setEditorOpen(false); }}
      />
    </Box>
  );
}
