import React, { useMemo, useState } from 'react';
import { Bell, CalendarClock, CalendarDays, CalendarPlus, ChevronLeft, ChevronRight, Circle, Clock, Moon, Sun, Sunrise } from 'lucide-react';
import { uiText, useTodosLocale } from './i18n.mjs';
import { Temporal } from './planner-dates.mjs';
import { options } from './planner-fields.jsx';
import { PlannerTimeField } from './planner-time-field.jsx';
import { reminderShortcuts } from './planner-time.mjs';
import { plannerRelativeDateLabel } from './planner-present.mjs';

const ZH_DAYS = ['一', '二', '三', '四', '五', '六', '日'];
const EN_DAYS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

const shortcutLabels = {
  'day-9': '当天 9:00',
  'tomorrow-9': '明天 9:00',
  'before-15': '开始前 15 分钟',
  'before-60': '开始前 1 小时',
};

function buildMonthGrid(year, month) {
  const first = Temporal.PlainDate.from({ year, month, day: 1 });
  const offset = first.dayOfWeek - 1; // Monday = 1 -> 0
  const start = first.subtract({ days: offset });
  const cells = [];
  for (let i = 0; i < 42; i++) {
    const d = start.add({ days: i });
    cells.push({
      iso: d.toString(),
      day: d.day,
      inMonth: d.month === month && d.year === year,
    });
  }
  return cells;
}

