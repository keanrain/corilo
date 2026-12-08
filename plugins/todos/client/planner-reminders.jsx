import { uiText, useTodosLocale } from './i18n.mjs';
import React, { useState } from 'react';
import { Bell, BellRing, Check, CheckCheck } from 'lucide-react';
import { plannerRelativeDateLabel, resolveListColor } from './planner-present.mjs';

export function PlannerReminders({ s, set, open, refresh, call, notify, toggleTask, showToast }) {
  const language = useTodosLocale();
  const listById = new Map((s.summary?.lists ?? []).map((l) => [l.id, l]));
  const hasUnread = s.notifications.some((n) => !n.readAt);
  const supported = typeof window !== 'undefined' && 'Notification' in window;
  const [permission, setPermission] = useState(() => (supported ? Notification.permission : 'unsupported'));
  const granted = permission === 'granted';

  async function openReminderTask(id, notification = null) {
    if (!id) return;
    try {
      const task = await call('tasks/read', { id });
      await open('task', task);
      if (notification && !notification.readAt) {
        await call('reminders/read', { id: notification.id });
        await refresh();
      }
    } catch (e) {
      set({ error: e.message });
    }
  }

  async function completeFromNotification(n) {
    try {
      const task = await call('tasks/read', { id: n.source.id });
      if (task.status === 'open') {
        if (!n.readAt) await call('reminders/read', { id: n.id });
        await toggleTask?.(task);
        return;
      }
      if (!n.readAt) {
        await call('reminders/read', { id: n.id });
        await refresh();
      }
    } catch (e) {
      set({ error: e.message });
    }
  }

  async function markOneRead(n) {
    try {
      await call('reminders/read', { id: n.id });
      await refresh();
    } catch (e) {
      set({ error: e.message });
    }
  }

  async function markAllRead() {
    try {
      await call('reminders/read-all', {});
      await refresh();
      showToast?.({ kind: 'info', text: uiText('已全部标为已读') });
    } catch (e) {
      set({ error: e.message });
    }
  }

  return (
    <div className="planner-reminders-view">
      <div className="planner-reminders-intro" data-granted={granted || undefined}>
        <div className="planner-reminders-intro-copy">
          {granted ? <BellRing size={16} aria-hidden="true" /> : <Bell size={16} aria-hidden="true" />}
          <span>{uiText(granted ? '网页通知已允许' : '页面开着时才会弹出通知。')}</span>
        </div>
        {!granted && (
          <button
            type="button"
            className="planner-primary"
            disabled={!supported}
            onClick={async () => {
              if (!supported) {
                set({ error: '浏览器不支持网页通知' });
                return;
              }
              const p = await Notification.requestPermission();
              setPermission(p);
              showToast?.({ kind: 'info', text: uiText(p === 'granted' ? '网页通知已允许' : '未允许网页通知') });
              if (p === 'granted') void notify();
            }}
          >
            {uiText(!supported ? '浏览器不支持网页通知' : '允许网页通知')}
          </button>
        )}
      </div>

      {!s.notifications.length && !s.upcoming.length && (
        <div className="planner-empty">
          <Bell size={32} strokeWidth={1.3} aria-hidden="true" />
          <h2>{uiText('还没有提醒')}</h2>
          <p>{uiText('给任务设置提醒后，会显示在这里。')}</p>
        </div>
      )}

      {s.upcoming.length > 0 && (
        <section aria-label={uiText('即将到来')}>
          <div className="planner-reminder-section-head">
            <h3 className="planner-reminder-heading">{uiText('即将到来')}</h3>
            <small>{s.upcoming.length}</small>
          </div>
          <ul className="planner-reminder-list">
            {s.upcoming.map((r) => {
              const listObj = r.source.listId ? listById.get(r.source.listId) : null;
              return (
                <li key={r.id} data-upcoming="true">
                  <Bell size={15} aria-hidden="true" />
                  <button type="button" className="planner-reminder-open" onClick={() => void openReminderTask(r.source.id)}>
                    <span className="planner-task-title">{r.source.title}</span>
                    <span className="planner-task-meta">
                      {r.source.listName && (
                        <span className="planner-task-list-name" style={{ '--planner-list-color': resolveListColor(r.source.listName, listObj?.color) }}>
                          <span className="planner-list-dot" aria-hidden="true" />
                          <span>{r.source.listName}</span>
                        </span>
                      )}
                      <time className="planner-task-time" dateTime={r.dueAt}>{plannerRelativeDateLabel(r.dueAt, language, s.zone)}</time>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {s.notifications.length > 0 && (
        <section aria-label={uiText('已到点')}>
          <div className="planner-reminder-section-head">
            <h3 className="planner-reminder-heading">{uiText('已到点')}</h3>
            {hasUnread && (
              <button type="button" className="planner-reminder-read-all" onClick={() => void markAllRead()}>
                <CheckCheck size={14} aria-hidden="true" />
                {uiText('全部标为已读')}
              </button>
            )}
          </div>
          <ul className="planner-reminder-list">
            {s.notifications.map((n) => {
              const unread = !n.readAt;
              const isDone = n.source.status === 'done';
              const timeVal = n.createdAt || n.source.reminderAt;
              return (
                <li key={n.id} data-read={Boolean(n.readAt)} data-status={n.source.status}>
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={isDone}
                    disabled={isDone}
                    className="planner-task-check"
                    aria-label={uiText('完成：{title}', { title: n.source.title })}
                    title={uiText(isDone ? '已完成' : '完成任务')}
                    onClick={() => void completeFromNotification(n)}
                  >
                    {isDone ? <Check size={13} aria-hidden="true" /> : null}
                  </button>
                  <button type="button" className="planner-reminder-open" onClick={() => void openReminderTask(n.source.id, n)}>
                    <span className="planner-reminder-title">
                      {unread && <span className="planner-reminder-unread-dot" aria-hidden="true" />}
                      <span className="planner-task-title">{n.source.title}</span>
                    </span>
                    <span className="planner-task-meta">
                      {n.missed && <span className="planner-reminder-missed">{uiText('离线期间到期')}</span>}
                      {timeVal && <time className="planner-task-time" dateTime={timeVal}>{plannerRelativeDateLabel(timeVal, language, s.zone)}</time>}
                    </span>
                  </button>
                  {unread && (
                    <button
                      type="button"
                      className="planner-icon-button planner-reminder-read-btn"
                      aria-label={uiText('标为已读')}
                      title={uiText('标为已读')}
                      onClick={() => void markOneRead(n)}
                    >
                      <CheckCheck size={15} aria-hidden="true" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {s.offset !== null && (
        <button type="button" className="planner-load-more" onClick={() => refresh(true)}>{uiText('加载更多提醒')}</button>
      )}
    </div>
  );
}
