'use client';

/**
 * Setup tab: Local (the in-browser GGUF model selector, or an OpenAI-compatible
 * server on this machine or network) and Cloud (hosted provider profiles).
 * Profiles are saved through AiProviderContext into the encrypted database;
 * keys are shown masked and never logged.
 */

import React, { useState } from 'react';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Chip,
  CircularProgress,
  Collapse,
  Divider,
  FormControl,
  FormControlLabel,
  FormHelperText,
  IconButton,
  InputAdornment,
  InputLabel,
  List,
  ListItem,
  ListItemText,
  MenuItem,
  Select,
  Stack,
  Switch,
  Tab,
  Tabs,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from '@mui/material';
import {
  Add,
  CheckCircle,
  Cloud,
  Computer,
  Delete,
  Dns,
  Edit,
  ErrorOutline,
  ExpandMore,
  Visibility,
  VisibilityOff,
} from '@mui/icons-material';
import { useTranslation } from 'react-i18next';

import { createDefaultProfile, isCloudKind, kindLabel, redactApiKey, validateProfile } from '@/lib/aiProviderConfig';
import {
  AI_OPENAI_COMPATIBLE_PRESETS,
  AI_PROVIDER_DEFAULT_BASE_URLS,
  type AiCloudProviderKind,
  type AiProviderProfile,
  type AiProviderTestResult,
} from '@/lib/aiProviders';
import {
  isEffortLevel,
  offeredEffortLevels,
  resolveModelCapabilities,
  toDetectedCapabilities,
  toManualCapabilities,
  type AiDetectedModelCapabilities,
  type AiModelCapabilities,
} from '@/lib/aiProviders/capabilities';
import AiModelSelector from './AiModelSelector';
import { useAiProviderContext } from './AiProviderContext';

type SetupTab = 'local' | 'cloud';
type LocalMode = 'browser' | 'endpoint';
type ProfileScope = 'local' | 'cloud';

const CLOUD_KINDS: AiCloudProviderKind[] = ['anthropic', 'openai', 'openai_compatible'];

interface AiProviderSetupProps {
  activeProfileLabel: string | null;
}

interface ProfileFormProps {
  initial: AiProviderProfile;
  /** `local` is the local-endpoint form: no provider picker, optional key, Advanced section. */
  variant: ProfileScope;
  onCancel: () => void;
  onSave: (profile: AiProviderProfile) => Promise<void>;
  onTest: (profile: AiProviderProfile) => Promise<AiProviderTestResult>;
}

interface ProfileManagerProps {
  scope: ProfileScope;
  title: string;
  description: string;
  /** The Cloud tab lists the in-browser model as the first row so it can be switched back to. */
  showBrowserModelRow?: boolean;
}

function TestStatusChip({ result, testing }: { result: AiProviderTestResult | null; testing: boolean }) {
  const { t } = useTranslation('ai');
  if (testing) {
    return <Chip size="small" icon={<CircularProgress size={12} />} label={t('providerSetup.testing')} data-testid="ai-provider-test-status" />;
  }
  if (!result) {
    return null;
  }
  return (
    <Chip
      size="small"
      color={result.ok ? 'success' : 'error'}
      icon={result.ok ? <CheckCircle /> : <ErrorOutline />}
      label={
        result.ok && result.latencyMs !== undefined
          ? t('providerSetup.testResultWithLatency', { message: result.message, latency: result.latencyMs })
          : result.message
      }
      data-testid="ai-provider-test-status"
      data-ok={String(result.ok)}
      sx={{ maxWidth: '100%', '& .MuiChip-label': { whiteSpace: 'normal' }, height: 'auto', py: 0.5 }}
    />
  );
}

