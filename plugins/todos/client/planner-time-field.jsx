import React, { useId, useState } from "react";
import { X } from "lucide-react";
import { uiText } from "./i18n.mjs";
import { isPast, resolveLocal, splitInstant } from "./planner-time.mjs";

// A wall-clock date + time in `zone`, stored as an exact instant. Partial
// input stays local until both parts are present; a gap or overlap time asks
// the person to pick one of the explicit offsets instead of guessing.
export function PlannerTimeField({ label, value, zone, onChange, clockDraft, onClockDraftChange, clearable = false, warnPast = false, showZone = false, children }) {
  const id = useId();
  const [localDraft, setLocalDraft] = useState(null);
  const stored = onClockDraftChange ? clockDraft : localDraft;
  const setPartial = onClockDraftChange ?? setLocalDraft;
  const partial = stored && stored.zone === zone && stored.source === (value ?? null) ? stored : null;
  const draft = partial ?? splitInstant(value, zone);
  const unresolved = partial && resolveLocal(partial.date, partial.time, zone);
  const choice = unresolved && ["ambiguous", "missing"].includes(unresolved.kind) ? unresolved : null;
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
  const unfinished = Boolean(partial);
  const past = warnPast && value && isPast(value);
  return (
    <fieldset className="planner-time-field" data-unfinished={unfinished || undefined} aria-describedby={`${id}-zone`}>
      <legend>{label}</legend>
      <div className="planner-time-body">
        <div className="planner-time-inputs">
          <input type="date" aria-label={uiText("{label}日期", { label })} value={draft.date}
            onChange={(e) => update({ ...draft, date: e.target.value })} />
          <input type="time" aria-label={uiText("{label}时间", { label })} value={draft.time}
            onChange={(e) => update({ ...draft, time: e.target.value })} />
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
