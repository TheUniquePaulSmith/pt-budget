// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppNotification } from '@/types/database';
import NotificationRowActions from './NotificationRowActions';

const alert = {
  id: 7,
  kind: 'alert',
  type: 'overdue_payment',
  title: 'Streaming: has it stopped?',
  due_date: '2026-06-20',
  status: 'pending',
  entity_table: 'recurring_series',
  entity_id: 12,
  payload_json: JSON.stringify({ series_id: 12, series_name: 'Streaming', due_date: '2026-06-20', stopped_since: '2026-05-20' }),
} as unknown as AppNotification;

function setup(onSeriesStopped = vi.fn().mockResolvedValue(undefined)) {
  const onDismiss = vi.fn().mockResolvedValue(undefined);
  const onError = vi.fn();
  render(
    <NotificationRowActions
      notification={alert}
      onComplete={vi.fn()}
      onSnooze={vi.fn()}
      onDismiss={onDismiss}
      onSeriesStopped={onSeriesStopped}
      onError={onError}
      today="2026-10-24"
    />
  );
  return { onDismiss, onSeriesStopped, onError };
}

describe('NotificationRowActions: a charge that looks stopped', () => {
  afterEach(cleanup);

  it('makes the series inactive and puts the question away on "It stopped"', async () => {
    const { onDismiss, onSeriesStopped } = setup();
    fireEvent.click(screen.getByTestId('notification-stopped-7'));
    await waitFor(() => expect(onDismiss).toHaveBeenCalledWith(7));
    expect(onSeriesStopped).toHaveBeenCalledWith(12);
  });

  it('leaves the series alone on "Still active"', async () => {
    const { onDismiss, onSeriesStopped } = setup();
    fireEvent.click(screen.getByTestId('notification-still-active-7'));
    await waitFor(() => expect(onDismiss).toHaveBeenCalledWith(7));
    expect(onSeriesStopped).not.toHaveBeenCalled();
  });

  it('keeps the question when the series could not be saved', async () => {
    const { onDismiss, onError } = setup(vi.fn().mockRejectedValue(new Error('locked')));
    fireEvent.click(screen.getByTestId('notification-stopped-7'));
    await waitFor(() => expect(onError).toHaveBeenCalled());
    expect(onDismiss).not.toHaveBeenCalled();
  });
});