function ProfileForm({ initial, variant, onCancel, onSave, onTest }: ProfileFormProps) {
  const { t } = useTranslation(['ai', 'common']);
  const [profile, setProfile] = useState<AiProviderProfile>(initial);
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<AiProviderTestResult | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [modelLabels, setModelLabels] = useState<Record<string, string>>({});
  // What the endpoint reported per model, from the last test. `null` until a test has answered.
  const [modelCapabilities, setModelCapabilities] = useState<Record<string, AiDetectedModelCapabilities> | null>(null);
  // Opening the model list loads it once per endpoint and key; a failure is not retried on every open.
  const [discoveryAttempted, setDiscoveryAttempted] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(Boolean(initial.useClientCertificate));
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const isLocal = variant === 'local';
  const validation = validateProfile(profile);
  // A test may run without a model: it is how the model list is discovered.
  const testValidation = validateProfile(profile, { requireModel: false });
  const showErrors = touched;
  const showPresets = isLocal || profile.kind === 'openai_compatible';
  // Capabilities belong to one model: a profile whose model was changed has none until they are set again.
  const capabilities = resolveModelCapabilities(profile);
  const capabilitiesDetected = capabilities?.source === 'detected';
  const effortLevels = offeredEffortLevels(profile.kind, capabilities);
  const effort = profile.effort && effortLevels.includes(profile.effort) ? profile.effort : '';
  const hasModel = profile.model.trim() !== '';

  /** The capabilities to keep when the model becomes `model`: what the endpoint reported for it, else none. */
  const capabilitiesForModel = (
    model: string,
    reported: Record<string, AiDetectedModelCapabilities> | null
  ): AiModelCapabilities | undefined => {
    const detected = reported?.[model.trim()];
    return detected ? toDetectedCapabilities(model, detected) : undefined;
  };

  const update = (patch: Partial<AiProviderProfile>) => {
    setProfile((current) => {
      const next = { ...current, ...patch };
      if ('baseUrl' in patch && patch.baseUrl !== current.baseUrl) {
        // Another endpoint: what the old one reported no longer applies.
        next.capabilities = undefined;
      } else if ('model' in patch && (patch.model ?? '').trim() !== current.model.trim()) {
        next.capabilities = capabilitiesForModel(patch.model ?? '', modelCapabilities);
      }
      return next;
    });
    setTestResult(null);
    if ('baseUrl' in patch || 'apiKey' in patch || 'useClientCertificate' in patch) {
      // The list belongs to the endpoint it was fetched from.
      clearModels();
    }
  };

  const clearModels = () => {
    setModels([]);
    setModelLabels({});
    setModelCapabilities(null);
    setDiscoveryAttempted(false);
  };

  const changeKind = (kind: AiCloudProviderKind) => {
    const defaults = createDefaultProfile(kind);
    setProfile((current) => ({
      ...current,
      kind,
      baseUrl: AI_PROVIDER_DEFAULT_BASE_URLS[kind],
      model: current.model && current.kind === kind ? current.model : defaults.model,
      label: current.label && current.label !== kindLabel(current.kind) ? current.label : defaults.label,
      capabilities: undefined,
      effort: undefined,
    }));
    setTestResult(null);
    clearModels();
  };

  const setManualCapability = (key: 'images' | 'pdf', value: boolean) => {
    update({
      capabilities: toManualCapabilities(profile.model, {
        images: capabilities?.images ?? false,
        pdf: capabilities?.pdf ?? false,
        [key]: value,
      }),
    });
  };

  const runTest = async () => {
    if (!testValidation.valid) {
      setTouched(true);
      return;
    }
    setTesting(true);
    setDiscoveryAttempted(true);
    try {
      const result = await onTest(profile);
      setTestResult(result);
      setModels(result.models ?? []);
      setModelLabels(result.modelLabels ?? {});
      const reported = result.modelCapabilities ?? null;
      setModelCapabilities(reported);
      const [firstModel] = result.models ?? [];
      setProfile((current) => {
        const model = current.model.trim() || (result.ok && firstModel ? firstModel : '');
        const detected = capabilitiesForModel(model, reported);
        // What the endpoint reports wins; without a report the user's own switches stay.
        const kept = model === current.model.trim() ? current.capabilities : undefined;
        return { ...current, model: model || current.model, capabilities: detected ?? kept };
      });
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    setTouched(true);
    if (!validation.valid) {
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      await onSave({
        ...profile,
        label: profile.label.trim(),
        model: profile.model.trim(),
        baseUrl: profile.baseUrl?.trim(),
        useClientCertificate: profile.useClientCertificate || undefined,
        // Stale capabilities and an effort level the model does not offer are not saved.
        capabilities: capabilities ?? undefined,
        effort: effort || undefined,
      });
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : t('providerSetup.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const modelHelperText = (): string | undefined => {
    if (showErrors && validation.errors.model) {
      return validation.errors.model;
    }
    if (models.length > 0) {
      return t('providerSetup.modelsAvailable', { count: models.length });
    }
    return t('providerSetup.openListHint');
  };

  /** Opening the list (its arrow or the keyboard, not typing) fetches it when nothing is loaded yet. */
  const loadModelsOnOpen = (event: React.SyntheticEvent) => {
    if (event.type === 'change' || testing || models.length > 0 || discoveryAttempted || !testValidation.valid) {
      return;
    }
    void runTest();
  };

  return (
    <Stack spacing={2} component="form" onSubmit={(event) => { event.preventDefault(); void save(); }} data-testid="ai-provider-form">
      {!isLocal && (
        <FormControl size="small" fullWidth>
          <InputLabel id="ai-provider-kind-label">{t('providerSetup.provider')}</InputLabel>
          <Select
            labelId="ai-provider-kind-label"
            label={t('providerSetup.provider')}
            value={profile.kind}
            onChange={(event) => changeKind(event.target.value as AiCloudProviderKind)}
            inputProps={{ 'data-testid': 'ai-provider-kind' }}
          >
            {CLOUD_KINDS.map((kind) => (
              <MenuItem key={kind} value={kind}>
                {kindLabel(kind)}
              </MenuItem>
            ))}
          </Select>
        </FormControl>
      )}

      {showPresets && (
        <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
          {AI_OPENAI_COMPATIBLE_PRESETS.map((preset) => (
            <Chip
              key={preset.label}
              size="small"
              variant="outlined"
              label={preset.label}
              onClick={() => update({ baseUrl: preset.baseUrl, model: preset.model || profile.model, label: profile.label || preset.label })}
            />
          ))}
        </Stack>
      )}

      <TextField
        size="small"
        label={t('common:fields.name')}
        value={profile.label}
        onChange={(event) => update({ label: event.target.value })}
        error={showErrors && Boolean(validation.errors.label)}
        helperText={showErrors ? validation.errors.label : undefined}
        inputProps={{ 'data-testid': 'ai-provider-label' }}
        fullWidth
      />

      <TextField
        size="small"
        label={t('providerSetup.baseUrl')}
        value={profile.baseUrl ?? ''}
        onChange={(event) => update({ baseUrl: event.target.value })}
        error={showErrors && Boolean(validation.errors.baseUrl)}
        helperText={showErrors && validation.errors.baseUrl
          ? validation.errors.baseUrl
          : profile.kind === 'anthropic'
            ? t('providerSetup.anthropicBaseUrlHelp')
            : t('providerSetup.baseUrlHelp')}
        inputProps={{ 'data-testid': 'ai-provider-base-url' }}
        fullWidth
      />

      <TextField
        size="small"
        label={t('providerSetup.apiKey')}
        type={showKey ? 'text' : 'password'}
        value={profile.apiKey ?? ''}
        onChange={(event) => update({ apiKey: event.target.value })}
        error={showErrors && Boolean(validation.errors.apiKey)}
        helperText={showErrors && validation.errors.apiKey
          ? validation.errors.apiKey
          : isLocal
            ? t('providerSetup.apiKeyHelpLocal')
            : t('providerSetup.apiKeyHelp')}
        autoComplete="off"
        inputProps={{ 'data-testid': 'ai-provider-api-key' }}
        InputProps={{
          endAdornment: (
            <InputAdornment position="end">
              <IconButton size="small" onClick={() => setShowKey((current) => !current)} aria-label={showKey ? t('providerSetup.hideApiKey') : t('providerSetup.showApiKey')}>
                {showKey ? <VisibilityOff fontSize="small" /> : <Visibility fontSize="small" />}
              </IconButton>
            </InputAdornment>
          ),
        }}
        fullWidth
      />

      <Autocomplete
        freeSolo
        size="small"
        fullWidth
        options={models}
        forcePopupIcon
        loading={testing}
        loadingText={t('providerSetup.loadingModels')}
        onOpen={loadModelsOnOpen}
        inputValue={profile.model}
        onInputChange={(_, value) => update({ model: value })}
        // Show every discovered model, not just the ones matching the current text.
        filterOptions={(options) => options}
        renderOption={(props, option) => {
          const { key, ...optionProps } = props as React.HTMLAttributes<HTMLLIElement> & { key: React.Key };
          const name = modelLabels[option];
          return (
            <li key={key} {...optionProps} data-testid={`ai-provider-model-option-${option}`}>
              {name && name !== option ? (
                <ListItemText primary={name} secondary={option} sx={{ my: 0 }} />
              ) : (
                option
              )}
            </li>
          );
        }}
        renderInput={(params) => (
          <TextField
            {...params}
            label={t('providerSetup.model')}
            error={showErrors && Boolean(validation.errors.model)}
            helperText={modelHelperText()}
            inputProps={{ ...params.inputProps, 'data-testid': 'ai-provider-model' }}
          />
        )}
      />

      {effortLevels.length > 0 ? (
        <FormControl size="small" fullWidth>
          <InputLabel id="ai-provider-effort-label" shrink>{t('providerSetup.effort')}</InputLabel>
          <Select
            labelId="ai-provider-effort-label"
            label={t('providerSetup.effort')}
            value={effort}
            displayEmpty
            notched
            onChange={(event) => update({ effort: isEffortLevel(event.target.value) ? event.target.value : undefined })}
            inputProps={{ 'data-testid': 'ai-provider-effort' }}
          >
            <MenuItem value="">{t('providerSetup.effortDefault')}</MenuItem>
            {effortLevels.map((level) => (
              <MenuItem key={level} value={level} data-testid={`ai-provider-effort-option-${level}`}>
                {t(`providerSetup.effortLevel.${level}`)}
              </MenuItem>
            ))}
          </Select>
          <FormHelperText>{t('providerSetup.effortHelp')}</FormHelperText>
        </FormControl>
      ) : (
        <Typography variant="caption" color="text.secondary" data-testid="ai-provider-effort-unavailable">
          {t('providerSetup.effortUnavailable')}
        </Typography>
      )}

      <Box data-testid="ai-provider-capabilities" data-source={capabilities?.source ?? 'none'}>
        <Typography variant="subtitle2" fontWeight={600}>
          {t('providerSetup.readsTitle')}
        </Typography>
        <Stack direction="row" spacing={2} alignItems="center" flexWrap="wrap" useFlexGap>
          <FormControlLabel
            control={(
              <Switch
                size="small"
                checked={capabilities?.images ?? false}
                disabled={capabilitiesDetected || !hasModel}
                onChange={(event) => setManualCapability('images', event.target.checked)}
                inputProps={{ 'data-testid': 'ai-provider-reads-images' } as React.InputHTMLAttributes<HTMLInputElement>}
              />
            )}
            label={t('providerSetup.readsImages')}
          />
          <FormControlLabel
            control={(
              <Switch
                size="small"
                checked={capabilities?.pdf ?? false}
                disabled={capabilitiesDetected || !hasModel}
                onChange={(event) => setManualCapability('pdf', event.target.checked)}
                inputProps={{ 'data-testid': 'ai-provider-reads-pdf' } as React.InputHTMLAttributes<HTMLInputElement>}
              />
            )}
            label={t('providerSetup.readsPdf')}
          />
          {profile.kind === 'anthropic' && (
            <Button size="small" onClick={() => void runTest()} disabled={testing || saving} data-testid="ai-provider-detect">
              {t('providerSetup.detectAgain')}
            </Button>
          )}
        </Stack>
        <Typography variant="caption" color="text.secondary" component="p">
          {!hasModel
            ? t('providerSetup.readsNeedModel')
            : capabilitiesDetected
              ? t('providerSetup.readsDetected')
              : profile.kind === 'anthropic'
                ? t('providerSetup.readsNotReported')
                : t('providerSetup.readsManual')}
        </Typography>
      </Box>

      <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
        <Button size="small" variant="outlined" onClick={() => void runTest()} disabled={testing || saving} data-testid="ai-provider-test">
          {t('providerSetup.testConnection')}
        </Button>
        <TestStatusChip result={testResult} testing={testing} />
      </Stack>
      {testResult && !testResult.ok && testResult.hint && (
        <Alert severity="warning" data-testid="ai-provider-test-hint">{testResult.hint}</Alert>
      )}
      {testResult && testResult.ok && testResult.hint && (
        <Alert severity="info">{testResult.hint}</Alert>
      )}

      {isLocal && (
        <Box>
          <Button
            fullWidth
            color="inherit"
            onClick={() => setAdvancedOpen((current) => !current)}
            endIcon={
              <ExpandMore
                sx={{
                  transform: advancedOpen ? 'rotate(180deg)' : 'rotate(0deg)',
                  transition: (theme) => theme.transitions.create('transform'),
                }}
              />
            }
            sx={{ justifyContent: 'space-between', px: 0, textTransform: 'none' }}
            aria-expanded={advancedOpen}
            data-testid="ai-provider-advanced-toggle"
          >
            <Box sx={{ textAlign: 'left' }}>
              <Typography variant="subtitle2" fontWeight={600}>
                {t('providerSetup.advanced')}
              </Typography>
              <Typography variant="caption" color="text.secondary">
                {t('providerSetup.advancedSubtitle')}
              </Typography>
            </Box>
          </Button>
          <Collapse in={advancedOpen} timeout="auto" unmountOnExit>
            <Stack spacing={1} sx={{ pt: 1 }}>
              <FormControlLabel
                control={(
                  <Switch
                    checked={Boolean(profile.useClientCertificate)}
                    onChange={(event) => update({ useClientCertificate: event.target.checked })}
                    inputProps={{ 'data-testid': 'ai-provider-client-cert' } as React.InputHTMLAttributes<HTMLInputElement>}
                  />
                )}
                label={t('providerSetup.presentCertificate')}
              />
              <Typography variant="caption" color="text.secondary">
                {t('providerSetup.certificateHelp')}
              </Typography>
              <Typography variant="caption" color="text.secondary">
                {t('providerSetup.certificateCorsHelp')}
              </Typography>
            </Stack>
          </Collapse>
        </Box>
      )}

      {saveError && <Alert severity="error">{saveError}</Alert>}

      <Stack direction="row" spacing={1} justifyContent="flex-end">
        <Button size="small" onClick={onCancel} disabled={saving}>
          {t('common:actions.cancel')}
        </Button>
        <Button size="small" variant="contained" type="submit" disabled={saving} data-testid="ai-provider-save">
          {t('common:actions.save')}
        </Button>
      </Stack>
    </Stack>
  );
}

function useActionRunner() {
  const { t } = useTranslation('ai');
  const [actionError, setActionError] = useState<string | null>(null);

  const runAction = async (action: () => Promise<void>) => {
    setActionError(null);
    try {
      await action();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t('providerSetup.actionFailed'));
    }
  };

  return { actionError, clearActionError: () => setActionError(null), runAction };
}

/** The saved profiles for one tab (cloud providers or local endpoints) plus the add / edit form. */
function ProfileManager({ scope, title, description, showBrowserModelRow = false }: ProfileManagerProps) {
  const { t } = useTranslation(['ai', 'common']);
  const providers = useAiProviderContext();
  const [editing, setEditing] = useState<AiProviderProfile | null>(null);
  const { actionError, clearActionError, runAction } = useActionRunner();
  const isLocal = scope === 'local';
  const profiles = providers.profiles.filter((profile) => (isLocal ? profile.kind === 'local_endpoint' : isCloudKind(profile.kind)));

  const startAdd = () => {
    setEditing(createDefaultProfile(isLocal ? 'local_endpoint' : 'anthropic'));
  };

  const saveProfile = async (profile: AiProviderProfile) => {
    const isFirst = providers.profiles.length === 0;
    await providers.saveProfile({ ...profile, isActive: profile.isActive || isFirst });
    setEditing(null);
  };

  const describeProfile = (profile: AiProviderProfile) => {
    const parts: string[] = [
      isLocal ? profile.baseUrl || AI_PROVIDER_DEFAULT_BASE_URLS.local_endpoint : kindLabel(profile.kind),
      profile.model || t('providerSetup.noModel'),
    ];
    if (profile.effort) {
      parts.push(t('providerSetup.effortSummary', { level: t(`providerSetup.effortLevel.${profile.effort}`) }));
    }
    if (isLocal && profile.useClientCertificate) {
      parts.push(t('providerSetup.clientCertificate'));
    }
    if (profile.apiKey) {
      parts.push(t('providerSetup.keyLabel', { key: redactApiKey(profile.apiKey) }));
    }
    return parts.join(' · ');
  };

  return (
    <Stack spacing={2}>
      <Box>
        <Typography variant="subtitle1" fontWeight={600}>
          {title}
        </Typography>
        <Typography variant="body2" color="text.secondary">
          {description}
        </Typography>
      </Box>

      {providers.error && <Alert severity="error">{providers.error}</Alert>}
      {actionError && <Alert severity="error" onClose={clearActionError}>{actionError}</Alert>}

      {providers.isLoading ? (
        <Stack direction="row" spacing={1} alignItems="center">
          <CircularProgress size={16} />
          <Typography variant="body2">{t('providerSetup.loadingProfiles')}</Typography>
        </Stack>
      ) : (
        <>
          {isLocal && profiles.length === 0 && !editing && (
            <Typography variant="body2" color="text.secondary">
              {t('providerSetup.noLocalEndpoints')}
            </Typography>
          )}
          {(showBrowserModelRow || profiles.length > 0) && (
            <List dense disablePadding data-testid={isLocal ? 'ai-local-endpoint-list' : 'ai-provider-list'}>
              {showBrowserModelRow && (
                <ListItem
                  divider
                  secondaryAction={!providers.activeProfile ? (
                    <Chip size="small" color="primary" label={t('common:status.active')} />
                  ) : (
                    <Button size="small" onClick={() => void runAction(() => providers.activateProfile(null))}>
                      {t('providerSetup.use')}
                    </Button>
                  )}
                >
                  <ListItemText primary={t('providerSetup.browserModelRow')} secondary={t('providerSetup.browserModelRowSecondary')} />
                </ListItem>
              )}
              {profiles.map((profile) => (
                <ListItem
                  key={profile.id}
                  divider
                  data-testid={`ai-provider-row-${profile.id}`}
                  secondaryAction={(
                    <Stack direction="row" spacing={0.5} alignItems="center">
                      {profile.isActive ? (
                        <Chip size="small" color="primary" label={t('common:status.active')} />
                      ) : (
                        <Button size="small" onClick={() => void runAction(() => providers.activateProfile(profile.id))} data-testid={`ai-provider-activate-${profile.id}`}>
                          {t('providerSetup.use')}
                        </Button>
                      )}
                      <Tooltip title={t('common:actions.edit')}>
                        <IconButton size="small" onClick={() => setEditing(profile)} aria-label={t('providerSetup.editProfile', { label: profile.label })}>
                          <Edit fontSize="small" />
                        </IconButton>
                      </Tooltip>
                      <Tooltip title={t('common:actions.delete')}>
                        <IconButton size="small" onClick={() => void runAction(() => providers.deleteProfile(profile.id))} aria-label={t('providerSetup.deleteProfile', { label: profile.label })}>
                          <Delete fontSize="small" />
                        </IconButton>
                      </Tooltip>
                    </Stack>
                  )}
                >
                  <ListItemText
                    primary={profile.label}
                    secondary={describeProfile(profile)}
                    sx={{ pr: 14 }}
                  />
                </ListItem>
              ))}
            </List>
          )}
        </>
      )}

      {editing ? (
        <>
          <Divider />
          <ProfileForm
            key={editing.id}
            initial={editing}
            variant={scope}
            onCancel={() => setEditing(null)}
            onSave={saveProfile}
            onTest={providers.testProfile}
          />
        </>
      ) : (
        <Button
          startIcon={<Add />}
          variant="outlined"
          size="small"
          onClick={startAdd}
          data-testid={isLocal ? 'ai-local-endpoint-add' : 'ai-provider-add'}
          sx={{ alignSelf: 'flex-start' }}
        >
          {isLocal ? t('providerSetup.addLocalEndpoint') : t('providerSetup.addCloudProfile')}
        </Button>
      )}
    </Stack>
  );
}

/** Local tab: run the model inside the browser (wllama + GGUF) or point at a local OpenAI-compatible server. */
function LocalSetup({ activeProfileLabel }: { activeProfileLabel: string | null }) {
  const { t } = useTranslation('ai');
  const providers = useAiProviderContext();
  const [mode, setMode] = useState<LocalMode>(providers.activeProfile?.kind === 'local_endpoint' ? 'endpoint' : 'browser');
  const { actionError, clearActionError, runAction } = useActionRunner();
  const activeKind = providers.activeProfile?.kind;

  return (
    <Box sx={{ overflow: 'auto', flex: 1, minHeight: 0 }}>
      <Box sx={{ p: 2, pb: 0 }}>
        <Typography variant="subtitle1" fontWeight={600}>
          {t('providerSetup.whereRuns')}
        </Typography>
        <ToggleButtonGroup
          exclusive
          fullWidth
          size="small"
          color="primary"
          value={mode}
          onChange={(_, value: LocalMode | null) => {
            if (value) {
              setMode(value);
            }
          }}
          sx={{ mt: 1 }}
        >
          <ToggleButton value="browser" data-testid="ai-local-mode-browser" sx={{ textTransform: 'none', gap: 0.75 }}>
            <Computer fontSize="small" />
            {t('providerSetup.browserMode')}
          </ToggleButton>
          <ToggleButton value="endpoint" data-testid="ai-local-mode-endpoint" sx={{ textTransform: 'none', gap: 0.75 }}>
            <Dns fontSize="small" />
            {t('providerSetup.endpointMode')}
          </ToggleButton>
        </ToggleButtonGroup>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
          {mode === 'browser' ? t('providerSetup.browserModeHelp') : t('providerSetup.endpointModeHelp')}
        </Typography>
      </Box>

      {mode === 'browser' && (
        <>
          {providers.activeProfile && (
            <Alert
              severity="info"
              sx={{ m: 2, mb: 0 }}
              action={(
                <Button color="inherit" size="small" onClick={() => void runAction(() => providers.activateProfile(null))} data-testid="ai-provider-use-local">
                  {t('providerSetup.useLocal')}
                </Button>
              )}
            >
              {activeKind === 'local_endpoint'
                ? t('providerSetup.chatUsesLocalEndpoint', { label: activeProfileLabel })
                : t('providerSetup.chatUsesCloudProfile', { label: activeProfileLabel })}
            </Alert>
          )}
          {actionError && <Alert severity="error" sx={{ m: 2, mb: 0 }} onClose={clearActionError}>{actionError}</Alert>}
          <AiModelSelector showLoadedDetailsInline />
        </>
      )}

      {mode === 'endpoint' && (
        <Box sx={{ p: 2 }}>
          <ProfileManager
            scope="local"
            title={t('providerSetup.localEndpointsTitle')}
            description={t('providerSetup.localEndpointsDescription')}
          />
        </Box>
      )}
    </Box>
  );
}

export default function AiProviderSetup({ activeProfileLabel }: AiProviderSetupProps) {
  const { t } = useTranslation('ai');
  const providers = useAiProviderContext();
  const [tab, setTab] = useState<SetupTab>(providers.activeProfile && isCloudKind(providers.activeProfile.kind) ? 'cloud' : 'local');

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 }}>
      <Tabs
        value={tab}
        onChange={(_, value: SetupTab) => setTab(value)}
        variant="fullWidth"
        sx={{ borderBottom: 1, borderColor: 'divider', minHeight: 40 }}
      >
        <Tab value="local" icon={<Computer fontSize="small" />} iconPosition="start" label={t('providerSetup.localTab')} sx={{ minHeight: 40 }} data-testid="ai-setup-tab-local" />
        <Tab value="cloud" icon={<Cloud fontSize="small" />} iconPosition="start" label={t('providerSetup.cloudTab')} sx={{ minHeight: 40 }} data-testid="ai-setup-tab-cloud" />
      </Tabs>

      {tab === 'local' && <LocalSetup activeProfileLabel={activeProfileLabel} />}

      {tab === 'cloud' && (
        <Box sx={{ p: 2, overflow: 'auto', flex: 1, minHeight: 0 }}>
          <ProfileManager
            scope="cloud"
            title={t('providerSetup.cloudProvidersTitle')}
            description={t('providerSetup.cloudProvidersDescription')}
            showBrowserModelRow
          />
        </Box>
      )}
    </Box>
  );
}
