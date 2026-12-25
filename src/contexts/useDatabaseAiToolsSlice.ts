"use client";

import { useCallback, useMemo } from 'react';

import type { AiAttachmentLimits } from '../lib/aiTools/attachmentLimits';
import type { DatabaseService } from '../lib/databaseService';
import { isWriteSql } from '../../public/database-sql-classifier.js';
import type { AiChangeSet, AiChangeSetMeta, AiChangeSetRun, AiChangeUndoResult } from '../types/aiChangeLog';
import type { AiToolPack, AiToolPackInput, AiToolSetting } from '../types/database';
import type { AiToolPackResultMode } from '../types/aiTools';

/**
 * Provider-domain slice for the AI tool registry and provider configuration
 * (schema v3). Nothing here is a cached collection: the AI panel reads on
 * open. Owned by the AI feature after the foundation lands.
 */
export interface DatabaseAiToolsSlice {
  listToolPacks: () => Promise<AiToolPack[]>;
  getToolPack: (packKey: string) => Promise<AiToolPack | null>;
  upsertToolPack: (input: AiToolPackInput) => Promise<number>;
  setToolPackEnabled: (packKey: string, enabled: boolean) => Promise<void>;
  deleteToolPack: (packKey: string) => Promise<void>;
  listToolSettings: () => Promise<AiToolSetting[]>;
  upsertToolSetting: (setting: AiToolSetting) => Promise<void>;
  deleteToolSetting: (toolName: string) => Promise<void>;
  executeToolPackSql: (
    sql: string,
    params: Array<string | number | boolean | null>,
    resultMode: AiToolPackResultMode
  ) => Promise<unknown>;
  getToolCallLimit: () => Promise<number>;
  setToolCallLimit: (limit: number) => Promise<void>;
  getAttachmentLimits: () => Promise<AiAttachmentLimits>;
  /** Saves the limits clamped to their ceilings and resolves with what was saved. */
  setAttachmentLimits: (limits: AiAttachmentLimits) => Promise<AiAttachmentLimits>;
  getAiProviderConfig: <T = unknown>() => Promise<T | null>;
  setAiProviderConfig: (config: unknown) => Promise<void>;
  clearAiProviderConfig: () => Promise<void>;
  /**
   * Runs `action` with everything this page writes recorded as one change set
   * of the AI change log (schema v11), so it can be undone. The set is `null`
   * when the action wrote nothing.
   */
  runInAiChangeSet: <T>(meta: AiChangeSetMeta, action: () => Promise<T>) => Promise<AiChangeSetRun<T>>;
  /** Closed change sets, newest first. Read on demand, not cached. */
  listAiChangeSets: (limit?: number) => Promise<AiChangeSet[]>;
  /**
   * Undoes a change set. An undo can put back rows of any table, so every
   * cached collection is refreshed when something was reverted.
   */
  undoAiChangeSet: (id: number) => Promise<AiChangeUndoResult>;
}

type AiToolsService = Pick<DatabaseService, 'aiTools' | 'aiChangeLog'>;

interface UseDatabaseAiToolsSliceOptions {
  databaseService: AiToolsService | null;
  /** Reloads every cached collection (after an undo, and after a pack tool wrote: its SQL can touch any table). */
  refreshAllCollections: () => Promise<void>;
}

