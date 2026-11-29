"use client";

import { useCallback, useMemo, useRef } from 'react';

import type { DatabaseService } from '../lib/databaseService';
import type { IncomeSourceSaveInput } from '../lib/databaseServiceIncomeSources';
import type {
  BudgetCarryMode,
  BudgetPeriod,
  BudgetPlanWithCategories,
  BudgetStatus,
  IncomeDepositKind,
  IncomeSource,
  IncomeSourceMatchRuleInput,
} from '../types/database';
import type {
  DetectedPayroll,
  DetectPayrollOptions,
  IncomeDepositRow,
  IncomePaycheck,
  IncomeSourcePaycheckSummary,
} from '../types/incomeSources';

export interface BudgetPlanInput {
  effectiveMonth: string;
  totalAmount?: number | null;
  notes?: string | null;
  categories: Array<{
    category_id: number;
    amount: number;
    carry_mode?: BudgetCarryMode;
    carry_reset?: boolean | number;
  }>;
}

/** A source with its direct-deposit split and statement descriptions (schema v10). */
export type IncomeSourceInput = IncomeSourceSaveInput;

export interface IncomeMatchPreviewInput {
  rules: IncomeSourceMatchRuleInput[];
  accountIds?: number[];
  sourceId?: number | null;
}

export interface DatabaseBudgetSlice {
  getBudgetPlans: () => Promise<BudgetPlanWithCategories[]>;
  saveBudgetPlan: (input: BudgetPlanInput) => Promise<number>;
  deleteBudgetPlan: (id: number) => Promise<void>;
  getEffectiveBudgetPlan: (month: string) => Promise<BudgetPlanWithCategories | null>;
  getBudgetStatus: (period: BudgetPeriod) => Promise<BudgetStatus>;
  getIncomeSources: () => Promise<IncomeSource[]>;
  addIncomeSource: (input: IncomeSourceInput) => Promise<number>;
  updateIncomeSource: (id: number, input: IncomeSourceInput) => Promise<void>;
  deleteIncomeSource: (id: number) => Promise<void>;
  /**
   * Links income rows to the salary sources (idempotent). The Budget page runs
   * it before it reads its figures, so edited, imported and deleted rows are
   * reflected; saving a source runs it too.
   */
  /** Resolves true when links changed (the page then reloads its income figures). */
  syncIncomeDeposits: () => Promise<boolean>;
  getIncomePaychecks: (source: IncomeSource) => Promise<IncomePaycheck[]>;
  getIncomePaycheckSummaries: (sources: IncomeSource[]) => Promise<Record<number, IncomeSourcePaycheckSummary>>;
  previewIncomeMatches: (input: IncomeMatchPreviewInput) => Promise<IncomeDepositRow[]>;
  detectPayroll: (options: DetectPayrollOptions & { sourceId?: number | null }) => Promise<DetectedPayroll[]>;
  setIncomePaycheckKind: (sourceId: number, payDate: string, fromKind: IncomeDepositKind, toKind: IncomeDepositKind) => Promise<void>;
  excludeIncomeDeposit: (transactionId: number) => Promise<void>;
  updateIncomeSourceAmount: (id: number, amount: number) => Promise<void>;
}

type BudgetService = Pick<
  DatabaseService,
  | 'getBudgetPlans'
  | 'saveBudgetPlan'
  | 'deleteBudgetPlan'
  | 'getEffectiveBudgetPlan'
  | 'getBudgetStatus'
  | 'getIncomeSources'
  | 'addIncomeSource'
  | 'updateIncomeSource'
  | 'deleteIncomeSource'
  | 'incomeSources'
>;

interface UseDatabaseBudgetSliceOptions {
  databaseService: BudgetService | null;
  refreshBudgets: () => Promise<void>;
}

