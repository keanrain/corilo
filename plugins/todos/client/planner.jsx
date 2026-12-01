import { uiText, useTodosLocale } from './i18n.mjs';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Menu, Plus, Search } from 'lucide-react';
import { usePlannerKeyboardInset } from './use-planner-keyboard-inset.mjs';
import { usePlanner } from './use-planner.mjs';
import { draftKey } from './planner-present.mjs';
import { PlannerTaskList } from './planner-task-list.jsx';
import { PlannerCalendar } from './planner-calendar.jsx';
import { PlannerReminders } from './planner-reminders.jsx';
import { PlannerEditor } from './planner-editor.jsx';
import { PlannerSidebar, plannerViews } from './planner-sidebar.jsx';

export function Planner({ identity }) {
  const language = useTodosLocale();
  const planner = usePlanner(identity);
  const { s, set, open, refresh, call, reconcile, submit } = planner;
  const taskView = !['calendar', 'reminders'].includes(s.view);
  const createKind = s.view === 'calendar' ? 'event' : 'task';
  const createLabel = uiText(createKind === 'event' ? '新建日程' : '新建任务');
  const shell = useRef(null);
  usePlannerKeyboardInset(shell, Boolean(s.editor));
  const [narrow, setNarrow] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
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
        && !event.ctrlKey && !event.altKey && !event.metaKey && !s.editor && !s.drawer) {
        event.preventDefault();
        const quick = !narrow && taskView && shell.current?.querySelector('.planner-quick-add input');
        if (quick) quick.focus({ preventScroll: true });
        else void open(createKind);
      } else if (event.key === '/' && !typing && !event.repeat && !event.isComposing && event.keyCode !== 229
        && !event.ctrlKey && !event.altKey && !event.metaKey && !s.editor && !s.drawer && taskView) {
        event.preventDefault();
        setSearchOpen(true);
        requestAnimationFrame(() => shell.current?.querySelector('.planner-search input')?.focus({ preventScroll: true }));
      }
    }
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [open, s.editor, s.drawer, createKind, narrow, taskView]);
  async function navigate(change) {
    if (s.editor ? !(await planner.closeEditor({ focus: false })) : s.pending || s.busy) return false;
    const sameView = s.view === change.view && s.list === change.list && !s.query && !s.priority && !s.completedExpanded;
    setSearchOpen(false);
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
  return <section ref={shell} tabIndex={-1} data-nav-collapsed={Boolean(s.navCollapsed)} className={`corilo-planner corilo-shell-grain${s.editor ? ' is-editing' : ''}`} aria-label={uiText('任务与日历')}>
    {s.draftStorageFailed && <p className="planner-alert planner-storage-alert" role="alert">{uiText('草稿仅保留在当前页面，关闭前请保存。')}</p>}
    <div className="planner-layout">
    <PlannerSidebar onNavigate={navigate} onCreateList={createList} s={s} set={set} refresh={refresh} exportData={exportData} />
    <div className="planner-body"><div className="planner-main"><div className="planner-content">
      <header className="planner-heading">
        <button className="planner-icon-button planner-drawer-toggle" aria-label={uiText((narrow ? s.drawer : !s.navCollapsed) ? '关闭清单栏' : '打开清单栏')} aria-expanded={narrow ? s.drawer : !s.navCollapsed} onClick={() => narrow ? set({ drawer: !s.drawer }) : set({ navCollapsed: !s.navCollapsed })}><Menu size={18} aria-hidden="true" /></button>
        <div className="planner-heading-title"><h1>{title}</h1>{taskView && s.view === 'today' && <span className="planner-heading-date">{date}</span>}</div>
        {taskView && <button type="button" className="planner-icon-button planner-search-toggle" aria-label={uiText('搜索任务')} aria-expanded={searchOpen || Boolean(s.query || s.priority)} onClick={() => setSearchOpen(!searchOpen)}><Search size={17} aria-hidden="true" /></button>}
        {!narrow && !taskView && <button className="planner-primary planner-add" disabled={s.busy || Boolean(s.pending)} onClick={() => open(createKind)}><Plus size={16} aria-hidden="true" />{createLabel}</button>}
      </header>
      {!s.editor && s.error && <p className="planner-alert" role="alert">{uiText(s.error)}</p>}
      {!s.editor && s.notice && <p className="planner-notice" role="status">{uiText(s.notice)}</p>}
      {!s.editor && s.pending && <div className="planner-resolution"><button disabled={s.busy} onClick={reconcile}>{uiText('核对操作')}</button>{s.notice === '未找到回执，可重试原请求' && <button disabled={s.busy} onClick={() => submit(s.pending)}>{uiText('重试原请求')}</button>}</div>}
      {taskView && <PlannerTaskList {...planner} narrow={narrow} searchOpen={searchOpen} onCloseSearch={() => { set({ query: '' }); setSearchOpen(false); }} />}
      {s.view === 'calendar' && <PlannerCalendar {...planner} />}
      {s.view === 'reminders' && <div className="planner-card corilo-forest-card"><PlannerReminders {...planner} /></div>}
    </div></div>
    {narrow && <button className="planner-primary planner-add planner-fab" aria-label={createLabel} title={createLabel} disabled={s.busy || Boolean(s.pending)} onClick={() => open(createKind)}><Plus size={24} aria-hidden="true" /></button>}
    {s.editor && <PlannerEditor key={draftKey(s.editor.kind, s.editor.item, s.editor.initial)} {...planner} narrow={narrow} />}
    </div>
    </div>
  </section>;
}
