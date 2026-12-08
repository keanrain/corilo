import { uiText, useTodosLocale } from './i18n.mjs';
import { ChevronDown } from 'lucide-react';
import React, { useRef, useEffect, useState } from "react";
import FullCalendar from "@fullcalendar/react";
import dayGrid from "@fullcalendar/daygrid";
import timeGrid from "@fullcalendar/timegrid";
import listPlugin from "@fullcalendar/list";
import interaction, { Draggable } from "@fullcalendar/interaction";
import temporalZone from "./planner-fc-timezone.mjs";
import zh from "@fullcalendar/core/locales/zh-cn";
import { Temporal } from "./planner-dates.mjs";
import { resolveListColor } from "./planner-present.mjs";

export function PlannerCalendar({ s, set, open, quickUpdateTask }) {
  const language = useTodosLocale();
  const cal = useRef();
  const drags = useRef();
  const wrapRef = useRef(null);
  const [timeGridView, setTimeGridView] = useState(false);
  const [tasksOpen, setTasksOpen] = useState(true);

  useEffect(() => {
    if (timeGridView) requestAnimationFrame(() => cal.current?.getApi().scrollToTime("08:00:00"));
  }, [timeGridView]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let raf = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => cal.current?.getApi().updateSize());
    });
    observer.observe(el);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    if (!drags.current) return;
    const d = new Draggable(drags.current, {
      itemSelector: "[data-task-id]",
      eventData: (el) => ({
        title: el.dataset.title,
        duration: "00:30",
        create: false,
      }),
    });
    return () => d.destroy();
  }, [s.view, s.items, tasksOpen]);

  function buildTimePatch(info) {
    const allDay = info.allDay;
    const startAt = allDay ? info.startStr.slice(0, 10) : info.start.toISOString();
    const endAt = allDay
      ? (info.endStr ? info.endStr.slice(0, 10) : Temporal.PlainDate.from(startAt).add({ days: 1 }).toString())
      : (info.end ? info.end.toISOString() : new Date(info.start.getTime() + 1800000).toISOString());
    return { startAt, endAt, allDay };
  }

  function select(info, task) {
    const patch = buildTimePatch(info);
    if (task) void quickUpdateTask?.(task, patch);
    else void open("task", null, patch);
  }

  function moved(info) {
    const item = info.event.extendedProps.record;
    const patch = buildTimePatch(info.event);
    info.revert();
    if (!item) return;
    void quickUpdateTask?.(item, patch);
  }

  const unscheduled = s.items.filter((t) => !t.startAt);
  const listById = new Map((s.summary?.lists ?? []).map((l) => [l.id, l]));
  const eventAccentColor = (e) => {
    if (e.priority === "urgent") return "var(--planner-danger)";
    if (e.priority === "high") return "var(--forest-warning)";
    if (e.listId) {
      const list = listById.get(e.listId);
      return resolveListColor(list?.name || e.listName || "", list?.color);
    }
    return "var(--forest-accent)";
  };

  return (
    <div className="planner-calendar-wrap">
      <div ref={wrapRef} className="planner-calendar">
        <aside className="planner-calendar-tasks" ref={drags} data-collapsed={!tasksOpen || undefined} aria-label={uiText("可安排任务")}>
          <button
            type="button"
            className="planner-calendar-tasks-toggle"
            aria-expanded={tasksOpen}
            onClick={() => setTasksOpen(!tasksOpen)}
          >
            <span>{uiText("可安排任务")}</span>
            <small>{unscheduled.length}</small>
            <ChevronDown size={14} aria-hidden="true" />
          </button>
          {tasksOpen && (
            <>
              {!unscheduled.length && <p>{uiText("待安排的事项会显示在这里。")}</p>}
              {unscheduled.map((t) => {
                const list = t.listId ? listById.get(t.listId) : null;
                const dotColor = t.priority === "urgent"
                  ? "var(--planner-danger)"
                  : t.priority === "high"
                    ? "var(--forest-warning)"
                    : t.listId
                      ? resolveListColor(list?.name || t.listName || "", list?.color)
                      : "var(--forest-faint)";
                return (
                  <div key={t.id} data-task-id={t.id} data-title={t.title}>
                    <button aria-label={`${t.title} ${uiText("· 安排")}`} title={t.title} onClick={() => open("task", t)}>
                      <span className="planner-list-dot" aria-hidden="true" style={{ '--planner-list-color': dotColor }} />
                      <span>{t.title}</span>
                    </button>
                  </div>
                );
              })}
            </>
          )}
        </aside>
        <FullCalendar
          ref={cal}
          plugins={[dayGrid, timeGrid, listPlugin, interaction, temporalZone]}
          locale={language.startsWith("zh") ? zh : "en"}
          initialView={typeof window !== "undefined" && window.innerWidth < 700 ? "listWeek" : "dayGridMonth"}
          headerToolbar={{
            left: "prev,next today",
            center: "title",
            right: "dayGridMonth,timeGridWeek,timeGridDay,listWeek",
          }}
          timeZone={s.zone}
          scrollTime="08:00:00"
          height="100%"
          expandRows={true}
          nowIndicator
          dayMaxEvents={true}
          forceEventDuration
          selectable
          editable
          droppable
          eventClassNames={({ event }) => {
            const firstDay = Temporal.PlainDate.from(event.startStr.slice(0, 10));
            const lastDay = event.endStr && event.endStr.slice(0, 10);
            const boundary = event.allDay ? firstDay.add({ days: 1 }) : firstDay;
            return [lastDay > boundary.toString() ? "planner-event-span" : "planner-event-timed"];
          }}
          eventDidMount={({ event, el }) => {
            const accent = event.extendedProps?.accentColor;
            if (accent) el.style.setProperty("--cal-event-color", accent);
          }}
          events={s.events.filter((e) => e.startAt).map((e) => {
            const accentColor = eventAccentColor(e);
            return {
              id: e.id,
              title: e.title,
              start: e.startAt,
              end: e.endAt ?? undefined,
              allDay: e.allDay,
              borderColor: accentColor,
              extendedProps: { record: e, accentColor },
            };
          })}
          datesSet={(info) => {
            setTimeGridView(info.view.type.startsWith("timeGrid"));
            const start = info.start.toISOString();
            const end = info.end.toISOString();
            if (s.range?.start !== start || s.range?.end !== end) {
              set({ range: { start, end } });
            }
          }}
          select={(info) => select(info, null)}
          eventClick={(i) => open("task", i.event.extendedProps.record)}
          eventDrop={moved}
          eventResize={moved}
          drop={(info) => {
            const task = s.items.find((t) => t.id === info.draggedEl.dataset.taskId);
            const end = new Date(info.date.getTime() + (info.allDay ? 86400000 : 1800000));
            select(
              {
                allDay: info.allDay,
                start: info.date,
                end,
                startStr: info.dateStr,
                endStr: info.allDay
                  ? Temporal.PlainDate.from(info.dateStr.slice(0, 10)).add({ days: 1 }).toString()
                  : end.toISOString(),
              },
              task,
            );
          }}
        />
      </div>
    </div>
  );
}
