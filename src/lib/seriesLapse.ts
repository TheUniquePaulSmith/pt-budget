/**
 * Whether a recurring charge looks like it stopped: several expected charges
 * in a row never came, although the account's data covers them. That is no
 * longer a late payment but a question for the user ("has it stopped?"), who
 * alone decides; nothing here changes the series. Pure: no React, no database.
 */

import type { RecurringSeries } from '@/types/database';
import { DEFAULT_POSTING_GRACE_DAYS } from './accountFreshness';
import { addDaysISO } from './dateOnly';
import { advanceByCadence } from './recurringCadence';

/**
 * Charges missed in a row before a series looks stopped, and extra days on top
 * of the posting grace. A yearly charge is asked about a month after the one it
 * missed: waiting for a second would take two years.
 */
const LAPSE_RULE: Record<RecurringSeries['cadence'], { missed: number; extraDays: number } | null> = {
  weekly: { missed: 4, extraDays: 0 },
  biweekly: { missed: 3, extraDays: 0 },
  monthly: { missed: 3, extraDays: 0 },
  quarterly: { missed: 2, extraDays: 0 },
  yearly: { missed: 1, extraDays: 30 },
  irregular: null,
};

export interface SeriesLapse {
  /** The last charge seen. */
  lastPaid: string;
  /** The first expected charge that did not come. */
  firstMissed: string;
}

export function seriesLapse(
  series: Pick<RecurringSeries, 'cadence' | 'last_seen_date' | 'next_expected_date'>,
  /** How far the account's data goes; null for an account never imported, where today is all there is. */
  dataThrough: string | null,
  today: string,
  graceDays: number = DEFAULT_POSTING_GRACE_DAYS
): SeriesLapse | null {
  const rule = LAPSE_RULE[series.cadence];
  const lastPaid = series.last_seen_date;
  if (!rule || !lastPaid) return null;

  const last = new Date(`${lastPaid}T00:00:00Z`);
  if (Number.isNaN(last.getTime())) return null;
  let expected = last;
  const dates: string[] = [];
  for (let step = 0; step < rule.missed; step += 1) {
    const next = advanceByCadence(expected, series.cadence);
    if (!next) return null;
    expected = next;
    dates.push(expected.toISOString().slice(0, 10));
  }

  const covered = dataThrough && dataThrough < today ? dataThrough : today;
  if (covered < addDaysISO(dates[dates.length - 1], graceDays + rule.extraDays)) return null;
  const detected = series.next_expected_date;
  return { lastPaid, firstMissed: detected && detected > lastPaid ? detected : dates[0] };
}
