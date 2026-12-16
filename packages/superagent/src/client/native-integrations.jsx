import React from 'react';
import { Bot } from 'lucide-react';
import { statusMeta } from './api.js';
import { statusStore, useStatusStore } from './status-store.js';
import { registerSuperagentActionCardClient } from './action-cards.jsx';

const ACTIVITY_ID = 'corilo-superagent-workers';
const OPEN_PANEL_OPTION_ID = '__open_panel__';

function IslandActivityIcon() {
  return <Bot size={16} strokeWidth={1.8} aria-hidden="true" />;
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

  if (!wide) {
    return (
      <span
        className="corilo-sa-nav-badge"
        data-compact="true"
        data-tone={isAttention ? 'attention' : 'active'}
        aria-hidden="true"
      >
        {count > 9 ? '9+' : String(count)}
      </span>
    );
  }

  return (
    <span
      className="corilo-sa-nav-badge"
      data-tone={isAttention ? 'attention' : 'active'}
      title={label}
      aria-label={label}
    >
      {count > 99 ? '99+' : String(count)}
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

  ctx.inject(['commandUi'], (scope) => {
    if (typeof scope.commandUi?.decorate !== 'function') return;
    scope.effect(() => scope.commandUi.decorate({
      name: 'dispatch',
      available: () => true,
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
            const isAttention = task.status === 'waiting_human';
            return {
              id: `task:${task.id}`,
              label: task.title || task.id,
              badge: sMeta.label,
              detail: task.humanAction || task.id,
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
          if (task?.workerSessionId) {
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

        const getAction = (task) => {
          const cacheKey = `${task.id}:${task.workerSessionId || ''}:${task.workerParentSessionId || ''}`;
          let action = actionCache.get(cacheKey);
          if (!action) {
            action = {
              kind: 'goto',
              onClick: () => {
                if (task.workerSessionId) {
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

        return {
          getSnapshot: () => {
            const snap = statusStore.getSnapshot();
            const revision = ctx.locale?.getSnapshot?.()?.revision ?? 0;
            if (snap !== cachedSnap || revision !== cachedRevision) {
              cachedSnap = snap;
              cachedRevision = revision;
              const tasks = Array.isArray(snap?.tasks) ? snap.tasks : [];
              const liveKeys = new Set();
              const next = [];
              for (const task of tasks) {
                if (task.status !== 'running' && task.status !== 'waiting_human') continue;
                const { cacheKey, action } = getAction(task);
                liveKeys.add(cacheKey);
                const ts = Date.parse(task.updatedAt);
                next.push({
                  id: task.id,
                  status: task.status === 'waiting_human' ? 'attention' : 'running',
                  text: task.title || task.id,
                  time: Number.isFinite(ts) ? ts : undefined,
                  action,
                  details: {
                    title: task.title || task.id,
                    description: task.humanAction ? [task.humanAction] : undefined,
                  },
                });
              }
              for (const key of actionCache.keys()) {
                if (!liveKeys.has(key)) actionCache.delete(key);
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

  registerSuperagentActionCardClient(ctx, { NS, openPanel, notifyToast });

  return { notifyToast };
}
