import { uiText, useTodosLocale } from './i18n.mjs';
import React from "react";
import { Bell } from 'lucide-react';
import { plannerDateLabel } from './planner-present.mjs';
export function PlannerReminders({ s, set, open, refresh, call, notify }) {
  const language = useTodosLocale();
  return (
    <>
      <div className="planner-reminders-intro"><p>{uiText("页面开着时才会弹出通知。")}</p>
      <button
        disabled={!("Notification" in window) || Notification.permission === "granted"}
        onClick={async () => {
          if (!("Notification" in window)) {
            set({ error: "浏览器不支持网页通知" });
            return;
          }
          const p = await Notification.requestPermission();
          set({
            notice: p === "granted" ? "网页通知已允许" : "未允许网页通知",
          });
          if (p === "granted") void notify();
        }}
      >{uiText(!("Notification" in window) ? "浏览器不支持网页通知" : Notification.permission === "granted" ? "网页通知已允许" : "允许网页通知")}</button></div>
      {!s.notifications.length && !s.upcoming.length && <div className="planner-empty"><Bell size={32} strokeWidth={1.3} aria-hidden="true" /><h2>{uiText("还没有提醒")}</h2><p>{uiText("给任务或日程设置提醒后，会显示在这里。")}</p></div>}
      {s.upcoming.length > 0 && <section aria-label={uiText("即将到来")}>
        <h3 className="planner-reminder-heading">{uiText("即将到来")}</h3>
        <ul className="planner-reminder-list">
          {s.upcoming.map((r) => (
            <li key={r.id} data-upcoming="true">
              <Bell size={18} aria-hidden="true" />
              <div className="planner-reminder-copy"><p>{r.source.title}</p><small>{plannerDateLabel(r.dueAt, language, s.zone)}</small></div>
              <div className="planner-reminder-actions">
                <button onClick={async () => {
                  try { open(r.source.kind, await call(`${r.source.kind === "task" ? "tasks" : "calendar"}/read`, { id: r.source.id })); }
                  catch (e) { set({ error: e.message }); }
                }}>{uiText("查看来源")}</button>
              </div>
            </li>
          ))}
        </ul>
      </section>}
      {s.notifications.length > 0 && <h3 className="planner-reminder-heading">{uiText("已到点")}</h3>}
      <ul className="planner-reminder-list">
        {s.notifications.map((n) => (
          <li key={n.id} data-read={Boolean(n.readAt)}>
            <Bell size={18} aria-hidden="true" />
            <div className="planner-reminder-copy"><p>{n.source.title}</p><small>
              {n.readAt ? uiText("已读") : uiText("未读")} · {n.missed ? uiText("离线期间到期 · ") : ""}
              {n.source.allDay
                ? `${plannerDateLabel(n.source.start, language, s.zone)} · ${n.source.timeZone}`
                : plannerDateLabel(n.source.reminderAt, language, s.zone)}
            </small></div>
            <div className="planner-reminder-actions">
            <button
              onClick={async () => {
                try {
                  open(
                    n.source.kind,
                    await call(
                      `${n.source.kind === "task" ? "tasks" : "calendar"}/read`,
                      { id: n.source.id },
                    ),
                  );
                } catch (e) {
                  set({ error: e.message });
                }
              }}
            >{uiText("查看来源")}</button>
            <button
              onClick={async () => {
                try {
                  await call("reminders/read", { id: n.id });
                  await refresh();
                } catch (e) {
                  set({ error: e.message });
                }
              }}
            >{uiText("标为已读")}</button></div>
          </li>
        ))}
      </ul>
      {s.offset !== null && (
        <button onClick={() => refresh(true)}>{uiText("加载更多提醒")}</button>
      )}
    </>
  );
}
