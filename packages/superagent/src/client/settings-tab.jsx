import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ExternalLink,
  GitBranch,
  Layers,
  Mic,
  Plus,
  Save,
  Trash2,
  Users,
} from 'lucide-react';
import { apiCall, emitMutated } from './api.js';
import { ConfirmDialog } from './dialogs.jsx';

const MODEL_SEP = '\u0000';

function encodeModel(provider, model) {
  return provider && model ? `${provider}${MODEL_SEP}${model}` : '';
}

function decodeModel(value) {
  if (!value) return { provider: '', model: '' };
  const idx = value.indexOf(MODEL_SEP);
  if (idx === -1) return { provider: '', model: '' };
  return { provider: value.slice(0, idx), model: value.slice(idx + 1) };
}

function workspacesToRows(map) {
  return Object.entries(map || {}).map(([alias, path]) => ({ alias, path }));
}

function rowsToWorkspaces(rows, t) {
  const out = {};
  for (const row of rows) {
    const alias = row.alias.trim();
    const path = row.path.trim();
    if (!alias && !path) continue;
    if (!alias || !path) throw new Error(t('settingsWorkspaceRowIncomplete'));
    out[alias] = path;
  }
  return out;
}

export function SettingsTab({
  data,
  t,
  onOpenMaster,
  onNotify,
  onError,
  initialCaps = null,
  initialTeamStatus = null,
  initialLoaded = false,
  headingLevel = 2,
  isNativeSettings = false,
}) {
  const CardHeading = headingLevel === 3 ? 'h3' : 'h2';
  const [caps, setCaps] = useState(() => initialCaps || { models: [], defaultModel: null, workspaces: [] });
  const [teamStatus, setTeamStatus] = useState(() => initialTeamStatus || null);
  const [togglingTeam, setTogglingTeam] = useState(false);
  const [defaultCwd, setDefaultCwd] = useState(data?.settings?.defaultCwd || '');
  const [maxConcurrent, setMaxConcurrent] = useState(String(data?.settings?.maxConcurrent ?? 3));
  const [maxRuntimeMinutes, setMaxRuntimeMinutes] = useState(String(data?.settings?.maxRuntimeMinutes ?? 60));
  const [maxTaskTokens, setMaxTaskTokens] = useState(String(data?.settings?.maxTaskTokens ?? 0));
  const [maxDailyTokens, setMaxDailyTokens] = useState(String(data?.settings?.maxDailyTokens ?? 0));
  const [maxTaskTurns, setMaxTaskTurns] = useState(String(data?.settings?.maxTaskTurns ?? 0));
  const [autoReview, setAutoReview] = useState(Boolean(data?.settings?.autoReview));
  const [memoryPath, setMemoryPath] = useState(data?.settings?.memoryPath || '');
  const [workerModelKey, setWorkerModelKey] = useState(() => encodeModel(data?.settings?.defaultProvider, data?.settings?.defaultModel));
  const [researcherModelKey, setResearcherModelKey] = useState(() => encodeModel(data?.settings?.researcherProvider, data?.settings?.researcherModel));
  const [customWorkerProvider, setCustomWorkerProvider] = useState(data?.settings?.defaultProvider || '');
  const [customWorkerModel, setCustomWorkerModel] = useState(data?.settings?.defaultModel || '');
  const [customResProvider, setCustomResProvider] = useState(data?.settings?.researcherProvider || '');
  const [customResModel, setCustomResModel] = useState(data?.settings?.researcherModel || '');
  const [aliasRows, setAliasRows] = useState(() => workspacesToRows(data?.settings?.workspaces));
  const [customPrompt, setCustomPrompt] = useState(data?.settings?.customPrompt || '');
  const [busy, setBusy] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  useEffect(() => {
    if (initialCaps) setCaps(initialCaps);
  }, [initialCaps]);

  useEffect(() => {
    if (initialTeamStatus) setTeamStatus(initialTeamStatus);
  }, [initialTeamStatus]);

  useEffect(() => {
    if (initialLoaded) return undefined;
    let alive = true;
    const controller = new AbortController();
    if (!initialCaps) {
      apiCall('capabilities', {}, controller.signal)
        .then((res) => { if (alive && res) setCaps(res); })
        .catch(() => {});
    }
    if (!initialTeamStatus) {
      apiCall('team/status', {}, controller.signal)
        .then((res) => { if (alive && res) setTeamStatus(res); })
        .catch(() => {});
    }
    return () => {
      alive = false;
      controller.abort();
    };
  }, [initialCaps, initialTeamStatus, initialLoaded]);

  const settingsJson = JSON.stringify(data?.settings || {});
  useEffect(() => {
    const s = data?.settings;
    if (!s) return;
    setDefaultCwd(s.defaultCwd || '');
    setMaxConcurrent(String(s.maxConcurrent ?? 3));
    setMaxRuntimeMinutes(String(s.maxRuntimeMinutes ?? 60));
    setMaxTaskTokens(String(s.maxTaskTokens ?? 0));
    setMaxDailyTokens(String(s.maxDailyTokens ?? 0));
    setMaxTaskTurns(String(s.maxTaskTurns ?? 0));
    setAutoReview(Boolean(s.autoReview));
    setMemoryPath(s.memoryPath || '');
    setWorkerModelKey(encodeModel(s.defaultProvider, s.defaultModel));
    setResearcherModelKey(encodeModel(s.researcherProvider, s.researcherModel));
    setCustomWorkerProvider(s.defaultProvider || '');
    setCustomWorkerModel(s.defaultModel || '');
    setCustomResProvider(s.researcherProvider || '');
    setCustomResModel(s.researcherModel || '');
    setAliasRows(workspacesToRows(s.workspaces));
    setCustomPrompt(s.customPrompt || '');
  }, [settingsJson]);

  const knownModelKeys = useMemo(() => {
    const keys = new Set();
    for (const g of caps.models || []) {
      for (const m of g.models || []) keys.add(encodeModel(g.id, m.id));
    }
    return keys;
  }, [caps.models]);

  const hasCatalog = (caps.models || []).some((g) => g.models?.length > 0);
  const workerSelectVal = workerModelKey && knownModelKeys.has(workerModelKey)
    ? workerModelKey
    : (customWorkerProvider || customWorkerModel ? '__custom__' : '');
  const resSelectVal = researcherModelKey && knownModelKeys.has(researcherModelKey)
    ? researcherModelKey
    : (customResProvider || customResModel ? '__custom__' : '');

  function addAliasRow(alias = '', path = '') {
    setAliasRows((prev) => [...prev, { alias, path }]);
  }

  function addDshWorkspace(ws) {
    const baseName = (ws.title || ws.path.split('/').filter(Boolean).pop() || 'ws').replace(/[/\\]/g, '-');
    if (aliasRows.some((r) => r.path === ws.path)) return;
    addAliasRow(baseName, ws.path);
  }

  async function save(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const workspaces = rowsToWorkspaces(aliasRows, t);
      const wModel = workerSelectVal === '__custom__' || !hasCatalog
        ? { provider: customWorkerProvider.trim(), model: customWorkerModel.trim() }
        : decodeModel(workerSelectVal);
      const rModel = resSelectVal === '__custom__' || !hasCatalog
        ? { provider: customResProvider.trim(), model: customResModel.trim() }
        : decodeModel(resSelectVal);

      await apiCall('settings/update', {
        defaultCwd: defaultCwd.trim(),
        maxConcurrent: Number(maxConcurrent),
        maxRuntimeMinutes: Number(maxRuntimeMinutes),
        maxTaskTokens: Number(maxTaskTokens),
        maxDailyTokens: Number(maxDailyTokens),
        maxTaskTurns: Number(maxTaskTurns),
        autoReview,
        memoryPath: memoryPath.trim(),
        defaultProvider: wModel.provider,
        defaultModel: wModel.model,
        researcherProvider: rModel.provider,
        researcherModel: rModel.model,
        workspaces,
        customPrompt: customPrompt.trim(),
      });
      emitMutated({ kind: 'settings' });
      onNotify?.(t('saved'));
    } catch (err) {
      onError?.(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function clearFinished() {
    setBusy(true);
    try {
      const res = await apiCall('tasks/clear-finished', {});
      setConfirmClearOpen(false);
      emitMutated({ kind: 'clear_finished' });
      const deleted = res.deleted ?? res.count ?? 0;
      const skipped = res.skippedUnmerged || 0;
      const msg = skipped > 0
        ? t('clearedFinishedWithSkipped').replace('{count}', String(deleted)).replace('{skipped}', String(skipped))
        : t('clearedFinished').replace('{count}', String(deleted));
      onNotify?.(msg);
    } catch (err) {
      onError?.(err.message);
      setConfirmClearOpen(false);
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleTeam(nextEnabled) {
    if (togglingTeam) return;
    setTogglingTeam(true);
    try {
      const updated = await apiCall('team/toggle', { enabled: nextEnabled });
      setTeamStatus(updated);
      setCaps((prev) => ({
        ...prev,
        agentTeams: {
          available: Boolean(updated?.available),
          enabled: Boolean(updated?.enabled),
          taskCount: Array.isArray(updated?.tasks) ? updated.tasks.length : 0,
          writeScopeWarningCount: Array.isArray(updated?.writeScopeWarnings) ? updated.writeScopeWarnings.length : 0,
        },
      }));
      emitMutated({ kind: 'team' });
      onNotify?.(nextEnabled ? t('capTeamEnabledToast') : t('capTeamDisabledToast'));
    } catch (err) {
      onError?.(err.message);
    } finally {
      setTogglingTeam(false);
    }
  }

  const finishedCount = (data?.stats?.done || 0) + (data?.stats?.cancelled || 0);

  const voiceInput = caps.voiceInput || { enabled: false, ready: false, phase: null, selection: null, providers: [] };
  const activeVoiceProvider = (() => {
    const selectedId = voiceInput.selection?.providerId;
    if (selectedId) {
      const matched = (voiceInput.providers || []).find((p) => p.id === selectedId);
      return matched?.name || selectedId;
    }
    return voiceInput.providers?.[0]?.name || voiceInput.providers?.[0]?.id || '';
  })();

  const teamAvailable = Boolean(teamStatus?.available ?? caps.agentTeams?.available);
  const teamEnabled = Boolean(teamStatus?.enabled ?? caps.agentTeams?.enabled);
  const teamTaskCount = Array.isArray(teamStatus?.tasks)
    ? teamStatus.tasks.length
    : (caps.agentTeams?.taskCount ?? 0);
  const teamWarningCount = Array.isArray(teamStatus?.writeScopeWarnings)
    ? teamStatus.writeScopeWarnings.length
    : (caps.agentTeams?.writeScopeWarningCount ?? 0);

  const worktrees = caps.worktrees || { available: false, engine: 'git-ops', supportsDiffMerge: false };
  const nativeSubagentsActive = Boolean(caps.nativeSubagents);
  const scheduleActive = Boolean(caps.schedule ?? caps.scheduleAvailable ?? data?.scheduleAvailable);
  const actionCardsActive = Boolean(caps.actionCards);

  return (
    <form className="corilo-sa-settings corilo-sa-form" onSubmit={save}>
      <section className="corilo-sa-settings-card corilo-sa-capabilities-card">
        <CardHeading>{t('settingsCapabilitiesTitle')}</CardHeading>
        <div className="corilo-sa-cap-list">
          <div className="corilo-sa-cap-row">
            <div className="corilo-sa-cap-main">
              <div className="corilo-sa-cap-head">
                <Mic size={14} aria-hidden="true" />
                <strong>{t('capVoiceTitle')}</strong>
                <span
                  className="corilo-sa-pill"
                  data-tone={voiceInput.enabled ? (voiceInput.ready ? 'accent' : 'warn') : 'muted'}
                >
                  {voiceInput.enabled
                    ? (voiceInput.ready ? t('capVoiceReady') : t('capVoiceNeedsSetup'))
                    : t('capVoiceNotEnabled')}
                </span>
              </div>
              <p className="corilo-sa-cap-desc">
                {voiceInput.enabled ? (
                  <>
                    {activeVoiceProvider
                      ? t('capVoiceProvider')
                        .replace('{provider}', activeVoiceProvider)
                        .replace('{phase}', voiceInput.phase || 'unknown')
                      : t('capVoiceSetupHint')}
                    {!voiceInput.ready && activeVoiceProvider ? ` · ${t('capVoiceSetupHint')}` : ''}
                  </>
                ) : t('capVoiceEnableHint')}
              </p>
            </div>
          </div>

          <div className="corilo-sa-cap-row">
            <div className="corilo-sa-cap-main">
              <div className="corilo-sa-cap-head">
                <Users size={14} aria-hidden="true" />
                <strong>{t('capTeamTitle')}</strong>
                <span
                  className="corilo-sa-pill"
                  data-tone={teamAvailable ? (teamEnabled ? 'accent' : 'neutral') : 'muted'}
                >
                  {teamAvailable
                    ? (teamEnabled ? t('capTeamEnabled') : t('capTeamAvailable'))
                    : t('capTeamUnavailable')}
                </span>
                {teamAvailable && teamEnabled && (
                  <span className="corilo-sa-pill" data-tone="neutral">
                    {t('capTeamTaskCount').replace('{n}', String(teamTaskCount))}
                  </span>
                )}
                {teamAvailable && teamWarningCount > 0 && (
                  <span className="corilo-sa-pill" data-tone="warn">
                    <AlertTriangle size={11} aria-hidden="true" />
                    {t('capTeamWarnings').replace('{n}', String(teamWarningCount))}
                  </span>
                )}
              </div>
              {!teamAvailable && (
                <p className="corilo-sa-cap-desc">{t('capTeamUnavailableHint')}</p>
              )}
            </div>
            {teamAvailable && (
              <div className="corilo-sa-cap-ctrl">
                <button
                  type="button"
                  role="switch"
                  aria-checked={teamEnabled}
                  className={teamEnabled ? 'sa-sm sa-primary' : 'sa-sm'}
                  disabled={busy || togglingTeam}
                  onClick={() => void handleToggleTeam(!teamEnabled)}
                >
                  {teamEnabled ? t('capTeamToggleDisable') : t('capTeamToggleEnable')}
                </button>
              </div>
            )}
          </div>

          <div className="corilo-sa-cap-row">
            <div className="corilo-sa-cap-main">
              <div className="corilo-sa-cap-head">
                <GitBranch size={14} aria-hidden="true" />
                <strong>{t('capWorktreeTitle')}</strong>
                <span className="corilo-sa-pill" data-tone={worktrees.available ? 'accent' : 'neutral'}>
                  {worktrees.available ? t('capWorktreeDshDetected') : t('capWorktreeGitOpsOnly')}
                </span>
              </div>
              <p className="corilo-sa-cap-desc">
                {worktrees.available ? t('capWorktreeDshHint') : t('capWorktreeGitOpsHint')}
              </p>
            </div>
          </div>

          <div className="corilo-sa-cap-row">
            <div className="corilo-sa-cap-main">
              <div className="corilo-sa-cap-head">
                <Layers size={14} aria-hidden="true" />
                <strong>{t('capIntegrationsTitle')}</strong>
              </div>
              <div className="corilo-sa-cap-chips">
                <span className="corilo-sa-pill" data-tone={nativeSubagentsActive ? 'accent' : 'muted'}>
                  {t('capNativeSubagents')} · {nativeSubagentsActive ? t('capStatusActive') : t('capStatusInactive')}
                </span>
                <span className="corilo-sa-pill" data-tone={scheduleActive ? 'accent' : 'muted'}>
                  {t('capSchedule')} · {scheduleActive ? t('capStatusActive') : t('capStatusInactive')}
                </span>
                <span className="corilo-sa-pill" data-tone={actionCardsActive ? 'accent' : 'muted'}>
                  {t('capActionCards')} · {actionCardsActive ? t('capStatusActive') : t('capStatusInactive')}
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="corilo-sa-settings-card">
        <CardHeading>{t('settingsModelsTitle')}</CardHeading>
        <div className="corilo-sa-grid-2">
          <label>
            {t('settingsWorkerModelLabel')}
            {hasCatalog ? (
              <select
                value={workerSelectVal}
                disabled={busy}
                onChange={(e) => {
                  const val = e.target.value;
                  setWorkerModelKey(val);
                  if (val !== '__custom__') {
                    const dec = decodeModel(val);
                    setCustomWorkerProvider(dec.provider);
                    setCustomWorkerModel(dec.model);
                  }
                }}
              >
                <option value="">
                  {caps.defaultModel ? `${t('inheritHostDefault')} (${caps.defaultModel.provider}/${caps.defaultModel.model})` : t('inheritHostDefault')}
                </option>
                {caps.models.map((g) => (
                  <optgroup key={g.id} label={g.name || g.id}>
                    {(g.models || []).map((m) => (
                      <option key={`${g.id}:${m.id}`} value={encodeModel(g.id, m.id)}>
                        {m.name || m.id}
                      </option>
                    ))}
                  </optgroup>
                ))}
                <option value="__custom__">{t('customModelOption')}</option>
              </select>
            ) : (
              <span style={{ fontSize: 12, color: 'var(--forest-faint)' }}>{t('manualModelHint')}</span>
            )}
          </label>

          <label>
            {t('settingsResearcherModelLabel')}
            {hasCatalog ? (
              <select
                value={resSelectVal}
                disabled={busy}
                onChange={(e) => {
                  const val = e.target.value;
                  setResearcherModelKey(val);
                  if (val !== '__custom__') {
                    const dec = decodeModel(val);
                    setCustomResProvider(dec.provider);
                    setCustomResModel(dec.model);
                  }
                }}
              >
                <option value="">{t('inheritWorkerModel')}</option>
                {caps.models.map((g) => (
                  <optgroup key={g.id} label={g.name || g.id}>
                    {(g.models || []).map((m) => (
                      <option key={`${g.id}:${m.id}`} value={encodeModel(g.id, m.id)}>
                        {m.name || m.id}
                      </option>
                    ))}
                  </optgroup>
                ))}
                <option value="__custom__">{t('customModelOption')}</option>
              </select>
            ) : (
              <span style={{ fontSize: 12, color: 'var(--forest-faint)' }}>{t('manualModelHint')}</span>
            )}
          </label>
        </div>

        {(workerSelectVal === '__custom__' || !hasCatalog) && (
          <div className="corilo-sa-grid-2">
            <label>
              {t('settingsDefaultProvider')}
              <input value={customWorkerProvider} placeholder="deepseek" disabled={busy} onChange={(e) => setCustomWorkerProvider(e.target.value)} />
            </label>
            <label>
              {t('settingsDefaultModel')}
              <input value={customWorkerModel} placeholder="deepseek-chat" disabled={busy} onChange={(e) => setCustomWorkerModel(e.target.value)} />
            </label>
          </div>
        )}

        {(resSelectVal === '__custom__' || !hasCatalog) && (
          <div className="corilo-sa-grid-2">
            <label>
              {t('settingsResearcherProvider')}
              <input value={customResProvider} placeholder="deepseek" disabled={busy} onChange={(e) => setCustomResProvider(e.target.value)} />
            </label>
            <label>
              {t('settingsResearcherModel')}
              <input value={customResModel} placeholder="deepseek-chat" disabled={busy} onChange={(e) => setCustomResModel(e.target.value)} />
            </label>
          </div>
        )}

        <label className="corilo-sa-checkbox">
          <input type="checkbox" checked={autoReview} disabled={busy} onChange={(e) => setAutoReview(e.target.checked)} />
          <span>{t('settingsAutoReview')}</span>
        </label>
      </section>

      <section className="corilo-sa-settings-card">
        <CardHeading>{t('settingsWorkspacesTitle')}</CardHeading>
        <label>
          {t('settingsDefaultCwd')}
          <input value={defaultCwd} placeholder={t('taskCwdPlaceholder')} disabled={busy} onChange={(e) => setDefaultCwd(e.target.value)} />
        </label>

        <div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
            <span style={{ fontSize: 12, fontWeight: 500, color: 'var(--forest-muted)' }}>{t('settingsWorkspaceAliases')}</span>
            <button type="button" className="sa-sm" disabled={busy} onClick={() => addAliasRow()}>
              <Plus size={12} />{t('addAliasRow')}
            </button>
          </div>

          {aliasRows.length > 0 && (
            <div className="corilo-sa-alias-list">
              {aliasRows.map((row, idx) => (
                <div key={idx} className="corilo-sa-alias-row">
                  <input
                    placeholder={t('settingsAliasNamePlaceholder')}
                    value={row.alias}
                    disabled={busy}
                    onChange={(e) => setAliasRows((prev) => prev.map((r, i) => (i === idx ? { ...r, alias: e.target.value } : r)))}
                  />
                  <input
                    placeholder={t('settingsAliasPathPlaceholder')}
                    value={row.path}
                    disabled={busy}
                    onChange={(e) => setAliasRows((prev) => prev.map((r, i) => (i === idx ? { ...r, path: e.target.value } : r)))}
                  />
                  <button
                    type="button"
                    className="sa-icon-btn sa-danger"
                    disabled={busy}
                    aria-label={t('removeAliasRow')}
                    onClick={() => setAliasRows((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
            </div>
          )}

          {caps.workspaces?.length > 0 && (
            <div className="corilo-sa-chip-suggestions" style={{ marginTop: 8 }}>
              <span style={{ fontSize: 11.5, color: 'var(--forest-faint)' }}>{t('dshWorkspacesDetected')}:</span>
              {caps.workspaces.map((ws) => {
                const added = aliasRows.some((r) => r.path === ws.path);
                return (
                  <button
                    key={ws.id}
                    type="button"
                    className="sa-sm"
                    disabled={busy || added}
                    onClick={() => addDshWorkspace(ws)}
                  >
                    <Plus size={11} />{ws.title}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </section>

      <section className="corilo-sa-settings-card">
        <CardHeading>{t('settingsBudgetsTitle')}</CardHeading>
        <div className="corilo-sa-grid-2">
          <label>
            {t('settingsMaxConcurrent')}
            <input type="number" min={1} max={20} required value={maxConcurrent} disabled={busy} onChange={(e) => setMaxConcurrent(e.target.value)} />
          </label>
          <label>
            {t('settingsMaxRuntime')}
            <input type="number" min={0} max={1440} required value={maxRuntimeMinutes} disabled={busy} onChange={(e) => setMaxRuntimeMinutes(e.target.value)} />
          </label>
          <label>
            {t('settingsMaxTaskTokens')}
            <input type="number" min={0} max={50000000} step={1000} required value={maxTaskTokens} disabled={busy} onChange={(e) => setMaxTaskTokens(e.target.value)} />
          </label>
          <label>
            {t('settingsMaxDailyTokens')}
            <input type="number" min={0} max={200000000} step={5000} required value={maxDailyTokens} disabled={busy} onChange={(e) => setMaxDailyTokens(e.target.value)} />
          </label>
          <label>
            {t('settingsMaxTaskTurns')}
            <input type="number" min={0} max={500} required value={maxTaskTurns} disabled={busy} onChange={(e) => setMaxTaskTurns(e.target.value)} />
          </label>
          <label>
            {t('settingsMemoryPath')}
            <input value={memoryPath} placeholder={t('settingsMemoryPathPlaceholder')} disabled={busy} onChange={(e) => setMemoryPath(e.target.value)} />
          </label>
        </div>

        <label>
          {t('settingsCustomPrompt')}
          <textarea rows={3} value={customPrompt} placeholder={t('settingsCustomPromptPlaceholder')} disabled={busy} onChange={(e) => setCustomPrompt(e.target.value)} />
        </label>

        <div className="corilo-sa-modal-footer">
          <button type="submit" className="sa-primary" disabled={busy}>
            <Save size={14} />{t('save')}
          </button>
        </div>
      </section>

      <section className="corilo-sa-settings-card">
        <CardHeading>{t('settingsPresets')}</CardHeading>
        <dl className="corilo-sa-kv">
          <dt>{t('settingsCoordinatorPreset')}</dt>
          <dd><code>{data?.masterPreset || 'superagent-coordinator'}</code></dd>
          <dt>{t('settingsWorkerPreset')}</dt>
          <dd>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              <code>{data?.workerPreset || 'superagent-worker'}</code>
              <code>{data?.researcherPreset || 'superagent-researcher'}</code>
              <code>{data?.reviewerPreset || 'superagent-reviewer'}</code>
            </div>
          </dd>
          <dt>{t('settingsMasterSession')}</dt>
          <dd>
            {data?.masterSessionId ? (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <code>{data.masterSessionId}</code>
                <button type="button" className="sa-sm" onClick={onOpenMaster}>
                  <ExternalLink size={12} />{t('openMaster')}
                </button>
              </span>
            ) : (
              <span style={{ color: 'var(--forest-muted)' }}>
                {t(isNativeSettings ? 'settingsUnboundNative' : 'settingsUnbound')}
              </span>
            )}
          </dd>
        </dl>

        <div className="corilo-sa-actions" style={{ paddingTop: 6, borderTop: '1px solid var(--forest-border)' }}>
          <button type="button" className="sa-danger" disabled={busy || finishedCount === 0} onClick={() => setConfirmClearOpen(true)}>
            <Trash2 size={14} />{t('clearFinished')} ({finishedCount})
          </button>
        </div>
      </section>

      <ConfirmDialog
        open={confirmClearOpen}
        title={t('confirmClearTitle')}
        message={t('confirmClearDesc').replace('{count}', String(finishedCount))}
        confirmLabel={t('clearFinished')}
        danger
        busy={busy}
        t={t}
        onConfirm={() => void clearFinished()}
        onCancel={() => setConfirmClearOpen(false)}
      />
    </form>
  );
}
