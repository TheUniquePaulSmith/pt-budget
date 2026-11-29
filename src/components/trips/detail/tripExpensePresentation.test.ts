import { describe, expect, it } from 'vitest';

import { tripDateWindow, tripSearchWindow } from './tripExpensePresentation';

describe('tripDateWindow', () => {
  const today = '2026-11-29';

  it('is the trip start through end, not widened', () => {
    expect(tripDateWindow({ start_date: '2026-10-05', end_date: '2026-10-09' }, today)).toEqual({
      start: '2026-10-05',
      end: '2026-10-09',
    });
  });

  it('puts reversed dates in order', () => {
    expect(tripDateWindow({ start_date: '2026-10-09', end_date: '2026-10-05' }, today)).toEqual({
      start: '2026-10-05',
      end: '2026-10-09',
    });
  });

  it('runs a trip with only a start through today', () => {
    expect(tripDateWindow({ start_date: '2026-11-20' }, today)).toEqual({ start: '2026-11-20', end: today });
  });

  it('keeps a future start-only trip to its first day', () => {
    expect(tripDateWindow({ start_date: '2026-12-20', end_date: null }, today)).toEqual({
      start: '2026-12-20',
      end: '2026-12-20',
    });
  });

  it('uses the end date alone as a one-day window', () => {
    expect(tripDateWindow({ end_date: '2026-10-09' }, today)).toEqual({ start: '2026-10-09', end: '2026-10-09' });
  });

  it('has no window without dates', () => {
    expect(tripDateWindow({ start_date: null, end_date: null }, today)).toBeNull();
  });
});

describe('tripSearchWindow', () => {
  it('widens the trip dates by three days', () => {
    expect(tripSearchWindow({ start_date: '2026-10-01', end_date: '2026-10-09' })).toEqual({
      start: '2026-09-28',
      end: '2026-10-12',
    });
  });
});
