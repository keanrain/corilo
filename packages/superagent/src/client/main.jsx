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
  Send,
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setTitle('');
    setBrief('');
    setCwd('');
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
              {task.cwd && <code>{task.cwd}</code>}
              {task.workerSessionId && (
                <button type="button" onClick={() => openSession(task.workerSessionId)}>
                  <ExternalLink size={13} />{t('openWorker')}
                </button>
              )}
            </div>
            <p className="corilo-sa-card-summary">{task.brief}</p>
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

function SuperagentPanel({ ctx, t }) {
  const [tab, setTab] = useState('all');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [dispatchOpen, setDispatchOpen] = useState(false);
  const [selectedTaskId, setSelectedTaskId] = useState('');

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const status = tab === 'schedules' ? 'all' : tab;
      const next = await apiCall('overview', { status, limit: 100 });
      setData(next);
      setError('');
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [tab]);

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
        {[
          ['all', t('tabAll'), stats.total],
          ['attention', t('tabAttention'), stats.attention],
          ['active', t('tabActive'), stats.active],
          ['finished', t('tabFinished'), stats.done + stats.cancelled],
          ['schedules', t('tabSchedules'), schedules.length],
        ].map(([key, label, count]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
          >
            <span>{label}</span>
            <small>{count}</small>
          </button>
        ))}
      </nav>

      <div className="corilo-sa-body">
        {error && <p className="corilo-sa-alert" role="alert">{error}</p>}

        {tab === 'schedules' ? (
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
        ) : !data?.tasks?.length ? (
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
                  {task.humanAction && (
                    <div className="corilo-sa-card-action">
                      <strong>{t('needsDecision')}:</strong> {task.humanAction}
                    </div>
                  )}
                  <div className="corilo-sa-card-footer">
                    <div className="corilo-sa-card-meta">
                      <span>{task.id}</span>
                      {task.cwd && <code>{task.cwd}</code>}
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
