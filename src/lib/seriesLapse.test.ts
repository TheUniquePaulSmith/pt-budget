import { describe, expect, it } from 'vitest';

import { seriesLapse } from './seriesLapse';

const monthly = { cadence: 'monthly' as const, last_seen_date: '2026-06-25', next_expected_date: '2026-07-25' };

describe('seriesLapse', () => {
  it('asks once three monthly charges in a row did not come', () => {
    expect(seriesLapse(monthly, '2026-12-25', '2026-12-25')).toEqual({ lastPaid: '2026-06-25', firstMissed: '2026-07-25' });
    expect(seriesLapse(monthly, null, '2026-09-28')).not.toBeNull();
    // The third charge (Sep 25) is still inside its posting grace.
    expect(seriesLapse(monthly, null, '2026-09-27')).toBeNull();
  });

  it('does not count months the account is not imported for', () => {
    expect(seriesLapse(monthly, '2026-08-31', '2026-12-25')).toBeNull();
  });

  it('scales with the cadence', () => {
    const at = (cadence: 'weekly' | 'quarterly' | 'yearly' | 'irregular', today: string) =>
      seriesLapse({ cadence, last_seen_date: '2026-01-10', next_expected_date: null }, null, today);
    expect(at('weekly', '2026-02-09')).toBeNull();
    expect(at('weekly', '2026-02-10')).toEqual({ lastPaid: '2026-01-10', firstMissed: '2026-01-17' });
    expect(at('quarterly', '2026-07-12')).toBeNull();
    expect(at('quarterly', '2026-07-13')).not.toBeNull();
    expect(at('yearly', '2027-02-11')).toBeNull();
    expect(at('yearly', '2027-02-12')).not.toBeNull();
    expect(at('irregular', '2028-01-01')).toBeNull();
  });

  it('needs a last charge', () => {
    expect(seriesLapse({ ...monthly, last_seen_date: null }, null, '2026-12-25')).toBeNull();
  });
});
