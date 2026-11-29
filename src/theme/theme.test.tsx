// @vitest-environment jsdom

import { Box } from '@mui/material';
import { useTheme } from '@mui/material/styles';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import React, { PropsWithChildren } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  BUILT_IN_THEME_PRESETS,
  CustomThemeProvider,
  DESKTOP_DENSITY_QUERY,
  THEME_DENSITY_STORAGE_KEY,
  THEME_PREFERENCE_CHOSEN_STORAGE_KEY,
  THEME_PREFERENCE_STORAGE_KEY,
  createAppTheme,
  resolveThemeDensity,
  useThemePreferences,
} from './theme';

function installMatchMediaMock(initialMode: 'light' | 'dark' = 'light') {
  let currentMode = initialMode;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();

  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: currentMode === 'dark',
      media: query,
      onchange: null,
      addEventListener: (_eventName: string, listener: (event: MediaQueryListEvent) => void) => {
        listeners.add(listener);
      },
      removeEventListener: (_eventName: string, listener: (event: MediaQueryListEvent) => void) => {
        listeners.delete(listener);
      },
      addListener: (listener: (event: MediaQueryListEvent) => void) => {
        listeners.add(listener);
      },
      removeListener: (listener: (event: MediaQueryListEvent) => void) => {
        listeners.delete(listener);
      },
      dispatchEvent: () => true,
    })),
  });

  return {
    setMode(nextMode: 'light' | 'dark') {
      currentMode = nextMode;
      const event = {
        matches: nextMode === 'dark',
        media: '(prefers-color-scheme: dark)',
      } as MediaQueryListEvent;

      listeners.forEach((listener) => listener(event));
    },
  };
}

function ThemeWrapper({ children }: PropsWithChildren) {
  return <CustomThemeProvider>{children}</CustomThemeProvider>;
}

function ThemeProbe() {
  const theme = useTheme();

  return <Box data-testid="theme-probe" data-mode={theme.palette.mode} />;
}

describe('createAppTheme', () => {
  it('builds the dark preset with dark palette mode', () => {
    const theme = createAppTheme('dark');

    expect(theme.palette.mode).toBe('dark');
    expect(theme.palette.background.default).toBe('#0f172a');
  });

  it('builds the compact preset with denser spacing tokens', () => {
    const compactTheme = createAppTheme('compact');
    const lightTheme = createAppTheme('light');

    expect(compactTheme.spacing(1)).toBe('7px');
    expect(lightTheme.spacing(1)).toBe('8px');
    expect(compactTheme.shape.borderRadius).toBe(6);
    expect(lightTheme.shape.borderRadius).toBe(8);
  });

  it('builds the system preset from the resolved palette mode', () => {
    const theme = createAppTheme('system', 'dark');

    expect(theme.palette.mode).toBe('dark');
    expect(theme.palette.background.default).toBe('#0f172a');
  });

  it('applies an explicit density independently of the colour preset', () => {
    const compactDark = createAppTheme('dark', 'dark', 'compact');
    const comfortableCompactPreset = createAppTheme('compact', 'light', 'comfortable');

    expect(compactDark.palette.mode).toBe('dark');
    expect(compactDark.spacing(1)).toBe('7px');
    expect(compactDark.components?.MuiTextField?.defaultProps).toEqual({ size: 'small' });
    expect(comfortableCompactPreset.spacing(1)).toBe('8px');
    expect(comfortableCompactPreset.components?.MuiTextField?.defaultProps).toEqual({});
  });
});

describe('resolveThemeDensity', () => {
  it('uses an explicit preference as-is', () => {
    expect(resolveThemeDensity('compact', 'light', false)).toBe('compact');
    expect(resolveThemeDensity('comfortable', 'compact', true)).toBe('comfortable');
  });

  it('is compact on desktop widths and comfortable below when automatic', () => {
    expect(resolveThemeDensity('auto', 'light', true)).toBe('compact');
    expect(resolveThemeDensity('auto', 'light', false)).toBe('comfortable');
    expect(resolveThemeDensity('auto', 'dark', false)).toBe('comfortable');
  });

  it('keeps the Compact preset compact everywhere when automatic', () => {
    expect(resolveThemeDensity('auto', 'compact', false)).toBe('compact');
  });
});

