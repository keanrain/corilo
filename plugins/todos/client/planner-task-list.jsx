import { uiText, useTodosLocale } from './i18n.mjs';
import React from 'react';
import { Bell, CalendarDays, Check, CheckCheck, ChevronDown, ChevronRight, Flag, ListTodo, Plus, Search, SlidersHorizontal, SquarePen, Undo2, X } from 'lucide-react';
import { options, priorities } from './planner-fields.jsx';
import { plannerDateLabel, plannerListColor, plannerRelativeDateLabel } from './planner-present.mjs';
import { newTaskDefaults } from './planner-defaults.mjs';
import { usePlannerPopover } from './use-planner-popover.mjs';
import { PlannerAgenda } from './planner-agenda.jsx';
import { PlannerDatePicker } from './planner-date-picker.jsx';

const upcomingReminder = (task) => task.status === 'open' && Boolean(task.reminderAt) && Date.parse(task.reminderAt) > Date.now();

function TaskRows({ items, s, open, toggleTask, showSource }) {
  const language = useTodosLocale();
  const hideTodayPlanned = s.view === 'today';
  return (
    <ul className="planner-task-rows" aria-label={uiText('待办列表')}>
      {items.map((task) => {
        const showPlanned = Boolean(task.plannedDate) && !(hideTodayPlanned && task.classification.group === '今日安排');
        const hasMeta = Boolean(showSource || task.completedAt || showPlanned || task.due || task.priority !== 'normal' || upcomingReminder(task));
        return <li key={task.id} data-status={task.status} data-priority={task.priority} data-selected={s.editor?.item?.id === task.id || undefined}>
          <button className="planner-task-check" role="checkbox" aria-checked={task.status === 'done'} aria-label={uiText(task.status === 'open' ? '完成：{title}' : '恢复：{title}', { title: task.title })} disabled={s.busy || Boolean(s.pending)} onClick={() => toggleTask(task)}>
            {task.status === 'done' ? <Check size={13} aria-hidden="true" /> : task.status === 'cancelled' ? <Undo2 size={13} aria-hidden="true" /> : null}
          </button>
          <button className="planner-task-open" aria-label={task.title} onClick={() => open('task', task)}>
            <span className="planner-task-copy"><span className="planner-task-title">{task.title}</span>
              {task.body.trim() && <span className="planner-task-preview">{task.body.trimStart().split('\n', 1)[0].slice(0, 160)}</span>}
              {hasMeta && <span className="planner-task-meta">
                {showSource && <span className="planner-task-list-name" style={{ '--planner-list-color': plannerListColor(task.list) }}><span className="planner-list-dot" aria-hidden="true" />{task.list || uiText('收集箱')}</span>}
                {task.completedAt && <span>{uiText('已完成')} <time dateTime={task.completedAt}>{plannerRelativeDateLabel(task.completedAt, language, s.zone)}</time></span>}
                {showPlanned && <span><CalendarDays size={12} aria-hidden="true" /><time dateTime={task.plannedDate} title={task.plannedDate}>{plannerRelativeDateLabel(task.plannedDate, language, s.zone)}</time></span>}
                {task.due && <span data-overdue={(task.status === 'open' && task.classification.overdue) || undefined}>{uiText('截止')} <time dateTime={task.due.date ?? task.due.at} title={`${task.due.date ?? task.due.at} · ${task.due.timeZone}`}>{plannerRelativeDateLabel(task.due.date ?? task.due.at, language, s.zone)}</time></span>}
                {upcomingReminder(task) && <span className="planner-task-reminder" title={uiText('提醒')}><Bell size={12} aria-hidden="true" /><time dateTime={task.reminderAt}>{plannerRelativeDateLabel(task.reminderAt, language, s.zone)}</time></span>}
                {task.priority !== 'normal' && <span className="planner-priority"><Flag size={12} aria-hidden="true" />{uiText(task.priority === 'urgent' ? '紧急' : '高')}</span>}
              </span>}
            </span>
          </button>
        </li>;
      })}
    </ul>
  );
}

