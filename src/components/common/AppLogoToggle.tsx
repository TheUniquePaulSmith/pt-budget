'use client';

import React, { useSyncExternalStore } from 'react';
import { ButtonBase, Tooltip } from '@mui/material';
import { useTranslation } from 'react-i18next';

import AppLogo from './AppLogo';

// One switch for every shell logo (rail and phone app bar), so collapsing the
// rail or rotating a phone keeps what the user picked. It starts still and
// lasts for this page load; it is not saved.
let logoAnimated = false;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot() {
  return logoAnimated;
}

function getServerSnapshot() {
  return false;
}

function toggleLogoAnimation() {
  logoAnimated = !logoAnimated;
  listeners.forEach((listener) => listener());
}

/** Test hook: put the shared switch back to still. */
export function resetLogoAnimationForTests() {
  logoAnimated = false;
  listeners.forEach((listener) => listener());
}

interface AppLogoToggleProps {
  scale?: number;
  style?: React.CSSProperties;
}

/** The shell's app logo: still until clicked, then flaps until clicked again. */
export default function AppLogoToggle({ scale = 2, style }: AppLogoToggleProps) {
  const { t } = useTranslation('shell');
  const animated = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const label = t('logo.animate');

  return (
    <Tooltip title={label}>
      <ButtonBase
        onClick={toggleLogoAnimation}
        aria-label={label}
        aria-pressed={animated}
        data-testid="app-logo-toggle"
        focusRipple
        sx={{ borderRadius: 1, flexShrink: 0, p: 0.25, m: -0.25 }}
        style={style}
      >
        <AppLogo scale={scale} animated={animated} />
      </ButtonBase>
    </Tooltip>
  );
}
