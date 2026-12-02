import { uiText, useTodosLocale } from './i18n.mjs';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowUpDown, Check, Menu, Plus, Search } from 'lucide-react';
import { usePlannerKeyboardInset } from './use-planner-keyboard-inset.mjs';
import { usePlanner } from './use-planner.mjs';
import { Temporal } from './planner-dates.mjs';
import { flattenVisibleTasks } from './planner-task-order.mjs';
import { PlannerTaskList } from './planner-task-list.jsx';
import { PlannerCalendar } from './planner-calendar.jsx';
import { PlannerReminders } from './planner-reminders.jsx';
import { PlannerEditor } from './planner-editor.jsx';
import { PlannerSidebar, plannerViews } from './planner-sidebar.jsx';

export function Planner({ identity }) {
  const language = useTodosLocale();
  const planner = usePlanner(identity);
  const { s, set, open, refresh, call, quickUpdateTask } = planner;
  const taskView = !['calendar', 'reminders'].includes(s.view);
  const createLabel = uiText('新建任务');
  const shell = useRef(null);
  const sortWrap = useRef(null);
  usePlannerKeyboardInset(shell, Boolean(s.editor));
  const [narrow, setNarrow] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [sortBy, setSortBy] = useState('default'); // 'default' | 'date' | 'priority'
  const [sortOpen, setSortOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => new Set());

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
    if (!sortOpen) return;
    function onPointerDown(e) {
      if (sortWrap.current && !sortWrap.current.contains(e.target)) setSortOpen(false);
    }
    function onKeyDown(e) {
      if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        e.stopPropagation();
        setSortOpen(false);
      }
    }
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [sortOpen]);

  useEffect(() => {
    function handleKey(event) {
      if (event.target !== document.body && !shell.current?.contains(event.target)) return;
      const typing = event.target.closest('input,textarea,select,[contenteditable="true"]');
      if (event.key.toLowerCase() === 'n' && !typing && !event.repeat && !event.isComposing && event.keyCode !== 229
        && !event.ctrlKey && !event.altKey && !event.metaKey && !s.editor && !s.drawer) {
        event.preventDefault();
        const quick = !narrow && taskView && shell.current?.querySelector('.planner-quick-add input');
        if (quick) quick.focus({ preventScroll: true });
        else void open('task');
      } else if (event.key === '/' && !typing && !event.repeat && !event.isComposing && event.keyCode !== 229
        && !event.ctrlKey && !event.altKey && !event.metaKey && !s.editor && !s.drawer && taskView) {
        event.preventDefault();
        setSearchOpen(true);
        requestAnimationFrame(() => shell.current?.querySelector('.planner-search input')?.focus({ preventScroll: true }));
      } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !typing && !event.isComposing && event.keyCode !== 229
        && !event.ctrlKey && !event.altKey && !event.metaKey && !s.drawer && !sortOpen && !s.editor?.ui?.panel
        && !event.target.closest('[role="menu"], [role="dialog"]') && taskView && s.items.length > 0) {
        const visible = flattenVisibleTasks(s.items, s.view, sortBy, collapsed, s.zone);
        if (!visible.length) return;
        event.preventDefault();
        const currentId = s.editor?.item?.id ?? null;
        const idx = currentId ? visible.findIndex((t) => t.id === currentId) : -1;
        const nextIdx = event.key === 'ArrowDown'
          ? (idx < visible.length - 1 ? idx + 1 : 0)
          : (idx > 0 ? idx - 1 : visible.length - 1);
        const nextTask = visible[nextIdx];
        if (nextTask) {
          void open('task', nextTask, {}, { focusEditor: false });
          requestAnimationFrame(() => {
            const row = shell.current?.querySelector(`.planner-task-rows li[data-task-id="${CSS.escape(nextTask.id)}"]`);
            row?.scrollIntoView({ block: 'nearest' });
          });
        }
      }
    }
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [open, s.editor, s.drawer, s.items, s.view, s.zone, sortBy, sortOpen, collapsed, narrow, taskView]);

  async function navigate(change) {
    if (s.editor && !(await planner.closeEditor({ focus: false }))) return false;
    const sameView = s.view === change.view && s.listId === (change.listId ?? '') && !s.query && !s.priority && !s.completedExpanded;
    setSearchOpen(false);
    setSortOpen(false);
    setCollapsed(new Set());
    set({
      query: '',
      priority: '',
      completedExpanded: false,
      undoTask: null,
      undoDeletedTask: null,
      items: [],
      completedItems: [],
      total: 0,
      completedTotal: 0,
      counts: {},
      ...change,
      drawer: false,
    });
    if (sameView) await refresh();
    return true;
  }

  async function createList(name) {
    const list = await call('lists/create', { name });
    if (!(await navigate({ view: 'all', listId: list.id, listName: list.name }))) await refresh();
  }

  async function updateList(id, patch) {
    const updated = await call('lists/update', { id, ...patch });
    if (s.listId === id && updated.name) set({ listName: updated.name });
    await refresh();
    return updated;
  }

  async function deleteList(id) {
    await call('lists/delete', { id });
    if (s.listId === id) {
      await navigate({ view: 'today', listId: '', listName: '' });
    } else {
      await refresh();
    }
  }

  async function handleDropTask(taskId, target) {
    const task = s.items.find((t) => t.id === taskId) || s.completedItems?.find((t) => t.id === taskId);
    if (!task) return;
    const todayIso = Temporal.Now.plainDateISO(s.zone).toString();
    if (target.type === 'list') {
      if (task.listId === target.id) return;
      await quickUpdateTask(task, { listId: target.id });
    } else if (target.type === 'view') {
      if (target.key === 'inbox') {
        if (!task.listId) return;
        await quickUpdateTask(task, { listId: null });
      } else if (target.key === 'today') {
        if (task.allDay && task.startAt === todayIso) return;
        await quickUpdateTask(task, { startAt: todayIso, endAt: null, allDay: true });
      } else if (target.key === 'future') {
        const tomorrow = Temporal.PlainDate.from(todayIso).add({ days: 1 }).toString();
        if (task.allDay && task.startAt === tomorrow) return;
        await quickUpdateTask(task, { startAt: tomorrow, endAt: null, allDay: true });
      }
    }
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

  const title = s.view === 'all' && s.listName ? s.listName : uiText(plannerViews[s.view][0]);
  return (
    <section ref={shell} tabIndex={-1} data-nav-collapsed={Boolean(s.navCollapsed)} className={`corilo-planner corilo-shell-grain${s.editor ? ' is-editing' : ''}`} aria-label={uiText('任务与日历')}>
      <div className="planner-layout">
        <PlannerSidebar onNavigate={navigate} onCreateList={createList} onUpdateList={updateList} onDeleteList={deleteList} onDropTask={handleDropTask} s={s} set={set} refresh={refresh} exportData={exportData} />
        <div className="planner-body">
          <div className="planner-main">
            <div className="planner-content">
              <header className="planner-heading">
                <button className="planner-icon-button planner-drawer-toggle" aria-label={uiText((narrow ? s.drawer : !s.navCollapsed) ? '关闭清单栏' : '打开清单栏')} aria-expanded={narrow ? s.drawer : !s.navCollapsed} onClick={() => narrow ? set({ drawer: !s.drawer }) : set({ navCollapsed: !s.navCollapsed })}>
                  <Menu size={18} aria-hidden="true" />
                </button>
                <div className="planner-heading-title">
                  <h1>{title}</h1>
                  {taskView && s.view === 'today' && <span className="planner-heading-date">{date}</span>}
                </div>
                {taskView && (
                  <div className="planner-heading-tools">
                    <div ref={sortWrap} className="planner-sort-wrap">
                      <button type="button" className="planner-icon-button planner-sort-toggle" aria-label={uiText('排序')} title={uiText('排序')} aria-expanded={sortOpen} data-active={sortBy !== 'default' || undefined} onClick={() => setSortOpen(!sortOpen)}>
                        <ArrowUpDown size={16} aria-hidden="true" />
                      </button>
                      {sortOpen && (
                        <div className="planner-floating-popover planner-sort-menu" role="menu">
                          {[['default', '默认排序'], ['date', '按日期'], ['priority', '按优先级']].map(([key, label]) => (
                            <button key={key} type="button" role="menuitemradio" aria-checked={sortBy === key} className="planner-qm-row" onClick={() => { setSortBy(key); setSortOpen(false); }}>
                              <span className="planner-qm-row-text">{uiText(label)}</span>
                              {sortBy === key && <Check size={14} aria-hidden="true" />}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    <button type="button" className="planner-icon-button planner-search-toggle" aria-label={uiText('搜索任务')} aria-expanded={searchOpen || Boolean(s.query || s.priority)} onClick={() => setSearchOpen(!searchOpen)}>
                      <Search size={17} aria-hidden="true" />
                    </button>
                  </div>
                )}
                {!narrow && !taskView && (
                  <button className="planner-primary planner-add" onClick={() => open('task')}>
                    <Plus size={16} aria-hidden="true" />{createLabel}
                  </button>
                )}
              </header>
              {!s.editor && s.error && <p className="planner-alert" role="alert">{uiText(s.error)}</p>}
              {taskView && <PlannerTaskList {...planner} narrow={narrow} searchOpen={searchOpen} sortBy={sortBy} collapsed={collapsed} setCollapsed={setCollapsed} onCloseSearch={() => { set({ query: '' }); setSearchOpen(false); }} />}
              {s.view === 'calendar' && <PlannerCalendar {...planner} />}
              {s.view === 'reminders' && <div className="planner-card corilo-forest-card"><PlannerReminders {...planner} /></div>}
            </div>
          </div>
          {narrow && !s.editor && (
            <button className="planner-primary planner-add planner-fab" aria-label={createLabel} title={createLabel} onClick={() => open('task')}>
              <Plus size={24} aria-hidden="true" />
            </button>
          )}
          {s.editor && <PlannerEditor key={s.editor.item?.id ?? 'new'} {...planner} narrow={narrow} />}
        </div>
      </div>
    </section>
  );
}
