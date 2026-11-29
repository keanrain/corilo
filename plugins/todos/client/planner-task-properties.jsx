import React, { useRef, useState } from 'react';
import { CalendarDays, Check, Flag, ListTodo, X } from 'lucide-react';
import { uiText, useTodosLocale } from './i18n.mjs';
import { validZone } from './planner-zone.mjs';
import { Temporal } from './planner-dates.mjs';
import { plannerDateLabel } from './planner-present.mjs';
import { options, priorities } from './planner-fields.jsx';
import { PlannerTimeField } from './planner-time-field.jsx';
import { reminderShortcuts } from './planner-time.mjs';

export const shortcutLabels = {
  'day-9': '当天 9:00', 'tomorrow-9': '明天 9:00',
  'before-15': '开始前 15 分钟', 'before-60': '开始前 1 小时',
};

export function TaskProperties({ s, set, edit, open, returnToText, panel, setPanel }) {
  const { value, item } = s.editor;
  const language = useTodosLocale();
  const [dates, setDates] = useState(null);
  const [dateError, setDateError] = useState('');
  const [dateRevision, setDateRevision] = useState(0);
  const trigger = useRef(null);
  const panelRef = useRef(null);
  const sequence = useRef(0);

  function hide() {
    sequence.current++;
    setPanel('');
    trigger.current?.focus({ preventScroll: true });
  }
  function show(name, button) {
    if (name === panel) { hide(); return; }
    trigger.current = button;
    setDateError('');
    if (name === 'dates') setDates({ plannedDate: value.plannedDate, due: value.due, reminderAt: value.reminderAt });
    setPanel(name);
    const token = ++sequence.current;
    requestAnimationFrame(() => {
      if (sequence.current === token) panelRef.current?.querySelector('input, select, button')?.focus({ preventScroll: true });
    });
  }
  const control = (name, label, Icon, caption) => <button type="button" aria-label={uiText(label)} title={uiText(label)}
    aria-expanded={panel === name} onClick={e => show(name, e.currentTarget)}>
    <Icon size={16} aria-hidden="true"/><span>{caption}</span>
  </button>;
  const updateDates = patch => {
    setDateError('');
    setDates(old => ({ ...old, ...patch }));
  };
  function applyDates() {
    if (panelRef.current?.querySelector('[data-unfinished="true"]') ||
      (dates.due && (!validZone(dates.due.timeZone) || (dates.due.kind === 'date' && !dates.due.date)))) {
      setDateError('请补全日期、时间或时区');
      return false;
    }
    set(old => ({ editor: { ...old.editor, value: { ...old.editor.value, ...dates } }, notice: '未保存',
      error: old.editor.conflict || old.pending ? old.error : '' }));
    hide();
    returnToText();
    return true;
  }
  return <div className="planner-task-properties" onKeyDown={e => {
    if (panel === 'dates' && e.key === 'Enter' && !e.nativeEvent.isComposing &&
      (e.ctrlKey || e.metaKey || e.target.tagName === 'INPUT')) {
      e.preventDefault(); e.stopPropagation(); applyDates(); return;
    }
    if (panel && e.key === 'Escape' && !e.nativeEvent.isComposing) { e.preventDefault(); e.stopPropagation(); hide(); }
  }}>
    <div className="planner-editor-tools">
      {control('dates', '日期设置', CalendarDays, plannerDateLabel(value.plannedDate || value.due?.at || value.due?.date, language, s.zone) || uiText('日期'))}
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
        {dates.due?.kind === 'instant' && <PlannerTimeField label={uiText('截止')} value={dates.due.at} zone={dates.due.timeZone}
          onChange={at => updateDates({ due: { ...dates.due, at } })}/>}
        {dates.due && <label>{uiText('截止时区')}<input list="corilo-planner-zones" value={dates.due.timeZone}
          onChange={e => updateDates({ due: { ...dates.due, timeZone: e.target.value } })}/></label>}
        <PlannerTimeField key={dateRevision} label={uiText('提醒')} value={dates.reminderAt} zone={s.zone} clearable warnPast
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
        {dateError && <p className="planner-alert" role="alert">{uiText(dateError)}</p>}
        <div className="planner-property-actions">
          <button type="button" onClick={() => { setDateRevision(n => n + 1); updateDates({ plannedDate: null, due: null, reminderAt: null }); }}>{uiText('清除')}</button>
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
              onClick={() => { edit('list', name); hide(); returnToText(); }}>
              {name || uiText('收集箱')}
            </button>)}
        </div>
        <label>{uiText('清单')}<input value={value.list} placeholder={uiText('收集箱')}
          maxLength={100} onChange={e => edit('list', e.target.value)} /></label>
        <button type="button" onClick={() => { hide(); returnToText(); }}>{uiText('完成')}</button>
      </>}
    </div>}
  </div>;
}