export function useDatabaseBudgetSlice({
  databaseService,
  refreshBudgets,
}: UseDatabaseBudgetSliceOptions): DatabaseBudgetSlice {
  const requireService = useCallback(() => {
    if (!databaseService) {
      throw new Error('Database service not initialized');
    }

    return databaseService;
  }, [databaseService]);

  const getBudgetPlans = useCallback(
    async (): Promise<BudgetPlanWithCategories[]> => requireService().getBudgetPlans(),
    [requireService]
  );

  const saveBudgetPlan = useCallback(
    async (input: BudgetPlanInput): Promise<number> => {
      const id = await requireService().saveBudgetPlan(input);
      await refreshBudgets();
      return id;
    },
    [refreshBudgets, requireService]
  );

  const deleteBudgetPlan = useCallback(
    async (id: number): Promise<void> => {
      await requireService().deleteBudgetPlan(id);
      await refreshBudgets();
    },
    [refreshBudgets, requireService]
  );

  const getEffectiveBudgetPlan = useCallback(
    async (month: string): Promise<BudgetPlanWithCategories | null> =>
      requireService().getEffectiveBudgetPlan(month),
    [requireService]
  );

  const getBudgetStatus = useCallback(
    async (period: BudgetPeriod): Promise<BudgetStatus> => requireService().getBudgetStatus(period),
    [requireService]
  );

  const getIncomeSources = useCallback(
    async (): Promise<IncomeSource[]> => requireService().getIncomeSources(),
    [requireService]
  );

  const addIncomeSource = useCallback(
    async (input: IncomeSourceInput): Promise<number> => {
      const service = requireService();
      const id = await service.addIncomeSource(input);
      await service.incomeSources.applyMatching();
      await refreshBudgets();
      return id;
    },
    [refreshBudgets, requireService]
  );

  const updateIncomeSource = useCallback(
    async (id: number, input: IncomeSourceInput): Promise<void> => {
      const service = requireService();
      await service.updateIncomeSource(id, input);
      await service.incomeSources.applyMatching();
      await refreshBudgets();
    },
    [refreshBudgets, requireService]
  );

  const deleteIncomeSource = useCallback(
    async (id: number): Promise<void> => {
      const service = requireService();
      await service.deleteIncomeSource(id);
      // The deposits it held may belong to another source.
      await service.incomeSources.applyMatching();
      await refreshBudgets();
    },
    [refreshBudgets, requireService]
  );

  // Calls while a run is in flight share it, so each caller learns whether
  // links changed (a page effect that runs twice must not miss the change).
  const syncInFlight = useRef<Promise<boolean> | null>(null);
  const syncIncomeDeposits = useCallback((): Promise<boolean> => {
    if (!syncInFlight.current) {
      syncInFlight.current = requireService().incomeSources.applyMatching()
        .then((summary) => summary.changed > 0)
        .finally(() => { syncInFlight.current = null; });
    }
    return syncInFlight.current;
  }, [requireService]);

  const getIncomePaychecks = useCallback(
    async (source: IncomeSource): Promise<IncomePaycheck[]> => requireService().incomeSources.getPaychecks(source),
    [requireService]
  );

  const getIncomePaycheckSummaries = useCallback(
    async (sources: IncomeSource[]) => requireService().incomeSources.getPaycheckSummaries(sources),
    [requireService]
  );

  const previewIncomeMatches = useCallback(
    async (input: IncomeMatchPreviewInput) => requireService().incomeSources.previewMatches(input),
    [requireService]
  );

  const detectPayroll = useCallback(
    async (options: DetectPayrollOptions & { sourceId?: number | null }) => requireService().incomeSources.detectPayroll(options),
    [requireService]
  );

  const setIncomePaycheckKind = useCallback(
    async (sourceId: number, payDate: string, fromKind: IncomeDepositKind, toKind: IncomeDepositKind): Promise<void> => {
      await requireService().incomeSources.setPaycheckKind(sourceId, payDate, fromKind, toKind);
      await refreshBudgets();
    },
    [refreshBudgets, requireService]
  );

  const excludeIncomeDeposit = useCallback(
    async (transactionId: number): Promise<void> => {
      await requireService().incomeSources.excludeDeposit(transactionId);
      await refreshBudgets();
    },
    [refreshBudgets, requireService]
  );

  const updateIncomeSourceAmount = useCallback(
    async (id: number, amount: number): Promise<void> => {
      await requireService().incomeSources.updateAmount(id, amount);
      await refreshBudgets();
    },
    [refreshBudgets, requireService]
  );

  return useMemo(
    () => ({
      getBudgetPlans,
      saveBudgetPlan,
      deleteBudgetPlan,
      getEffectiveBudgetPlan,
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
    }),
    [
      addIncomeSource,
      deleteBudgetPlan,
      deleteIncomeSource,
      detectPayroll,
      excludeIncomeDeposit,
      getBudgetPlans,
      getBudgetStatus,
      getEffectiveBudgetPlan,
      getIncomePaycheckSummaries,
      getIncomePaychecks,
      getIncomeSources,
      previewIncomeMatches,
      saveBudgetPlan,
      setIncomePaycheckKind,
      syncIncomeDeposits,
      updateIncomeSource,
      updateIncomeSourceAmount,
    ]
  );
}