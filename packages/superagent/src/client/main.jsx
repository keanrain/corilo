import React, { useCallback, useEffect, useState } from 'react';
import {
  Bot,
  CalendarClock,
  ExternalLink,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  Settings,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import zh from '../../locale/zh.json';
import en from '../../locale/en.json';
import styles from './styles.css';

const NS = 'coriloSuperagent';
const PANEL_ID = 'corilo-superagent';

async function apiCall(method, body = {}) {
  const res = await fetch(`api/corilo-superagent/${method}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (!data?.ok) throw new Error(data?.error?.message || 'Request failed');
  return data.value;
}

function statusMeta(status, t) {
  switch (status) {
    case 'queued': return { label: t('statusQueued'), tone: 'neutral' };
    case 'running': return { label: t('statusRunning'), tone: 'ok' };
    case 'waiting_human': return { label: t('statusWaiting'), tone: 'warn' };
    case 'done': return { label: t('statusDone'), tone: 'ok' };
    case 'failed': return { label: t('statusFailed'), tone: 'danger' };
    case 'cancelled': return { label: t('statusCancelled'), tone: 'neutral' };
    default: return { label: status, tone: 'neutral' };
  }
}

function formatTime(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

function SuperagentIcon({ size = 18 }) {
  return <Bot size={size} strokeWidth={1.8} aria-hidden="true" />;
}

function DispatchDialog({ open, t, onClose, onCreated }) {
  const [title, setTitle] = useState('');
  const [brief, setBrief] = useState('');
  const [cwd, setCwd] = useState('');
  const [isolateWorktree, setIsolateWorktree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setTitle('');
    setBrief('');
    setCwd('');
    setIsolateWorktree(false);
    setBusy(false);
    setError('');
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.key === 'Escape' && !busy) { e.preventDefault(); onClose(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy, onClose]);

  if (!open) return null;

  async function submit(e) {
    e.preventDefault();
    if (busy || !title.trim() || !brief.trim()) return;
    setBusy(true);
    setError('');
    try {
      await apiCall('tasks/dispatch', {
        title: title.trim(),
        brief: brief.trim(),
        ...(cwd.trim() ? { cwd: cwd.trim() } : {}),
        ...(isolateWorktree ? { isolateWorktree: true } : {}),
      });
      onCreated();
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="corilo-sa-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="corilo-sa-modal" role="dialog" aria-modal="true" aria-label={t('newTask')}>
        <div className="corilo-sa-modal-head">
          <h2>{t('newTask')}</h2>
          <button type="button" onClick={onClose} disabled={busy} aria-label={t('close')}>
            <X size={15} />
          </button>
        </div>
        <form className="corilo-sa-form" onSubmit={submit}>
          <label>
            {t('taskTitle')}
            <input
              autoFocus
              required
              maxLength={160}
              placeholder={t('taskTitlePlaceholder')}
              value={title}
              disabled={busy}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <label>
            {t('taskBrief')}
            <textarea
              required
              rows={5}
              placeholder={t('taskBriefPlaceholder')}
              value={brief}
              disabled={busy}
              onChange={(e) => setBrief(e.target.value)}
            />
          </label>
          <label>
            {t('taskCwd')}
            <input
              placeholder={t('taskCwdPlaceholder')}
              value={cwd}
              disabled={busy}
              onChange={(e) => setCwd(e.target.value)}
            />
          </label>
          <label className="corilo-sa-checkbox">
            <input
              type="checkbox"
              checked={isolateWorktree}
              disabled={busy}
              onChange={(e) => setIsolateWorktree(e.target.checked)}
            />
            <span>{t('isolateWorktree')}</span>
          </label>
          {error && <p className="corilo-sa-alert" role="alert">{error}</p>}
          <div className="corilo-sa-modal-footer">
            <button type="button" disabled={busy} onClick={onClose}>{t('close')}</button>
            <button type="submit" className="sa-primary" disabled={busy || !title.trim() || !brief.trim()}>
              <Plus size={14} />{t('submit')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function TaskDetailDialog({ taskId, t, openSession, onClose, onMutated }) {
  const [task, setTask] = useState(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    if (!taskId) return;
    try {
      const detail = await apiCall('tasks/read', { id: taskId });
      setTask(detail);
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }, [taskId]);

  useEffect(() => {
    setTask(null);
    setMessage('');
    setError('');
    if (taskId) void load();
  }, [taskId, load]);

  useEffect(() => {
    if (!taskId) return;
    const onKey = (e) => {
      if (e.key === 'Escape' && !busy) { e.preventDefault(); onClose(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [taskId, busy, onClose]);

  if (!taskId) return null;

  async function sendFollowup(e) {
    e.preventDefault();
    if (busy || !message.trim()) return;
    setBusy(true);
    setError('');
    try {
      await apiCall('tasks/message', { id: taskId, message: message.trim() });
      setMessage('');
      await load();
      onMutated();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const badge = task ? statusMeta(task.status, t) : null;

  return (
    <div className="corilo-sa-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="corilo-sa-modal" role="dialog" aria-modal="true" aria-label={task?.title || taskId}>
        <div className="corilo-sa-modal-head">
          <h2>{task?.title || taskId}</h2>
          <button type="button" onClick={onClose} aria-label={t('close')}><X size={15} /></button>
        </div>
        {error && <p className="corilo-sa-alert" role="alert">{error}</p>}
        {task && (
          <>
            <div className="corilo-sa-card-meta">
              <span className="corilo-sa-pill" data-tone={badge.tone}>{badge.label}</span>
              <span>{task.id}</span>
              {task.worktreeBranch && <span className="corilo-sa-pill">{task.worktreeBranch}</span>}
              {task.dependsOn?.length > 0 && (
                <span className="corilo-sa-pill">{t('dependsOnLabel')}: {task.dependsOn.join(', ')}</span>
              )}
              {(task.worktreePath || task.cwd) && <code>{task.worktreePath || task.cwd}</code>}
              {task.workerSessionId && (
                <button type="button" onClick={() => openSession(task.workerSessionId)}>
                  <ExternalLink size={13} />{t('openWorker')}
                </button>
              )}
            </div>
            <p className="corilo-sa-card-summary">{task.brief}</p>
            {task.artifacts?.length > 0 && (
              <div>
                <h3 style={{ margin: '0 0 6px', fontSize: 13 }}>{t('artifactsLabel')}</h3>
                <div className="corilo-sa-artifacts">
                  {task.artifacts.map((art, i) => (
                    <span key={`${art.label}-${i}`} className="corilo-sa-artifact">
                      <strong>{art.label}</strong>
                      <code>{art.path}</code>
                    </span>
                  ))}
                </div>
              </div>
            )}
            {task.humanAction && (
              <div className="corilo-sa-card-action">
                <strong>{t('needsDecision')}:</strong> {task.humanAction}
              </div>
            )}
            <div>
              <h3 style={{ margin: '0 0 8px', fontSize: 13 }}>{t('reports')}</h3>
              {!task.reports?.length ? (
                <p className="corilo-sa-card-summary">{t('noReports')}</p>
              ) : (
                <ul className="corilo-sa-reports">
                  {task.reports.map((rep) => (
                    <li key={rep.id}>
                      <div className="corilo-sa-card-meta">
                        <strong>{rep.kind}</strong>
                        <span>{formatTime(rep.createdAt)}</span>
                      </div>
                      <span style={{ whiteSpace: 'pre-wrap' }}>{rep.summary}</span>
                      {rep.humanAction && <em>{rep.humanAction}</em>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {task.status !== 'cancelled' && (
              <form className="corilo-sa-form" onSubmit={sendFollowup}>
                <textarea
                  rows={2}
                  placeholder={t('followupPlaceholder')}
                  value={message}
                  disabled={busy}
                  onChange={(e) => setMessage(e.target.value)}
                />
                <div className="corilo-sa-modal-footer">
                  <button type="submit" className="sa-primary" disabled={busy || !message.trim()}>
                    <Send size={13} />{t('send')}
                  </button>
                </div>
              </form>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function formatWorkspacesText(map) {
  return Object.entries(map || {}).map(([k, v]) => `${k}=${v}`).join('\n');
}

function parseWorkspacesText(raw) {
  const out = {};
  for (const line of String(raw || '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) throw new Error(`工作区格式无效（应为 别名=/绝对路径）：${trimmed}`);
    out[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
  }
  return out;
}

function SettingsView({ data, t, onOpenMaster, onSaved }) {
  const [defaultCwd, setDefaultCwd] = useState(data?.settings?.defaultCwd || '');
  const [maxConcurrent, setMaxConcurrent] = useState(String(data?.settings?.maxConcurrent ?? 3));
  const [maxRuntimeMinutes, setMaxRuntimeMinutes] = useState(String(data?.settings?.maxRuntimeMinutes ?? 60));
  const [defaultProvider, setDefaultProvider] = useState(data?.settings?.defaultProvider || '');
  const [defaultModel, setDefaultModel] = useState(data?.settings?.defaultModel || '');
  const [workspacesText, setWorkspacesText] = useState(() => formatWorkspacesText(data?.settings?.workspaces));
  const [customPrompt, setCustomPrompt] = useState(data?.settings?.customPrompt || '');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    setDefaultCwd(data?.settings?.defaultCwd || '');
    setMaxConcurrent(String(data?.settings?.maxConcurrent ?? 3));
    setMaxRuntimeMinutes(String(data?.settings?.maxRuntimeMinutes ?? 60));
    setDefaultProvider(data?.settings?.defaultProvider || '');
    setDefaultModel(data?.settings?.defaultModel || '');
    setWorkspacesText(formatWorkspacesText(data?.settings?.workspaces));
    setCustomPrompt(data?.settings?.customPrompt || '');
  }, [
    data?.settings?.defaultCwd,
    data?.settings?.maxConcurrent,
    data?.settings?.maxRuntimeMinutes,
    data?.settings?.defaultProvider,
    data?.settings?.defaultModel,
    data?.settings?.customPrompt,
    JSON.stringify(data?.settings?.workspaces || {}),
  ]);

  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const workspaces = parseWorkspacesText(workspacesText);
      await apiCall('settings/update', {
        defaultCwd: defaultCwd.trim(),
        maxConcurrent: Number(maxConcurrent),
        maxRuntimeMinutes: Number(maxRuntimeMinutes),
        defaultProvider: defaultProvider.trim(),
        defaultModel: defaultModel.trim(),
        workspaces,
        customPrompt: customPrompt.trim(),
      });
      setNotice(t('saved'));
      onSaved();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function clearFinished() {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await apiCall('tasks/clear-finished', {});
      setNotice(t('clearedFinished').replace('{count}', String(res.count)));
      onSaved();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const finishedCount = (data?.stats?.done || 0) + (data?.stats?.cancelled || 0);

  return (
    <div className="corilo-sa-settings">
      {error && <p className="corilo-sa-alert" role="alert">{error}</p>}
      {notice && <p className="corilo-sa-ok" role="status">{notice}</p>}

      <section className="corilo-sa-settings-card">
        <h2>{t('settingsPresets')}</h2>
        <dl className="corilo-sa-kv">
          <dt>{t('settingsCoordinatorPreset')}</dt>
          <dd><code>{data?.masterPreset || 'superagent-coordinator'}</code></dd>
          <dt>{t('settingsWorkerPreset')}</dt>
          <dd><code>{data?.workerPreset || 'superagent-worker'}</code></dd>
          <dt>{t('settingsMasterSession')}</dt>
          <dd>
            {data?.masterSessionId ? (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <code>{data.masterSessionId}</code>
                <button type="button" onClick={onOpenMaster}>
                  <ExternalLink size={13} />{t('openMaster')}
                </button>
              </span>
            ) : (
              <span>{t('settingsUnbound')}</span>
            )}
          </dd>
        </dl>
      </section>

      <section className="corilo-sa-settings-card">
        <h2>{t('settingsRuntime')}</h2>
        <form className="corilo-sa-form" onSubmit={save}>
          <label>
            {t('settingsDefaultCwd')}
            <input
              value={defaultCwd}
              placeholder={t('taskCwdPlaceholder')}
              disabled={busy}
              onChange={(e) => setDefaultCwd(e.target.value)}
            />
          </label>
          <label>
            {t('settingsMaxConcurrent')}
            <input
              type="number"
              min={1}
              max={20}
              required
              value={maxConcurrent}
              disabled={busy}
              onChange={(e) => setMaxConcurrent(e.target.value)}
            />
          </label>
          <label>
            {t('settingsMaxRuntime')}
            <input
              type="number"
              min={0}
              max={1440}
              required
              value={maxRuntimeMinutes}
              disabled={busy}
              onChange={(e) => setMaxRuntimeMinutes(e.target.value)}
            />
          </label>
          <label>
            {t('settingsDefaultProvider')}
            <input
              value={defaultProvider}
              placeholder="deepseek"
              disabled={busy}
              onChange={(e) => setDefaultProvider(e.target.value)}
            />
          </label>
          <label>
            {t('settingsDefaultModel')}
            <input
              value={defaultModel}
              placeholder="deepseek-chat"
              disabled={busy}
              onChange={(e) => setDefaultModel(e.target.value)}
            />
          </label>
          <label>
            {t('settingsWorkspaces')}
            <textarea
              rows={3}
              value={workspacesText}
              placeholder={t('settingsWorkspacesPlaceholder')}
              disabled={busy}
              onChange={(e) => setWorkspacesText(e.target.value)}
            />
          </label>
          <label>
            {t('settingsCustomPrompt')}
            <textarea
              rows={3}
              value={customPrompt}
              placeholder={t('settingsCustomPromptPlaceholder')}
              disabled={busy}
              onChange={(e) => setCustomPrompt(e.target.value)}
            />
          </label>
          <div className="corilo-sa-modal-footer">
            <button type="submit" className="sa-primary" disabled={busy}>
              <Save size={14} />{t('save')}
            </button>
          </div>
        </form>
      </section>

      <section className="corilo-sa-settings-card">
        <h2>{t('settingsMaintenance')}</h2>
        <div className="corilo-sa-actions">
          <button
            type="button"
            className="sa-danger"
            disabled={busy || finishedCount === 0}
            onClick={() => void clearFinished()}
          >
            <Trash2 size={14} />{t('clearFinished')} ({finishedCount})
          </button>
        </div>
      </section>
    </div>
  );
}

function SuperagentPanel({ ctx, t }) {
  const [tab, setTab] = useState('overview');
  const [filter, setFilter] = useState('all');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [dispatchOpen, setDispatchOpen] = useState(false);
  const [selectedTaskId, setSelectedTaskId] = useState('');

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const next = await apiCall('overview', { status: filter, limit: 100 });
      setData(next);
      setError('');
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 5000);
    return () => clearInterval(timer);
  }, [refresh]);

  const openSession = useCallback((sessionId) => {
    if (!sessionId) return;
    try {
      ctx.uiWorkspace?.openSession?.(sessionId);
    } catch (err) {
      setError(err.message || String(err));
    }
  }, [ctx]);

  async function openMaster() {
    try {
      const res = await apiCall('master/ensure', {});
      openSession(res.sessionId);
      void refresh();
    } catch (err) {
      setError(err.message);
    }
  }

  async function togglePause() {
    try {
      await apiCall('pause', { paused: !data?.paused });
      await refresh();
    } catch (err) {
      setError(err.message);
    }
  }

  async function retryTask(id) {
    try {
      await apiCall('tasks/retry', { id });
      await refresh();
    } catch (err) {
      setError(err.message);
    }
  }

  async function cancelTask(id) {
    try {
      await apiCall('tasks/cancel', { id });
      await refresh();
    } catch (err) {
      setError(err.message);
    }
  }

  const stats = data?.stats || { total: 0, attention: 0, active: 0, done: 0, cancelled: 0 };
  const schedules = data?.schedules || [];

  return (
    <section className="corilo-sa" aria-label={t('panel')}>
      <header className="corilo-sa-header">
        <div className="corilo-sa-title-group">
          <div className="corilo-sa-title-row">
            <Bot size={20} aria-hidden="true" />
            <h1>{t('panel')}</h1>
            <span className="corilo-sa-pill" data-tone={data?.paused ? 'warn' : 'ok'}>
              {data?.paused ? t('paused') : t('running')}
            </span>
          </div>
          <p className="corilo-sa-subtitle">{t('subtitle')}</p>
        </div>
        <div className="corilo-sa-actions">
          <button type="button" className="sa-primary" onClick={() => void openMaster()}>
            <ExternalLink size={14} />{t('openMaster')}
          </button>
          <button type="button" onClick={() => setDispatchOpen(true)}>
            <Plus size={14} />{t('newTask')}
          </button>
          <button type="button" onClick={() => void togglePause()}>
            {data?.paused ? <Play size={14} /> : <Pause size={14} />}
            {data?.paused ? t('resume') : t('pause')}
          </button>
          <button type="button" onClick={() => void refresh()} disabled={loading} aria-label={t('refresh')}>
            <RefreshCw size={14} />
          </button>
        </div>
      </header>

      <nav className="corilo-sa-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'overview'} onClick={() => setTab('overview')}>
          <span>{t('tabOverview')}</span>
          <small>{stats.total}</small>
        </button>
        <button type="button" role="tab" aria-selected={tab === 'schedules'} onClick={() => setTab('schedules')}>
          <span>{t('tabSchedules')}</span>
          <small>{schedules.length}</small>
        </button>
        <button type="button" role="tab" aria-selected={tab === 'settings'} onClick={() => setTab('settings')}>
          <Settings size={13} aria-hidden="true" />
          <span>{t('tabSettings')}</span>
        </button>
      </nav>

      <div className="corilo-sa-body">
        {error && <p className="corilo-sa-alert" role="alert">{error}</p>}

        {tab === 'overview' && (
          <>
            <div className="corilo-sa-kpis">
              <div className="corilo-sa-kpi" data-tone={stats.active > 0 ? 'ok' : undefined}>
                <span className="corilo-sa-kpi-label">{t('kpiActive')}</span>
                <span className="corilo-sa-kpi-value">{stats.active}</span>
              </div>
              <div className="corilo-sa-kpi" data-tone={stats.attention > 0 ? 'warn' : undefined}>
                <span className="corilo-sa-kpi-label">{t('kpiAttention')}</span>
                <span className="corilo-sa-kpi-value">{stats.attention}</span>
              </div>
              <div className="corilo-sa-kpi">
                <span className="corilo-sa-kpi-label">{t('kpiDone')}</span>
                <span className="corilo-sa-kpi-value">{stats.done}</span>
              </div>
              <div className="corilo-sa-kpi">
                <span className="corilo-sa-kpi-label">{t('kpiSchedules')}</span>
                <span className="corilo-sa-kpi-value">{schedules.length}</span>
              </div>
            </div>

            <div className="corilo-sa-filters" role="group">
              {[
                ['all', t('filterAll'), stats.total],
                ['attention', t('filterAttention'), stats.attention],
                ['active', t('filterActive'), stats.active],
                ['finished', t('filterFinished'), stats.done + stats.cancelled],
              ].map(([key, label, count]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={filter === key}
                  onClick={() => setFilter(key)}
                >
                  {label} ({count})
                </button>
              ))}
            </div>

            {!data?.tasks?.length ? (
              <div className="corilo-sa-empty">
                <Bot size={28} />
                <h2>{t('emptyTasks')}</h2>
                <p>{t('emptyTasksHint')}</p>
              </div>
            ) : (
              <ul className="corilo-sa-list">
                {data.tasks.map((task) => {
                  const badge = statusMeta(task.status, t);
                  const canRetry = ['failed', 'waiting_human', 'cancelled', 'done'].includes(task.status);
                  const canCancel = ['queued', 'running', 'waiting_human'].includes(task.status);
                  return (
                    <li key={task.id} className="corilo-sa-card">
                      <div className="corilo-sa-card-top">
                        <h3 className="corilo-sa-card-title" onClick={() => setSelectedTaskId(task.id)}>
                          {task.title}
                        </h3>
                        <span className="corilo-sa-pill" data-tone={badge.tone}>{badge.label}</span>
                      </div>
                      {(task.lastSummary || task.brief) && (
                        <p className="corilo-sa-card-summary">{task.lastSummary || task.brief}</p>
                      )}
                      {task.artifacts?.length > 0 && (
                        <div className="corilo-sa-artifacts">
                          {task.artifacts.map((art, i) => (
                            <span key={`${art.label}-${i}`} className="corilo-sa-artifact">
                              <strong>{art.label}</strong>
                              <code>{art.path}</code>
                            </span>
                          ))}
                        </div>
                      )}
                      {task.humanAction && (
                        <div className="corilo-sa-card-action">
                          <strong>{t('needsDecision')}:</strong> {task.humanAction}
                        </div>
                      )}
                      <div className="corilo-sa-card-footer">
                        <div className="corilo-sa-card-meta">
                          <span>{task.id}</span>
                          {task.worktreeBranch && <span className="corilo-sa-pill">{task.worktreeBranch}</span>}
                          {(task.worktreePath || task.cwd) && <code>{task.worktreePath || task.cwd}</code>}
                          <span>{formatTime(task.updatedAt)}</span>
                        </div>
                        <div className="corilo-sa-actions">
                          {task.workerSessionId && (
                            <button type="button" onClick={() => openSession(task.workerSessionId)}>
                              <ExternalLink size={13} />{t('openWorker')}
                            </button>
                          )}
                          {canRetry && (
                            <button type="button" onClick={() => void retryTask(task.id)}>
                              <RotateCcw size={13} />{t('retry')}
                            </button>
                          )}
                          {canCancel && (
                            <button type="button" className="sa-danger" onClick={() => void cancelTask(task.id)}>
                              <XCircle size={13} />{t('cancel')}
                            </button>
                          )}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}

        {tab === 'schedules' && (
          !data?.scheduleAvailable ? (
            <div className="corilo-sa-empty">
              <CalendarClock size={28} />
              <h2>{t('tabSchedules')}</h2>
              <p>{t('scheduleUnavailable')}</p>
            </div>
          ) : !schedules.length ? (
            <div className="corilo-sa-empty">
              <CalendarClock size={28} />
              <h2>{t('emptySchedules')}</h2>
              <p>{t('emptySchedulesHint')}</p>
            </div>
          ) : (
            <ul className="corilo-sa-list">
              {schedules.map((sc) => (
                <li key={sc.id} className="corilo-sa-card">
                  <div className="corilo-sa-card-top">
                    <strong>{sc.title}</strong>
                    <div className="corilo-sa-actions">
                      {sc.targetsMaster && <span className="corilo-sa-pill" data-tone="ok">{t('targetsMaster')}</span>}
                      <span className="corilo-sa-pill" data-tone={sc.active ? 'ok' : 'neutral'}>{sc.status}</span>
                    </div>
                  </div>
                  {sc.prompt && <p className="corilo-sa-card-summary">{sc.prompt}</p>}
                  {sc.nextRunAt && (
                    <div className="corilo-sa-card-meta">
                      <span>{t('nextRun')}: {formatTime(sc.nextRunAt)}</span>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )
        )}

        {tab === 'settings' && (
          <SettingsView
            data={data}
            t={t}
            onOpenMaster={() => void openMaster()}
            onSaved={() => void refresh()}
          />
        )}
      </div>

      <DispatchDialog
        open={dispatchOpen}
        t={t}
        onClose={() => setDispatchOpen(false)}
        onCreated={() => void refresh()}
      />
      <TaskDetailDialog
        taskId={selectedTaskId}
        t={t}
        openSession={openSession}
        onClose={() => setSelectedTaskId('')}
        onMutated={() => void refresh()}
      />
    </section>
  );
}

export const inject = ['slots', 'locale', 'connection', 'uiWorkspace'];

export function apply(ctx) {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }));
  ctx.effect(() => {
    const sheet = document.createElement('style');
    sheet.textContent = styles;
    document.head.append(sheet);
    return () => sheet.remove();
  });

  const t = ctx.locale.bind(NS);
  ctx.slots.inject('main', () =>
    ctx.slots.register(
      { name: 'main', key: PANEL_ID, locale: NS, inject: () => ({}) },
      (props) => <SuperagentPanel ctx={ctx} t={props.t || t} />,
    ),
  );
  ctx.slots.inject('sidebar.panellist', () =>
    ctx.slots.register(
      { name: 'sidebar.panellist', id: PANEL_ID, order: 8, label: () => t('panel'), locale: NS },
      SuperagentIcon,
    ),
  );
}
