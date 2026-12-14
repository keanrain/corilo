import React, { useCallback, useEffect, useState } from 'react';
import {
  BookOpen,
  Bot,
  CalendarClock,
  ExternalLink,
  GitBranch,
  GitFork,
  LayoutList,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings,
  X,
  XCircle,
} from 'lucide-react';
import zh from '../../locale/zh.json';
import en from '../../locale/en.json';
import forestTokens from './forest-tokens.css';
import styles from './styles.css';
import {
  apiCall,
  emitMutated,
  formatRelativeTime,
  formatTokens,
  onMutated,
  reviewMeta,
  roleMeta,
  shortenPath,
  statusMeta,
} from './api.js';
import { DecisionInbox } from './decision-inbox.jsx';
import { TaskDagView } from './dag-view.jsx';
import { SchedulesTab } from './schedules-tab.jsx';
import { MemoryTab } from './memory-tab.jsx';
import { SettingsTab } from './settings-tab.jsx';
import { DiffModal, DispatchDialog, TaskDetailDialog } from './dialogs.jsx';
import { registerChatSlots } from './chat-cards.jsx';

const NS = 'coriloSuperagent';
const PANEL_ID = 'corilo-superagent';

function SuperagentIcon({ size = 18 }) {
  return <Bot size={size} strokeWidth={1.8} aria-hidden="true" />;
}

function queueLabel(task, t) {
  if (task.status !== 'queued') return null;
  switch (task.queueReason) {
    case 'waiting_deps':
      return { text: t('queueWaitingDeps').replace('{n}', String(task.waitingDeps?.length || 1)), tone: 'warn' };
    case 'paused':
      return { text: t('paused'), tone: 'warn' };
    case 'concurrency_limit':
      return { text: t('queueConcurrencyLimit'), tone: 'neutral' };
    default:
      return null;
  }
}