describe('CustomThemeProvider', () => {
  beforeEach(() => {
    localStorage.clear();
    installMatchMediaMock('light');
  });

  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('exposes the four built-in presets, System first, and defaults to System', () => {
    const { result } = renderHook(() => useThemePreferences(), {
      wrapper: ThemeWrapper,
    });

    expect(result.current.availableThemes).toEqual(BUILT_IN_THEME_PRESETS);
    expect(BUILT_IN_THEME_PRESETS[0].id).toBe('system');
    expect(result.current.selectedThemeId).toBe('system');
    expect(result.current.densityPreference).toBe('auto');
  });

  it('follows a dark device appearance on first load and saves nothing until the user chooses', () => {
    installMatchMediaMock('dark');

    render(
      <CustomThemeProvider>
        <ThemeProbe />
      </CustomThemeProvider>
    );

    expect(screen.getByTestId('theme-probe')).toHaveAttribute('data-mode', 'dark');
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(localStorage.getItem(THEME_PREFERENCE_STORAGE_KEY)).toBeNull();
  });

  it('treats a light preset saved by older builds as the default, but keeps a chosen light', () => {
    localStorage.setItem(THEME_PREFERENCE_STORAGE_KEY, 'light');

    const first = renderHook(() => useThemePreferences(), { wrapper: ThemeWrapper });
    expect(first.result.current.selectedThemeId).toBe('system');
    first.unmount();

    localStorage.setItem(THEME_PREFERENCE_CHOSEN_STORAGE_KEY, '1');

    const second = renderHook(() => useThemePreferences(), { wrapper: ThemeWrapper });
    expect(second.result.current.selectedThemeId).toBe('light');
  });

  it('saves the preset and the chosen marker when the user picks one', () => {
    const { result } = renderHook(() => useThemePreferences(), {
      wrapper: ThemeWrapper,
    });

    act(() => {
      result.current.setSelectedThemeId('light');
    });

    expect(result.current.selectedThemeId).toBe('light');
    expect(localStorage.getItem(THEME_PREFERENCE_STORAGE_KEY)).toBe('light');
    expect(localStorage.getItem(THEME_PREFERENCE_CHOSEN_STORAGE_KEY)).toBe('1');
  });

  it('defaults the automatic density from the viewport width and persists an explicit choice', async () => {
    // The mock answers every media query with the colour mode; light = not desktop.
    const { result } = renderHook(() => useThemePreferences(), {
      wrapper: ThemeWrapper,
    });

    expect(window.matchMedia).toHaveBeenCalledWith(DESKTOP_DENSITY_QUERY);
    expect(result.current.density).toBe('comfortable');

    act(() => {
      result.current.setDensityPreference('compact');
    });

    await waitFor(() => {
      expect(result.current.density).toBe('compact');
      expect(localStorage.getItem(THEME_DENSITY_STORAGE_KEY)).toBe('compact');
    });
  });

  it('reads the stored density and follows storage sync from other tabs', async () => {
    localStorage.setItem(THEME_DENSITY_STORAGE_KEY, 'compact');

    const { result } = renderHook(() => useThemePreferences(), {
      wrapper: ThemeWrapper,
    });

    await waitFor(() => {
      expect(result.current.density).toBe('compact');
    });

    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: THEME_DENSITY_STORAGE_KEY,
          newValue: 'comfortable',
        })
      );
    });

    await waitFor(() => {
      expect(result.current.densityPreference).toBe('comfortable');
      expect(result.current.density).toBe('comfortable');
    });
  });

  it('reads the stored preference and persists later updates', async () => {
    localStorage.setItem(THEME_PREFERENCE_STORAGE_KEY, 'compact');

    const { result } = renderHook(() => useThemePreferences(), {
      wrapper: ThemeWrapper,
    });

    await waitFor(() => {
      expect(result.current.selectedThemeId).toBe('compact');
    });

    act(() => {
      result.current.setSelectedThemeId('dark');
    });

    await waitFor(() => {
      expect(localStorage.getItem(THEME_PREFERENCE_STORAGE_KEY)).toBe('dark');
    });
  });

  it('falls back to System for invalid stored values and responds to storage sync', async () => {
    localStorage.setItem(THEME_PREFERENCE_STORAGE_KEY, 'unexpected');

    const { result } = renderHook(() => useThemePreferences(), {
      wrapper: ThemeWrapper,
    });

    await waitFor(() => {
      expect(result.current.selectedThemeId).toBe('system');
    });

    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: THEME_PREFERENCE_STORAGE_KEY,
          newValue: 'compact',
        })
      );
    });

    await waitFor(() => {
      expect(result.current.selectedThemeId).toBe('compact');
    });
  });

  it('follows system color-scheme changes when the system preset is selected', async () => {
    const matchMediaController = installMatchMediaMock('light');

    render(
      <CustomThemeProvider>
        <ThemeProbe />
      </CustomThemeProvider>
    );

    expect(screen.getByTestId('theme-probe')).toHaveAttribute('data-mode', 'light');

    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: THEME_PREFERENCE_STORAGE_KEY,
          newValue: 'dark',
        })
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId('theme-probe')).toHaveAttribute('data-mode', 'dark');
    });

    localStorage.setItem(THEME_PREFERENCE_STORAGE_KEY, 'system');

    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: THEME_PREFERENCE_STORAGE_KEY,
          newValue: 'system',
        })
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId('theme-probe')).toHaveAttribute('data-mode', 'light');
    });

    act(() => {
      matchMediaController.setMode('dark');
    });

    await waitFor(() => {
      expect(screen.getByTestId('theme-probe')).toHaveAttribute('data-mode', 'dark');
    });
  });
});
