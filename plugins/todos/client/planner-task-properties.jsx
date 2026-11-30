import React, { useEffect, useId, useRef, useState } from 'react';
import { CalendarDays, Check, Flag, ListTodo, X } from 'lucide-react';
import { uiText, useTodosLocale } from './i18n.mjs';
import { validZone } from './planner-zone.mjs';
import { Temporal } from './planner-dates.mjs';
import { closePropertyPanel, plannerListColor, plannerRelativeDateLabel } from './planner-present.mjs';
import { options, priorities } from './planner-fields.jsx';
import { PlannerTimeField } from './planner-time-field.jsx';
import { reminderShortcuts } from './planner-time.mjs';

import { PlannerDatePicker } from './planner-date-picker.jsx';

export const shortcutLabels = {
  'day-9': '当天 9:00', 'tomorrow-9': '明天 9:00',
  'before-15': '开始前 15 分钟', 'before-60': '开始前 1 小时',
};

export function TaskProperties({ s, set, setUI, call, refresh, edit, open, returnToText, panel, compact = false, extraTools = null }) {
  const { value, item, ui = {} } = s.editor;
  const language = useTodosLocale();
  const controlsId = useId();
  const listTooLong = [...(ui.listName?.trim() ?? '')].length > 100;
  const dates = ui.dates ?? { plannedDate: value.plannedDate, due: value.due, reminderAt: value.reminderAt };
  const [creating, setCreating] = useState(false);
  const nameInput = useRef(null);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const trigger = useRef(null);
  const panelRef = useRef(null);
  const wrapRef = useRef(null);
  const sequence = useRef(0);

  function hide() {
    sequence.current++;
    setUI(closePropertyPanel);
    trigger.current?.focus({ preventScroll: true });
  }
  function show(name, button) {
    if (name === panel) { hide(); return; }
    trigger.current = button;
    setUI({ panel: name, dateError: '', listError: '', ...(compact ? { moreOpen: false } : {}) });
    const token = ++sequence.current;
    requestAnimationFrame(() => {
      if (sequence.current === token) panelRef.current?.querySelector('input, select, button')?.focus({ preventScroll: true });
    });
  }
  useEffect(() => {
    if (!panel) return;
    function onPointerDown(e) {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) hide();
    }
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [panel]);
  const control = (name, label, Icon, caption, { iconOnly = false, activeValue = '', style } = {}) => <button type="button" aria-label={uiText(label)} title={caption || uiText(label)}
    aria-describedby={caption ? controlsId + name : undefined} data-property={name} data-value={activeValue || undefined}
    data-icon-only={iconOnly || undefined} style={style} aria-expanded={panel === name} onClick={e => show(name, e.currentTarget)}>
    <Icon size={15} aria-hidden="true"/>{caption && <span id={controlsId + name} className={iconOnly ? 'planner-sr-only' : undefined}>{caption}</span>}
  </button>;
  function chooseList(name) {
    edit('list', name);
    hide();
    returnToText();
  }
  async function createList() {
    const name = ui.listName?.trim();
    if (!name || creating || listTooLong) return;
    const token = ++sequence.current;
    setCreating(true);
    setUI({ listError: '' });
    try {
      const created = await call('lists/create', { name });
      if (mounted.current && sequence.current === token) chooseList(created.name);
      void refresh();
    } catch (err) {
      if (mounted.current && sequence.current === token) setUI({ listError: err.message });
    } finally {
      if (mounted.current) setCreating(false);
    }
  }
  function commitDates(nextDates) {
    set(old => ({ editor: { ...old.editor, saveError: old.editor.conflict || old.pending ? old.editor.saveError : null,
      value: { ...old.editor.value, ...nextDates } }, notice: old.editor.conflict || old.pending ? old.notice : '未保存',
      error: old.editor.conflict || old.pending ? old.error : '' }));
    hide();
    returnToText();
  }
  function scheduleFromDraft(draft) {
    if (draft.due && (!validZone(draft.due.timeZone) || (draft.due.kind === 'date' && !draft.due.date))) {
      setUI({ dateError: '请补全日期、时间或时区' });
      return;
    }
    commitDates(draft);
    const start = draft.plannedDate
      ? Temporal.PlainDate.from(draft.plannedDate).toZonedDateTime({ timeZone: s.zone, plainTime: '09:00' }).toInstant()
      : Temporal.Now.instant().round({ smallestUnit: 'minute', roundingMode: 'ceil' });
    void open('event', null, {
      taskId: item.id,
      title: value.title,
      allDay: false,
      start: start.toString(),
      end: start.add({ minutes: 30 }).toString(),
    });
  }
  const plannedLabel = value.plannedDate && plannerRelativeDateLabel(value.plannedDate, language, s.zone);
  const dueLabel = value.due && plannerRelativeDateLabel(value.due.at ?? value.due.date, language, s.zone);
  const dateSummary = compact
    ? [plannedLabel || (dueLabel ? uiText('截止 {date}', { date: dueLabel }) : '')].filter(Boolean)
    : [
        plannedLabel && plannedLabel,
        dueLabel && uiText('截止 {date}', { date: dueLabel }),
      ].filter(Boolean);
  const priorityCaption = priorities().find(([key]) => key === value.priority)?.[1];
  return <div ref={wrapRef} className="planner-task-properties" onKeyDown={e => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (panel && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); hide(); }
  }}>
    <div className="planner-editor-tools">
      {control('dates', '日期设置', CalendarDays, dateSummary.join(' · ') || (compact ? '' : uiText('日期')), { iconOnly: compact && !dateSummary.length, activeValue: dateSummary.length ? 'set' : '' })}
      {control('priority', '选择优先级', Flag, priorityCaption, { iconOnly: compact, activeValue: value.priority !== 'normal' ? value.priority : '' })}
      {control('list', '选择清单', ListTodo, value.list || uiText('收集箱'), {
        iconOnly: compact,
        activeValue: value.list ? 'set' : '',
        style: value.list ? { '--planner-list-color': plannerListColor(value.list) } : undefined,
      })}
      {extraTools}
    </div>
    {panel && <div ref={panelRef} className={`planner-floating-popover planner-floating-${panel}`}>
      {panel === 'dates' && (
        <PlannerDatePicker
          value={value}
          zone={s.zone}
          error={ui.dateError}
          onApply={(next) => commitDates(next)}
          onClear={(cleared) => commitDates(cleared)}
          onCancel={hide}
          onSchedule={!compact && item && !s.busy && !s.pending ? scheduleFromDraft : null}
        />
      )}
      {panel === 'priority' && (
        <div className="planner-qm-section">
          <div className="planner-qm-label">{uiText('优先级')}</div>
          <div className="planner-qm-flags">
            {[['urgent', '紧急'], ['high', '高'], ['normal', '普通']].map(([key, label]) => (
              <button
                key={key}
                type="button"
                data-priority={key}
                aria-label={uiText(label)}
                title={uiText(label)}
                aria-pressed={value.priority === key}
                onClick={() => { edit('priority', key); hide(); returnToText(); }}
              >
                <Flag size={15} aria-hidden="true" />
                {!compact && <span className="planner-qm-flag-text">{uiText(label)}</span>}
              </button>
            ))}
          </div>
        </div>
      )}
      {panel === 'list' && <>
        <div className="planner-list-choices">
          {['', ...(s.summary?.lists || []).map(({ name }) => name)].map(name =>
            <button key={name} type="button" aria-pressed={name === value.list}
              onClick={() => chooseList(name)}>
              {name === value.list && <Check size={14} aria-hidden="true"/>}{name || uiText('收集箱')}
            </button>)}
        </div>
        {ui.listName == null ? <button type="button" onClick={() => {
          setUI({ listName: '', listError: '' });
          requestAnimationFrame(() => nameInput.current?.focus());
        }}>{uiText('新建清单')}</button> : <>
          <label>{uiText('清单名称')}<input ref={nameInput} className="planner-inline-list-name" value={ui.listName} disabled={creating} aria-invalid={listTooLong || undefined}
            onChange={e => setUI({ listName: e.target.value, listError: '' })}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault(); e.stopPropagation(); void createList();
              }
            }} /></label>
          {listTooLong && <p className="planner-alert" role="alert">{uiText('清单名称最多可写 100 个字符')}</p>}
          {ui.listError && <p className="planner-alert" role="alert">{uiText(ui.listError)}</p>}
          <button type="button" disabled={creating || !ui.listName.trim() || listTooLong}
            onClick={() => void createList()}>{uiText('创建并选中')}</button>
        </>}
      </>}
    </div>}
  </div>;
}