function GroupHeading({ label, count, expanded, toggle, overdue }) {
  return <h2 className="planner-group-heading" data-overdue={overdue || undefined}>
    <button type="button" aria-expanded={expanded} onClick={toggle}>
      {uiText(label)}<small>{count}</small><ChevronDown size={14} aria-hidden="true" />
    </button>
  </h2>;
}

export function PlannerTaskList({ s, set, open, refresh, toggleTask, quickAddTask, narrow = false, searchOpen = false }) {
  const language = useTodosLocale();
  const filters = usePlannerPopover();
  const quickWrap = React.useRef(null);
  const quickInput = React.useRef(null);
  const quickComposing = React.useRef(false);
  const [quickTitle, setQuickTitle] = React.useState('');
  const [quickOverrides, setQuickOverrides] = React.useState({});
  const [quickPop, setQuickPop] = React.useState(''); // '' | 'date' | 'menu'
  const [menuListsOpen, setMenuListsOpen] = React.useState(false);
  const [collapsed, setCollapsed] = React.useState(new Set());
  const listView = s.view === 'all' && Boolean(s.collectionName);
  const collection = listView || s.view === 'inbox';
  const filtered = Boolean(s.query || s.priority || (s.list && !listView));
  const clearFilters = () => set({ query: '', list: listView ? s.collectionName : '', priority: '' });
  const rowProps = { s, open, toggleTask, showSource: !collection };
  const groups = new Map();
  for (const task of s.items) {
    const group = s.view === 'today' ? task.classification.group : s.view === 'future' ? task.classification.future : '';
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(task);
  }
  React.useEffect(() => {
    setQuickOverrides({});
    setQuickPop('');
    setMenuListsOpen(false);
  }, [s.view, s.list, s.collectionName]);
  React.useEffect(() => {
    if (!quickPop) return;
    function onPointerDown(e) {
      if (quickWrap.current && !quickWrap.current.contains(e.target)) {
        setQuickPop('');
        setMenuListsOpen(false);
      }
    }
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [quickPop]);
  React.useEffect(() => {
    if (!s.undoTask) return;
    const id = setTimeout(() => set({ undoTask: null }), 7000);
    return () => clearTimeout(id);
  }, [s.undoTask, set]);

  const effectiveQuick = {
    plannedDate: null,
    due: null,
    priority: 'normal',
    list: '',
    reminderAt: null,
    ...newTaskDefaults({ view: s.view, list: s.list, zone: s.zone }),
    ...quickOverrides,
  };
  const quickDateLabel = effectiveQuick.plannedDate
    ? plannerRelativeDateLabel(effectiveQuick.plannedDate, language, s.zone)
    : effectiveQuick.due
      ? plannerRelativeDateLabel(effectiveQuick.due.at ?? effectiveQuick.due.date, language, s.zone)
      : '';
  const allLists = [...new Set([...(s.summary?.lists?.map(entry => entry.name) ?? []), effectiveQuick.list].filter(Boolean))];

  async function submitQuickAdd(event) {
    event.preventDefault();
    if (quickComposing.current || !quickTitle.trim() || s.busy || s.pending) return;
    const ok = await quickAddTask(quickTitle, quickOverrides);
    if (ok) {
      setQuickTitle('');
      setQuickPop('');
      requestAnimationFrame(() => quickInput.current?.focus({ preventScroll: true }));
    }
  }
  function openQuickDetails() {
    const draft = quickTitle.trim();
    const overrides = { ...quickOverrides, ...(draft ? { title: draft } : {}) };
    setQuickTitle('');
    setQuickOverrides({});
    setQuickPop('');
    setMenuListsOpen(false);
    void open('task', null, overrides);
  }
  return <>
    {s.undoTask && <div className="planner-list-summary planner-undo">
      <span>{uiText('任务已完成')} · {s.undoTask.title}</span>
      <button disabled={s.busy || Boolean(s.pending)} onClick={() => toggleTask(s.undoTask)}><Undo2 size={14} aria-hidden="true" />{uiText('撤销完成')}</button>
    </div>}
    {(searchOpen || filtered) && <div className="planner-filters">
      <label className="planner-search"><Search size={17} aria-hidden="true" /><span className="planner-sr-only">{uiText('搜索')}</span><input autoFocus={searchOpen && !filtered} placeholder={uiText('搜索任务')} value={s.query} onChange={(e) => set({ query: e.target.value })} /></label>
      <details ref={filters} className="planner-filter-options">
        <summary><SlidersHorizontal size={16} aria-hidden="true" />{uiText('筛选')}{filtered && <span className="planner-filter-dot" aria-hidden="true" />}</summary>
        <div className="planner-filter-fields">
          {!collection && <label>{uiText('清单')}<input value={s.list} onChange={(e) => set({ list: e.target.value })} /></label>}
          <label>{uiText('优先级')}<select value={s.priority} onChange={(e) => set({ priority: e.target.value })}>{options([['', uiText('全部优先级')], ...priorities()])}</select></label>
          <button onClick={clearFilters}><X size={14} aria-hidden="true" />{uiText('清空筛选')}</button>
        </div>
      </details>
    </div>}
    <div className="planner-card corilo-forest-card">
      {!narrow && <div className="planner-quick-add-wrap" ref={quickWrap}>
        <form className="planner-quick-add" aria-label={uiText('快速添加任务')} onSubmit={submitQuickAdd}>
          <Plus size={16} aria-hidden="true" />
          <input
            ref={quickInput}
            type="text"
            maxLength={200}
            aria-label={uiText('快速添加任务')}
            placeholder={uiText('添加任务，回车保存')}
            disabled={s.busy || Boolean(s.pending)}
            value={quickTitle}
            onChange={(e) => setQuickTitle(e.target.value)}
            onCompositionStart={() => { quickComposing.current = true; }}
            onCompositionEnd={() => { quickComposing.current = false; }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === 'Escape') {
                if (quickPop) { e.preventDefault(); setQuickPop(''); }
                else if (quickTitle) { e.preventDefault(); setQuickTitle(''); }
              }
            }}
          />
          {quickOverrides.list && <span className="planner-quick-chip"><span className="planner-list-dot" style={{ '--planner-list-color': plannerListColor(quickOverrides.list) }} />{quickOverrides.list}</span>}
          {effectiveQuick.priority !== 'normal' && <span className="planner-quick-chip" data-priority={effectiveQuick.priority}><Flag size={11} aria-hidden="true" />{uiText(effectiveQuick.priority === 'urgent' ? '紧急' : '高')}</span>}
          <button
            type="button"
            className="planner-icon-button planner-quick-date-btn"
            aria-label={uiText('日期设置')}
            aria-expanded={quickPop === 'date'}
            data-active={Boolean(quickDateLabel) || undefined}
            title={quickDateLabel || uiText('日期设置')}
            disabled={s.busy || Boolean(s.pending)}
            onClick={() => setQuickPop(quickPop === 'date' ? '' : 'date')}
          >
            <CalendarDays size={16} aria-hidden="true" />
            {quickDateLabel && <span>{quickDateLabel}</span>}
          </button>
          <button
            type="button"
            className="planner-icon-button planner-quick-chevron"
            aria-label={uiText('更多')}
            aria-expanded={quickPop === 'menu'}
            data-priority={effectiveQuick.priority !== 'normal' ? effectiveQuick.priority : undefined}
            disabled={s.busy || Boolean(s.pending)}
            onClick={() => { setQuickPop(quickPop === 'menu' ? '' : 'menu'); setMenuListsOpen(false); }}
          >
            <ChevronDown size={15} aria-hidden="true" />
          </button>
        </form>

        {quickPop === 'date' && (
          <div className="planner-quick-popover">
            <PlannerDatePicker
              value={effectiveQuick}
              zone={s.zone}
              onApply={(next) => {
                setQuickOverrides((old) => ({ ...old, ...next }));
                setQuickPop('');
                quickInput.current?.focus({ preventScroll: true });
              }}
              onClear={(cleared) => {
                setQuickOverrides((old) => ({ ...old, ...cleared }));
                setQuickPop('');
                quickInput.current?.focus({ preventScroll: true });
              }}
              onCancel={() => {
                setQuickPop('');
                quickInput.current?.focus({ preventScroll: true });
              }}
            />
          </div>
        )}

        {quickPop === 'menu' && (
          <div className="planner-quick-popover planner-quick-menu" role="dialog" aria-label={uiText('更多')}>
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
                    aria-pressed={effectiveQuick.priority === key}
                    onClick={() => setQuickOverrides((old) => ({ ...old, priority: key }))}
                  >
                    <Flag size={16} aria-hidden="true" />
                  </button>
                ))}
              </div>
            </div>
            <div className="planner-qm-divider" />
            <button
              type="button"
              className="planner-qm-row"
              aria-expanded={menuListsOpen}
              onClick={() => setMenuListsOpen(!menuListsOpen)}
            >
              <ListTodo size={15} aria-hidden="true" />
              <span className="planner-qm-row-text">{effectiveQuick.list || uiText('收集箱')}</span>
              <ChevronRight size={14} className="planner-qm-chevron" aria-hidden="true" />
            </button>
            {menuListsOpen && (
              <div className="planner-qm-lists">
                <button
                  type="button"
                  aria-pressed={!effectiveQuick.list}
                  onClick={() => { setQuickOverrides((old) => ({ ...old, list: '' })); setMenuListsOpen(false); }}
                >
                  {uiText('收集箱')}
                </button>
                {allLists.map((name) => (
                  <button
                    key={name}
                    type="button"
                    aria-pressed={effectiveQuick.list === name}
                    onClick={() => { setQuickOverrides((old) => ({ ...old, list: name })); setMenuListsOpen(false); }}
                  >
                    <span className="planner-list-dot" style={{ '--planner-list-color': plannerListColor(name) }} />
                    {name}
                  </button>
                ))}
              </div>
            )}
            <div className="planner-qm-divider" />
            <button type="button" className="planner-qm-row" aria-label={uiText('新建任务')} onClick={openQuickDetails}>
              <SquarePen size={15} aria-hidden="true" />
              <span className="planner-qm-row-text">{uiText('打开详情填写更多')}</span>
            </button>
          </div>
        )}
      </div>}
      {s.view === 'today' && !filtered && <PlannerAgenda s={s} open={open} />}
      {filtered && <div className="planner-list-summary"><span>{uiText('{count} 项任务', { count: s.total })}</span><button onClick={clearFilters}>{uiText('清空筛选')}</button></div>}
      {!s.items.length && !(collection && s.completedTotal) && <div className="planner-empty"><CheckCheck size={34} strokeWidth={1.3} aria-hidden="true" /><h2>{uiText(filtered ? '没有找到匹配的任务' : '这里还没有任务')}</h2><p>{uiText(filtered ? '试试其他关键词，或清空筛选。' : '记下一件要做的事，慢慢来。')}</p></div>}

      {[...groups].map(([group, items]) => {
        const expanded = !collapsed.has(group);
        const toggle = () => setCollapsed(previous => {
          const next = new Set(previous);
          if (next.has(group)) next.delete(group);
          else next.add(group);
          return next;
        });
        return <section className="planner-task-group" key={group || 'tasks'}>
          {group && <GroupHeading label={group} count={s.counts[group] ?? items.length} expanded={expanded} toggle={toggle} overdue={group === '逾期截止'} />}
          {expanded && <TaskRows {...rowProps} items={items} />}
        </section>;
      })}
      {s.cursor && <button className="planner-load-more" onClick={() => refresh(true)}>{uiText('加载更多任务')}</button>}
      {collection && s.completedTotal > 0 && <section className="planner-completed-group">
        <GroupHeading label="已完成" count={s.completedTotal} expanded={Boolean(s.completedExpanded)} toggle={() => set({ completedExpanded: !s.completedExpanded })} />
        {s.completedExpanded && <TaskRows {...rowProps} items={s.completedItems ?? []} />}
        {s.completedExpanded && s.completedCursor && <button className="planner-load-more" onClick={() => refresh('completed')}>{uiText('加载更多任务')}</button>}
      </section>}
    </div>
  </>;
}
