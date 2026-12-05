// @vitest-environment jsdom

import { Box } from '@mui/material';
import { useTheme } from '@mui/material/styles';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CustomThemeProvider,
  THEME_PREFERENCE_STORAGE_KEY,
} from '@/theme/theme';
import { useSettingsSlice } from '@/contexts/useDatabaseSlices';

import SettingsPage from './SettingsPage';

vi.mock('@/contexts/useDatabaseSlices', () => ({
  useSettingsSlice: vi.fn(),
  useCurrencyPreferencesSlice: () => ({
    defaultCurrency: 'USD',
    exchangeRates: [],
    accountCurrencies: ['USD'],
    missingRateCurrencies: [],
    setDefaultCurrency: vi.fn().mockResolvedValue(undefined),
    setExchangeRate: vi.fn().mockResolvedValue(undefined),
    deleteExchangeRate: vi.fn().mockResolvedValue(undefined),
  }),
  useLabelsBackupSlice: () => ({
    isDatabaseLoaded: true,
    accounts: [],
    users: [],
    exportTransactionLabels: vi.fn(),
    previewTransactionLabels: vi.fn(),
    countTransactionLabelMatches: vi.fn(),
    importTransactionLabels: vi.fn(),
  }),
}));

const mockedUseSettingsSlice = vi.mocked(useSettingsSlice);

