'use client';

/**
 * The panel body shared by every window mode: header (provider + mode
 * controls) and the Chat / Automation / Changes / Tools / Setup tabs.
 */

import React, { useEffect, useRef, useState } from 'react';
import { Box, IconButton, Stack, Tab, Tabs, Tooltip, Typography } from '@mui/material';
import {
  AutoAwesome,
  Close,
  Fullscreen,
  FullscreenExit,
  OpenInNew,
  ViewSidebar,
} from '@mui/icons-material';
import { useTranslation } from 'react-i18next';

import { useFormatters } from '@/contexts/useFormatters';
import { useAiChatRuntimeSlice } from '@/contexts/useWllamaSlices';
import { kindLabel } from '@/lib/aiProviderConfig';
import AiAutomationPanel from './AiAutomationPanel';
import { AiChangesProvider, useAiChanges } from './AiChangesContext';
import AiChangesTab from './AiChangesTab';
import AiChat from './AiChat';
import { useAiPanel } from './AiPanelProvider';
import { useAiProviderContext } from './AiProviderContext';
import AiProviderSetup from './AiProviderSetup';
import { AiReferencesProvider } from './AiReferences';
import AiToolsTab from './AiToolsTab';

export type AiPanelTab = 'chat' | 'automation' | 'changes' | 'tools' | 'setup';

/**
 * Five tabs in a sidebar that can be 320 px wide, with labels that are much
 * longer in some languages: each tab is as wide as its label and they share
 * what is left over; when they do not fit, the strip scrolls.
 */
const TAB_SX = { minHeight: 44, minWidth: 0, maxWidth: 'none', px: 1.25, flex: '1 0 auto' } as const;

interface AiPanelContentProps {
  onClose: () => void;
}

function CountBadge({ count }: { count: number }) {
  if (count <= 0) {
    return null;
  }
  return (
    <Box
      component="span"
      sx={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        minWidth: 18,
        height: 18,
        px: 0.5,
        borderRadius: '9px',
        bgcolor: 'primary.main',
        color: 'primary.contrastText',
        fontSize: '0.65rem',
        fontWeight: 600,
        lineHeight: 1,
      }}
    >
      {count > 99 ? '99+' : count}
    </Box>
  );
}

/** The AI change log is read and undone from several places of the panel (the tab, the tool badges in the chat). */
export default function AiPanelContent(props: AiPanelContentProps) {
  return (
    <AiChangesProvider>
      <AiPanelBody {...props} />
    </AiChangesProvider>
  );
}

