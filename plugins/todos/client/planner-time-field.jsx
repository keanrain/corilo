import React, { useId, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { uiText, useTodosLocale } from "./i18n.mjs";
import { Temporal } from "./planner-dates.mjs";
import { buildTimeSlots, isPast, resolveLocal, splitInstant } from "./planner-time.mjs";
import { plannerRelativeDateLabel } from "./planner-present.mjs";

// A wall-clock date + time in `zone`, stored as an exact instant. Partial
// input stays local until both parts are present; a gap or overlap time asks
// the person to pick one of the explicit offsets instead of guessing.
export function PlannerTimeField({ label, value, zone, onChange, clockDraft, onClockDraftChange, clearable = false, warnPast = false, showZone = false, children }) {
  const id = useId();
  const language = useTodosLocale();
  const [localDraft, setLocalDraft] = useState(null);
  const stored = onClockDraftChange ? clockDraft : localDraft;
  const setPartial = onClockDraftChange ?? setLocalDraft;
  const partial = stored && stored.zone === zone && stored.source === (value ?? null) ? stored : null;
  const draft = partial ?? splitInstant(value, zone);
  const unresolved = partial && resolveLocal(partial.date, partial.time, zone);
  const choice = unresolved && ["ambiguous", "missing"].includes(unresolved.kind) ? unresolved : null;
  const todayIso = useMemo(() => Temporal.Now.plainDateISO(zone || "UTC").toString(), [zone]);
  const timeSlots = useMemo(() => buildTimeSlots([draft.time]), [draft.time]);
  const dateLabel = useMemo(() => (
    draft.date ? plannerRelativeDateLabel(draft.date, language, zone) : uiText("选择日期")
  ), [draft.date, language, zone]);

  function commit(instant) {
    setPartial(null);
    onChange(instant);
  }
  function update(next) {
    if (!next.date && !next.time && clearable) { commit(null); return; }
    const result = resolveLocal(next.date, next.time, zone);
    if (result.kind === "exact") { commit(result.instant); return; }
    setPartial({ date: next.date, time: next.time, zone, source: value ?? null });
  }
  function stepDate(delta) {
    const base = draft.date || todayIso;
    try {
      const nextDate = Temporal.PlainDate.from(base).add({ days: delta }).toString();
      update({ date: nextDate, time: draft.time || "09:00" });
    } catch {}
  }

  const unfinished = Boolean(partial);
  const past = warnPast && value && isPast(value);
  return (
    <fieldset className="planner-time-field" data-unfinished={unfinished || undefined} aria-describedby={`${id}-zone`}>
      <legend className="planner-sr-only">{label}</legend>
      <div className="planner-time-body">
        <div className="planner-time-inputs">
          <div className="planner-dp-date-stepper">
            <button type="button" aria-label={uiText("前一天")} onClick={() => stepDate(-1)}>
              <ChevronLeft size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="planner-dp-date-display"
              aria-label={draft.date || uiText("选择日期")}
              title={draft.date || uiText("选择日期")}
              onClick={() => { if (!draft.date) update({ date: todayIso, time: draft.time || "09:00" }); }}
            >
              {dateLabel}
            </button>
            <button type="button" aria-label={uiText("后一天")} onClick={() => stepDate(1)}>
              <ChevronRight size={14} aria-hidden="true" />
            </button>
          </div>
          <select
            className="planner-time-select"
            aria-label={uiText("{label}时间", { label })}
            value={draft.time}
            onChange={(e) => {
              const nextTime = e.target.value;
              if (!nextTime && clearable) { commit(null); return; }
              update({ date: draft.date || todayIso, time: nextTime });
            }}
          >
            {!draft.time && <option value="">--:--</option>}
            {timeSlots.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
          {clearable && (draft.date || draft.time) && (
            <button type="button" className="planner-icon-button planner-time-clear" aria-label={uiText("清除")} title={uiText("清除")} onClick={() => update({ date: "", time: "" })}><X size={14} aria-hidden="true" /></button>
          )}
        </div>
        <p id={`${id}-zone`} className={showZone ? "planner-time-zone" : "planner-sr-only"}>{zone}</p>
        {choice && (
          <div className="planner-time-choice" aria-live="polite">
            <p>{uiText(choice.kind === "ambiguous" ? "这个时间在 {zone} 出现两次，请选择一个：" : "这个时间在 {zone} 不存在（夏令时调整），请选择一个：", { zone })}</p>
            {choice.candidates.map((c) => (
              <button key={c.instant} type="button" onClick={() => commit(c.instant)}>{c.label}</button>
            ))}
          </div>
        )}
        {past && <p className="planner-time-past" aria-live="polite">{uiText("这个时间已过，不会提醒")}</p>}
        {children}
      </div>
    </fieldset>
  );
}
