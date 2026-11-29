import { uiText, useTodosLocale } from './i18n.mjs';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CalendarDays, Clock3, Menu, Plus } from 'lucide-react';
import { validZone, saveZone, deviceZone } from './planner-zone.mjs';
import { usePlannerKeyboardInset } from './use-planner-keyboard-inset.mjs';
import { usePlanner } from './use-planner.mjs';
import { PlannerTaskList } from './planner-task-list.jsx';
import { PlannerCalendar } from './planner-calendar.jsx';
import { PlannerReminders } from './planner-reminders.jsx';
import { PlannerEditor } from './planner-editor.jsx';
import { PlannerSidebar, plannerViews } from './planner-sidebar.jsx';
import { eventViews } from './planner-form.mjs';

const zones = [...new Set(['UTC', ...(Intl.supportedValuesOf?.('timeZone') ?? [])])];
export function Planner({ identity }) {
  const language = useTodosLocale();
  const planner = usePlanner(identity);
  const { s, set, open, refresh, call, reconcile, submit } = planner;
  const taskView = !['calendar', 'reminders'].includes(s.view);
  const shell = useRef(null);
  usePlannerKeyboardInset(shell, Boolean(s.editor));
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const el = shell.current;
    const size = () => setNarrow(el.clientWidth <= 760);
    size();
    const observer = new ResizeObserver(size);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!narrow && s.drawer) set({ drawer: false });
  }, [narrow, s.drawer, set]);

  useEffect(() => {
    function handleKey(event) {
      if (event.target !== document.body && !shell.current?.contains(event.target)) return;
      const typing = event.target.closest('input,textarea,select,[contenteditable="true"]');
      if (event.key.toLowerCase() === 'n' && !typing && !event.repeat && !event.isComposing && event.keyCode !== 229
        && !event.ctrlKey && !event.altKey && !event.metaKey && !s.editor && !s.drawer && s.confirmed) {
        event.preventDefault();
        void open('task');
      }
    }
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [open, s.editor, s.drawer, s.confirmed]);
  async function navigate(change) {
    if (s.editor ? !(await planner.closeEditor({ focus: false })) : s.pending || s.busy) return false;
    const sameView = s.view === change.view && s.list === change.list && !s.query && !s.priority && !s.completedExpanded;
    set({ query: '', priority: '', completedExpanded: false, collectionName: change.list || '',
      items: [], completedItems: [], cursor: null, completedCursor: null, total: 0, completedTotal: 0,
      counts: {}, agenda: [], queryKey: null, ...change, drawer: false });
    if (sameView) await refresh();
    return true;
  }
  async function createList(name) {
    const list = await call('lists/create', { name });
    if (!(await navigate({ view: 'all', list: list.name }))) await refresh();
  }
  let date = '';
  try { date = new Intl.DateTimeFormat(language, { month: 'long', day: 'numeric', weekday: 'long', timeZone: s.zone }).format(new Date()); } catch {}
  async function exportData() {
    try {
      const value = await call('export');
      const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url; a.download = 'corilo-schedule.json'; a.click(); URL.revokeObjectURL(url);
    } catch (e) { set({ error: e.message }); }
  }
  const title = s.view === 'all' && s.collectionName ? s.collectionName : uiText(plannerViews[s.view][0]);
  const timezone = <details className="planner-timezone" open={!s.confirmed || undefined}>
    <summary title={`${uiText('显示时区')}: ${s.zone}`}><Clock3 size={15} aria-hidden="true" /><span>{s.zone}</span></summary>
    <div className="planner-timezone-fields"><label>{uiText('显示时区')}<input list="corilo-planner-zones" value={s.zoneDraft ?? s.zone} onChange={(e) => set({ zoneDraft: e.target.value })} /></label><button disabled={s.busy || Boolean(s.pending) || Boolean(s.editor)} onClick={(e) => {
      const zone = s.zoneDraft ?? s.zone;
      if (!validZone(zone)) { set({ error: '请选择有效时区' }); return; }
      saveZone(zone); set({ zone, zoneDraft: null, confirmed: true, error: '' });
      e.currentTarget.closest('details')?.removeAttribute('open');
    }}>{uiText('使用此时区')}</button>{s.zone !== deviceZone() && <p className="planner-timezone-hint">{uiText('此设备时区为 {zone}', { zone: deviceZone() })}</p>}</div>
  </details>;
  return <section ref={shell} tabIndex={-1} data-nav-collapsed={Boolean(s.navCollapsed)} className={`corilo-planner corilo-shell-grain${s.editor ? ' is-editing' : ''}`} aria-label={uiText('任务与日历')}>
    <datalist id="corilo-planner-zones">{zones.map(zone => <option key={zone} value={zone} />)}</datalist>
    <div className="planner-layout">
    <PlannerSidebar onNavigate={navigate} onCreateList={createList} s={s} set={set} refresh={refresh} exportData={exportData}>{timezone}</PlannerSidebar>
    <div className="planner-body"><div className="planner-main"><div className="planner-content">
      <header className="planner-heading">
        <button className="planner-icon-button planner-drawer-toggle" aria-label={uiText((narrow ? s.drawer : !s.navCollapsed) ? '关闭清单栏' : '打开清单栏')} aria-expanded={narrow ? s.drawer : !s.navCollapsed} onClick={() => narrow ? set({ drawer: !s.drawer }) : set({ navCollapsed: !s.navCollapsed })}><Menu size={18} aria-hidden="true" /></button>
        <div className="planner-heading-title"><h1>{title}</h1>{taskView && <p className="planner-heading-meta">{s.view === 'today' ? date : ''}{s.confirmed && <span>{uiText('{count} 项任务', { count: s.total })}</span>}</p>}</div>
        <div className="planner-toolbar">
          {s.confirmed && eventViews.includes(s.view) && <button className="planner-event-add" disabled={s.busy || Boolean(s.pending)} onClick={() => open('event')}><CalendarDays size={15} aria-hidden="true" /><span>{uiText('新建日程')}</span></button>}
        </div>
      </header>
      {!s.editor && s.error && <p className="planner-alert" role="alert">{uiText(s.error)}</p>}
      {!s.editor && s.notice && <p className="planner-notice" role="status">{uiText(s.notice)}</p>}
      {!s.editor && s.pending && <div className="planner-resolution"><button disabled={s.busy} onClick={reconcile}>{uiText('核对操作')}</button>{s.notice === '未找到回执，可重试原请求' && <button disabled={s.busy} onClick={() => submit(s.pending)}>{uiText('重试原请求')}</button>}</div>}
      {s.confirmed ? <>
        {taskView && <PlannerTaskList {...planner} />}
        {s.view === 'calendar' && <PlannerCalendar {...planner} />}
        {s.view === 'reminders' && <div className="planner-card corilo-forest-card"><PlannerReminders {...planner} /></div>}
      </> : <div className="planner-card corilo-forest-card planner-empty"><Clock3 size={28} strokeWidth={1.3} aria-hidden="true" /><h2>{uiText('确认显示时区')}</h2><p>{uiText('日期、日历和提醒将使用这个时区。')}</p></div>}
    </div></div>
    <button className="planner-primary planner-add planner-fab" aria-label={uiText('新建任务')} title={uiText('新建任务')} disabled={!s.confirmed || s.busy || Boolean(s.pending)} onClick={() => open('task')}><Plus size={24} aria-hidden="true" /></button>
    {s.editor && <PlannerEditor key={s.editor.kind + (s.editor.item?.id ?? ':new')} {...planner} />}
    </div>
    </div>
  </section>;
}
