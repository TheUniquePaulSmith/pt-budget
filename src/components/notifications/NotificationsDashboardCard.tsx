'use client';

/**
 * Dashboard slot: what is due now plus what comes up in the next seven days,
 * with inline done / snooze / dismiss. Renders nothing when there is nothing
 * to show (or notifications are turned off), so the dashboard looks unchanged.
 */

import React, { useMemo, useState } from 'react';
import { Alert, Box, Chip, List, ListItem, ListItemText, Paper, Typography } from '@mui/material';
import { useTranslation } from 'react-i18next';

import { useNotificationBadgeSlice } from '@/contexts/useDatabaseSlices';
import { useFormatters } from '@/contexts/useFormatters';
import {
  DASHBOARD_LOOKAHEAD_DAYS,
  classifyNotifications,
  possiblyStoppedSince,
  selectDue,
  selectUpcomingWithin,
} from '@/lib/notificationService';
import type { ClassifiedNotification } from '@/types/notifications';
import NotificationRowActions from './NotificationRowActions';
import { describeNotification, describeTiming, isUnconfirmedEntry, timingColor, typeChipColor, typeLabel } from './notificationPresentation';
import { useAccountNameLookup } from './useAccountNameLookup';
import { useNotificationsView } from './notificationsStore';

const MAX_ROWS = 8;

export default function NotificationsDashboardCard() {
  const { t } = useTranslation('notifications');
  const { money, date, month } = useFormatters();
  const { notifications, accounts, users, completeNotification, snoozeNotification, dismissNotification, markSeriesStopped } = useNotificationBadgeSlice();
  const view = useNotificationsView();
  const accountName = useAccountNameLookup(accounts, users);
  const [error, setError] = useState<string | null>(null);

  const { due, upcoming } = useMemo(() => {
    if (!view.preferences.enabled) return { due: [], upcoming: [] };
    const classified = classifyNotifications(notifications, view.settings, view.today);
    return {
      due: selectDue(classified),
      upcoming: selectUpcomingWithin(classified, DASHBOARD_LOOKAHEAD_DAYS),
    };
  }, [notifications, view.preferences.enabled, view.settings, view.today]);

  if (due.length === 0 && upcoming.length === 0) return null;

  const renderRow = (entry: ClassifiedNotification) => {
    const text = describeNotification(entry.notification, t, (amount) => money(amount), { date, month, today: view.today, accountName });
    const offersImport = isUnconfirmedEntry(entry) || entry.notification.type === 'stale_account';
    // "It stopped" / "Still active" are words, not icons: they go under the text instead of beside it.
    const asksIfStopped = possiblyStoppedSince(entry.notification) !== null;
    const actions = (
      <NotificationRowActions
        notification={entry.notification}
        title={text.title}
        onComplete={completeNotification}
        onSnooze={snoozeNotification}
        onDismiss={dismissNotification}
        onSeriesStopped={markSeriesStopped}
        onError={setError}
        today={view.today}
      />
    );
    return (
      <ListItem
        key={entry.notification.id}
        disableGutters
        divider
        data-testid={`dashboard-notification-${entry.notification.id}`}
        secondaryAction={asksIfStopped ? undefined : actions}
        // Room for the row actions: a fourth (import) on an unconfirmed payment or a stale account.
        sx={{ pr: asksIfStopped ? 0 : offersImport ? 19 : 15 }}
      >
        <ListItemText
          primary={
            <Box display="flex" alignItems="center" gap={1} flexWrap="wrap">
              <Typography variant="body2" fontWeight={600}>
                {text.title}
              </Typography>
              <Chip size="small" label={typeLabel(entry.notification.type, t)} color={typeChipColor(entry.notification, view.today)} variant="outlined" />
            </Box>
          }
          secondary={
            <Box component="span" display="flex" alignItems="center" flexWrap="wrap" gap={1}>
              <Chip size="small" label={describeTiming(entry, t, date)} color={timingColor(entry)} variant="outlined" />
              {!asksIfStopped && entry.occurrence && (
                <Typography component="span" variant="caption" color="text.secondary">
                  {date(entry.occurrence)}
                </Typography>
              )}
              {asksIfStopped && actions}
            </Box>
          }
          slotProps={{ secondary: { component: 'div' } }}
        />
      </ListItem>
    );
  };

  const shownDue = due.slice(0, MAX_ROWS);
  const shownUpcoming = upcoming.slice(0, Math.max(0, MAX_ROWS - shownDue.length));
  const hiddenCount = due.length + upcoming.length - shownDue.length - shownUpcoming.length;

  return (
    <Paper sx={{ p: 3, mb: 4 }} data-testid="notifications-dashboard-card">
      <Box display="flex" alignItems="center" justifyContent="space-between" flexWrap="wrap" gap={1} mb={1}>
        <Typography variant="h6">{t('dashboardCard.title')}</Typography>
        <Typography variant="body2" color="text.secondary">
          {t('dashboardCard.summary', { due: due.length, upcoming: upcoming.length, days: DASHBOARD_LOOKAHEAD_DAYS })}
        </Typography>
      </Box>
      {error && (
        <Alert severity="error" sx={{ mb: 1 }} onClose={() => setError(null)}>
          {error}
        </Alert>
      )}
      <List dense disablePadding>
        {shownDue.map(renderRow)}
        {shownUpcoming.length > 0 && (
          <ListItem disableGutters sx={{ pt: 1.5 }}>
            <Typography variant="overline" color="text.secondary">
              {t('dashboardCard.comingUp')}
            </Typography>
          </ListItem>
        )}
        {shownUpcoming.map(renderRow)}
      </List>
      {hiddenCount > 0 && (
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
          {t('dashboardCard.more', { count: hiddenCount })}
        </Typography>
      )}
    </Paper>
  );
}