function TaskRows({ tasks, workspaces, t, openSession, onSelectTask, onOpenDiff, onRetry, onCancel }) {
  if (!tasks.length) {
    return (
      <div className="corilo-sa-empty">
        <Bot size={28} />
        <h2>{t('emptyTasks')}</h2>
        <p>{t('emptyTasksHint')}</p>
      </div>
    );
  }

  return (
    <ul className="corilo-sa-rows">
      {tasks.map((task) => {
        const sMeta = statusMeta(task.status, t);
        const rMeta = roleMeta(task.role, t);
        const rev = reviewMeta(task.reviewStatus, t);
        const q = queueLabel(task, t);
        const canRetry = ['failed', 'waiting_human', 'cancelled', 'done'].includes(task.status);
        const canCancel = ['queued', 'running', 'waiting_human'].includes(task.status);

        return (
          <li key={task.id} className="corilo-sa-row">
            <div className="corilo-sa-row-top">
              <div className="corilo-sa-row-main">
                <span className="corilo-sa-dot" data-tone={sMeta.tone} title={sMeta.label} />
                <h3 className="corilo-sa-row-title" onClick={() => onSelectTask(task.id)}>
                  {task.title}
                </h3>
                {task.role !== 'worker' && <span className="corilo-sa-pill">{rMeta.short}</span>}
                {rev && <span className="corilo-sa-pill" data-tone={rev.tone}>{rev.label}</span>}
                {q && <span className="corilo-sa-pill" data-tone={q.tone}>{q.text}</span>}
              </div>

              <div className="corilo-sa-row-stats">
                {task.totalTokens > 0 && <span>{formatTokens(task.totalTokens)} tok</span>}
                <span>{formatRelativeTime(task.updatedAt, t)}</span>
                <span className="corilo-sa-pill" data-tone={sMeta.tone}>{sMeta.label}</span>
              </div>
            </div>

            {(task.lastSummary || task.brief) && (
              <p className="corilo-sa-row-summary">{task.lastSummary || task.brief}</p>
            )}

            {task.artifacts?.length > 0 && (
              <div className="corilo-sa-artifacts">
                {task.artifacts.slice(0, 3).map((art, i) => (
                  <span key={`${art.label}-${i}`} className="corilo-sa-artifact">
                    <strong>{art.label}</strong>
                    <code>{art.path}</code>
                  </span>
                ))}
              </div>
            )}

            <div className="corilo-sa-row-footer">
              <div className="corilo-sa-meta">
                <span>{task.id}</span>
                {task.worktreeBranch && (
                  <span className="corilo-sa-pill" data-tone={task.worktreeMerged ? 'accent' : 'neutral'}>
                    {task.worktreeBranch}{task.worktreeMerged ? ` · ${t('mergedBadge')}` : ''}
                  </span>
                )}
                {(task.worktreePath || task.cwd) && (
                  <code title={task.worktreePath || task.cwd}>{shortenPath(task.worktreePath || task.cwd, workspaces)}</code>
                )}
              </div>

              <div className="corilo-sa-actions">
                {task.worktreePath && !task.worktreeCleaned && (
                  <button type="button" className="sa-sm" onClick={() => onOpenDiff(task)}>
                    <GitBranch size={11} />{t('inspectDiff')}
                  </button>
                )}
                {task.workerSessionId && (
                  <button type="button" className="sa-sm" onClick={() => openSession(task.workerSessionId)}>
                    <ExternalLink size={11} />{t('openWorker')}
                  </button>
                )}
                {canRetry && (
                  <button type="button" className="sa-sm" onClick={() => onRetry(task.id)}>
                    <RotateCcw size={11} />{t('retry')}
                  </button>
                )}
                {canCancel && (
                  <button type="button" className="sa-sm sa-danger" onClick={() => onCancel(task.id)}>
                    <XCircle size={11} />{t('cancel')}
                  </button>
                )}
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function SuperagentPanel({ ctx, t }) {
  const [tab, setTab] = useState('overview');
  const [filter, setFilter] = useState('all');
  const [viewMode, setViewMode] = useState('list'); // 'list' | 'dag'
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(false);
  const [dispatchOpen, setDispatchOpen] = useState(false);
  const [selectedTaskId, setSelectedTaskId] = useState('');
  const [diffTask, setDiffTask] = useState(null);

  const isZh = (t('panel') === 'Superagent' && t('tabOverview') === '概览');

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const next = await apiCall('overview', { status: viewMode === 'dag' ? 'all' : filter, limit: 100 });
      setData(next);
      setError('');
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [filter, viewMode]);

  useEffect(() => {
    void refresh();
    const unsub = onMutated(() => void refresh());
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        void refresh();
      }
    }, 5000);
    return () => {
      unsub();
      clearInterval(timer);
    };
  }, [refresh]);

  const notify = useCallback((msg) => {
    setNotice(msg);
  }, []);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(''), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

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
      emitMutated({ kind: 'pause' });
      await refresh();
    } catch (err) {
      setError(err.message);
    }
  }

  async function retryTask(id) {
    try {
      await apiCall('tasks/retry', { id });
      emitMutated({ kind: 'retry', id });
      await refresh();
    } catch (err) {
      setError(err.message);
    }
  }

  async function cancelTask(id) {
    try {
      await apiCall('tasks/cancel', { id });
      emitMutated({ kind: 'cancel', id });
      await refresh();
    } catch (err) {
      setError(err.message);
    }
  }

  const stats = data?.stats || { total: 0, running: 0, queued: 0, inbox: 0, attention: 0, active: 0, done: 0, cancelled: 0 };
  const usageToday = data?.usage?.today?.totalTokens || 0;
  const schedules = data?.schedules || [];
  const workspaces = data?.settings?.workspaces || {};
  const inbox = data?.inbox || [];
  const tasks = data?.tasks || [];

  return (
    <section className="corilo-sa corilo-sa-grain" aria-label={t('panel')}>
      <header className="corilo-sa-header">
        <div className="corilo-sa-brand">
          <span className="corilo-sa-emblem"><Bot size={17} /></span>
          <div className="corilo-sa-title-wrap">
            <div className="corilo-sa-title-line">
              <h1>{t('panel')}</h1>
              <span className="corilo-sa-pill" data-tone={data?.paused ? 'warn' : 'accent'}>
                <span className="corilo-sa-dot" data-tone={data?.paused ? 'warn' : 'accent'} />
                {data?.paused ? t('paused') : t('running')}
              </span>
            </div>
            {data && <p className="corilo-sa-binding">
              <span title={data.masterSessionId || undefined}>{t(data.masterSessionId ? 'masterBound' : 'masterUnbound')}</span>
              {data.masterLocation && <span>{!data.masterLocation.workspaces
                ? t('masterUnavailable')
                : data.masterLocation.workspaces.length
                  ? t('masterWorkspaces', { names: data.masterLocation.workspaces.join(' · ') })
                  : t('masterDetached')}</span>}
              {data.masterLocation?.cwd && <code title={data.masterLocation.cwd} dir="auto">{data.masterLocation.cwd}</code>}
            </p>}
            <p className="corilo-sa-telemetry">
              <span>{t('telemetryActive')} <strong>{stats.running}/{data?.maxConcurrent ?? 3}</strong></span>
              <span>·</span>
              <span>{t('telemetryInbox')} <strong className={stats.inbox > 0 ? 'corilo-sa-telemetry-warn' : undefined}>{stats.inbox ?? stats.attention}</strong></span>
              <span>·</span>
              <span>{t('telemetryDone')} <strong>{stats.done}</strong></span>
              <span>·</span>
              <span>{t('telemetryTodayTokens')} <strong>{formatTokens(usageToday)}</strong></span>
            </p>
          </div>
        </div>

        <div className="corilo-sa-actions">
          <button type="button" className="sa-primary" onClick={() => void openMaster()}>
            <ExternalLink size={13} />{t(data && !data.masterSessionId ? 'createMaster' : 'openMaster')}
          </button>
          <button type="button" onClick={() => setDispatchOpen(true)}>
            <Plus size={13} />{t('newTask')}
          </button>
          <button type="button" onClick={() => void togglePause()}>
            {data?.paused ? <Play size={13} /> : <Pause size={13} />}
            {data?.paused ? t('resume') : t('pause')}
          </button>
          <button type="button" className="sa-icon-btn" onClick={() => void refresh()} disabled={loading} aria-label={t('refresh')}>
            <RefreshCw size={13} />
          </button>
        </div>
      </header>

      <nav className="corilo-sa-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'overview'} onClick={() => setTab('overview')}>
          <span>{t('tabOverview')}</span>
          <span className="corilo-sa-tab-count" data-warn={stats.inbox > 0 ? 'true' : 'false'}>
            {stats.total}
          </span>
        </button>
        <button type="button" role="tab" aria-selected={tab === 'schedules'} onClick={() => setTab('schedules')}>
          <CalendarClock size={13} aria-hidden="true" />
          <span>{t('tabSchedules')}</span>
          <span className="corilo-sa-tab-count">{schedules.length}</span>
        </button>
        <button type="button" role="tab" aria-selected={tab === 'memory'} onClick={() => setTab('memory')}>
          <BookOpen size={13} aria-hidden="true" />
          <span>{t('tabMemory')}</span>
        </button>
        <button type="button" role="tab" aria-selected={tab === 'settings'} onClick={() => setTab('settings')}>
          <Settings size={13} aria-hidden="true" />
          <span>{t('tabSettings')}</span>
        </button>
      </nav>

      <div className="corilo-sa-body">
        <div className="corilo-sa-wrap">
          {error && <p className="corilo-sa-alert" role="alert">{error}</p>}
          {notice && (
            <p className="corilo-sa-notice" role="status">
              <span>{notice}</span>
              <button type="button" className="sa-icon-btn sa-ghost sa-sm" onClick={() => setNotice('')} aria-label={t('close')}>
                <X size={12} />
              </button>
            </p>
          )}

          {tab === 'overview' && (
            <>
              <DecisionInbox
                inbox={inbox}
                workspaces={workspaces}
                t={t}
                openSession={openSession}
                onSelectTask={setSelectedTaskId}
                onOpenDiff={setDiffTask}
                onMutated={() => void refresh()}
                onNotify={notify}
                onError={setError}
              />

              <div className="corilo-sa-toolbar">
                <div className="corilo-sa-segmented" role="group" aria-label={t('filterGroupLabel')}>
                  {[
                    ['all', t('filterAll'), stats.total],
                    ['attention', t('filterAttention'), stats.inbox ?? stats.attention],
                    ['active', t('filterActive'), stats.active],
                    ['finished', t('filterFinished'), stats.done + stats.cancelled],
                  ].map(([key, label, count]) => (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={filter === key}
                      disabled={viewMode === 'dag'}
                      onClick={() => setFilter(key)}
                    >
                      {label} ({count})
                    </button>
                  ))}
                </div>

                <div className="corilo-sa-segmented" role="group" aria-label={t('viewModeLabel')}>
                  <button type="button" aria-pressed={viewMode === 'list'} onClick={() => setViewMode('list')}>
                    <LayoutList size={12} />{t('viewList')}
                  </button>
                  <button type="button" aria-pressed={viewMode === 'dag'} onClick={() => setViewMode('dag')}>
                    <GitFork size={12} />{t('viewDag')}
                  </button>
                </div>
              </div>

              {viewMode === 'list' ? (
                <TaskRows
                  tasks={tasks}
                  workspaces={workspaces}
                  t={t}
                  openSession={openSession}
                  onSelectTask={setSelectedTaskId}
                  onOpenDiff={setDiffTask}
                  onRetry={(id) => void retryTask(id)}
                  onCancel={(id) => void cancelTask(id)}
                />
              ) : (
                <TaskDagView tasks={tasks} t={t} onSelectTask={setSelectedTaskId} />
              )}
            </>
          )}

          {tab === 'schedules' && (
            <SchedulesTab
              data={data}
              isZh={isZh}
              t={t}
              onMutated={() => void refresh()}
              onNotify={notify}
              onError={setError}
            />
          )}

          {tab === 'memory' && (
            <MemoryTab
              isZh={isZh}
              t={t}
              onMutated={() => void refresh()}
              onNotify={notify}
              onError={setError}
            />
          )}

          {tab === 'settings' && (
            <SettingsTab
              data={data}
              t={t}
              onOpenMaster={() => void openMaster()}
              onSaved={() => void refresh()}
              onNotify={notify}
              onError={setError}
            />
          )}
        </div>
      </div>

      <DispatchDialog
        open={dispatchOpen}
        workspaces={workspaces}
        existingTasks={tasks}
        defaultAutoReview={Boolean(data?.settings?.autoReview)}
        t={t}
        onClose={() => setDispatchOpen(false)}
        onCreated={() => void refresh()}
      />

      <TaskDetailDialog
        taskId={selectedTaskId}
        workspaces={workspaces}
        t={t}
        openSession={openSession}
        onOpenDiff={setDiffTask}
        onClose={() => setSelectedTaskId('')}
        onMutated={() => void refresh()}
        onNotify={notify}
      />

      <DiffModal
        task={diffTask}
        t={t}
        onClose={() => setDiffTask(null)}
        onMutated={() => void refresh()}
        onNotify={notify}
      />
    </section>
  );
}

export const inject = ['slots', 'locale', 'connection', 'uiWorkspace', 'uiConversation'];

export function apply(ctx) {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }));
  ctx.effect(() => {
    const sheet = document.createElement('style');
    sheet.dataset.plugin = 'corilo-superagent';
    sheet.textContent = `${forestTokens}\n${styles}`;
    document.head.append(sheet);
    return () => sheet.remove();
  });

  const t = ctx.locale.bind(NS);
  const openSession = (sessionId) => {
    if (sessionId) ctx.uiWorkspace?.openSession?.(sessionId);
  };
  let layoutRef = null;
  ctx.inject(['layout'], (scope) => {
    scope.effect(() => {
      layoutRef = scope.layout;
      return () => {
        if (layoutRef === scope.layout) layoutRef = null;
      };
    });
  });
  const openPanel = () => {
    layoutRef?.selectPanel?.(PANEL_ID);
  };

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

  registerChatSlots(ctx, { NS, fallbackT: t, openSession, openPanel });
}
