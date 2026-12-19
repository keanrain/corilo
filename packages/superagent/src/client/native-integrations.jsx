import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bot, ExternalLink, RefreshCw, X } from 'lucide-react';
import { apiCall, emitMutated, onMutated, statusMeta } from './api.js';
import { statusStore, useStatusStore } from './status-store.js';
import { registerSuperagentActionCardClient } from './action-cards.jsx';
import { SettingsTab } from './settings-tab.jsx';

const ACTIVITY_ID = 'corilo-superagent-workers';
const OPEN_PANEL_OPTION_ID = '__open_panel__';

function IslandActivityIcon() {
  return <Bot size={16} strokeWidth={1.8} aria-hidden="true" />;
}

function SettingsSectionIcon({ size = 16 }) {
  return <Bot size={size} strokeWidth={1.8} aria-hidden="true" />;
}

function NativeSuperagentSettingsSection({ t, close, openSession, openPanel, notifyToast }) {
  const [data, setData] = useState(null);
  const [caps, setCaps] = useState(null);
  const [teamStatus, setTeamStatus] = useState(null);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const seqRef = useRef(0);
  const abortRef = useRef(null);

  const loadAll = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++seqRef.current;
    setLoading(true);
    try {
      const [overviewRes, capsRes, teamRes] = await Promise.all([
        apiCall('overview', { status: 'all', limit: 20 }, controller.signal),
        apiCall('capabilities', {}, controller.signal).catch(() => null),
        apiCall('team/status', {}, controller.signal).catch(() => null),
      ]);
      if (controller.signal.aborted || seqRef.current !== seq) return;
      setData(overviewRes);
      if (capsRes) setCaps(capsRes);
      if (teamRes) setTeamStatus(teamRes);
      setLoaded(true);
      setError('');
    } catch (err) {
      if (controller.signal.aborted || seqRef.current !== seq) return;
      setLoaded(true);
      setError(err?.message || String(err));
    } finally {
      if (seqRef.current === seq) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
    const unsub = onMutated(() => {
      void loadAll();
    });
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
      seqRef.current += 1;
      unsub();
    };
  }, [loadAll]);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(''), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  const handleOpenPanel = useCallback(() => {
    try { close?.(); } catch {}
    openPanel?.();
  }, [close, openPanel]);

  const handleOpenMaster = useCallback(async () => {
    try {
      const res = await apiCall('master/ensure', {});
      try { close?.(); } catch {}
      openSession?.(res.sessionId);
      emitMutated({ kind: 'master' });
    } catch (err) {
      setError(err?.message || String(err));
    }
  }, [close, openSession]);

  const handleNotify = useCallback((msg) => {
    setNotice(msg);
    notifyToast?.(msg, { onOpen: openPanel });
  }, [notifyToast, openPanel]);

  return (
    <div className="corilo-sa-native-settings">
      <header className="corilo-sa-native-settings-head">
        <div className="corilo-sa-native-settings-title">
          <h2>{t('settings.navTitle')}</h2>
          <p>{t('settings.nativeSubtitle')}</p>
        </div>
        <div className="corilo-sa-actions">
          <button
            type="button"
            className="sa-icon-btn sa-ghost"
            onClick={() => { if (!loading) void loadAll(); }}
            aria-disabled={loading}
            aria-label={t('refresh')}
            title={t('refresh')}
          >
            <RefreshCw size={15} />
          </button>
          <button type="button" className="sa-primary" onClick={handleOpenPanel}>
            <ExternalLink size={14} />
            {t('settings.openSuperagent')}
          </button>
        </div>
      </header>

      {error && <p className="corilo-sa-alert" role="alert">{error}</p>}
      {notice && (
        <p className="corilo-sa-notice" role="status">
          <span>{notice}</span>
          <button type="button" className="sa-icon-btn sa-ghost sa-sm" onClick={() => setNotice('')} aria-label={t('close')}>
            <X size={12} />
          </button>
        </p>
      )}

      {!data && !error && <div role="status">{t('loadingSettings')}</div>}
      {data && (
        <SettingsTab
          data={data}
          initialCaps={caps}
          initialTeamStatus={teamStatus}
          initialLoaded={loaded}
          headingLevel={3}
          isNativeSettings
          t={t}
          onOpenMaster={() => void handleOpenMaster()}
          onNotify={handleNotify}
          onError={setError}
        />
      )}
    </div>
  );
}

