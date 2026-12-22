import React, { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import {
  ArrowUpRight,
  BookOpen,
  Bot,
  CalendarClock,
  Check,
  ChevronDown,
  ExternalLink,
  Plus,
  Send,
  Target,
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
import { createMemoryEditor } from './memory-editor.js';
import { MemoryTab } from './memory-tab.jsx';
import { ConfirmDialog, TaskDetailDialog, useCancellation } from './dialogs.jsx';
import { registerChatSlots } from './chat-cards.jsx';
import { registerNativeIntegrations } from './native-integrations.jsx';
import { pollDelay, statusStore } from './status-store.js';

const NS = 'coriloSuperagent';
const PANEL_ID = 'corilo-superagent';
const INITIAL_DONE_LIMIT = 5;

function SuperagentIcon({ size = 18 }) {
  return <Bot size={size} strokeWidth={1.8} aria-hidden="true" />;
}

function queueLabel(task, t) {
  if (task.status !== 'queued') return null;
  if (task.queueReason === 'paused') return { text: t('paused'), tone: 'warn' };
  if (task.queueReason === 'concurrency_limit') return { text: t('queueConcurrencyLimit'), tone: 'neutral' };
  return { text: t('statusQueued'), tone: 'neutral' };
}

function GoalsSection({ goals = [], t, opening, onContinueInMaster, onNotify, onError }) {
  const [formOpen, setFormOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [note, setNote] = useState('');
  const [busyId, setBusyId] = useState('');
  const [completing, setCompleting] = useState(null);
  const titleInputRef = useRef(null);

  useEffect(() => {
    if (formOpen) titleInputRef.current?.focus();
  }, [formOpen]);

  async function handleAdd(e) {
    e.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle || busyId) return;
    setBusyId('__add__');
    try {
      await apiCall('goals/save', { title: cleanTitle, note: note.trim(), status: 'active' });
      setTitle('');
      setNote('');
      setFormOpen(false);
      emitMutated({ kind: 'goal_save' });
      onNotify?.(t('goalAddedToast'));
    } catch (err) {
      onError?.(err.message);
    } finally {
      setBusyId('');
    }
  }

  async function handleComplete(goal) {
    if (busyId) return;
    setCompleting(null);
    setBusyId(goal.id);
    try {
      await apiCall('goals/save', { id: goal.id, status: 'done' });
      emitMutated({ kind: 'goal_complete', id: goal.id });
      onNotify?.(t('goalCompletedToast').replace('{title}', goal.title));
    } catch (err) {
      onError?.(err.message);
    } finally {
      setBusyId('');
    }
  }

  return (
    <section className="corilo-sa-goals" aria-label={t('goalsTitle')}>
      <div className="corilo-sa-section-head">
        <h2>
          <Target size={13} aria-hidden="true" />
          <span>{t('goalsTitle')}</span>
          {goals.length > 0 && <span className="corilo-sa-tab-count">{goals.length}</span>}
        </h2>
        <button
          type="button"
          className="sa-sm sa-ghost"
          aria-expanded={formOpen}
          onClick={() => setFormOpen((v) => !v)}
        >
          {formOpen ? <X size={12} /> : <Plus size={12} />}
          {formOpen ? t('cancelAction') : t('addGoalBtn')}
        </button>
      </div>

      {formOpen && (
        <form className="corilo-sa-goal-form corilo-sa-form" onSubmit={(e) => void handleAdd(e)}>
          <input
            ref={titleInputRef}
            type="text"
            required
            maxLength={160}
            aria-label={t('goalTitleLabel')}
            placeholder={t('goalTitlePlaceholder')}
            value={title}
            disabled={busyId === '__add__'}
            onChange={(e) => setTitle(e.target.value)}
          />
          <input
            type="text"
            maxLength={1000}
            aria-label={t('goalNoteLabel')}
            placeholder={t('goalNotePlaceholder')}
            value={note}
            disabled={busyId === '__add__'}
            onChange={(e) => setNote(e.target.value)}
          />
          <div className="corilo-sa-actions" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="sa-sm" disabled={busyId === '__add__'} onClick={() => setFormOpen(false)}>
              {t('cancelAction')}
            </button>
            <button type="submit" className="sa-sm sa-primary" disabled={busyId === '__add__' || !title.trim()}>
              {t('saveGoalBtn')}
            </button>
          </div>
        </form>
      )}

      {goals.length === 0 ? (
        !formOpen && (
          <div className="corilo-sa-goals-empty">
            <span>{t('emptyGoalsHint')}</span>
          </div>
        )
      ) : (
        <div className="corilo-sa-goals-grid">
          {goals.map((goal) => {
            const busy = Boolean(busyId);
            return (
              <article key={goal.id} className="corilo-sa-goal-card">
                <div>
                  <h3 className="corilo-sa-goal-title">{goal.title}</h3>
                  {goal.note && <p className="corilo-sa-goal-note">{goal.note}</p>}
                </div>
                <div className="corilo-sa-goal-foot">
                  <button
                    type="button"
                    className="sa-sm sa-ghost corilo-sa-goal-link"
                    disabled={busy || opening}
                    onClick={() => onContinueInMaster(goal)}
                  >
                    <span>{t('continueGoalBtn')}</span>
                    <ArrowUpRight size={12} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="sa-sm sa-ghost"
                    disabled={busy}
                    onClick={() => setCompleting(goal)}
                  >
                    <Check size={12} aria-hidden="true" />
                    <span>{t('completeGoalBtn')}</span>
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
      <ConfirmDialog
        open={Boolean(completing)}
        title={t('completeGoalBtn')}
        message={t('confirmCompleteGoal').replace('{title}', completing?.title || '')}
        confirmLabel={t('completeGoalBtn')}
        t={t}
        onConfirm={() => void handleComplete(completing)}
        onCancel={() => setCompleting(null)}
      />
    </section>
  );
}

function TaskGroup({ title, count, tasks, state, t, openSession, onSelectTask, onCancel, cancellingIds, extraFooter }) {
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
          const cancelling = Boolean(cancellingIds?.has(task.id));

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
                      title={task.title}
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
                          disabled={cancelling}
                          onClick={() => onCancel(task)}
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
      {extraFooter}
    </section>
  );
}

function SuperagentPanel({ ctx, t, openSession: openTarget, openArtifact, quickDraft, memoryEditor, notifyToast }) {
  const [tab, setTab] = useState('overview');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [overviewError, setOverviewError] = useState('');
  const [askText, setAskText] = useState(quickDraft.value);
  const [opening, setOpening] = useState(false);
  const [confirmCancel, cancelDialog] = useCancellation(t);

  const [asking, setAsking] = useState(false);
  const [showAllDone, setShowAllDone] = useState(false);
  const [selectedTaskId, setSelectedTaskId] = useState('');
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [changingPause, setChangingPause] = useState(false);
  const [cancellingIds, setCancellingIds] = useState(() => new Set());

  const panelId = useId();
  const askInputRef = useRef(null);
  const bodyRef = useRef(null);
  useEffect(() => {
    bodyRef.current.scrollTop = 0;
  }, [tab]);
  const overviewSeq = useRef(0);
  const pollMsRef = useRef(pollDelay(0));
  const activeLocale = useSyncExternalStore(
    useCallback((listener) => (typeof ctx?.locale?.subscribe === 'function' ? ctx.locale.subscribe(listener) : () => {}), [ctx]),
    useCallback(() => ctx?.locale?.getSnapshot?.()?.active || '', [ctx]),
    useCallback(() => ctx?.locale?.getSnapshot?.()?.active || '', [ctx]),
  );
  const isZh = activeLocale ? activeLocale.toLowerCase().startsWith('zh') : (t('tabOverview') === '概览');

  const refresh = useCallback(async () => {
    const seq = ++overviewSeq.current;
    try {
      const next = await apiCall('overview', { status: 'all', limit: 100 });
      if (overviewSeq.current !== seq) return;
      pollMsRef.current = pollDelay(next?.stats?.active);
      const enriched = { ...next, status: 'all' };
      setData(enriched);
      statusStore.hydrateFromOverview(enriched);
      setOverviewError('');
    } catch (err) {
      if (overviewSeq.current === seq) setOverviewError(err.message);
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
    setError('');
    if (!notifyToast?.(msg)) setNotice(msg);
  }, [notifyToast]);

  const openSession = (sessionId, parentSessionId) => {
    try {
      openTarget(sessionId, parentSessionId);
      setError('');
    } catch (err) {
      setError(err.message);
    }
  };

  function updateDraft(text) {
    quickDraft.value = text;
    setAskText(text);
  }

  async function openMaster() {
    if (opening || asking) return;
    setOpening(true);
    setError('');
    try {
      const res = await apiCall('master/ensure', {});
      openSession(res.sessionId);
      emitMutated({ kind: 'master' });
    } catch (err) {
      setError(err.message);
    } finally {
      setOpening(false);
    }
  }

  async function sendToMaster(promptText, submittedDraft = false) {
    const clean = String(promptText || '').trim();
    if (!clean || asking || opening) return;
    setAsking(true);
    setError('');
    try {
      const res = await apiCall('master/prompt', { prompt: clean });
      if (submittedDraft && quickDraft.value === promptText) updateDraft('');
      emitMutated({ kind: 'master_prompt' });
      openSession(res.sessionId);
    } catch (err) {
      setError(err.message);
      // master/prompt may have created or rebound the Main Session before failing prompt admission.
      emitMutated({ kind: 'master_prompt' });
    } finally {
      setAsking(false);
    }
  }

  function submitQuickAsk(e) {
    e.preventDefault();
    void sendToMaster(askText, true);
  }

  function fillQuickChip(promptText) {
    const next = askText ? [askText, promptText].join(' ') : promptText;
    if (next.length > 16000) return;
    updateDraft(next);
    askInputRef.current?.focus();
  }

  function continueGoalInMaster(goal) {
    const prompt = isZh
      ? `围绕我的当前关注目标「${goal.title}」${goal.note ? `（当前备注：${goal.note}）` : ''}，帮我梳理下一步推进建议。`
      : `Let's continue working on my active goal "${goal.title}"${goal.note ? ` (current note: ${goal.note})` : ''} and outline the next step.`;
    void sendToMaster(prompt);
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
    if (cancellingIds.has(id)) return;
    setCancellingIds((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
    try {
      await apiCall('tasks/cancel', { id });
      emitMutated({ kind: 'cancel', id });
    } catch (err) {
      setError(err.message);
    } finally {
      setCancellingIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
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
  const goals = data?.goals || [];
  const inbox = data?.inbox || [];
  const tasks = data?.tasks || [];
  const schedules = data?.schedules || [];

  const activeTasks = tasks.filter((item) => item.status === 'running' || item.status === 'queued');
  const doneTasks = tasks.filter((item) => item.status === 'done');
  const visibleDoneTasks = showAllDone ? doneTasks : doneTasks.slice(0, INITIAL_DONE_LIMIT);
  const cancelledTasks = tasks.filter((item) => item.status === 'cancelled');
  const hasAnyTaskActivity = inbox.length > 0 || activeTasks.length > 0 || doneTasks.length > 0 || cancelledTasks.length > 0;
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
  const quickChips = [
    [t('quickChipBriefingLabel'), t('quickChipBriefingPrompt')],
    [t('quickChipNotesLabel'), t('quickChipNotesPrompt')],
    [t('quickChipGoalLabel'), t('quickChipGoalPrompt')],
  ];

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
            <button type="button" className="sa-primary" disabled={!data || opening || asking} onClick={() => void openMaster()}>
              {data?.masterSessionId ? <ExternalLink size={14} /> : <Plus size={14} />}
              {masterLabel}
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

      <div className="corilo-sa-body" role="tabpanel" id={panelId} aria-labelledby={`${panelId}-${tab}`} ref={bodyRef}>
        <div className="corilo-sa-rail corilo-sa-wrap">
          {overviewError && (
            <div className="corilo-sa-alert" role="alert">
              <span>{overviewError}</span>
              <button type="button" className="sa-sm" onClick={() => void refresh()}>{t('retry')}</button>
            </div>
          )}
          {error && (
            <div className="corilo-sa-alert" role="alert">
              <span>{error}</span>
              <button type="button" className="sa-icon-btn sa-ghost sa-sm" onClick={() => setError('')} aria-label={t('close')}>
                <X size={12} />
              </button>
            </div>
          )}
          {notice && (
            <p className="corilo-sa-notice" role="status">
              <span>{notice}</span>
              <button type="button" className="sa-icon-btn sa-ghost sa-sm" onClick={() => setNotice('')} aria-label={t('close')}>
                <X size={12} />
              </button>
            </p>
          )}

          {!data && !overviewError && <div className="corilo-sa-loading" role="status">{t('loadingOverview')}</div>}

          {data && tab === 'overview' && (
            <>
              <form className="corilo-sa-quick-ask" onSubmit={submitQuickAsk}>
                <div className="corilo-sa-quick-ask-row">
                  <input
                    ref={askInputRef}
                    type="text"
                    maxLength={16000}
                    aria-label={t('quickAskPlaceholder')}
                    placeholder={t('quickAskPlaceholder')}
                    value={askText}
                    disabled={asking}
                    onChange={(e) => updateDraft(e.target.value)}
                  />
                  <button type="submit" className="sa-sm sa-primary" disabled={asking || opening || !askText.trim()}>
                    <Send size={12} aria-hidden="true" />
                    <span>{asking ? t('quickAskSending') : t('quickAskSubmit')}</span>
                  </button>
                </div>
                <div className="corilo-sa-quick-chips">
                  <span className="corilo-sa-quick-hint">{t('quickChipHint')}</span>
                  {quickChips.map(([label, promptText]) => (
                    <button
                      key={label}
                      type="button"
                      className="sa-sm corilo-sa-quick-chip"
                      disabled={asking || askText.length + promptText.length + 1 > 16000}
                      onClick={() => fillQuickChip(promptText)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </form>

              <DecisionInbox
                inbox={inbox}
                t={t}
                openSession={openSession}
                onSelectTask={setSelectedTaskId}
                onNotify={notify}
                onError={setError}
              />

              <GoalsSection
                goals={goals}
                opening={opening || asking}
                t={t}
                onContinueInMaster={continueGoalInMaster}
                onNotify={notify}
                onError={setError}
              />

              {!hasAnyTaskActivity ? (
                <div className="corilo-sa-delegations-empty">
                  <span>{t('emptyDelegationsHint')}</span>
                </div>
              ) : (
                <>
                  <TaskGroup
                    title={t('sectionActive')}
                    count={stats.active || activeTasks.length}
                    tasks={activeTasks}
                    state="active"
                    t={t}
                    openSession={openSession}
                    onSelectTask={setSelectedTaskId}
                    onCancel={task => confirmCancel(task.title, () => cancelTask(task.id))}
                    cancellingIds={cancellingIds}
                  />

                  <TaskGroup
                    title={t('sectionDone')}
                    count={stats.done || doneTasks.length}
                    tasks={visibleDoneTasks}
                    state="done"
                    t={t}
                    openSession={openSession}
                    onSelectTask={setSelectedTaskId}
                    extraFooter={doneTasks.length > INITIAL_DONE_LIMIT && (
                      <div className="corilo-sa-more-done">
                        <button type="button" className="sa-sm sa-ghost" onClick={() => setShowAllDone((v) => !v)}>
                          {showAllDone
                            ? t('collapseDoneBtn')
                            : t('showAllDoneBtn').replace('{count}', String(doneTasks.length))}
                        </button>
                      </div>
                    )}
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

          {data && (
            <MemoryTab
              active={tab === 'memory'}
              editor={memoryEditor}
              configuredPath={data.memory?.path}
              isZh={isZh}
              t={t}
              onNotify={notify}
            />
          )}
        </div>
      </div>

      <TaskDetailDialog
        key={selectedTaskId}
        taskId={selectedTaskId}
        workspaces={workspaces}
        openArtifact={openArtifact}
        masterSessionId={data?.masterSessionId}
        t={t}
        openSession={openSession}
        onClose={() => setSelectedTaskId('')}
        onNotify={notify}
      />

      {cancelDialog}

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

function openInRightSidebar(sidebarRight, parentSessionId, open, fallback) {
  if (sidebarRight.mounted?.getSnapshot?.() === parentSessionId) {
    try {
      open();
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
        open();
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
      const svc = scope.sidebarRight;
      sidebarRightRef = svc;
      return () => {
        if (sidebarRightRef === svc) sidebarRightRef = null;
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
        cancelPendingOpen = openInRightSidebar(sidebarRight, parentSessionId,
          () => sidebarRight.openResource(address, { kind: 'subagentchat', preferNewPane: true }),
          () => ctx.uiWorkspace?.openSession?.(target));
        return;
      }
      ctx.uiWorkspace?.openSession?.(target);
      return;
    }
    ctx.uiWorkspace?.openSession?.(sessionId);
  };

  // The host unmounts the panel when it opens a chat. Keep the draft scoped
  // to this plugin instance, never localStorage or a different window.
  const quickDraft = { value: '' };
  const memoryEditor = createMemoryEditor();
  ctx.effect(() => {
    const warnBeforeLeaving = event => {
      if (!memoryEditor.hasDrafts()) return;
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', warnBeforeLeaving);
    return () => window.removeEventListener('beforeunload', warnBeforeLeaving);
  });

  const openArtifact = (sessionId, address) => {
    const sidebar = sidebarRightRef ?? ctx.get?.('sidebarRight');
    if (!sidebar?.openResource) throw new Error(t('artifactUnavailable'));
    openSession(sessionId);
    cancelPendingOpen = openInRightSidebar(sidebar, sessionId, () => sidebar.openResource(address), () => {
      notifyToast(t('artifactUnavailable'), { success: false });
    });
  };

  const openLearning = sessionId => {
    openSession(sessionId);
    const sidebar = sidebarRightRef ?? ctx.get?.('sidebarRight');
    if (!sidebar?.openTab || !ctx.get?.('sidebarRightTabs')?.get?.('corilo-learn')) return;
    cancelPendingOpen = openInRightSidebar(sidebar, sessionId, () => {
      // DSH restores a session's open tabs even when the user collapsed it.
      // Only replace the default guide, never reopen a previously chosen tab.
      const tabs = sidebar.tabsIn?.(sessionId) || [sidebar.active?.()].filter(Boolean);
      if (tabs.every(tab => tab.kind === 'guide')) {
        sidebar.openTab('corilo-learn', { params: { view: 'map' } });
      }
    }, () => {});
  };

  let layoutRef = null;
  ctx.inject(['layout'], (scope) => {
    scope.effect(() => {
      const svc = scope.layout;
      layoutRef = svc;
      return () => {
        if (layoutRef === svc) layoutRef = null;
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
          openArtifact={openArtifact}
          quickDraft={quickDraft}
          memoryEditor={memoryEditor}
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

  registerChatSlots(ctx, { NS, fallbackT: t, openSession, openLearning, openPanel, notifyToast });
}
