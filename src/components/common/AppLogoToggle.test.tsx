// @vitest-environment jsdom

import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import AppLogoToggle, { resetLogoAnimationForTests } from './AppLogoToggle';

describe('AppLogoToggle', () => {
  beforeEach(() => {
    // The shared setup's matchMedia mock is reset between tests; AppLogo reads prefers-reduced-motion.
    (window.matchMedia as unknown as ReturnType<typeof vi.fn>).mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    resetLogoAnimationForTests();
  });

  it('starts still and toggles the animation on each click', () => {
    render(<AppLogoToggle />);

    const button = screen.getByRole('button', { name: 'Animate logo' });
    const logo = screen.getByTestId('app-logo');
    expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(logo).toHaveAttribute('data-animated', 'false');

    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('app-logo')).toHaveAttribute('data-animated', 'true');

    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('app-logo')).toHaveAttribute('data-animated', 'false');
  });

  it('keeps the choice when the logo is unmounted and shown again', () => {
    const { unmount } = render(<AppLogoToggle />);
    fireEvent.click(screen.getByRole('button', { name: 'Animate logo' }));
    unmount();

    render(<AppLogoToggle />);
    expect(screen.getByTestId('app-logo')).toHaveAttribute('data-animated', 'true');
  });
});