function installMatchMediaMock(isDarkMode = false) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation(() => ({
      matches: isDarkMode,
      media: '(prefers-color-scheme: dark)',
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function ThemeProbe() {
  const theme = useTheme();

  return (
    <Box
      data-testid="theme-probe"
      data-mode={theme.palette.mode}
      data-spacing={theme.spacing(1)}
      data-radius={String(theme.shape.borderRadius)}
    />
  );
}

function renderSettingsPage() {
  return render(
    <CustomThemeProvider>
      <ThemeProbe />
      <SettingsPage onClose={vi.fn()} />
    </CustomThemeProvider>
  );
}

function getThemeRadio(themeId: string) {
  const radio = screen
    .getAllByRole('radio')
    .find(
      (element): element is HTMLInputElement =>
        element instanceof HTMLInputElement && element.value === themeId
    );

  if (!radio) {
    throw new Error(`Theme radio not found for ${themeId}`);
  }

  return radio;
}

describe('SettingsPage theme presets', () => {
  beforeEach(() => {
    localStorage.clear();
    installMatchMediaMock(true);
    mockedUseSettingsSlice.mockReturnValue({
      exportDatabase: vi.fn().mockResolvedValue(null),
      reseedCommunityRules: vi.fn().mockResolvedValue({ skipped: false }),
      getMerchantRuleCounts: vi.fn().mockResolvedValue({ community: 0, user: 0 }),
      getMerchantRulesSeedVersion: vi.fn().mockResolvedValue(1),
      exportMerchantRules: vi.fn().mockResolvedValue({
        table: 'merchant_rules',
        kind: 'custom-rules-export',
        version: 1,
        exported_at: '2026-01-01T00:00:00.000Z',
        note: '',
        data: [],
      }),
      importMerchantRules: vi.fn().mockResolvedValue({ imported: 0, rejected: 0 }),
      connectCloudSource: vi.fn().mockResolvedValue(undefined),
      migrateDatabaseToCloud: vi.fn().mockResolvedValue(undefined),
      saveDatabaseToCurrentCloud: vi.fn().mockResolvedValue(undefined),
      switchToLocalSource: vi.fn(),
      changeMaster: vi.fn().mockResolvedValue({ syncError: null }),
      getUnlockMethods: vi.fn().mockResolvedValue({
        exists: true,
        legacyHeader: false,
        keyId: 'ab'.repeat(16),
        blockSize: 8192,
        isUnlocked: true,
        methods: [
          { slotId: 'cd'.repeat(8), type: 'password', label: 'Password', createdAt: '2026-01-01T00:00:00.000Z', lastUsedAt: null, isMaster: true },
        ],
      }),
      addUnlockSlot: vi.fn(),
      users: [],
      removeUnlockSlot: vi.fn().mockResolvedValue(undefined),
      renameUnlockSlot: vi.fn().mockResolvedValue(undefined),
      lockDatabase: vi.fn().mockResolvedValue({ locked: true, syncError: null }),
      syncNow: vi.fn().mockResolvedValue(undefined),
      setAutoSyncEnabled: vi.fn(),
      setSyncIntervalMinutes: vi.fn(),
      reconnectCloudSource: vi.fn().mockResolvedValue(undefined),
      resolveCloudConflict: vi.fn().mockResolvedValue(undefined),
      disconnectCloudProvider: vi.fn(),
      closeCloudFilePicker: vi.fn(),
      handleCloudFileSelected: vi.fn().mockResolvedValue(undefined),
      disconnectWorker: vi.fn(),
      terminateWorker: vi.fn().mockResolvedValue(undefined),
      isDatabaseLoaded: true,
      databaseSource: 'local',
      databaseSourceState: {
        source: 'local',
        linkedFiles: {},
        lastLocalWriteTimestamp: null,
        lastCloudSyncTimestamp: null,
        lastCloudFileTimestamp: null,
        lastSyncError: null,
        autoSyncEnabled: true,
        syncIntervalMinutes: 60,
        pendingChangesSince: null,
        lastSyncAttemptAt: null,
        conflict: null,
      },
      syncStatus: {
        state: 'disabled',
        pauseReason: null,
        pendingSince: null,
        lastSyncAt: null,
        lastError: null,
      },
      syncStage: null,
      cloudFilePicker: {
        isOpen: false,
        provider: null,
        files: [],
        isLoading: false,
        error: null,
      },
      error: null,
    });
  });

  it('lets users switch between built-in light, dark, compact, and system presets', async () => {
    renderSettingsPage();

    fireEvent.click(screen.getByRole('tab', { name: /display/i }));

    const lightRadio = getThemeRadio('light');
    const darkRadio = getThemeRadio('dark');
    const compactRadio = getThemeRadio('compact');
    const systemRadio = getThemeRadio('system');

    // System is the default and follows the device (dark in this mock).
    expect(systemRadio).toBeChecked();
    expect(screen.getByTestId('theme-probe')).toHaveAttribute('data-mode', 'dark');
    expect(screen.getByText(/saved locally in this browser/i)).toBeInTheDocument();

    fireEvent.click(lightRadio);

    await waitFor(() => {
      expect(lightRadio).toBeChecked();
      expect(screen.getByTestId('theme-probe')).toHaveAttribute('data-mode', 'light');
    });

    expect(localStorage.getItem(THEME_PREFERENCE_STORAGE_KEY)).toBe('light');

    fireEvent.click(systemRadio);

    await waitFor(() => {
      expect(systemRadio).toBeChecked();
      expect(screen.getByTestId('theme-probe')).toHaveAttribute('data-mode', 'dark');
    });

    expect(localStorage.getItem(THEME_PREFERENCE_STORAGE_KEY)).toBe('system');

    fireEvent.click(darkRadio);

    await waitFor(() => {
      expect(darkRadio).toBeChecked();
      expect(screen.getByTestId('theme-probe')).toHaveAttribute('data-mode', 'dark');
    });

    expect(localStorage.getItem(THEME_PREFERENCE_STORAGE_KEY)).toBe('dark');

    fireEvent.click(compactRadio);

    await waitFor(() => {
      expect(compactRadio).toBeChecked();
      expect(screen.getByTestId('theme-probe')).toHaveAttribute('data-spacing', '7px');
      expect(screen.getByTestId('theme-probe')).toHaveAttribute('data-radius', '6');
    });

    expect(localStorage.getItem(THEME_PREFERENCE_STORAGE_KEY)).toBe('compact');
  });

  it('puts Export Database into a processing state so it cannot be started twice', async () => {
    let finishExport: (value: Uint8Array | null) => void = () => {};
    const exportDatabase = vi.fn().mockReturnValue(
      new Promise<Uint8Array | null>((resolve) => {
        finishExport = resolve;
      })
    );
    mockedUseSettingsSlice.mockReturnValue({ ...mockedUseSettingsSlice(), exportDatabase });
    renderSettingsPage();

    fireEvent.click(screen.getByRole('tab', { name: /data & backup/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Export Database' }));

    const busyButton = await screen.findByRole('button', { name: /exporting/i });
    expect(busyButton).toBeDisabled();
    expect(busyButton).toHaveAttribute('aria-busy', 'true');
    // Pointer events are blocked on a disabled button, so drive the handler directly.
    fireEvent.click(busyButton);
    expect(exportDatabase).toHaveBeenCalledTimes(1);

    finishExport(null);

    const idleButton = await screen.findByRole('button', { name: 'Export Database' });
    expect(idleButton).toBeEnabled();
    expect(exportDatabase).toHaveBeenCalledTimes(1);
  });
});
