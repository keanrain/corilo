import React, { useState } from "react";
import { CalendarClock, ChevronDown } from "lucide-react";
import { uiText } from "./i18n.mjs";
import { agendaRows } from "./planner-agenda.mjs";

export function PlannerAgenda({ s, open }) {
  const [expanded, setExpanded] = useState(true);
  if (!s.agenda?.length) return null;
  const rows = agendaRows(s.agenda, s.zone);
  return (
    <section className="planner-task-group planner-agenda" aria-label={uiText("今日日程")}>
      <h2 className="planner-group-heading">
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
          {uiText("今日日程")}<small>{s.agenda.length}</small><ChevronDown size={14} aria-hidden="true" />
        </button>
      </h2>
      {expanded && (
        <ul className="planner-task-rows" aria-label={uiText("今日日程")}>
          {rows.map(({ item, allDay, from, to }) => (
            <li
              key={item.id}
              data-selected={(s.editor?.kind === "event" && s.editor.item?.id === item.id) || undefined}
            >
              <span className="planner-agenda-icon" aria-hidden="true">
                <CalendarClock size={15} strokeWidth={1.8} />
              </span>
              <button
                type="button"
                className="planner-task-open"
                disabled={s.busy || Boolean(s.pending)}
                aria-label={item.title}
                onClick={() => open("event", item)}
              >
                <span className="planner-task-copy">
                  <span className="planner-task-title">{item.title}</span>
                  <span className="planner-task-meta">
                    <span>{allDay ? uiText("全天") : `${from ?? "…"}–${to ?? "…"}`}</span>
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
