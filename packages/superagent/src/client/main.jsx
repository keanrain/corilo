import React, { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import {
  BookOpen,
  Bot,
  CalendarClock,
  ChevronDown,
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
import forest from '../../../../design/forest.css';
import shadcnDsh from '../../../../design/shadcn-dsh.css';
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
  setClientLocale,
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
import { registerNativeIntegrations } from './native-integrations.jsx';
import { registerDiffReviewTab } from './diff-review.jsx';
import { isInboxTask, statusStore } from './status-store.js';

const NS = 'coriloSuperagent';
const PANEL_ID = 'corilo-superagent';
const ACTIVE_PANEL_POLL_MS = 5000;
const IDLE_PANEL_POLL_MS = 15000;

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

function TaskRows({ tasks, filter, workspaces, t, openSession, onSelectTask, onFocusInbox, onOpenDiff, onRetry, onCancel, onShowAll, onDispatch }) {
  if (!tasks.length) {
    const emptyTitle = { all: 'emptyTasks', attention: 'emptyAttention', active: 'emptyActive', finished: 'emptyFinished' };
    return (
      <div className="corilo-sa-empty">
        <Bot size={26} aria-hidden="true" />
        <h2>{t(emptyTitle[filter])}</h2>
        {filter === 'all' ? (
          <>
            <p>{t('emptyTasksHint')}</p>
            <button type="button" aria-haspopup="dialog" onClick={onDispatch}><Plus size={15} />{t('firstTask')}</button>
          </>
        ) : <button type="button" onClick={onShowAll}>{t('showAllTasks')}</button>}
      </div>
    );
  }

  // Keep the API's recent-first ordering within each group.
  const active = task => task.status === 'running' || task.status === 'queued';
  const rows = filter === 'all' ? [...tasks].sort((a, b) => Number(active(b)) - Number(active(a))) : tasks;
  return (
    <ul className="corilo-sa-rows">
      {rows.map((task) => {
        const sMeta = statusMeta(task.status, t);
        const rMeta = roleMeta(task.role, t);
        const rev = reviewMeta(task.reviewStatus, t);
        const q = queueLabel(task, t);
        const inInbox = isInboxTask(task);
        const canRetry = ['failed', 'cancelled', 'done'].includes(task.status);
        const canCancel = ['queued', 'running', 'waiting_human'].includes(task.status);

        return (
          <li key={task.id} className="corilo-sa-row">
            <div className="corilo-sa-row-top">
              <div className="corilo-sa-row-main">
                <span className="corilo-sa-dot" data-tone={sMeta.tone} title={sMeta.label} />
                <h3 className="corilo-sa-row-title">
                  <button
                    type="button"
                    className="sa-task-link"
                    aria-haspopup="dialog"
                    title={`${task.title} (${task.id})`}
                    onClick={() => onSelectTask(task.id)}
                  >
                    {task.title}
                  </button>
                </h3>
              </div>

              <div className="corilo-sa-row-stats">
                {task.role !== 'worker' && <span className="corilo-sa-pill">{rMeta.short}</span>}
                {rev && <span className="corilo-sa-pill" data-tone={rev.tone}>{rev.label}</span>}
                {q && <span className="corilo-sa-pill" data-tone={q.tone}>{q.text}</span>}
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
                {inInbox && (
                  <button type="button" className="sa-sm sa-handle" onClick={() => onFocusInbox?.(task.id)}>
                    {t('goToInbox')}
                  </button>
                )}
                {task.worktreePath && !task.worktreeCleaned && (
                  <button type="button" className="sa-sm" onClick={() => onOpenDiff(task)}>
                    <GitBranch size={11} />{t('inspectDiff')}
                  </button>
                )}
                {task.workerSessionId && (
                  <button type="button" className="sa-sm" onClick={() => openSession(task.workerSessionId, task.workerParentSessionId)}>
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

function MasterBinding({ data, t }) {
  const { masterSessionId, masterLocation, masterArchived } = data;
  const binding = masterArchived ? 'masterArchived' : masterSessionId ? 'masterBound' : 'masterUnbound';
  const label = <span title={masterSessionId || undefined}>{t(binding)}</span>;
  const names = masterLocation?.workspaces;
  const summary = <>
    {label}
    {masterLocation && <span>{!names ? t('masterUnavailable')
      : names.length ? t('masterWorkspaces', { names: names.join(' · ') }) : t('masterDetached')}</span>}
  </>;
  if (!masterLocation?.cwd) return <div className="corilo-sa-binding">{summary}</div>;
  return (
    <details className="corilo-sa-binding">
      <summary>{summary}<ChevronDown size={14} aria-hidden="true" /></summary>
      <div>{t('taskCwd')}<code dir="auto">{masterLocation.cwd}</code></div>
    </details>
  );
}

function OverviewStats({ data, t }) {
  const { stats } = data;
  return (
    <dl className="corilo-sa-telemetry">
      <div><dt>{t('telemetryActive')}</dt><dd>{stats.running}/{data.maxConcurrent}</dd></div>
      <div><dt>{t('telemetryInbox')}</dt><dd data-warn={stats.inbox > 0}>{stats.inbox ?? stats.attention}</dd></div>
      <div><dt>{t('telemetryDone')}</dt><dd>{stats.done}</dd></div>
      <div><dt>{t('telemetryTodayTokens')}</dt><dd>{formatTokens(data.usage?.today?.totalTokens)}</dd></div>
    </dl>
  );
}

function SuperagentPanel({ ctx, t, openSession: openTarget, openPanel, notifyToast }) {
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

  const panelId = useId();
  const panelRef = useRef(null);
  const highlightTimerRef = useRef(null);
  const allFilter = useRef(null);
  const overviewSeq = useRef(0);
  const pollMsRef = useRef(ACTIVE_PANEL_POLL_MS);
  const [changingPause, setChangingPause] = useState(false);

  useEffect(() => () => {
    if (highlightTimerRef.current !== null) {
      clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = null;
    }
  }, []);

  const focusInboxTask = useCallback((taskId) => {
    const root = panelRef.current;
    if (!root || !taskId) return;
    const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? CSS.escape(taskId)
      : String(taskId).replace(/"/g, '\\"');
    const card = root.querySelector(`.corilo-sa-inbox-card[data-task-id="${escaped}"]`);
    if (!card) return;
    for (const prev of root.querySelectorAll('.corilo-sa-inbox-card[data-highlight="true"]')) {
      prev.removeAttribute('data-highlight');
    }
    const reduced = typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    card.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'nearest' });
    card.setAttribute('data-highlight', 'true');
    if (highlightTimerRef.current !== null) clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = setTimeout(() => {
      card.removeAttribute('data-highlight');
      highlightTimerRef.current = null;
    }, 1400);
    const firstBtn = card.querySelector('.corilo-sa-choice-row button:not(:disabled), .corilo-sa-actions button:not(:disabled)');
    if (firstBtn && typeof firstBtn.focus === 'function') {
      firstBtn.focus();
    } else if (typeof card.focus === 'function') {
      card.focus();
    }
  }, []);
  const status = viewMode === 'dag' ? 'all' : filter;
  const activeLocale = useSyncExternalStore(
    useCallback((listener) => (typeof ctx?.locale?.subscribe === 'function' ? ctx.locale.subscribe(listener) : () => {}), [ctx]),
    useCallback(() => ctx?.locale?.getSnapshot?.()?.active || '', [ctx]),
    useCallback(() => ctx?.locale?.getSnapshot?.()?.active || '', [ctx]),
  );
  const isZh = activeLocale ? activeLocale.toLowerCase().startsWith('zh') : (t('tabOverview') === '概览');

  const refresh = useCallback(async () => {
    const seq = ++overviewSeq.current;
    setLoading(true);
    try {
      const next = await apiCall('overview', { status, limit: 100 });
      if (overviewSeq.current !== seq) return;
      const activeCount = next?.stats?.active || 0;
      const inboxCount = next?.stats?.inbox || 0;
      pollMsRef.current = (activeCount > 0 || inboxCount > 0) ? ACTIVE_PANEL_POLL_MS : IDLE_PANEL_POLL_MS;
      const enriched = { ...next, status };
      setData(enriched);
      statusStore.hydrateFromOverview(enriched);
      setError('');
    } catch (err) {
      if (overviewSeq.current === seq) setError(err.message);
    } finally {
      if (overviewSeq.current === seq) setLoading(false);
    }
  }, [status]);

  useEffect(() => {
    statusStore.setPanelActive(true);
    return () => {
      statusStore.setPanelActive(false);
    };
  }, []);

  useEffect(() => {
    let alive = true;
    let timer = null;

    const clearTimer = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const isVisible = () => typeof document === 'undefined' || document.visibilityState === 'visible';

    const scheduleNext = () => {
      clearTimer();
      if (!alive || !isVisible()) return;
      timer = setTimeout(() => {
        timer = null;
        void runCycle();
      }, pollMsRef.current);
    };

    const runCycle = async () => {
      clearTimer();
      if (!alive || !isVisible()) return;
      await refresh();
      scheduleNext();
    };

    void runCycle();
    // Keep one overview request per mutation, including changes from the conversation.
    const unsub = onMutated(() => {
      if (isVisible()) void runCycle();
    });
    const onVisibility = () => {
      if (isVisible()) {
        void runCycle();
      } else {
        clearTimer();
      }
    };
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', onVisibility);
    }

    return () => {
      alive = false;
      overviewSeq.current++;
      unsub();
      clearTimer();
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
  }, [refresh]);

  const notify = useCallback((msg) => {
    setNotice(msg);
    notifyToast?.(msg, { onOpen: openPanel });
  }, [notifyToast, openPanel]);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(''), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  const openSession = useCallback((sessionId, parentSessionId) => {
    if (!sessionId) return;
    try {
      openTarget(sessionId, parentSessionId);
    } catch (err) {
      setError(err.message || String(err));
    }
  }, [openTarget]);

  async function openMaster() {
    try {
      const res = await apiCall('master/ensure', {});
      openSession(res.sessionId);
      emitMutated({ kind: 'master' });
    } catch (err) {
      setError(err.message);
    }
  }

  async function togglePause() {
    if (!data || changingPause) return;
    setChangingPause(true);
    try {
      const { paused } = await apiCall('pause', { paused: !data.paused });
      setData(current => ({ ...current, paused }));
      emitMutated({ kind: 'pause' });
    } catch (err) {
      setError(err.message);
    } finally {
      setChangingPause(false);
    }
  }

  async function retryTask(id) {
    try {
      await apiCall('tasks/retry', { id });
      emitMutated({ kind: 'retry', id });
    } catch (err) {
      setError(err.message);
    }
  }

  async function cancelTask(id) {
    try {
      await apiCall('tasks/cancel', { id });
      emitMutated({ kind: 'cancel', id });
    } catch (err) {
      setError(err.message);
    }
  }

  const stats = data?.stats || { total: 0, running: 0, queued: 0, inbox: 0, attention: 0, active: 0, done: 0, cancelled: 0 };
  const schedules = data?.schedules || [];
  const workspaces = data?.settings?.workspaces || {};
  const inbox = data?.inbox || [];
  const tasks = data?.tasks || [];

  const tabs = [
    ['overview', 'tabOverview', null, stats.total],
    ['schedules', 'tabSchedules', CalendarClock, schedules.length],
    ['memory', 'tabMemory', BookOpen],
    ['settings', 'tabSettings', Settings],
  ];
  const pauseLabel = data?.paused ? t('resume') : t('pause');

  function navigateTabs(event, index) {
    const byKey = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: tabs.length - 1 };
    if (!Object.hasOwn(byKey, event.key)) return;
    event.preventDefault();
    const key = tabs[(byKey[event.key] + tabs.length) % tabs.length][0];
    setTab(key);
    document.getElementById(`${panelId}-${key}`)?.focus();
  }

  return (
    <section ref={panelRef} className="corilo-sa corilo-shell-grain" aria-label={t('panel')}>
      <header className="corilo-sa-header">
        <div className="corilo-sa-brand">
          <div className="corilo-sa-title-line">
            <span className="corilo-sa-emblem"><Bot size={18} /></span>
            <h1>{t('panel')}</h1>
            {data && <span className="corilo-sa-pill" data-tone={data.paused ? 'warn' : 'accent'} role="status">
              <span className="corilo-sa-dot" data-tone={data.paused ? 'warn' : 'accent'} />
              {data.paused ? t('paused') : t('running')}
            </span>}
            <button type="button" className="sa-ghost sa-pause" aria-label={pauseLabel} title={pauseLabel}
              onClick={() => void togglePause()} disabled={!data || changingPause}>
              {data?.paused ? <Play size={15} /> : <Pause size={15} />}
              <span>{pauseLabel}</span>
            </button>
            <button type="button" className="sa-icon-btn sa-ghost" onClick={() => { if (!loading) void refresh(); }}
              aria-disabled={loading} aria-label={t('refresh')} title={t('refresh')}>
              <RefreshCw size={15} />
            </button>
          </div>
          {data && <MasterBinding data={data} t={t} />}
          <p className="corilo-sa-subtitle">{t('panelSubtitle')}</p>
        </div>

        <div className="corilo-sa-actions">
          <button type="button" className="sa-primary" disabled={!data} onClick={() => void openMaster()}>
            {data?.masterSessionId ? <ExternalLink size={15} /> : <Plus size={15} />}
            {t(data?.masterArchived ? 'switchMaster' : data && !data.masterSessionId ? 'createMaster' : 'openMaster')}
          </button>
          <button type="button" onClick={() => setDispatchOpen(true)} aria-haspopup="dialog" disabled={!data}>
            <Plus size={15} />{t('newTask')}
          </button>
        </div>
      </header>

      <nav className="corilo-sa-tabs" role="tablist" aria-label={t('panel')}>
        {tabs.map(([key, label, Icon, count], index) => (
          <button key={key} type="button" role="tab" id={`${panelId}-${key}`} aria-controls={panelId}
            aria-selected={tab === key} tabIndex={tab === key ? 0 : -1}
            onKeyDown={event => navigateTabs(event, index)} onClick={() => setTab(key)}>
            {Icon && <Icon size={14} aria-hidden="true" />}
            <span>{t(label)}</span>
            {count !== undefined && data && (
              <span className="corilo-sa-tab-count" data-warn={key === 'overview' && stats.inbox > 0}>{count}</span>
            )}
          </button>
        ))}
      </nav>

      <div className="corilo-sa-body" role="tabpanel" id={panelId} aria-labelledby={`${panelId}-${tab}`} key={tab}>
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

          {!data && !error && <div role="status">{t('loadingOverview')}</div>}
          {data && tab === 'overview' && (
            <>
              <DecisionInbox
                inbox={inbox}
                workspaces={workspaces}
                t={t}
                openSession={openSession}
                onSelectTask={setSelectedTaskId}
                onOpenDiff={setDiffTask}
                onNotify={notify}
                onError={setError}
              />

              <OverviewStats data={data} t={t} />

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
                      ref={key === 'all' ? allFilter : undefined}
                      aria-pressed={status === key}
                      disabled={viewMode === 'dag'}
                      onClick={() => setFilter(key)}
                    >
                      {label} <span>({count})</span>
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

              {data.status !== status ? (
                !error && <div role="status">{t('loadingOverview')}</div>
              ) : viewMode === 'list' ? (
                <TaskRows
                  tasks={tasks}
                  filter={filter}
                  onShowAll={() => { setFilter('all'); allFilter.current?.focus(); }}
                  onDispatch={() => setDispatchOpen(true)}
                  workspaces={workspaces}
                  t={t}
                  openSession={openSession}
                  onSelectTask={setSelectedTaskId}
                  onFocusInbox={focusInboxTask}
                  onOpenDiff={setDiffTask}
                  onRetry={(id) => void retryTask(id)}
                  onCancel={(id) => void cancelTask(id)}
                />
              ) : (
                <TaskDagView tasks={tasks} t={t} onSelectTask={setSelectedTaskId} />
              )}
            </>
          )}

          {data && tab === 'schedules' && (
            <SchedulesTab
              data={data}
              isZh={isZh}
              t={t}
              onNotify={notify}
              onError={setError}
            />
          )}

          {data && tab === 'memory' && (
            <MemoryTab
              isZh={isZh}
              t={t}
              onNotify={notify}
              onError={setError}
            />
          )}

          {data && tab === 'settings' && (
            <SettingsTab
              data={data}
              t={t}
              onOpenMaster={() => void openMaster()}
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
        onNotify={notify}
      />

      <TaskDetailDialog
        key={selectedTaskId}
        taskId={selectedTaskId}
        workspaces={workspaces}
        t={t}
        openSession={openSession}
        onOpenDiff={setDiffTask}
        onClose={() => setSelectedTaskId('')}
        onNotify={notify}
      />

      <DiffModal
        ctx={ctx}
        task={diffTask}
        masterSessionId={data?.masterSessionId}
        t={t}
        onClose={() => setDiffTask(null)}
        onNotify={notify}
      />
    </section>
  );
}

function subagentChatAddress(childSessionId, parentSessionId) {
  if (parentSessionId) {
    const query = new URLSearchParams({ parent: parentSessionId, mode: 'continuable' });
    return `dsh-resource://subagentchat/session/${encodeURIComponent(childSessionId)}?${query}`;
  }
  return `dsh-resource://subagentchat/session/${encodeURIComponent(childSessionId)}`;
}

function openSubagentInRightSidebar(sidebarRight, parentSessionId, address, fallback) {
  const options = { kind: 'subagentchat', preferNewPane: true };
  if (sidebarRight.mounted?.getSnapshot?.() === parentSessionId) {
    try {
      sidebarRight.openResource(address, options);
      return () => {};
    } catch {}
  }
  let attempts = 0;
  let unsub = null;
  let timer = null;
  let rafId = 0;
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    unsub?.();
    if (timer) clearTimeout(timer);
    if (rafId) cancelAnimationFrame(rafId);
  };
  const tryOpen = () => {
    if (done) return true;
    if (sidebarRight.mounted?.getSnapshot?.() === parentSessionId) {
      try {
        sidebarRight.openResource(address, options);
        finish();
        return true;
      } catch {
        // Wait for the arriving Main Session's right-sidebar store to finish mounting.
      }
    }
    return false;
  };
  unsub = sidebarRight.mounted?.subscribe?.(() => {
    if (!done && !rafId) {
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        tryOpen();
      });
    }
  }) ?? null;
  const tick = () => {
    if (tryOpen()) return;
    attempts += 1;
    if (attempts >= 20) {
      finish();
      fallback();
      return;
    }
    timer = setTimeout(tick, 40);
  };
  timer = setTimeout(tick, 0);
  return finish;
}

export const inject = ['slots', 'locale', 'connection', 'uiWorkspace', 'uiConversation'];

export function apply(ctx) {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }));
  const syncLocale = () => setClientLocale(ctx.locale?.getSnapshot?.()?.active || '');
  syncLocale();
  if (typeof ctx.locale?.subscribe === 'function') {
    ctx.effect(() => ctx.locale.subscribe(syncLocale), 'corilo-superagent: sync active locale');
  }
  ctx.effect(() => {
    const sheet = document.createElement('style');
    sheet.dataset.plugin = 'corilo-superagent';
    sheet.textContent = `${forest}\n${shadcnDsh}\n${forestTokens}\n${styles}`;
    document.head.append(sheet);
    return () => sheet.remove();
  });

  const t = ctx.locale.bind(NS);
  let sidebarRightRef = null;
  let cancelPendingOpen = () => {};
  ctx.effect(() => () => {
    cancelPendingOpen();
    cancelPendingOpen = () => {};
  });
  ctx.inject(['sidebarRight'], (scope) => {
    scope.effect(() => {
      sidebarRightRef = scope.sidebarRight;
      return () => {
        if (sidebarRightRef === scope.sidebarRight) sidebarRightRef = null;
      };
    });
  });

  const openSession = (sessionId, parentSessionId) => {
    if (!sessionId) return;
    cancelPendingOpen();
    cancelPendingOpen = () => {};
    if (parentSessionId) {
      const target = { parentSessionId, childSessionId: sessionId, mode: 'continuable' };
      const address = subagentChatAddress(sessionId, parentSessionId);
      const sidebarRight = sidebarRightRef ?? ctx.get?.('sidebarRight') ?? null;
      if (sidebarRight?.openResource) {
        if (sidebarRight.mounted?.getSnapshot?.() !== parentSessionId) {
          ctx.uiWorkspace?.openSession?.(parentSessionId);
        }
        cancelPendingOpen = openSubagentInRightSidebar(sidebarRight, parentSessionId, address, () => {
          ctx.uiWorkspace?.openSession?.(target);
        });
        return;
      }
      ctx.uiWorkspace?.openSession?.(target);
      return;
    }
    ctx.uiWorkspace?.openSession?.(sessionId);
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
    const layout = layoutRef ?? ctx.get?.('layout') ?? null;
    layout?.selectPanel?.(PANEL_ID);
  };

  const { notifyToast } = registerNativeIntegrations(ctx, {
    PANEL_ID,
    NS,
    t,
    openSession,
    openPanel,
  });

  ctx.slots.inject('main', () =>
    ctx.slots.register(
      { name: 'main', key: PANEL_ID, locale: NS, inject: () => ({}) },
      (props) => (
        <SuperagentPanel
          ctx={ctx}
          t={props.t || t}
          openSession={openSession}
          openPanel={openPanel}
          notifyToast={notifyToast}
        />
      ),
    ),
  );

  ctx.slots.inject('sidebar.panellist', () =>
    ctx.slots.register(
      { name: 'sidebar.panellist', id: PANEL_ID, order: 8, label: () => t('panel'), locale: NS },
      SuperagentIcon,
    ),
  );

  registerChatSlots(ctx, { NS, fallbackT: t, openSession, openPanel, notifyToast });
  registerDiffReviewTab(ctx, { NS, t, notifyToast });
}
