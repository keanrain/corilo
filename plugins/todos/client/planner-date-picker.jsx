import React, { useMemo, useState } from 'react';
import { Bell, CalendarPlus, ChevronLeft, ChevronRight, Moon, Sun, Sunrise } from 'lucide-react';
import { uiText, useTodosLocale } from './i18n.mjs';
import { Temporal } from './planner-dates.mjs';
import { PlannerTimeField } from './planner-time-field.jsx';
import { buildTimeSlots, isPast, reminderShortcuts, resolveLocal } from './planner-time.mjs';
import { plannerDateLabel, plannerRelativeDateLabel } from './planner-present.mjs';

const ZH_DAYS = ['一', '二', '三', '四', '五', '六', '日'];
const EN_DAYS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

const shortcutLabels = {
  'day-9': '当天 9:00',
  'day-18': '当天 18:00',
  'tomorrow-9': '明天 9:00',
  'in-1h': '1 小时后',
  'before-15': '开始前 15 分钟',
  'before-60': '开始前 1 小时',
};

function buildMonthGrid(year, month) {
  const first = Temporal.PlainDate.from({ year, month, day: 1 });
  const offset = first.dayOfWeek - 1;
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

export function extractStartDate(task, zone) {
  if (!task?.startAt) return null;
  if (task.allDay) return task.startAt;
  try {
    return Temporal.Instant.from(task.startAt).toZonedDateTimeISO(zone || 'UTC').toPlainDate().toString();
  } catch {
    return task.startAt.slice(0, 10);
  }
}

export function formatTimeRange(task, zone) {
  if (!task?.startAt || task.allDay) return '';
  try {
    const z = zone || 'UTC';
    const fmt = (t) => `${String(t.hour).padStart(2, '0')}:${String(t.minute).padStart(2, '0')}`;
    const start = Temporal.Instant.from(task.startAt).toZonedDateTimeISO(z);
    if (!task.endAt) return fmt(start);
    const end = Temporal.Instant.from(task.endAt).toZonedDateTimeISO(z);
    const days = start.toPlainDate().until(end.toPlainDate()).days;
    const offset = days > 0 ? uiText('+{days}天', { days }) : '';
    return [`${fmt(start)}–${fmt(end)}`, offset].filter(Boolean).join(' ');
  } catch {
    return '';
  }
}

function initialDurationParts(value, zone, todayIso) {
  if (value?.startAt && !value.allDay) {
    try {
      const z = zone || 'UTC';
      const st = Temporal.Instant.from(value.startAt).toZonedDateTimeISO(z);
      const en = value.endAt
        ? Temporal.Instant.from(value.endAt).toZonedDateTimeISO(z)
        : st.add({ minutes: 30 });
      return {
        date: st.toPlainDate().toString(),
        days: st.toPlainDate().until(en.toPlainDate()).days,
        start: `${String(st.hour).padStart(2, '0')}:${String(st.minute).padStart(2, '0')}`,
        end: `${String(en.hour).padStart(2, '0')}:${String(en.minute).padStart(2, '0')}`,
      };
    } catch {}
  }
  return {
    date: extractStartDate(value, zone) || todayIso,
    days: 0,
    start: '09:00',
    end: '09:30',
  };
}

export function PlannerDatePicker({
  value,
  zone,
  onApply,
  onClear,
  onCancel,
  error = '',
  showClear = true,
}) {
  const language = useTodosLocale();
  const isZh = String(language).startsWith('zh');
  const today = useMemo(() => Temporal.Now.plainDateISO(zone), [zone]);
  const todayIso = today.toString();

  const [selectedDate, setSelectedDate] = useState(() => extractStartDate(value, zone));
  const [reminderAt, setReminderAt] = useState(() => value?.reminderAt ?? null);
  const initialAnchor = useMemo(() => {
    try {
      return selectedDate ? Temporal.PlainDate.from(selectedDate) : today;
    } catch {
      return today;
    }
  }, []);

  const initParts = useMemo(() => initialDurationParts(value, zone, todayIso), []);
  const [cursor, setCursor] = useState({ year: initialAnchor.year, month: initialAnchor.month });
  const [subOpen, setSubOpen] = useState(''); // '' | 'reminder'
  const [tab, setTab] = useState(() => (value?.startAt && !value.allDay ? 'duration' : 'date'));
  const [schedDate, setSchedDate] = useState(initParts.date);
  const [schedStart, setSchedStart] = useState(initParts.start);
  const [schedEnd, setSchedEnd] = useState(initParts.end);
  const [endDays, setEndDays] = useState(initParts.days);
  const [durationError, setDurationError] = useState('');
  const [durationCalOpen, setDurationCalOpen] = useState(false);

  const cells = useMemo(() => buildMonthGrid(cursor.year, cursor.month), [cursor.year, cursor.month]);

  function stepMonth(delta) {
    const next = Temporal.PlainDate.from({ year: cursor.year, month: cursor.month, day: 1 }).add({ months: delta });
    setCursor({ year: next.year, month: next.month });
  }

  function pickDate(iso) {
    setSelectedDate(iso);
    if (iso) {
      setSchedDate(iso);
      try {
        const d = Temporal.PlainDate.from(iso);
        setCursor({ year: d.year, month: d.month });
      } catch {}
    } else {
      setSchedDate(todayIso);
    }
  }

  function parseMinutes(hhmm) {
    const [h, m] = String(hhmm || '').split(':').map(Number);
    if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
    return h * 60 + m;
  }

  const startMins = parseMinutes(schedStart);
  const endMins = parseMinutes(schedEnd);
  const activeDurationMins = startMins == null || endMins == null ? 0 : endDays * 1440 + endMins - startMins;

  function applyDurationMinutes(mins, start = schedStart) {
    const from = parseMinutes(start);
    if (from == null) return;
    const total = from + mins;
    setEndDays(Math.floor(total / 1440));
    setSchedEnd(Temporal.PlainTime.from(start).add({ minutes: mins }).toString({ smallestUnit: 'minute' }));
    setDurationError('');
  }

  function handleStartChange(nextStart) {
    setSchedStart(nextStart);
    applyDurationMinutes(activeDurationMins > 0 ? activeDurationMins : 30, nextStart);
  }

  function submitDate(overrideDate = selectedDate) {
    let endAt = null;
    if (overrideDate && value?.allDay && value?.startAt && value?.endAt) {
      if (overrideDate === value.startAt) {
        endAt = value.endAt;
      } else {
        try {
          const days = Temporal.PlainDate.from(value.startAt).until(value.endAt).days;
          if (days > 0) endAt = Temporal.PlainDate.from(overrideDate).add({ days }).toString();
        } catch {}
      }
    }
    onApply({
      startAt: overrideDate,
      endAt,
      allDay: true,
      reminderAt,
    });
  }

  function submitDuration() {
    // A reminder-only edit must not replace a cross-midnight end or truncate seconds.
    if (value?.startAt && !value.allDay && value.endAt && schedDate === initParts.date
        && schedStart === initParts.start && schedEnd === initParts.end && endDays === initParts.days) {
      onApply({ startAt: value.startAt, endAt: value.endAt, allDay: false, reminderAt });
      return;
    }
    if (activeDurationMins <= 0) {
      setDurationError('结束时间必须晚于开始时间');
      return;
    }
    try {
      const day = Temporal.PlainDate.from(schedDate);
      const startAt = day.toZonedDateTime({ timeZone: zone, plainTime: schedStart }).toInstant().toString();
      const endAt = day.add({ days: endDays }).toZonedDateTime({ timeZone: zone, plainTime: schedEnd }).toInstant().toString();
      setDurationError('');
      onApply({ startAt, endAt, allDay: false, reminderAt });
    } catch {
      setDurationError('结束时间必须晚于开始时间');
    }
  }

  const computedShortcuts = useMemo(() => {
    if (tab === 'duration') {
      try {
        const startInstant = Temporal.PlainDate.from(schedDate).toZonedDateTime({ timeZone: zone, plainTime: schedStart }).toInstant().toString();
        return reminderShortcuts({ allDay: false, start: startInstant }, 'event', zone);
      } catch {
        return [];
      }
    }
    const base = reminderShortcuts({ plannedDate: selectedDate }, 'task', zone);
    const now = Temporal.Now.instant();
    const extra = [];
    if (selectedDate) {
      const ev = resolveLocal(selectedDate, '18:00', zone).instant;
      if (ev && !isPast(ev, now)) extra.push({ key: 'day-18', instant: ev });
    }
    const in1h = now.add({ hours: 1 }).toString();
    extra.push({ key: 'in-1h', instant: in1h });
    const seen = new Set(base.map((s) => s.instant));
    return [...base, ...extra.filter((s) => !seen.has(s.instant))];
  }, [tab, schedDate, schedStart, selectedDate, zone]);

  const monthHeading = isZh
    ? `${cursor.year}年${cursor.month}月`
    : new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short' }).format(new Date(Date.UTC(cursor.year, cursor.month - 1, 15)));

  const reminderSummary = reminderAt ? plannerRelativeDateLabel(reminderAt, language, zone) : '';
  const timeSlots = useMemo(() => buildTimeSlots([schedStart, schedEnd]), [schedStart, schedEnd]);

  function stepSchedDate(delta) {
    try {
      const next = Temporal.PlainDate.from(schedDate).add({ days: delta }).toString();
      pickDate(next);
    } catch {}
  }

  function formatDurationDateLabel(iso) {
    const rel = plannerRelativeDateLabel(iso, language, zone);
    const cal = plannerDateLabel(iso, language, zone);
    return rel === cal ? cal : `${rel} · ${cal}`;
  }

  const activeGridDate = tab === 'duration' ? schedDate : selectedDate;
  const renderMiniCalendar = (onPick, onDoublePick = null) => (
    <>
      <div className="planner-dp-cal-head">
        <span className="planner-dp-month">{monthHeading}</span>
        <div className="planner-dp-nav">
          <button type="button" aria-label={uiText('上个月')} onClick={() => stepMonth(-1)}>
            <ChevronLeft size={14} aria-hidden="true" />
          </button>
          <button type="button" aria-label={uiText('今天')} onClick={() => setCursor({ year: today.year, month: today.month })}>
            ·
          </button>
          <button type="button" aria-label={uiText('下个月')} onClick={() => stepMonth(1)}>
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="planner-dp-weekdays" aria-hidden="true">
        {(isZh ? ZH_DAYS : EN_DAYS).map((d, i) => <span key={i}>{d}</span>)}
      </div>
      <div className="planner-dp-grid">
        {cells.map((cell) => (
          <button
            key={cell.iso}
            type="button"
            data-outside={!cell.inMonth || undefined}
            data-today={cell.iso === todayIso || undefined}
            data-selected={cell.iso === activeGridDate || undefined}
            onClick={() => onPick(cell.iso)}
            onDoubleClick={onDoublePick ? () => onDoublePick(cell.iso) : undefined}
          >
            {cell.day}
          </button>
        ))}
      </div>
    </>
  );

  return (
    <div
      className="planner-date-popover"
      role="dialog"
      aria-label={uiText('日期设置')}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          if (e.target.tagName === 'SELECT' || e.nativeEvent.isComposing || e.keyCode === 229) return;
          e.preventDefault();
          onCancel?.();
        }
      }}
    >
      <div className="planner-dp-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'date'} onClick={() => { setTab('date'); setDurationCalOpen(false); }}>
          {uiText('日期')}
        </button>
        <button type="button" role="tab" aria-selected={tab === 'duration'} onClick={() => { setTab('duration'); setDurationCalOpen(false); }}>
          {uiText('时间段')}
        </button>
      </div>

      {tab === 'duration' ? (
        <div className="planner-dp-duration">
          <div className="planner-dp-date-row">
            <span className="planner-dp-field-label">{uiText('日期')}</span>
            <div className="planner-dp-date-stepper">
              <button type="button" aria-label={uiText('前一天')} onClick={() => stepSchedDate(-1)}>
                <ChevronLeft size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="planner-dp-date-display"
                aria-expanded={durationCalOpen}
                title={schedDate}
                onClick={() => {
                  if (!durationCalOpen) {
                    try {
                      const d = Temporal.PlainDate.from(schedDate);
                      setCursor({ year: d.year, month: d.month });
                    } catch {}
                  }
                  setDurationCalOpen(!durationCalOpen);
                }}
              >
                {formatDurationDateLabel(schedDate)}
              </button>
              <button type="button" aria-label={uiText('后一天')} onClick={() => stepSchedDate(1)}>
                <ChevronRight size={14} aria-hidden="true" />
              </button>
            </div>
          </div>
          {durationCalOpen && renderMiniCalendar((iso) => { pickDate(iso); setDurationCalOpen(false); })}
          <div className="planner-dp-duration-times">
            <label>
              {uiText('开始')}
              <select value={schedStart} onChange={(e) => handleStartChange(e.target.value)}>
                {timeSlots.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </label>
            <label>
              <span>{uiText('结束')}{endDays > 0 && ` ${uiText('+{days}天', { days: endDays })}`}</span>
              <select value={schedEnd} aria-invalid={durationError ? 'true' : undefined} onChange={(e) => { setSchedEnd(e.target.value); setDurationError(''); }}>
                {timeSlots.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </label>
          </div>
          <div className="planner-event-durations">
            {[15, 30, 60, 90].map((mins) => (
              <button key={mins} type="button" data-active={activeDurationMins === mins || undefined} onClick={() => applyDurationMinutes(mins)}>
                {mins} {uiText('分钟')}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <>
          <div className="planner-dp-shortcuts">
            <button type="button" title={uiText('今天')} aria-label={uiText('今天')} data-active={selectedDate === todayIso || undefined} onClick={() => pickDate(todayIso)}>
              <Sun size={15} aria-hidden="true" />
              <span>{uiText('今天')}</span>
            </button>
            <button type="button" title={uiText('明天')} aria-label={uiText('明天')} data-active={selectedDate === today.add({ days: 1 }).toString() || undefined} onClick={() => pickDate(today.add({ days: 1 }).toString())}>
              <Sunrise size={15} aria-hidden="true" />
              <span>{uiText('明天')}</span>
            </button>
            <button type="button" title={uiText('下周')} aria-label={uiText('下周')} data-active={selectedDate === today.add({ days: 7 }).toString() || undefined} onClick={() => pickDate(today.add({ days: 7 }).toString())}>
              <CalendarPlus size={15} aria-hidden="true" />
              <span>{uiText('下周')}</span>
            </button>
            <button type="button" title={uiText('无日期')} aria-label={uiText('无日期')} data-active={!selectedDate || undefined} onClick={() => pickDate(null)}>
              <Moon size={15} aria-hidden="true" />
              <span>{uiText('无日期')}</span>
            </button>
          </div>

          {renderMiniCalendar(pickDate, submitDate)}
        </>
      )}

      <div className="planner-dp-rows">
        <button
          type="button"
          className="planner-dp-row-toggle"
          aria-expanded={subOpen === 'reminder'}
          data-active={Boolean(reminderAt) || undefined}
          onClick={() => setSubOpen(subOpen === 'reminder' ? '' : 'reminder')}
        >
          <Bell size={15} aria-hidden="true" />
          <span className="planner-dp-row-label">{uiText('提醒')}</span>
          {reminderSummary && <span className="planner-dp-row-val">{reminderSummary}</span>}
          <ChevronRight size={14} className="planner-dp-chevron" aria-hidden="true" />
        </button>
        {subOpen === 'reminder' && (
          <div className="planner-dp-subpanel">
            <PlannerTimeField
              label={uiText('提醒')}
              value={reminderAt}
              zone={zone}
              showZone={false}
              clearable
              warnPast
              onChange={setReminderAt}
            >
              <div className="planner-time-shortcuts">
                {computedShortcuts.map((sc) => (
                  <button key={sc.key} type="button" onClick={() => setReminderAt(sc.instant)}>
                    {uiText(shortcutLabels[sc.key])}
                  </button>
                ))}
              </div>
            </PlannerTimeField>
          </div>
        )}
      </div>

      {(durationError || error) && <p className="planner-alert" role="alert">{uiText(durationError || error)}</p>}

      <div className="planner-dp-footer">
        <button type="button" className="planner-primary" onClick={tab === 'duration' ? submitDuration : () => submitDate()}>
          {uiText('确定')}
        </button>
        {showClear && (
          <button
            type="button"
            onClick={() => {
              setSelectedDate(null);
              setReminderAt(null);
              const cleared = { startAt: null, endAt: null, allDay: true, reminderAt: null };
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
