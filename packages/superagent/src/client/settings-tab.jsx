import React, { useEffect, useMemo, useState } from 'react';
import {
  ExternalLink,
  Pause,
  Play,
  Plus,
  Save,
  Trash2,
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
  opening,
  onNotify,
  onError,
  initialCaps = null,
  initialLoaded = false,
  headingLevel = 2,
}) {
  const CardHeading = headingLevel === 3 ? 'h3' : 'h2';
  const [caps, setCaps] = useState(() => initialCaps || { models: [], defaultModel: null, workspaces: [] });
  const [defaultCwd, setDefaultCwd] = useState(data?.settings?.defaultCwd || '');
  const [maxConcurrent, setMaxConcurrent] = useState(String(data?.settings?.maxConcurrent ?? 3));
  const [maxRuntimeMinutes, setMaxRuntimeMinutes] = useState(String(data?.settings?.maxRuntimeMinutes ?? 60));
  const [maxTaskTokens, setMaxTaskTokens] = useState(String(data?.settings?.maxTaskTokens ?? 0));
  const [maxDailyTokens, setMaxDailyTokens] = useState(String(data?.settings?.maxDailyTokens ?? 0));
  const [maxTaskTurns, setMaxTaskTurns] = useState(String(data?.settings?.maxTaskTurns ?? 0));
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
  const [togglingPause, setTogglingPause] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  useEffect(() => {
    if (initialCaps) setCaps(initialCaps);
  }, [initialCaps]);

  useEffect(() => {
    if (initialLoaded || initialCaps) return undefined;
    let alive = true;
    const controller = new AbortController();
    apiCall('capabilities', {}, controller.signal)
      .then((res) => { if (alive && res) setCaps(res); })
      .catch(() => {});
    return () => {
      alive = false;
      controller.abort();
    };
  }, [initialCaps, initialLoaded]);

  const { paused: _ignoredPaused, ...editableSettings } = data?.settings || {};
  const settingsJson = JSON.stringify(editableSettings);
  useEffect(() => {
    const s = data?.settings;
    if (!s) return;
    setDefaultCwd(s.defaultCwd || '');
    setMaxConcurrent(String(s.maxConcurrent ?? 3));
    setMaxRuntimeMinutes(String(s.maxRuntimeMinutes ?? 60));
    setMaxTaskTokens(String(s.maxTaskTokens ?? 0));
    setMaxDailyTokens(String(s.maxDailyTokens ?? 0));
    setMaxTaskTurns(String(s.maxTaskTurns ?? 0));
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

  function workspaceDirs(ws) {
    if (Array.isArray(ws?.directories) && ws.directories.length > 0) return ws.directories;
    return ws?.path ? [ws.path] : [];
  }

  function addDshWorkspace(ws) {
    const dirs = workspaceDirs(ws);
    if (!dirs.length) return;
    const baseName = (ws.title || dirs[0].split(/[/\\]/).filter(Boolean).pop() || 'ws').replace(/[/\\]/g, '-');
    setAliasRows((prev) => {
      const next = [...prev];
      const existingPaths = new Set(next.map((r) => r.path));
      const existingAliases = new Set(next.map((r) => r.alias));
      const uniqueAlias = (candidate) => {
        let name = candidate;
        let idx = 2;
        while (existingAliases.has(name)) { name = `${candidate}-${idx++}`; }
        existingAliases.add(name);
        return name;
      };
      dirs.forEach((dir, i) => {
        if (existingPaths.has(dir)) return;
        const leaf = dir.split(/[/\\]/).filter(Boolean).pop() || `dir-${i + 1}`;
        const alias = i === 0 ? uniqueAlias(baseName) : uniqueAlias(`${baseName}/${leaf}`.replace(/[/\\]+/g, '-'));
        next.push({ alias, path: dir });
        existingPaths.add(dir);
      });
      return next;
    });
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
        ...(defaultCwd.trim() !== (data?.settings?.defaultCwd || '') ? { defaultCwd: defaultCwd.trim() } : {}),
        maxConcurrent: Number(maxConcurrent),
        maxRuntimeMinutes: Number(maxRuntimeMinutes),
        maxTaskTokens: Number(maxTaskTokens),
        maxDailyTokens: Number(maxDailyTokens),
        maxTaskTurns: Number(maxTaskTurns),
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

  async function togglePause() {
    if (togglingPause) return;
    setTogglingPause(true);
    try {
      await apiCall('pause', { paused: !data?.paused });
      emitMutated({ kind: 'pause' });
    } catch (err) {
      onError?.(err.message);
    } finally {
      setTogglingPause(false);
    }
  }

  async function clearFinished() {
    setBusy(true);
    try {
      const res = await apiCall('tasks/clear-finished', {});
      setConfirmClearOpen(false);
      emitMutated({ kind: 'clear_finished' });
      const deleted = res.deleted ?? res.count ?? 0;
      onNotify?.(t('clearedFinished').replace('{count}', String(deleted)));
    } catch (err) {
      onError?.(err.message);
      setConfirmClearOpen(false);
    } finally {
      setBusy(false);
    }
  }

  const finishedCount = (data?.stats?.done || 0) + (data?.stats?.cancelled || 0);
  const paused = Boolean(data?.paused);

  return (
    <form className="corilo-sa-settings corilo-sa-form" onSubmit={save}>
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
              <span style={{ fontSize: 12, color: 'var(--ui-fg-subtle)' }}>{t('manualModelHint')}</span>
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
              <span style={{ fontSize: 12, color: 'var(--ui-fg-subtle)' }}>{t('manualModelHint')}</span>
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
      </section>

      <section className="corilo-sa-settings-card">
        <CardHeading>{t('settingsWorkspacesTitle')}</CardHeading>
        <label>
          {t('settingsCustomPrompt')}
          <textarea rows={3} value={customPrompt} placeholder={t('settingsCustomPromptPlaceholder')} disabled={busy} onChange={(e) => setCustomPrompt(e.target.value)} />
        </label>

        <div className="corilo-sa-grid-2">
          <label>
            {t('settingsMemoryPath')}
            <input value={memoryPath} placeholder={t('settingsMemoryPathPlaceholder')} disabled={busy} onChange={(e) => setMemoryPath(e.target.value)} />
          </label>
          <label>
            {t('settingsDefaultCwd')}
            <input value={defaultCwd} placeholder={data?.mainCwdFallback || t('taskCwdPlaceholder')} disabled={busy} onChange={(e) => setDefaultCwd(e.target.value)} />
          </label>
        </div>

        <div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
            <span style={{ fontSize: 12, fontWeight: 500, color: 'var(--ui-fg-muted)' }}>{t('settingsWorkspaceAliases')}</span>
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
              <span style={{ fontSize: 11.5, color: 'var(--ui-fg-subtle)' }}>{t('dshWorkspacesDetected')}:</span>
              {caps.workspaces.map((ws) => {
                const dirs = workspaceDirs(ws);
                const added = dirs.length > 0 && dirs.every((dir) => aliasRows.some((r) => r.path === dir));
                return (
                  <button
                    key={ws.id}
                    type="button"
                    className="sa-sm"
                    disabled={busy || added}
                    onClick={() => addDshWorkspace(ws)}
                  >
                    <Plus size={11} />{ws.title}{dirs.length > 1 ? ` (${dirs.length})` : ''}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </section>

      <section className="corilo-sa-settings-card">
        <CardHeading>{t('settingsDispatchTitle')}</CardHeading>
        <div className="corilo-sa-settings-row">
          <div>
            <strong>{t('settingsSchedulingLabel')}</strong>
            <span className="corilo-sa-pill" data-tone={paused ? 'warn' : 'accent'} style={{ marginLeft: 8 }}>
              {paused ? t('settingsSchedulingPaused') : t('settingsSchedulingActive')}
            </span>
          </div>
          <button type="button" className="sa-sm" disabled={busy || togglingPause} onClick={() => void togglePause()}>
            {paused ? <Play size={13} /> : <Pause size={13} />}
            {paused ? t('resume') : t('pause')}
          </button>
        </div>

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
        </div>

        <div className="corilo-sa-modal-footer">
          <button type="submit" className="sa-primary" disabled={busy}>
            <Save size={14} />{t('save')}
          </button>
        </div>
      </section>

      <section className="corilo-sa-settings-card">
        <CardHeading>{t('settingsPresets')}</CardHeading>
        <dl className="corilo-sa-kv">
          <dt>{t('settingsMasterSession')}</dt>
          <dd>
            {data?.masterSessionId ? (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <button type="button" className="sa-sm" disabled={opening} onClick={onOpenMaster}>
                  <ExternalLink size={12} />{t(data?.masterArchived ? 'switchMaster' : 'openMaster')}
                </button>
              </span>
            ) : (
              <span style={{ color: 'var(--ui-fg-muted)' }}>
                {t('settingsUnboundNative')}
              </span>
            )}
          </dd>
        </dl>
        <details className="corilo-sa-technical">
          <summary>{t('technicalDetails')}</summary>
          <dl className="corilo-sa-kv">
            <dt>{t('settingsCoordinatorPreset')}</dt>
            <dd><code>{data?.masterPreset || 'superagent-coordinator'}</code></dd>
            <dt>{t('settingsWorkerPreset')}</dt>
            <dd>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                <code>{data?.workerPreset || 'superagent-worker'}</code>
                <code>{data?.researcherPreset || 'superagent-researcher'}</code>
              </div>
            </dd>
            <dt>{t('settingsMasterSession')}</dt>
            <dd><code>{data?.masterSessionId || '—'}</code></dd>
          </dl>
        </details>

        <div className="corilo-sa-actions" style={{ paddingTop: 8, borderTop: '1px solid var(--ui-border-subtle)' }}>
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