function SidebarTrailingBadge({ wide, t }) {
  const status = useStatusStore();
  const inbox = status.inbox || 0;
  const active = status.active || 0;
  if (!inbox && !active) return null;

  const isAttention = inbox > 0;
  const count = isAttention ? inbox : active;
  const label = isAttention
    ? t('chipInbox').replace('{n}', String(inbox))
    : t('chipActive').replace('{n}', String(active));
  const display = !wide
    ? (count > 9 ? '9+' : String(count))
    : (count > 99 ? '99+' : String(count));

  return (
    <span
      className="corilo-sa-nav-badge"
      data-compact={!wide ? 'true' : undefined}
      data-tone={isAttention ? 'attention' : 'active'}
      title={label}
    >
      <span aria-hidden="true">{display}</span>
      <span className="sr-only">{label}</span>
    </span>
  );
}

export function registerNativeIntegrations(ctx, { PANEL_ID, NS, t, openSession, openPanel }) {
  let contextMenusRef = null;

  ctx.inject(['contextMenus'], (scope) => {
    scope.effect(() => {
      contextMenusRef = scope.contextMenus;
      return () => {
        if (contextMenusRef === scope.contextMenus) contextMenusRef = null;
      };
    });
  });

  const notifyToast = (text, { success = true, onOpen } = {}) => {
    if (!text) return false;
    const menus = contextMenusRef ?? ctx.get?.('contextMenus') ?? null;
    if (typeof menus?.notify !== 'function') return false;
    const action = typeof onOpen === 'function'
      ? {
        label: t('toastOpen'),
        run: () => { onOpen(); },
        failureLabel: t('toastOpenFailed'),
      }
      : undefined;
    try {
      menus.notify(text, success, action);
      return true;
    } catch {
      return false;
    }
  };

  if (typeof ctx.on === 'function') {
    ctx.effect(() => ctx.on('command/executed', (_sessionId, name, result) => {
      if (name === 'dispatch' && result?.kind !== 'error') {
        emitMutated({ kind: 'dispatch' });
        void statusStore.refresh();
        const rawText = typeof result?.text === 'string' ? result.text.trim() : '';
        const match = /^Dispatched\s+\[[^\]]+\]\s*(.+)$/.exec(rawText);
        const toastMsg = match?.[1]
          ? t('taskDispatchedToast').replace('{title}', match[1].trim())
          : t('cmdDispatchStatusToast');
        notifyToast(toastMsg, { success: true, onOpen: openPanel });
      }
    }), 'corilo-superagent: command/executed dispatch');
  }

  const isSubagentSession = (session) => {
    const sid = typeof session === 'string' ? session : session?.sessionId;
    if (!sid) return false;
    try {
      const sessionsSvc = ctx.get?.('sessions') ?? ctx.sessions ?? null;
      const binding = sessionsSvc?.binding?.(sid);
      if (binding?.session?.subagent?.address) return true;
      const snap = sessionsSvc?.list?.getSnapshot?.();
      if (snap) {
        const summary = snap.byId?.[sid];
        if (summary?.origin === 'subagent' || summary?.parentId || summary?.parentSession) {
          return true;
        }
        const projBySession = snap.projectionsBySession;
        if (projBySession) {
          if (projBySession[sid]?.values?.subagent) return true;
          for (const proj of Object.values(projBySession)) {
            if (Array.isArray(proj?.values?.subagentCatalog) && proj.values.subagentCatalog.some((entry) => entry?.id === sid)) {
              return true;
            }
          }
        }
      }
    } catch {
      return false;
    }
    return false;
  };

  ctx.inject(['commandUi'], (scope) => {
    if (typeof scope.commandUi?.decorate !== 'function') return;
    scope.effect(() => scope.commandUi.decorate({
      name: 'dispatch',
      available: (session) => !isSubagentSession(session),
      ui: {
        kind: 'popupSelect',
        searchLabels: () => ({
          placeholder: t('cmdDispatchSearchPlaceholder'),
          empty: t('cmdDispatchEmpty'),
          noResults: t('cmdDispatchNoResults'),
        }),
        options: async (_session, signal) => {
          let snap = statusStore.getSnapshot();
          try {
            snap = await statusStore.fetchOnce(signal);
          } catch (err) {
            if (signal?.aborted) throw err;
          }
          const tasks = Array.isArray(snap?.tasks) ? snap.tasks : [];
          const options = tasks.map((task) => {
            const sMeta = statusMeta(task.status, t);
            const isAttention = task.status === 'waiting_human' || task.status === 'failed' || task.status === 'done';
            return {
              id: `task:${task.id}`,
              label: task.title || task.id,
              badge: sMeta.label,
              detail: task.humanAction || task.summary || task.id,
              group: {
                name: isAttention ? 'attention' : 'active',
                label: isAttention ? t('cmdDispatchGroupAttention') : t('cmdDispatchGroupActive'),
              },
            };
          });
          options.push({
            id: OPEN_PANEL_OPTION_ID,
            label: t('cmdDispatchOpenPanel'),
            detail: t('cmdDispatchOpenPanelDetail'),
            group: {
              name: 'panel',
              label: t('panel'),
            },
          });
          return options;
        },
        onSelect: (option) => {
          if (!option || option.id === OPEN_PANEL_OPTION_ID) {
            openPanel();
            return;
          }
          const taskId = option.id.startsWith('task:') ? option.id.slice(5) : option.id;
          const snap = statusStore.getSnapshot();
          const task = snap?.tasks?.find((item) => item.id === taskId);
          if (task?.status !== 'done' && task?.workerSessionId) {
            openSession(task.workerSessionId, task.workerParentSessionId);
          } else {
            openPanel();
          }
        },
      },
    }), 'corilo-superagent: /dispatch commandUi decoration');
  });

  ctx.inject(['sessionPanelActivities'], (scope) => {
    if (typeof scope.sessionPanelActivities?.register !== 'function') return;
    scope.effect(() => scope.sessionPanelActivities.register({
      id: ACTIVITY_ID,
      order: 210,
      title: () => t('islandTitle'),
      showOnIsland: true,
      observe: () => {
        let cachedSnap = null;
        let cachedRevision = -1;
        let cachedItems = [];
        const actionCache = new Map();
        const stopCache = new Map();

        const getAction = (task) => {
          const isDone = task.status === 'done';
          const cacheKey = `${task.id}:${isDone ? 'panel' : (task.workerSessionId || '')}:${task.workerParentSessionId || ''}`;
          let action = actionCache.get(cacheKey);
          if (!action) {
            action = {
              kind: 'goto',
              onClick: () => {
                if (!isDone && task.workerSessionId) {
                  openSession(task.workerSessionId, task.workerParentSessionId);
                } else {
                  openPanel();
                }
              },
            };
            actionCache.set(cacheKey, action);
          }
          return { cacheKey, action };
        };

        const getOnStop = (taskId) => {
          let fn = stopCache.get(taskId);
          if (!fn) {
            fn = async () => {
              await apiCall('tasks/cancel', { id: taskId });
              emitMutated({ kind: 'cancel', id: taskId });
            };
            stopCache.set(taskId, fn);
          }
          return fn;
        };

        return {
          getSnapshot: () => {
            const snap = statusStore.getSnapshot();
            const revision = ctx.locale?.getSnapshot?.()?.revision ?? 0;
            if (snap !== cachedSnap || revision !== cachedRevision) {
              cachedSnap = snap;
              cachedRevision = revision;
              const tasks = Array.isArray(snap?.tasks) ? snap.tasks : [];
              const liveKeys = new Set();
              const liveStopIds = new Set();
              const next = [];
              for (const task of tasks) {
                if (
                  task.status !== 'running'
                  && task.status !== 'waiting_human'
                  && task.status !== 'queued'
                  && task.status !== 'failed'
                  && task.status !== 'done'
                ) {
                  continue;
                }
                const { cacheKey, action } = getAction(task);
                liveKeys.add(cacheKey);
                const isRunning = task.status === 'running';
                const isQueued = task.status === 'queued';
                const isAttention = task.status === 'waiting_human' || task.status === 'failed' || task.status === 'done';
                const itemStatus = isAttention
                  ? 'attention'
                  : (isQueued ? 'waiting' : 'running');
                const timeSource = isRunning
                  ? (task.startedAt || task.createdAt || task.updatedAt)
                  : (isQueued
                    ? (task.createdAt || task.updatedAt)
                    : (task.updatedAt || task.startedAt || task.createdAt));
                const ts = Date.parse(timeSource);
                if (isRunning || isQueued) liveStopIds.add(task.id);
                const detailText = task.humanAction
                  || task.summary
                  || (task.status === 'done' ? t('islandWorktreePending') : '');
                next.push({
                  id: task.id,
                  status: itemStatus,
                  text: task.title || task.id,
                  time: Number.isFinite(ts) ? ts : undefined,
                  action,
                  ...(isRunning || isQueued ? { onStop: getOnStop(task.id) } : {}),
                  details: {
                    title: task.title || task.id,
                    description: detailText ? [detailText] : undefined,
                  },
                });
              }
              for (const key of actionCache.keys()) {
                if (!liveKeys.has(key)) actionCache.delete(key);
              }
              for (const id of stopCache.keys()) {
                if (!liveStopIds.has(id)) stopCache.delete(id);
              }
              cachedItems = next;
            }
            return cachedItems;
          },
          subscribe: (listener) => {
            const unsubStore = statusStore.subscribe(listener);
            const unsubLocale = typeof ctx.locale?.subscribe === 'function'
              ? ctx.locale.subscribe(listener)
              : () => {};
            return () => {
              unsubStore();
              unsubLocale();
            };
          },
        };
      },
    }), 'corilo-superagent: sessionPanelActivities');
  });

  ctx.slots.inject('conversation.session.panel.activity.icon', () =>
    ctx.slots.register(
      { name: 'conversation.session.panel.activity.icon', key: ACTIVITY_ID },
      IslandActivityIcon,
    ),
  );

  ctx.slots.inject('sidebar.panellist.trailing', () =>
    ctx.slots.register(
      { name: 'sidebar.panellist.trailing', id: PANEL_ID, locale: NS },
      (props) => <SidebarTrailingBadge wide={props.wide} t={props.t || t} />,
    ),
  );

  if (typeof ctx.slots?.inject === 'function') {
    ctx.effect(() => ctx.slots.inject('settings.section', () =>
      ctx.slots.register(
        {
          name: 'settings.section',
          id: PANEL_ID,
          order: 60,
          label: () => t('settings.navTitle'),
          locale: NS,
        },
        (props) => (
          <NativeSuperagentSettingsSection
            t={props.t || t}
            close={props.close}
            openSession={openSession}
            openPanel={openPanel}
            notifyToast={notifyToast}
          />
        ),
      ),
    ), 'corilo-superagent: settings.section');

    ctx.effect(() => ctx.slots.inject('settings.section.icon', () =>
      ctx.slots.register(
        { name: 'settings.section.icon', id: PANEL_ID },
        SettingsSectionIcon,
      ),
    ), 'corilo-superagent: settings.section.icon');
  }

  registerSuperagentActionCardClient(ctx, { NS, openPanel, openSession, notifyToast });

  return { notifyToast };
}
