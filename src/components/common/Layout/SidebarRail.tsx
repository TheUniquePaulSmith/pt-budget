'use client';

/**
 * Desktop navigation: a permanent mini-variant rail (64 ↔ 240 px). Every
 * page control carries `data-testid={page.testId}` and an accessible name
 * equal to `page.label` whether or not the labels are visible, so the e2e
 * selectors (`getByRole('button', { name: 'SQL Query' })`) resolve in both
 * states.
 */

import React, { Fragment } from 'react';
import {
  Box,
  Divider,
  Drawer,
  IconButton,
  List,
  ListItem,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Tooltip,
  Typography,
} from '@mui/material';
import {
  Add as AddTransactionIcon,
  ChevronLeft as CollapseIcon,
  ChevronRight as ExpandIcon,
  InstallDesktop as InstallAppIcon,
  Storage as ManageDataIcon,
} from '@mui/icons-material';
import type { SvgIconProps } from '@mui/material';

import AppLogoToggle from '@/components/common/AppLogoToggle';
import { canOfferInstall, useAppInstall } from '@/components/common/Offline/useAppInstall';

import { useTranslation } from 'react-i18next';

import { getPageLabel, type PageDefinition, type PageId } from './pageRegistry';
import { APP_BAR_HEIGHT, RAIL_WIDTH_COLLAPSED, RAIL_WIDTH_EXPANDED } from './sidebarPreference';

export interface SidebarRailProps {
  pages: PageDefinition[];
  currentPage: PageId;
  expanded: boolean;
  onToggleExpanded: () => void;
  onNavigate: (page: PageId) => void;
  onOpenManageData: () => void;
  /** Quick action shown above the page list (a dialog, not a page). */
  onAddTransaction: () => void;
  /** The Import page: hidden from the page list, offered beside the quick action. */
  importPage: PageDefinition;
  /** Developer console entry (hidden from the page list, reached from the rail footer). */
  developerConsolePage: PageDefinition;
}

interface RailItemProps {
  label: string;
  icon: React.ComponentType<SvgIconProps>;
  expanded: boolean;
  selected?: boolean;
  /** Filled primary-colour emphasis for the main call to action. */
  emphasized?: boolean;
  onClick: () => void;
  testId?: string;
}

function RailItem({ label, icon: Icon, expanded, selected = false, emphasized = false, onClick, testId }: RailItemProps) {
  const button = (
    <ListItemButton
      onClick={onClick}
      selected={selected}
      aria-current={selected ? 'page' : undefined}
      aria-label={label}
      data-testid={testId}
      sx={{
        minHeight: 40,
        px: 1.5,
        justifyContent: expanded ? 'flex-start' : 'center',
        borderRadius: 1,
        mx: 0.75,
        my: 0.25,
        '&.Mui-selected': { bgcolor: 'action.selected' },
        ...(emphasized && {
          bgcolor: 'primary.main',
          color: 'primary.contrastText',
          '&:hover': { bgcolor: 'primary.dark' },
        }),
      }}
    >
      <ListItemIcon
        sx={{
          minWidth: 0,
          mr: expanded ? 1.5 : 0,
          justifyContent: 'center',
          color: emphasized ? 'inherit' : selected ? 'primary.main' : undefined,
        }}
      >
        <Icon fontSize="small" />
      </ListItemIcon>
      {expanded && <ListItemText primary={label} slotProps={{ primary: { variant: 'body2', noWrap: true, fontWeight: selected ? 600 : 500 } }} />}
    </ListItemButton>
  );

  return (
    <ListItem disablePadding sx={{ display: 'block' }}>
      {expanded ? button : <Tooltip title={label} placement="right">{button}</Tooltip>}
    </ListItem>
  );
}

const SECTION_ORDER: PageDefinition['section'][] = ['main', 'tools', 'system'];

