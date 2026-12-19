import React, { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import {
  BookOpen,
  Bot,
  CalendarClock,
  ChevronDown,
  ExternalLink,
  Plus,
  Trash2,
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
  onMutated,
  roleMeta,
  setClientLocale,
  statusMeta,
} from './api.js';
import { DecisionInbox } from './decision-inbox.jsx';
import { SchedulesTab } from './schedules-tab.jsx';
import { MemoryTab } from './memory-tab.jsx';
import { ConfirmDialog, DispatchDialog, TaskDetailDialog } from './dialogs.jsx';
import { registerChatSlots } from './chat-cards.jsx';
import { registerNativeIntegrations } from './native-integrations.jsx';
import { statusStore } from './status-store.js';

const NS = 'coriloSuperagent';
const PANEL_ID = 'corilo-superagent';
const ACTIVE_PANEL_POLL_MS = 5000;
const IDLE_PANEL_POLL_MS = 15000;

function SuperagentIcon({ size = 18 }) {
  return <Bot size={size} strokeWidth={1.8} aria-hidden="true" />;
}

function queueLabel(task, t) {
  if (task.status !== 'queued') return null;
  if (task.queueReason === 'paused') return { text: t('paused'), tone: 'warn' };
  if (task.queueReason === 'concurrency_limit') return { text: t('queueConcurrencyLimit'), tone: 'neutral' };
  return { text: t('statusQueued'), tone: 'neutral' };
}

function TaskGroup({ title, count, tasks, state, t, openSession, onSelectTask, onCancel }) {
  if (!tasks.length) return null;
  return (
    <section className="corilo-sa-group" data-state={state} aria-label={title}>
      <div className="corilo-sa-section-head">
        <h2>
          <span>{title}</span>
          <span className="corilo-sa-tab-count">{count}</span>
        </h2>
      </div>
      <ul className="corilo-sa-rows">
        {tasks.map((task) => {
          const sMeta = statusMeta(task.status, t);
          const rMeta = roleMeta(task.role, t);
          const q = queueLabel(task, t);
          const summary = task.lastSummary || task.brief;
          const canCancel = state === 'active';

          return (
            <li key={task.id} className="corilo-sa-row" data-state={state}>
              <div className="corilo-sa-row-top">
                <div className="corilo-sa-row-main">
                  <span className="corilo-sa-dot" data-tone={state === 'done' ? 'muted-accent' : state === 'cancelled' ? 'muted' : sMeta.tone} title={sMeta.label} />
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

                <div className="corilo-sa-row-end">
                  <div className="corilo-sa-row-meta">
                    {task.role !== 'worker' && <span className="corilo-sa-pill">{rMeta.short}</span>}
                    {q && <span className="corilo-sa-pill" data-tone={q.tone}>{q.text}</span>}
                    <span>{formatRelativeTime(task.updatedAt, t)}</span>
                  </div>
                  {(task.workerSessionId || canCancel) && (
                    <div className="corilo-sa-row-actions">
                      {task.workerSessionId && (
                        <button
                          type="button"
                          className="sa-sm"
                          onClick={() => openSession(task.workerSessionId, task.workerParentSessionId)}
                        >
                          <ExternalLink size={12} />{t('openWorker')}
                        </button>
                      )}
                      {canCancel && (
                        <button
                          type="button"
                          className="sa-sm sa-danger"
                          onClick={() => onCancel(task.id)}
                        >
                          <XCircle size={12} />{t('cancel')}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {summary && (
                <p className="corilo-sa-row-summary">{summary}</p>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function SuperagentPanel({ ctx, t, openSession: openTarget, openPanel, notifyToast }) {
  const [tab, setTab] = useState('overview');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [dispatchOpen, setDispatchOpen] = useState(false);
  const [selectedTaskId, setSelectedTaskId] = useState('');
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [changingPause, setChangingPause] = useState(false);

  const panelId = useId();
  const overviewSeq = useRef(0);
  const pollMsRef = useRef(ACTIVE_PANEL_POLL_MS);
  const activeLocale = useSyncExternalStore(
    useCallback((listener) => (typeof ctx?.locale?.subscribe === 'function' ? ctx.locale.subscribe(listener) : () => {}), [ctx]),
    useCallback(() => ctx?.locale?.getSnapshot?.()?.active || '', [ctx]),
    useCallback(() => ctx?.locale?.getSnapshot?.()?.active || '', [ctx]),
  );
  const isZh = activeLocale ? activeLocale.toLowerCase().startsWith('zh') : (t('tabOverview') === '任务');

  const refresh = useCallback(async () => {
    const seq = ++overviewSeq.current;
    try {
      const next = await apiCall('overview', { status: 'all', limit: 100 });
      if (overviewSeq.current !== seq) return;
      const activeCount = next?.stats?.active || 0;
      const inboxCount = next?.stats?.inbox || 0;
      pollMsRef.current = (activeCount > 0 || inboxCount > 0) ? ACTIVE_PANEL_POLL_MS : IDLE_PANEL_POLL_MS;
      const enriched = { ...next, status: 'all' };
      setData(enriched);
      statusStore.hydrateFromOverview(enriched);
      setError('');
    } catch (err) {
      if (overviewSeq.current === seq) setError(err.message);
    }
  }, []);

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
        if (alive && isVisible()) {
          void refresh().finally(scheduleNext);
        }
      }, pollMsRef.current);
    };

    const onVisibilityChange = () => {
      if (isVisible()) {
        void refresh().finally(scheduleNext);
      } else {
        clearTimer();
      }
    };

    if (isVisible()) {
      void refresh().finally(scheduleNext);
    }
    const unsub = onMutated(() => {
      if (isVisible()) {
        void refresh().finally(scheduleNext);
      }
    });
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }

    return () => {
      alive = false;
      clearTimer();
      unsub();
      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [refresh]);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(''), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  const notify = useCallback((msg) => {
    setNotice(msg);
    notifyToast?.(msg, { onOpen: openPanel });
  }, [notifyToast, openPanel]);

  const openSession = (sessionId, parentSessionId) => {
    try {
      openTarget(sessionId, parentSessionId);
      setError('');
    } catch (err) {
      setError(err.message);
    }
  };

  async function openMaster() {
    try {
      const res = await apiCall('master/ensure', {});
      openSession(res.sessionId);
      emitMutated({ kind: 'master' });
    } catch (err) {
      setError(err.message);
    }
  }

  async function resumeScheduling() {
    if (!data || changingPause) return;
    setChangingPause(true);
    try {
      await apiCall('pause', { paused: false });
      emitMutated({ kind: 'pause' });
    } catch (err) {
      setError(err.message);
    } finally {
      setChangingPause(false);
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

  async function clearCancelled() {
    setClearing(true);
    try {
      const res = await apiCall('tasks/clear-finished', { status: 'cancelled' });
      setConfirmClearOpen(false);
      emitMutated({ kind: 'clear_finished' });
      const deleted = res.deleted ?? res.count ?? 0;
      notify(t('clearedCancelled').replace('{count}', String(deleted)));
    } catch (err) {
      setError(err.message);
      setConfirmClearOpen(false);
    } finally {
      setClearing(false);
    }
  }

  const stats = data?.stats || { queued: 0, running: 0, waiting_human: 0, done: 0, failed: 0, cancelled: 0, total: 0, attention: 0, inbox: 0, active: 0 };
  const workspaces = data?.settings?.workspaces || {};
  const inbox = data?.inbox || [];
  const tasks = data?.tasks || [];
  const schedules = data?.schedules || [];

  const activeTasks = tasks.filter((item) => item.status === 'running' || item.status === 'queued');
  const doneTasks = tasks.filter((item) => item.status === 'done');
  const cancelledTasks = tasks.filter((item) => item.status === 'cancelled');
  const hasAnyContent = inbox.length > 0 || activeTasks.length > 0 || doneTasks.length > 0 || cancelledTasks.length > 0;
  const cancelledCount = stats.cancelled || cancelledTasks.length;

  const overviewBadge = stats.inbox + stats.active;
  const tabs = [
    ['overview', 'tabOverview', null, overviewBadge > 0 ? overviewBadge : undefined, stats.inbox > 0],
    ['schedules', 'tabSchedules', CalendarClock, schedules.length > 0 ? schedules.length : undefined, false],
    ['memory', 'tabMemory', BookOpen, undefined, false],
  ];

  function navigateTabs(event, index) {
    const byKey = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: tabs.length - 1 };
    if (!Object.hasOwn(byKey, event.key)) return;
    event.preventDefault();
    const key = tabs[(byKey[event.key] + tabs.length) % tabs.length][0];
    setTab(key);
    document.getElementById(`${panelId}-${key}`)?.focus();
  }

  const masterLabel = t(data?.masterArchived ? 'switchMaster' : data && !data.masterSessionId ? 'createMaster' : 'openMaster');

  return (
    <section className="corilo-sa corilo-shell-grain" aria-label={t('panel')}>
      <header className="corilo-sa-header">
        <div className="corilo-sa-rail corilo-sa-header-inner">
          <div className="corilo-sa-brand">
            <div className="corilo-sa-title-line">
              <span className="corilo-sa-emblem"><Bot size={16} /></span>
              <h1>{t('panel')}</h1>
              {data?.paused && (
                <>
                  <span className="corilo-sa-pill" data-tone="warn" role="status">
                    <span className="corilo-sa-dot" data-tone="warn" />
                    {t('paused')}
                  </span>
                  <button
                    type="button"
                    className="sa-ghost sa-sm"
                    disabled={changingPause}
                    onClick={() => void resumeScheduling()}
                  >
                    {t('resume')}
                  </button>
                </>
              )}
              {data?.masterArchived && (
                <span className="corilo-sa-pill" data-tone="warn" role="status">
                  <span className="corilo-sa-dot" data-tone="warn" />
                  {t('masterArchived')}
                </span>
              )}
              {data && !data.paused && !data.masterArchived && stats.running > 0 && (
                <span className="corilo-sa-pill" data-tone="accent" role="status">
                  <span className="corilo-sa-dot" data-tone="accent" />
                  {t('statusRunningCount').replace('{n}', String(stats.running))}
                </span>
              )}
            </div>
            <p className="corilo-sa-subtitle">{t('panelSubtitle')}</p>
          </div>

          <div className="corilo-sa-actions">
            <button type="button" disabled={!data} onClick={() => void openMaster()}>
              {data?.masterSessionId ? <ExternalLink size={14} /> : <Plus size={14} />}
              {masterLabel}
            </button>
            <button type="button" className="sa-primary" onClick={() => setDispatchOpen(true)} aria-haspopup="dialog" disabled={!data}>
              <Plus size={14} />{t('newTask')}
            </button>
          </div>
        </div>
      </header>

      <nav className="corilo-sa-tabs" role="tablist" aria-label={t('panel')}>
        <div className="corilo-sa-rail corilo-sa-tabs-inner">
          {tabs.map(([key, label, Icon, count, warn], index) => (
            <button key={key} type="button" role="tab" id={`${panelId}-${key}`} aria-controls={panelId}
              aria-selected={tab === key} tabIndex={tab === key ? 0 : -1}
              onKeyDown={event => navigateTabs(event, index)} onClick={() => setTab(key)}>
              {Icon && <Icon size={14} aria-hidden="true" />}
              <span>{t(label)}</span>
              {count !== undefined && data && (
                <span className="corilo-sa-tab-count" data-warn={warn ? 'true' : undefined}>{count}</span>
              )}
            </button>
          ))}
        </div>
      </nav>

      <div className="corilo-sa-body" role="tabpanel" id={panelId} aria-labelledby={`${panelId}-${tab}`} key={tab}>
        <div className="corilo-sa-rail corilo-sa-wrap">
          {error && <p className="corilo-sa-alert" role="alert">{error}</p>}
          {notice && (
            <p className="corilo-sa-notice" role="status">
              <span>{notice}</span>
              <button type="button" className="sa-icon-btn sa-ghost sa-sm" onClick={() => setNotice('')} aria-label={t('close')}>
                <X size={12} />
              </button>
            </p>
          )}

          {!data && !error && <div className="corilo-sa-loading" role="status">{t('loadingOverview')}</div>}

          {data && tab === 'overview' && (
            <>
              {!hasAnyContent ? (
                <div className="corilo-sa-empty">
                  <Bot size={26} aria-hidden="true" />
                  <h2>{t('emptyTasks')}</h2>
                  <p>{t('emptyTasksHint')}</p>
                  <div className="corilo-sa-actions" style={{ justifyContent: 'center' }}>
                    <button type="button" className="sa-primary" onClick={() => void openMaster()}>
                      {data.masterSessionId ? <ExternalLink size={14} /> : <Plus size={14} />}
                      {masterLabel}
                    </button>
                    <button type="button" aria-haspopup="dialog" onClick={() => setDispatchOpen(true)}>
                      <Plus size={14} />{t('firstTask')}
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <DecisionInbox
                    inbox={inbox}
                    t={t}
                    openSession={openSession}
                    onSelectTask={setSelectedTaskId}
                    onNotify={notify}
                    onError={setError}
                  />

                  <TaskGroup
                    title={t('sectionActive')}
                    count={stats.active || activeTasks.length}
                    tasks={activeTasks}
                    state="active"
                    t={t}
                    openSession={openSession}
                    onSelectTask={setSelectedTaskId}
                    onCancel={(id) => void cancelTask(id)}
                  />

                  <TaskGroup
                    title={t('sectionDone')}
                    count={stats.done || doneTasks.length}
                    tasks={doneTasks}
                    state="done"
                    t={t}
                    openSession={openSession}
                    onSelectTask={setSelectedTaskId}
                    onCancel={(id) => void cancelTask(id)}
                  />

                  {cancelledTasks.length > 0 && (
                    <details className="corilo-sa-archived">
                      <summary>
                        <span>{t('sectionCancelled')} ({cancelledCount})</span>
                        <ChevronDown size={14} aria-hidden="true" />
                      </summary>
                      <div className="corilo-sa-archived-body">
                        <TaskGroup
                          title={t('sectionCancelled')}
                          count={cancelledCount}
                          tasks={cancelledTasks}
                          state="cancelled"
                          t={t}
                          openSession={openSession}
                          onSelectTask={setSelectedTaskId}
                          onCancel={(id) => void cancelTask(id)}
                        />
                        {cancelledCount > 0 && (
                          <div className="corilo-sa-archived-foot">
                            <button
                              type="button"
                              className="sa-sm sa-danger"
                              disabled={clearing}
                              onClick={() => setConfirmClearOpen(true)}
                            >
                              <Trash2 size={12} />{t('clearCancelled')} ({cancelledCount})
                            </button>
                          </div>
                        )}
                      </div>
                    </details>
                  )}
                </>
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
        </div>
      </div>

      <DispatchDialog
        open={dispatchOpen}
        workspaces={workspaces}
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
        onClose={() => setSelectedTaskId('')}
        onNotify={notify}
      />

      <ConfirmDialog
        open={confirmClearOpen}
        title={t('confirmClearCancelledTitle')}
        message={t('confirmClearCancelledDesc').replace('{count}', String(cancelledCount))}
        confirmLabel={t('clearCancelled')}
        danger
        busy={clearing}
        t={t}
        onConfirm={() => void clearCancelled()}
        onCancel={() => setConfirmClearOpen(false)}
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
}
