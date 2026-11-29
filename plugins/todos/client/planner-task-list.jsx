import { uiText, useTodosLocale } from './i18n.mjs';
import React from 'react';
import { Bell, CalendarDays, CalendarPlus, Check, CheckCheck, Flag, ChevronDown, Search, SlidersHorizontal, Undo2, X } from 'lucide-react';
import { options, priorities } from './planner-fields.jsx';
import { plannerDateLabel, plannerListColor } from './planner-present.mjs';
import { usePlannerPopover } from './use-planner-popover.mjs';
import { PlannerAgenda } from './planner-agenda.jsx';

const upcomingReminder = (task) => task.status === 'open' && Boolean(task.reminderAt) && Date.parse(task.reminderAt) > Date.now();

function TaskRows({ items, s, open, toggleTask, showSource }) {
  const language = useTodosLocale();
  return (
    <ul className="planner-task-rows" aria-label={uiText('待办列表')}>
      {items.map((task) => <li key={task.id} data-status={task.status} data-priority={task.priority} data-selected={s.editor?.item?.id === task.id || undefined}>
        <button className="planner-task-check" role="checkbox" aria-checked={task.status === 'done'} aria-label={uiText(task.status === 'open' ? '完成：{title}' : '恢复：{title}', { title: task.title })} disabled={s.busy || Boolean(s.pending)} onClick={() => toggleTask(task)}>
          {task.status === 'done' ? <Check size={13} aria-hidden="true" /> : task.status === 'cancelled' ? <Undo2 size={13} aria-hidden="true" /> : null}
        </button>
        <button className="planner-task-open" aria-label={task.title} onClick={() => open('task', task)}>
          <span className="planner-task-copy"><span className="planner-task-title">{task.title}</span>
            {task.body.trim() && <span className="planner-task-preview">{task.body.trimStart().split('\n', 1)[0].slice(0, 160)}</span>}
            {(showSource || task.completedAt || task.plannedDate || task.due || task.priority !== 'normal' || upcomingReminder(task)) && <span className="planner-task-meta">
              {showSource && <span className="planner-task-list-name" style={{ '--planner-list-color': plannerListColor(task.list) }}><span className="planner-list-dot" aria-hidden="true" />{task.list || uiText('收集箱')}</span>}
              {task.completedAt && <span>{uiText('已完成')} <time dateTime={task.completedAt}>{plannerDateLabel(task.completedAt, language, s.zone)}</time></span>}
              {task.plannedDate && <span><CalendarDays size={12} aria-hidden="true" /><time dateTime={task.plannedDate} title={task.plannedDate}>{plannerDateLabel(task.plannedDate, language, s.zone)}</time></span>}
              {task.due && <span data-overdue={(task.status === 'open' && task.classification.overdue) || undefined}>{uiText('截止')} <time dateTime={task.due.date ?? task.due.at} title={`${task.due.date ?? task.due.at} · ${task.due.timeZone}`}>{plannerDateLabel(task.due.date ?? task.due.at, language, s.zone)}</time></span>}
              {upcomingReminder(task) && <span className="planner-task-reminder" title={uiText('提醒')}><Bell size={12} aria-hidden="true" /><time dateTime={task.reminderAt}>{plannerDateLabel(task.reminderAt, language, s.zone)}</time></span>}
              {task.priority !== 'normal' && <span className="planner-priority"><Flag size={12} aria-hidden="true" />{uiText(task.priority === 'urgent' ? '紧急' : '高')}</span>}
            </span>}
          </span>
        </button>
        {task.status === 'open' && <button className="planner-schedule-button" aria-label={uiText('安排时间')} title={uiText('安排时间')} onClick={() => open('event', null, { title: task.title, taskId: task.id })}><CalendarPlus size={17} aria-hidden="true" /><span>{uiText('安排时间')}</span></button>}
      </li>)}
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

export function PlannerTaskList({ s, set, open, refresh, toggleTask }) {
  const filters = usePlannerPopover();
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
    if (!s.undoTask) return;
    const id = setTimeout(() => set({ undoTask: null }), 7000);
    return () => clearTimeout(id);
  }, [s.undoTask, set]);
  return <>
    {s.undoTask && <div className="planner-list-summary planner-undo">
      <span>{uiText('任务已完成')} · {s.undoTask.title}</span>
      <button disabled={s.busy || Boolean(s.pending)} onClick={() => toggleTask(s.undoTask)}><Undo2 size={14} aria-hidden="true" />{uiText('撤销完成')}</button>
    </div>}
    <div className="planner-filters">
      <label className="planner-search"><Search size={17} aria-hidden="true" /><span className="planner-sr-only">{uiText('搜索')}</span><input placeholder={uiText('搜索任务')} value={s.query} onChange={(e) => set({ query: e.target.value })} /></label>
      <details ref={filters} className="planner-filter-options">
        <summary><SlidersHorizontal size={16} aria-hidden="true" />{uiText('筛选')}{filtered && <span className="planner-filter-dot" aria-hidden="true" />}</summary>
        <div className="planner-filter-fields">
          {!collection && <label>{uiText('清单')}<input value={s.list} onChange={(e) => set({ list: e.target.value })} /></label>}
          <label>{uiText('优先级')}<select value={s.priority} onChange={(e) => set({ priority: e.target.value })}>{options([['', uiText('全部优先级')], ...priorities()])}</select></label>
          <button onClick={clearFilters}><X size={14} aria-hidden="true" />{uiText('清空筛选')}</button>
        </div>
      </details>
    </div>
    <div className="planner-card corilo-forest-card">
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