function AiPanelBody({ onClose }: AiPanelContentProps) {
  const { t } = useTranslation('ai');
  const { undoableInChat } = useAiChanges();
  const { number } = useFormatters();
  const panel = useAiPanel();
  const { provider, providerLabel, isLocalProvider, isProviderReady, activeProfile } = useAiProviderContext();
  const { loadedModel, contextSizeTokens, maxOutputTokens } = useAiChatRuntimeSlice();
  const [activeTab, setActiveTab] = useState<AiPanelTab>(isProviderReady ? 'chat' : 'setup');
  const wasReadyRef = useRef(isProviderReady);

  useEffect(() => {
    if (isProviderReady && !wasReadyRef.current) {
      setActiveTab('chat');
    }
    wasReadyRef.current = isProviderReady;
  }, [isProviderReady]);

  const automationCount = panel.classificationSuggestions.length + panel.merchantRuleSuggestions.length;

  let caption: string;
  if (isLocalProvider) {
    caption = isProviderReady && loadedModel
      ? t('panelContent.localCaption', {
          input: number(loadedModel.contextLength ?? contextSizeTokens),
          output: number(maxOutputTokens),
        })
      : t('panelContent.noModelLoaded');
  } else {
    caption = t('panelContent.cloudCaption', { provider: kindLabel(provider.kind), model: provider.model });
  }

  const showModeControls = !panel.isStandalone;

  return (
    <Box sx={{ height: '100%', display: 'flex', flexDirection: 'column', bgcolor: 'background.default', minHeight: 0 }} data-testid="ai-panel">
      <Stack
        direction="row"
        alignItems="center"
        justifyContent="space-between"
        sx={{ p: 2, borderBottom: 1, borderColor: 'divider', gap: 1 }}
      >
        <Stack direction="row" spacing={1} alignItems="center" sx={{ minWidth: 0 }}>
          <AutoAwesome color="primary" />
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="h6" fontWeight={600} noWrap data-testid="ai-panel-title">
              {providerLabel}
            </Typography>
            {isLocalProvider && isProviderReady && loadedModel && (
              <Typography
                variant="caption"
                title={loadedModel.name}
                sx={{
                  display: 'block',
                  color: 'text.secondary',
                  fontSize: '0.7rem',
                  lineHeight: 1.3,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  maxWidth: 260,
                }}
              >
                {loadedModel.name}
              </Typography>
            )}
            <Typography
              variant="caption"
              sx={{ display: 'block', color: 'text.secondary', fontSize: '0.7rem', lineHeight: 1.3 }}
              data-testid="ai-panel-caption"
            >
              {caption}
            </Typography>
          </Box>
        </Stack>

        <Stack direction="row" spacing={0} alignItems="center">
          {showModeControls && panel.mode === 'maximized' && (
            <Tooltip title={t('panelContent.showAsSidebar')}>
              <IconButton size="small" onClick={() => panel.setMode('sidebar')} aria-label={t('panelContent.showAsSidebar')} data-testid="ai-mode-sidebar">
                <FullscreenExit fontSize="small" />
              </IconButton>
            </Tooltip>
          )}
          {showModeControls && panel.mode !== 'maximized' && (
            <Tooltip title={t('panelContent.maximize')}>
              <IconButton size="small" onClick={() => panel.setMode('maximized')} aria-label={t('panelContent.maximizeAria')} data-testid="ai-mode-maximize">
                <Fullscreen fontSize="small" />
              </IconButton>
            </Tooltip>
          )}
          {showModeControls && (
            <Tooltip title={t('panelContent.openNewWindow')}>
              <IconButton size="small" onClick={panel.openPopout} aria-label={t('panelContent.openNewWindowAria')} data-testid="ai-mode-popout">
                <OpenInNew fontSize="small" />
              </IconButton>
            </Tooltip>
          )}
          {panel.isStandalone && (
            <Tooltip title={t('panelContent.standaloneHint')}>
              <ViewSidebar fontSize="small" color="disabled" sx={{ mx: 1 }} />
            </Tooltip>
          )}
          <IconButton onClick={onClose} aria-label={t('panelContent.close')} data-testid="ai-panel-close">
            <Close />
          </IconButton>
        </Stack>
      </Stack>

      <Tabs
        value={activeTab}
        onChange={(_, value: AiPanelTab) => setActiveTab(value)}
        variant="scrollable"
        scrollButtons="auto"
        allowScrollButtonsMobile
        sx={{ borderBottom: 1, borderColor: 'divider', minHeight: 44, '& .MuiTabs-scrollButtons': { width: 28 } }}
      >
        <Tab value="chat" label={t('panelContent.tabChat')} sx={TAB_SX} data-testid="ai-tab-chat" />
        <Tab
          value="automation"
          label={
            <Stack direction="row" spacing={0.75} alignItems="center">
              <span>{t('panelContent.tabAutomation')}</span>
              <CountBadge count={automationCount} />
            </Stack>
          }
          sx={TAB_SX}
          data-testid="ai-tab-automation"
        />
        <Tab
          value="changes"
          label={
            <Stack direction="row" spacing={0.75} alignItems="center">
              <span>{t('panelContent.tabChanges')}</span>
              <CountBadge count={undoableInChat.length} />
            </Stack>
          }
          sx={TAB_SX}
          data-testid="ai-tab-changes"
        />
        <Tab value="tools" label={t('panelContent.tabTools')} sx={TAB_SX} data-testid="ai-tab-tools" />
        <Tab value="setup" label={t('panelContent.tabSetup')} sx={TAB_SX} data-testid="ai-tab-setup" />
      </Tabs>

      <Box sx={{ display: activeTab === 'chat' ? 'flex' : 'none', flex: 1, minHeight: 0 }}>
        <AiReferencesProvider messages={panel.messages}>
          <AiChat onReviewableAutomation={() => setActiveTab('automation')} onOpenSetup={() => setActiveTab('setup')} />
        </AiReferencesProvider>
      </Box>

      <Box sx={{ display: activeTab === 'automation' ? 'flex' : 'none', flex: 1, minHeight: 0 }}>
        <AiAutomationPanel
          writeMode={panel.writeMode}
          onWriteModeChange={panel.setWriteMode}
          classificationSuggestions={panel.classificationSuggestions}
          onClearClassifications={panel.clearClassificationSuggestions}
          onRemoveClassifications={panel.removeClassificationSuggestions}
          merchantRuleSuggestions={panel.merchantRuleSuggestions}
          onClearMerchantRuleSuggestions={panel.clearMerchantRuleSuggestions}
        />
      </Box>

      <Box sx={{ display: activeTab === 'changes' ? 'flex' : 'none', flex: 1, minHeight: 0 }}>
        <AiChangesTab />
      </Box>

      <Box sx={{ display: activeTab === 'tools' ? 'flex' : 'none', flex: 1, minHeight: 0 }}>
        <AiToolsTab />
      </Box>

      <Box sx={{ display: activeTab === 'setup' ? 'flex' : 'none', flex: 1, minHeight: 0, flexDirection: 'column', overflow: 'auto' }}>
        <AiProviderSetup activeProfileLabel={activeProfile?.label ?? null} />
      </Box>
    </Box>
  );
}