export function PlannerDatePicker({
  value,
  zone,
  onApply,
  onClear,
  onCancel,
  onSchedule = null,
  error = '',
  showClear = true,
}) {
  const language = useTodosLocale();
  const isZh = String(language).startsWith('zh');
  const today = useMemo(() => Temporal.Now.plainDateISO(zone), [zone]);
  const todayIso = today.toString();

  const [draft, setDraft] = useState(() => ({
    plannedDate: value?.plannedDate ?? null,
    due: value?.due ?? null,
    reminderAt: value?.reminderAt ?? null,
  }));

  const initialAnchor = useMemo(() => {
    try {
      return draft.plannedDate ? Temporal.PlainDate.from(draft.plannedDate) : today;
    } catch {
      return today;
    }
  }, []);

  const [cursor, setCursor] = useState({ year: initialAnchor.year, month: initialAnchor.month });
  const [subOpen, setSubOpen] = useState(''); // '' | 'due' | 'reminder'

  const cells = useMemo(() => buildMonthGrid(cursor.year, cursor.month), [cursor.year, cursor.month]);

  function stepMonth(delta) {
    const next = Temporal.PlainDate.from({ year: cursor.year, month: cursor.month, day: 1 }).add({ months: delta });
    setCursor({ year: next.year, month: next.month });
  }

  function pickDate(iso) {
    setDraft((old) => ({ ...old, plannedDate: iso }));
    if (iso) {
      try {
        const d = Temporal.PlainDate.from(iso);
        setCursor({ year: d.year, month: d.month });
      } catch {}
    }
  }

  const monthHeading = isZh
    ? `${cursor.year}年${cursor.month}月`
    : new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short' }).format(new Date(Date.UTC(cursor.year, cursor.month - 1, 15)));

  const dueSummary = draft.due
    ? plannerRelativeDateLabel(draft.due.at ?? draft.due.date, language, zone)
    : '';
  const reminderSummary = draft.reminderAt
    ? plannerRelativeDateLabel(draft.reminderAt, language, zone)
    : '';

  return (
    <div
      className="planner-date-popover"
      role="dialog"
      aria-label={uiText('日期设置')}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onCancel?.();
        }
      }}
    >
      {/* 4 Quick Shortcut Icons (TickTick style: Today, Tomorrow, +7 days, No date) */}
      <div className="planner-dp-shortcuts">
        <button
          type="button"
          title={uiText('今天')}
          aria-label={uiText('今天')}
          data-active={draft.plannedDate === todayIso || undefined}
          onClick={() => pickDate(todayIso)}
        >
          <Sun size={17} aria-hidden="true" />
        </button>
        <button
          type="button"
          title={uiText('明天')}
          aria-label={uiText('明天')}
          data-active={draft.plannedDate === today.add({ days: 1 }).toString() || undefined}
          onClick={() => pickDate(today.add({ days: 1 }).toString())}
        >
          <Sunrise size={17} aria-hidden="true" />
        </button>
        <button
          type="button"
          title={isZh ? '下周 (+7天)' : 'Next week (+7d)'}
          aria-label={isZh ? '下周' : 'Next week'}
          data-active={draft.plannedDate === today.add({ days: 7 }).toString() || undefined}
          onClick={() => pickDate(today.add({ days: 7 }).toString())}
        >
          <CalendarPlus size={17} aria-hidden="true" />
        </button>
        <button
          type="button"
          title={isZh ? '无日期' : 'No date'}
          aria-label={isZh ? '无日期' : 'No date'}
          data-active={!draft.plannedDate || undefined}
          onClick={() => pickDate(null)}
        >
          <Moon size={16} aria-hidden="true" />
        </button>
      </div>

      {/* Month navigation row */}
      <div className="planner-dp-month">
        <span className="planner-dp-month-title">{monthHeading}</span>
        <div className="planner-dp-month-nav">
          <button type="button" aria-label={isZh ? '上个月' : 'Previous month'} onClick={() => stepMonth(-1)}>
            <ChevronLeft size={15} aria-hidden="true" />
          </button>
          <button type="button" aria-label={uiText('今天')} title={uiText('今天')} onClick={() => setCursor({ year: today.year, month: today.month })}>
            <Circle size={8} aria-hidden="true" />
          </button>
          <button type="button" aria-label={isZh ? '下个月' : 'Next month'} onClick={() => stepMonth(1)}>
            <ChevronRight size={15} aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Weekday header + 6x7 day grid */}
      <div className="planner-dp-weekdays" aria-hidden="true">
        {(isZh ? ZH_DAYS : EN_DAYS).map((w, idx) => <span key={idx}>{w}</span>)}
      </div>
      <div className="planner-dp-grid">
        {cells.map((cell) => {
          const selected = draft.plannedDate === cell.iso;
          const isToday = cell.iso === todayIso;
          return (
            <button
              key={cell.iso}
              type="button"
              data-out={!cell.inMonth || undefined}
              data-today={isToday || undefined}
              data-selected={selected || undefined}
              aria-pressed={selected}
              onClick={() => pickDate(cell.iso)}
              onDoubleClick={() => onApply({ ...draft, plannedDate: cell.iso })}
            >
              {cell.day}
            </button>
          );
        })}
      </div>

      {/* Collapsible Due & Reminder rows (matching TickTick bottom rows) */}
      <div className="planner-dp-rows">
        <button
          type="button"
          className="planner-dp-row-toggle"
          aria-expanded={subOpen === 'due'}
          onClick={() => setSubOpen(subOpen === 'due' ? '' : 'due')}
        >
          <Clock size={15} aria-hidden="true" />
          <span className="planner-dp-row-label">{uiText('截止')}</span>
          {dueSummary && <span className="planner-dp-row-value">{dueSummary}</span>}
          <ChevronRight size={14} className="planner-dp-chevron" aria-hidden="true" />
        </button>
        {subOpen === 'due' && (
          <div className="planner-dp-subpanel">
            <label>
              {uiText('截止类型')}
              <select
                value={draft.due?.kind || ''}
                onChange={(e) => {
                  const kind = e.target.value;
                  setDraft((old) => ({
                    ...old,
                    due: kind
                      ? {
                          kind,
                          timeZone: zone,
                          ...(kind === 'date'
                            ? { date: old.plannedDate || todayIso }
                            : { at: new Date().toISOString() }),
                        }
                      : null,
                  }));
                }}
              >
                {options([['', uiText('无截止')], ['date', uiText('日期')], ['instant', uiText('精确时间')]])}
              </select>
            </label>
            {draft.due?.kind === 'date' && (
              <label>
                {uiText('截止')}
                <input
                  type="date"
                  value={draft.due.date}
                  onChange={(e) => setDraft((old) => ({ ...old, due: { ...old.due, date: e.target.value } }))}
                />
              </label>
            )}
            {draft.due?.kind === 'instant' && (
              <PlannerTimeField
                label={uiText('截止')}
                value={draft.due.at}
                zone={draft.due.timeZone}
                showZone={false}
                onChange={(at) => setDraft((old) => ({ ...old, due: { ...old.due, at } }))}
              />
            )}
          </div>
        )}

        <button
          type="button"
          className="planner-dp-row-toggle"
          aria-expanded={subOpen === 'reminder'}
          onClick={() => setSubOpen(subOpen === 'reminder' ? '' : 'reminder')}
        >
          <Bell size={15} aria-hidden="true" />
          <span className="planner-dp-row-label">{uiText('提醒')}</span>
          {reminderSummary && <span className="planner-dp-row-value">{reminderSummary}</span>}
          <ChevronRight size={14} className="planner-dp-chevron" aria-hidden="true" />
        </button>
        {subOpen === 'reminder' && (
          <div className="planner-dp-subpanel">
            <PlannerTimeField
              label={uiText('提醒')}
              value={draft.reminderAt}
              zone={zone}
              showZone={false}
              clearable
              warnPast
              onChange={(reminderAt) => setDraft((old) => ({ ...old, reminderAt }))}
            >
              <div className="planner-time-shortcuts">
                {reminderShortcuts(draft, 'task', zone).map((sc) => (
                  <button
                    key={sc.key}
                    type="button"
                    onClick={() => setDraft((old) => ({ ...old, reminderAt: sc.instant }))}
                  >
                    {uiText(shortcutLabels[sc.key])}
                  </button>
                ))}
              </div>
            </PlannerTimeField>
          </div>
        )}
        {onSchedule && (
          <button
            type="button"
            className="planner-dp-row-toggle"
            onClick={() => onSchedule(draft)}
          >
            <CalendarClock size={15} aria-hidden="true" />
            <span className="planner-dp-row-label">{uiText('安排时间')}</span>
            <ChevronRight size={14} className="planner-dp-chevron" aria-hidden="true" />
          </button>
        )}
      </div>

      {error && <p className="planner-alert" role="alert">{uiText(error)}</p>}

      {/* Bottom Apply / Clear actions */}
      <div className="planner-dp-footer">
        <button type="button" className="planner-primary" onClick={() => onApply(draft)}>
          {uiText('应用日期')}
        </button>
        {showClear && (
          <button
            type="button"
            onClick={() => {
              const cleared = { plannedDate: null, due: null, reminderAt: null };
              setDraft(cleared);
              if (onClear) onClear(cleared);
              else onApply(cleared);
            }}
          >
            {uiText('清除')}
          </button>
        )}
      </div>
    </div>
  );
}
