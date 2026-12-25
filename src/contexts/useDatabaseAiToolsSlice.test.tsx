// @vitest-environment jsdom

import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { DatabaseService } from '../lib/databaseService';
import { useDatabaseAiToolsSlice } from './useDatabaseAiToolsSlice';

describe('useDatabaseAiToolsSlice executeToolPackSql', () => {
  it('reloads the cached collections after a pack tool wrote, and not after it read', async () => {
    const executePackSql = vi.fn().mockResolvedValue({ changes: 1 });
    const refreshAllCollections = vi.fn().mockResolvedValue(undefined);
    const databaseService = { aiTools: { executePackSql } } as unknown as DatabaseService;
    const { result } = renderHook(() => useDatabaseAiToolsSlice({ databaseService, refreshAllCollections }));

    await result.current.executeToolPackSql('SELECT 1', [], 'rows');
    expect(refreshAllCollections).not.toHaveBeenCalled();

    await expect(result.current.executeToolPackSql('UPDATE t SET a = ?', [1], 'changes')).resolves.toEqual({ changes: 1 });
    expect(refreshAllCollections).toHaveBeenCalledTimes(1);
  });
});
