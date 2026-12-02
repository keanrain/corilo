import React, { useMemo, useState } from 'react';
import { Bell, CalendarPlus, ChevronLeft, ChevronRight, Moon, Sun, Sunrise } from 'lucide-react';
import { uiText, useTodosLocale } from './i18n.mjs';
import { Temporal } from './planner-dates.mjs';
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
    const fmt = (iso) => {
      const t = Temporal.Instant.from(iso).toZonedDateTimeISO(z);
      return `${String(t.hour).padStart(2, '0')}:${String(t.minute).padStart(2, '0')}`;
    };
    const startStr = fmt(task.startAt);
    return task.endAt ? `${startStr}–${fmt(task.endAt)}` : startStr;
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
        start: `${String(st.hour).padStart(2, '0')}:${String(st.minute).padStart(2, '0')}`,
        end: `${String(en.hour).padStart(2, '0')}:${String(en.minute).padStart(2, '0')}`,
      };
    } catch {}
  }
  return {
    date: extractStartDate(value, zone) || todayIso,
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
  const [durationError, setDurationError] = useState('');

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

  function applyDurationMinutes(mins) {
    const startMins = parseMinutes(schedStart || '09:00');
    if (startMins == null) return;
    const total = Math.min(startMins + mins, 23 * 60 + 59);
    setSchedEnd(`${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`);
    setDurationError(total <= startMins ? '结束时间必须晚于开始时间' : '');
  }

  function submitDate() {
    onApply({
      startAt: selectedDate,
      endAt: null,
      allDay: true,
      reminderAt,
    });
  }

  function submitDuration() {
    const startMins = parseMinutes(schedStart);
    const endMins = parseMinutes(schedEnd);
    if (startMins == null || endMins == null || endMins <= startMins) {
      setDurationError('结束时间必须晚于开始时间');
      return;
    }
    try {
      const startAt = Temporal.PlainDate.from(schedDate).toZonedDateTime({ timeZone: zone, plainTime: schedStart }).toInstant().toString();
      const endAt = Temporal.PlainDate.from(schedDate).toZonedDateTime({ timeZone: zone, plainTime: schedEnd }).toInstant().toString();
      setDurationError('');
      onApply({ startAt, endAt, allDay: false, reminderAt });
    } catch {
      setDurationError('结束时间必须晚于开始时间');
    }
  }

  const monthHeading = isZh
    ? `${cursor.year}年${cursor.month}月`
    : new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short' }).format(new Date(Date.UTC(cursor.year, cursor.month - 1, 15)));

  const reminderSummary = reminderAt ? plannerRelativeDateLabel(reminderAt, language, zone) : '';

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
      <div className="planner-dp-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'date'} onClick={() => setTab('date')}>
          {uiText('日期')}
        </button>
        <button type="button" role="tab" aria-selected={tab === 'duration'} onClick={() => setTab('duration')}>
          {uiText('时间段')}
        </button>
      </div>

      {tab === 'duration' ? (
        <div className="planner-dp-duration">
          <label>
            {uiText('日期')}
            <input type="date" value={schedDate} onChange={(e) => setSchedDate(e.target.value || todayIso)} />
          </label>
          <div className="planner-dp-duration-times">
            <label>
              {uiText('开始')}
              <input type="time" value={schedStart} onChange={(e) => { setSchedStart(e.target.value || '09:00'); setDurationError(''); }} />
            </label>
            <label>
              {uiText('结束')}
              <input type="time" value={schedEnd} aria-invalid={durationError ? 'true' : undefined} onChange={(e) => { setSchedEnd(e.target.value || '09:30'); setDurationError(''); }} />
            </label>
          </div>
          <div className="planner-event-durations">
            {[30, 60].map((mins) => (
              <button key={mins} type="button" onClick={() => applyDurationMinutes(mins)}>
                {mins} {uiText('分钟')}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <>
          <div className="planner-dp-shortcuts">
            <button type="button" title={uiText('今天')} aria-label={uiText('今天')} data-active={selectedDate === todayIso || undefined} onClick={() => pickDate(todayIso)}>
              <Sun size={16} aria-hidden="true" />
            </button>
            <button type="button" title={uiText('明天')} aria-label={uiText('明天')} data-active={selectedDate === today.add({ days: 1 }).toString() || undefined} onClick={() => pickDate(today.add({ days: 1 }).toString())}>
              <Sunrise size={16} aria-hidden="true" />
            </button>
            <button type="button" title={uiText('下周')} aria-label={uiText('下周')} data-active={selectedDate === today.add({ days: 7 }).toString() || undefined} onClick={() => pickDate(today.add({ days: 7 }).toString())}>
              <CalendarPlus size={16} aria-hidden="true" />
            </button>
            <button type="button" title={uiText('无日期')} aria-label={uiText('无日期')} data-active={!selectedDate || undefined} onClick={() => pickDate(null)}>
              <Moon size={15} aria-hidden="true" />
            </button>
          </div>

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
                data-selected={cell.iso === selectedDate || undefined}
                onClick={() => pickDate(cell.iso)}
              >
                {cell.day}
              </button>
            ))}
          </div>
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
                {reminderShortcuts({ plannedDate: tab === 'duration' ? schedDate : selectedDate }, 'task', zone).map((sc) => (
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
        <button type="button" className="planner-primary" onClick={tab === 'duration' ? submitDuration : submitDate}>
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