export default function SidebarRail({
  pages,
  currentPage,
  expanded,
  onToggleExpanded,
  onNavigate,
  onOpenManageData,
  onAddTransaction,
  importPage,
  developerConsolePage,
}: SidebarRailProps) {
  const { t } = useTranslation(['shell', 'common']);
  const installState = useAppInstall();
  const width = expanded ? RAIL_WIDTH_EXPANDED : RAIL_WIDTH_COLLAPSED;
  const sections = SECTION_ORDER.map((section) => pages.filter((page) => page.section === section)).filter(
    (group) => group.length > 0
  );
  const toggleLabel = expanded ? t('sidebar.collapse') : t('sidebar.expand');

  return (
    <Drawer
      variant="permanent"
      data-testid="sidebar-rail"
      data-expanded={String(expanded)}
      sx={{
        width,
        flexShrink: 0,
        whiteSpace: 'nowrap',
        '& .MuiDrawer-paper': {
          width,
          overflowX: 'hidden',
          boxSizing: 'border-box',
          display: 'flex',
          flexDirection: 'column',
          transition: (theme) =>
            theme.transitions.create('width', {
              easing: theme.transitions.easing.sharp,
              duration: theme.transitions.duration.shorter,
            }),
        },
        transition: (theme) =>
          theme.transitions.create('width', {
            easing: theme.transitions.easing.sharp,
            duration: theme.transitions.duration.shorter,
          }),
      }}
    >
      {/* The toggle lives in the rail header (top-left) rather than the footer so
          nothing docked to the bottom-left corner of the viewport can cover it. */}
      <Box
        sx={{
          height: APP_BAR_HEIGHT,
          display: 'flex',
          alignItems: 'center',
          justifyContent: expanded ? 'flex-start' : 'center',
          pl: expanded ? 2 : 0,
          pr: expanded ? 1 : 0,
          gap: 1,
          borderBottom: 1,
          borderColor: 'divider',
          flexShrink: 0,
        }}
      >
        {expanded && (
          <>
            <AppLogoToggle scale={2} />
            <Typography variant="subtitle2" component="div" noWrap sx={{ fontWeight: 700, flex: 1, minWidth: 0 }}>
              {t('common:appName')}
            </Typography>
          </>
        )}
        <Tooltip title={toggleLabel} placement="right">
          <IconButton size="small" onClick={onToggleExpanded} aria-label={toggleLabel} data-testid="sidebar-toggle">
            {expanded ? <CollapseIcon fontSize="small" /> : <ExpandIcon fontSize="small" />}
          </IconButton>
        </Tooltip>
      </Box>

      <List dense disablePadding aria-label={t('nav.quickActions')} sx={{ py: 0.5, flexShrink: 0 }}>
        <RailItem
          label={t('nav.addTransaction')}
          icon={AddTransactionIcon}
          expanded={expanded}
          emphasized
          onClick={onAddTransaction}
          testId="rail-add-transaction"
        />
        <RailItem
          label={getPageLabel(importPage, t)}
          icon={importPage.icon}
          expanded={expanded}
          onClick={() => onNavigate(importPage.id)}
          testId={importPage.testId}
        />
      </List>
      <Divider />

      <Box component="nav" aria-label={t('nav.pages')} sx={{ flex: 1, overflowY: 'auto', overflowX: 'hidden', py: 0.5 }}>
        {sections.map((group, index) => (
          <Fragment key={group[0].section}>
            {index > 0 && <Divider sx={{ my: 0.5 }} />}
            <List dense disablePadding>
              {group.map((page) => (
                <RailItem
                  key={page.id}
                  label={getPageLabel(page, t)}
                  icon={page.icon}
                  expanded={expanded}
                  selected={currentPage === page.id}
                  onClick={() => onNavigate(page.id)}
                  testId={page.testId}
                />
              ))}
            </List>
          </Fragment>
        ))}
      </Box>

      <Divider />
      <List dense disablePadding sx={{ py: 0.5 }}>
        {canOfferInstall(installState) && (
          <RailItem
            label={t('nav.installApp')}
            icon={InstallAppIcon}
            expanded={expanded}
            onClick={installState.install}
            testId="rail-install-app"
          />
        )}
        <RailItem label={t('nav.manageData')} icon={ManageDataIcon} expanded={expanded} onClick={onOpenManageData} testId="rail-manage-data" />
        <RailItem
          label={getPageLabel(developerConsolePage, t)}
          icon={developerConsolePage.icon}
          expanded={expanded}
          onClick={() => onNavigate(developerConsolePage.id)}
          testId={developerConsolePage.testId}
        />
      </List>
    </Drawer>
  );
}