export function useDatabaseAiToolsSlice({
  databaseService,
  refreshAllCollections,
}: UseDatabaseAiToolsSliceOptions): DatabaseAiToolsSlice {
  const requireService = useCallback(() => {
    if (!databaseService) {
      throw new Error('Database service not initialized');
    }

    return databaseService.aiTools;
  }, [databaseService]);

  const listToolPacks = useCallback(async () => requireService().listPacks(), [requireService]);
  const getToolPack = useCallback(async (packKey: string) => requireService().getPack(packKey), [requireService]);
  const upsertToolPack = useCallback(
    async (input: AiToolPackInput) => requireService().upsertPack(input),
    [requireService]
  );
  const setToolPackEnabled = useCallback(
    async (packKey: string, enabled: boolean) => requireService().setPackEnabled(packKey, enabled),
    [requireService]
  );
  const deleteToolPack = useCallback(async (packKey: string) => requireService().deletePack(packKey), [requireService]);
  const listToolSettings = useCallback(async () => requireService().listToolSettings(), [requireService]);
  const upsertToolSetting = useCallback(
    async (setting: AiToolSetting) => requireService().upsertToolSetting(setting),
    [requireService]
  );
  const deleteToolSetting = useCallback(
    async (toolName: string) => requireService().deleteToolSetting(toolName),
    [requireService]
  );
  const executeToolPackSql = useCallback(
    async (sql: string, params: Array<string | number | boolean | null>, resultMode: AiToolPackResultMode) => {
      const result = await requireService().executePackSql(sql, params, resultMode);
      if (isWriteSql(sql)) {
        await refreshAllCollections();
      }
      return result;
    },
    [refreshAllCollections, requireService]
  );
  const getToolCallLimit = useCallback(async () => requireService().getToolCallLimit(), [requireService]);
  const setToolCallLimit = useCallback(
    async (limit: number) => requireService().setToolCallLimit(limit),
    [requireService]
  );
  const getAttachmentLimits = useCallback(async () => requireService().getAttachmentLimits(), [requireService]);
  const setAttachmentLimits = useCallback(
    async (limits: AiAttachmentLimits) => requireService().setAttachmentLimits(limits),
    [requireService]
  );
  const getAiProviderConfig = useCallback(
    async <T = unknown,>() => requireService().getProviderConfig<T>(),
    [requireService]
  );
  const setAiProviderConfig = useCallback(
    async (config: unknown) => requireService().setProviderConfig(config),
    [requireService]
  );
  const clearAiProviderConfig = useCallback(async () => requireService().clearProviderConfig(), [requireService]);

  const requireChangeLog = useCallback(() => {
    if (!databaseService) {
      throw new Error('Database service not initialized');
    }

    return databaseService.aiChangeLog;
  }, [databaseService]);

  const runInAiChangeSet = useCallback(
    async <T,>(meta: AiChangeSetMeta, action: () => Promise<T>) => requireChangeLog().run(meta, action),
    [requireChangeLog]
  );
  const listAiChangeSets = useCallback(async (limit?: number) => requireChangeLog().list(limit), [requireChangeLog]);
  const undoAiChangeSet = useCallback(
    async (id: number) => {
      const result = await requireChangeLog().undo(id);
      if (result.reverted > 0) {
        await refreshAllCollections();
      }
      return result;
    },
    [refreshAllCollections, requireChangeLog]
  );

  return useMemo(
    () => ({
      listToolPacks,
      getToolPack,
      upsertToolPack,
      setToolPackEnabled,
      deleteToolPack,
      listToolSettings,
      upsertToolSetting,
      deleteToolSetting,
      executeToolPackSql,
      getToolCallLimit,
      setToolCallLimit,
      getAttachmentLimits,
      setAttachmentLimits,
      getAiProviderConfig,
      setAiProviderConfig,
      clearAiProviderConfig,
      runInAiChangeSet,
      listAiChangeSets,
      undoAiChangeSet,
    }),
    [
      runInAiChangeSet,
      listAiChangeSets,
      undoAiChangeSet,
      getAttachmentLimits,
      setAttachmentLimits,
      clearAiProviderConfig,
      deleteToolPack,
      deleteToolSetting,
      executeToolPackSql,
      getAiProviderConfig,
      getToolCallLimit,
      getToolPack,
      listToolPacks,
      listToolSettings,
      setAiProviderConfig,
      setToolCallLimit,
      setToolPackEnabled,
      upsertToolPack,
      upsertToolSetting,
    ]
  );
}
