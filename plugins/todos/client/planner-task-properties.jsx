import React, { useEffect, useId, useRef, useState } from 'react';
import { CalendarDays, Check, Flag, ListTodo, X } from 'lucide-react';
import { uiText, useTodosLocale } from './i18n.mjs';
import { validZone } from './planner-zone.mjs';
import { Temporal } from './planner-dates.mjs';
import { closePropertyPanel, plannerDateLabel } from './planner-present.mjs';
import { options, priorities } from './planner-fields.jsx';
import { PlannerTimeField } from './planner-time-field.jsx';
import { reminderShortcuts } from './planner-time.mjs';

export const shortcutLabels = {
  'day-9': '当天 9:00', 'tomorrow-9': '明天 9:00',
  'before-15': '开始前 15 分钟', 'before-60': '开始前 1 小时',
};

export function TaskProperties({ s, set, setUI, call, refresh, edit, open, returnToText, panel }) {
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
  const sequence = useRef(0);

  function hide() {
    sequence.current++;
    setUI(closePropertyPanel);
    trigger.current?.focus({ preventScroll: true });
  }
  function show(name, button) {
    if (name === panel) { hide(); return; }
    trigger.current = button;
    setUI({ panel: name, dateError: '', listError: '' });
    const token = ++sequence.current;
    requestAnimationFrame(() => {
      if (sequence.current === token) panelRef.current?.querySelector('input, select, button')?.focus({ preventScroll: true });
    });
  }
  const control = (name, label, Icon, caption) => <button type="button" aria-label={uiText(label)} title={caption}
    aria-describedby={controlsId + name} data-property={name} aria-expanded={panel === name} onClick={e => show(name, e.currentTarget)}>
    <Icon size={16} aria-hidden="true"/><span id={controlsId + name}>{caption}</span>
  </button>;
  function updateDates(patch) {
    setUI(old => ({ dateError: '', dates: { ...(old.dates ?? dates), ...patch } }));
  }
  const clockProps = field => ({
    clockDraft: ui.dateTimes?.[field],
    onClockDraftChange: draft => setUI(old => ({ dateTimes: { ...old.dateTimes, [field]: draft } })),
  });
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
  function applyDates() {
    if (panelRef.current?.querySelector('[data-unfinished="true"]') ||
      (dates.due && (!validZone(dates.due.timeZone) || (dates.due.kind === 'date' && !dates.due.date)))) {
      setUI({ dateError: '请补全日期、时间或时区' });
      return false;
    }
    set(old => ({ editor: { ...old.editor, saveError: old.editor.conflict || old.pending ? old.editor.saveError : null,
      value: { ...old.editor.value, ...dates } }, notice: old.editor.conflict || old.pending ? old.notice : '未保存',
      error: old.editor.conflict || old.pending ? old.error : '' }));
    hide();
    returnToText();
    return true;
  }
  const dateSummary = [
    value.plannedDate && uiText('计划 {date}', { date: plannerDateLabel(value.plannedDate, language, s.zone) }),
    value.due && uiText('截止 {date}', { date: plannerDateLabel(value.due.at ?? value.due.date, language, s.zone) }),
  ].filter(Boolean);
  return <div className="planner-task-properties" onKeyDown={e => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (panel === 'dates' && e.key === 'Enter' &&
      (e.ctrlKey || e.metaKey || e.target.tagName === 'INPUT')) {
      e.preventDefault(); e.stopPropagation(); applyDates(); return;
    }
    if (panel && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); hide(); }
  }}>
    <div className="planner-editor-tools">
      {control('dates', '日期设置', CalendarDays, dateSummary.join(' · ') || uiText('日期'))}
      {control('priority', '选择优先级', Flag, priorities().find(([key]) => key === value.priority)?.[1])}
      {control('list', '选择清单', ListTodo, value.list || uiText('收集箱'))}
    </div>
    {panel && <div ref={panelRef} className="planner-property-panel">
      {panel === 'dates' && <>
        <label>{uiText('计划日期')}<input type="date" value={dates.plannedDate || ''}
          onChange={e => updateDates({ plannedDate: e.target.value || null })}/></label>
        <label>{uiText('截止类型')}<select value={dates.due?.kind || ''} onChange={e => {
          const kind = e.target.value;
          updateDates({ due: kind ? { kind, timeZone: s.zone, ...(kind === 'date'
            ? { date: dates.plannedDate || Temporal.Now.plainDateISO(s.zone).toString() }
            : { at: new Date().toISOString() }) } : null });
        }}>{options([['', uiText('无截止')], ['date', uiText('日期')], ['instant', uiText('精确时间')]])}</select></label>
        {dates.due?.kind === 'date' && <label>{uiText('截止')}<input type="date" value={dates.due.date}
          onChange={e => updateDates({ due: { ...dates.due, date: e.target.value } })}/></label>}
        {dates.due?.kind === 'instant' && <PlannerTimeField {...clockProps('due')} label={uiText('截止')} value={dates.due.at} zone={dates.due.timeZone}
          onChange={at => updateDates({ due: { ...dates.due, at } })}/>}
        {dates.due && <label>{uiText('截止时区')}<input list="corilo-planner-zones" value={dates.due.timeZone}
          onChange={e => updateDates({ due: { ...dates.due, timeZone: e.target.value } })}/></label>}
        <PlannerTimeField {...clockProps('reminder')} label={uiText('提醒')} value={dates.reminderAt} zone={s.zone} clearable warnPast
          onChange={reminderAt => updateDates({ reminderAt })}>
          <div className="planner-time-shortcuts">{reminderShortcuts({ ...value, ...dates }, 'task', s.zone).map(shortcut =>
            <button key={shortcut.key} type="button" onClick={() => updateDates({ reminderAt: shortcut.instant })}>{uiText(shortcutLabels[shortcut.key])}</button>)}</div>
        </PlannerTimeField>
        <button type="button" disabled={!item || s.busy || Boolean(s.pending)}
          title={uiText(item ? '安排时间' : '创建后可安排时间段')}
          onClick={() => {
            if (!applyDates()) return;
            const start = dates.plannedDate
              ? Temporal.PlainDate.from(dates.plannedDate).toZonedDateTime({ timeZone: s.zone, plainTime: '09:00' }).toInstant()
              : Temporal.Now.instant().round({ smallestUnit: 'minute', roundingMode: 'ceil' });
            void open('event', null, { taskId: item.id, title: value.title, allDay: false,
              start: start.toString(), end: start.add({ minutes: 30 }).toString() });
          }}>{uiText(item ? '安排时间' : '创建后可安排时间段')}</button>
        {ui.dateError && <p className="planner-alert" role="alert">{uiText(ui.dateError)}</p>}
        <div className="planner-property-actions">
          <button type="button" onClick={() => { setUI({ dateTimes: null }); updateDates({ plannedDate: null, due: null, reminderAt: null }); }}>{uiText('清除')}</button>
          <button type="button" aria-label={uiText('取消日期设置')} onClick={hide}><X size={16}/></button>
          <button type="button" aria-label={uiText('应用日期')} onClick={applyDates}><Check size={16}/></button>
        </div>
      </>}
      {panel === 'priority' && <label>{uiText('优先级')}<select value={value.priority}
        onChange={e => { edit('priority', e.target.value); hide(); returnToText(); }}>{options(priorities())}</select></label>}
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
