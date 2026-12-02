import { uiText, useTodosLocale } from './i18n.mjs';
import React from 'react';
import { Bell, CalendarDays, CalendarPlus, Check, CheckCheck, ChevronDown, ChevronRight, Clock, Flag, ListTodo, Moon, Plus, Search, SlidersHorizontal, Sparkles, Sun, Sunrise, Trash2, Undo2, X } from 'lucide-react';
import { options, priorities } from './planner-fields.jsx';
import { plannerRelativeDateLabel, resolveListColor } from './planner-present.mjs';
import { newTaskDefaults } from './planner-defaults.mjs';
import { Temporal } from './planner-dates.mjs';
import { parseSmartDate } from './planner-smart-date.mjs';
import { groupAndSortTasks, sortTasks } from './planner-task-order.mjs';
import { usePlannerPopover } from './use-planner-popover.mjs';
import { PlannerDatePicker, extractStartDate, formatTimeRange } from './planner-date-picker.jsx';

const upcomingReminder = (task) => task.status === 'open' && Boolean(task.reminderAt) && Date.parse(task.reminderAt) > Date.now();

function TaskRows({ items, s, open, toggleTask, showSource, narrow, sortBy, onContextMenuTask, alreadySorted = false }) {
  const language = useTodosLocale();
  const hideTodayDate = s.view === 'today';
  const ordered = alreadySorted ? items : sortTasks(items, sortBy, s.zone);
  const listById = new Map((s.summary?.lists ?? []).map((l) => [l.id, l]));
  return (
    <ul className="planner-task-rows" aria-label={uiText('待办列表')}>
      {ordered.map((task) => {
        const startDate = extractStartDate(task, s.zone);
        const timeRange = formatTimeRange(task, s.zone);
        const showDate = Boolean(startDate) && !(hideTodayDate && task.classification?.group === '今日安排');
        const hasMeta = Boolean(showSource || task.completedAt || showDate || timeRange || task.priority !== 'normal' || upcomingReminder(task));
        const listObj = task.listId ? listById.get(task.listId) : null;
        return (
          <li
            key={task.id}
            data-task-id={task.id}
            data-status={task.status}
            data-priority={task.priority}
            data-selected={s.editor?.item?.id === task.id || undefined}
            draggable={!narrow}
            onDragStart={(e) => {
              e.dataTransfer.setData('application/x-corilo-task', JSON.stringify({ id: task.id }));
              e.dataTransfer.effectAllowed = 'move';
            }}
            onContextMenu={(e) => {
              if (narrow || !onContextMenuTask) return;
              e.preventDefault();
              onContextMenuTask(task, e.clientX, e.clientY);
            }}
          >
            <button
              className="planner-task-check"
              role="checkbox"
              aria-checked={task.status === 'done'}
              aria-label={uiText(task.status === 'open' ? '完成：{title}' : '恢复：{title}', { title: task.title })}
              onClick={() => toggleTask(task)}
            >
              {task.status === 'done' ? <Check size={13} aria-hidden="true" /> : null}
            </button>
            <button className="planner-task-open" aria-label={task.title} onClick={() => open('task', task)}>
              <span className="planner-task-copy">
                <span className="planner-task-title">{task.title}</span>
                {task.body.trim() && <span className="planner-task-preview">{task.body.trimStart().split('\n', 1)[0].slice(0, 160)}</span>}
                {hasMeta && (
                  <span className="planner-task-meta">
                    {showSource && (
                      <span className="planner-task-list-name" style={{ '--planner-list-color': resolveListColor(task.listName || '', listObj?.color) }}>
                        <span className="planner-list-dot" aria-hidden="true" />
                        {task.listName || uiText('收集箱')}
                      </span>
                    )}
                    {task.completedAt && (
                      <span>
                        {uiText('已完成')}{' '}
                        <time dateTime={task.completedAt}>{plannerRelativeDateLabel(task.completedAt, language, s.zone)}</time>
                      </span>
                    )}
                    {timeRange && (
                      <span>
                        <Clock size={12} aria-hidden="true" />
                        {timeRange}
                      </span>
                    )}
                    {showDate && (
                      <span data-overdue={(task.status === 'open' && task.classification?.overdue) || undefined}>
                        <CalendarDays size={12} aria-hidden="true" />
                        <time dateTime={startDate} title={startDate}>{plannerRelativeDateLabel(startDate, language, s.zone)}</time>
                      </span>
                    )}
                    {upcomingReminder(task) && (
                      <span className="planner-task-reminder" title={uiText('提醒')}>
                        <Bell size={12} aria-hidden="true" />
                        <time dateTime={task.reminderAt}>{plannerRelativeDateLabel(task.reminderAt, language, s.zone)}</time>
                      </span>
                    )}
                    {task.priority !== 'normal' && (
                      <span className="planner-priority">
                        <Flag size={12} aria-hidden="true" />
                        {uiText(task.priority === 'urgent' ? '紧急' : '高')}
                      </span>
                    )}
                  </span>
                )}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function GroupHeading({ label, count, expanded, toggle, overdue }) {
  return (
    <h2 className="planner-group-heading" data-overdue={overdue || undefined}>
      <button type="button" aria-expanded={expanded} onClick={toggle}>
        {uiText(label)}<small>{count}</small><ChevronDown size={14} aria-hidden="true" />
      </button>
    </h2>
  );
}

export function PlannerTaskList({
  s,
  set,
  open,
  toggleTask,
  quickAddTask,
  quickUpdateTask,
  restoreDeletedTask,
  narrow = false,
  searchOpen = false,
  sortBy = 'default',
  collapsed: externalCollapsed = null,
  setCollapsed: externalSetCollapsed = null,
  onCloseSearch = null,
}) {
  const language = useTodosLocale();
  const filters = usePlannerPopover();
  const quickWrap = React.useRef(null);
  const quickInput = React.useRef(null);
  const quickComposing = React.useRef(false);
  const ctxRef = React.useRef(null);
  const [quickTitle, setQuickTitle] = React.useState('');
  const [quickOverrides, setQuickOverrides] = React.useState({});
  const [ignoredSmartText, setIgnoredSmartText] = React.useState('');
  const [quickPop, setQuickPop] = React.useState(''); // '' | 'date' | 'menu'
  const [menuListsOpen, setMenuListsOpen] = React.useState(false);
  const [localCollapsed, setLocalCollapsed] = React.useState(() => new Set());
  const collapsed = externalCollapsed ?? localCollapsed;
  const setCollapsed = externalSetCollapsed ?? setLocalCollapsed;
  const [ctxMenu, setCtxMenu] = React.useState(null); // { task, x, y }
  const [ctxListsOpen, setCtxListsOpen] = React.useState(false);

  const lists = s.summary?.lists ?? [];
  const listView = s.view === 'all' && Boolean(s.listId);
  const collection = listView || s.view === 'inbox';
  const filtered = Boolean(s.query || s.priority);
  const clearFilters = () => set({ query: '', priority: '' });

  const rowProps = {
    s,
    open,
    toggleTask,
    showSource: !collection,
    narrow,
    sortBy,
    onContextMenuTask: (task, x, y) => {
      const clampedX = Math.max(8, Math.min(x, window.innerWidth - 236));
      const clampedY = Math.max(8, Math.min(y, window.innerHeight - 280));
      setCtxListsOpen(false);
      setCtxMenu({ task, x: clampedX, y: clampedY });
    },
  };

  const groups = groupAndSortTasks(s.items, s.view, sortBy, s.zone);

  React.useEffect(() => {
    setQuickOverrides({});
    setIgnoredSmartText('');
    setQuickPop('');
    setMenuListsOpen(false);
    setCtxMenu(null);
  }, [s.view, s.listId]);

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
    if (!ctxMenu) return;
    requestAnimationFrame(() => {
      ctxRef.current?.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
    });
    function onPointerDown(e) {
      if (ctxRef.current && !ctxRef.current.contains(e.target)) setCtxMenu(null);
    }
    function onKeyDown(e) {
      if (e.key === 'Escape') { e.preventDefault(); setCtxMenu(null); }
    }
    const onScroll = (e) => {
      if (!ctxRef.current?.contains(e.target)) setCtxMenu(null);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [ctxMenu]);

  React.useEffect(() => {
    if (!s.undoTask) return;
    const id = setTimeout(() => set({ undoTask: null }), 7000);
    return () => clearTimeout(id);
  }, [s.undoTask, set]);

  React.useEffect(() => {
    if (!s.undoDeletedTask) return;
    const id = setTimeout(() => set({ undoDeletedTask: null }), 7000);
    return () => clearTimeout(id);
  }, [s.undoDeletedTask, set]);

  const manualDate = Object.prototype.hasOwnProperty.call(quickOverrides, 'startAt');
  const rawSmartMatch = !manualDate ? parseSmartDate(quickTitle, s.zone) : null;
  React.useEffect(() => {
    if (!rawSmartMatch && ignoredSmartText) setIgnoredSmartText('');
  }, [rawSmartMatch, ignoredSmartText]);
  const smartMatch = rawSmartMatch && rawSmartMatch.matchedText !== ignoredSmartText ? rawSmartMatch : null;

  const effectiveQuick = {
    startAt: null,
    endAt: null,
    allDay: true,
    priority: 'normal',
    listId: null,
    reminderAt: null,
    ...newTaskDefaults({ view: s.view, listId: s.listId, zone: s.zone }),
    ...(smartMatch ? { startAt: smartMatch.plannedDate, endAt: null, allDay: true, ...(smartMatch.reminderAt ? { reminderAt: smartMatch.reminderAt } : {}) } : {}),
    ...quickOverrides,
  };
  const quickStartDate = extractStartDate(effectiveQuick, s.zone);
  const quickTimeRange = formatTimeRange(effectiveQuick, s.zone);
  const quickDateLabel = [quickStartDate ? plannerRelativeDateLabel(quickStartDate, language, s.zone) : '', quickTimeRange].filter(Boolean).join(' ');
  const quickListObj = lists.find((l) => l.id === effectiveQuick.listId);

  async function submitQuickAdd(event) {
    event.preventDefault();
    if (quickComposing.current || !quickTitle.trim()) return;
    const finalTitle = smartMatch ? smartMatch.cleanTitle : quickTitle;
    const finalOverrides = {
      ...(smartMatch ? { startAt: smartMatch.plannedDate, endAt: null, allDay: true, ...(smartMatch.reminderAt ? { reminderAt: smartMatch.reminderAt } : {}) } : {}),
      ...quickOverrides,
    };
    const ok = await quickAddTask(finalTitle, finalOverrides);
    if (ok) {
      setQuickTitle('');
      setQuickOverrides({});
      setIgnoredSmartText('');
      setQuickPop('');
      setMenuListsOpen(false);
    }
  }

  return (
    <>
      {s.undoTask && (
        <div className="planner-list-summary planner-undo">
          <span>{uiText('任务已完成')} · {s.undoTask.title}</span>
          <button onClick={() => toggleTask(s.undoTask)}>
            <Undo2 size={14} aria-hidden="true" />{uiText('撤销完成')}
          </button>
        </div>
      )}
      {s.undoDeletedTask && (
        <div className="planner-list-summary planner-undo">
          <span>{uiText('任务已删除')} · {s.undoDeletedTask.title}</span>
          <button onClick={() => void restoreDeletedTask?.(s.undoDeletedTask)}>
            <Undo2 size={14} aria-hidden="true" />{uiText('撤销删除')}
          </button>
        </div>
      )}
      {(searchOpen || filtered) && (
        <div className="planner-filters">
          <label className="planner-search">
            <Search size={17} aria-hidden="true" />
            <span className="planner-sr-only">{uiText('搜索')}</span>
            <input
              autoFocus={searchOpen && !filtered}
              placeholder={uiText('搜索任务')}
              value={s.query}
              onChange={(e) => set({ query: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                  e.preventDefault();
                  e.stopPropagation();
                  onCloseSearch?.();
                }
              }}
            />
          </label>
          <details ref={filters} className="planner-filter-options">
            <summary>
              <SlidersHorizontal size={16} aria-hidden="true" />
              {uiText('筛选')}
              {filtered && <span className="planner-filter-dot" aria-hidden="true" />}
            </summary>
            <div className="planner-filter-fields">
              <label>
                {uiText('优先级')}
                <select value={s.priority} onChange={(e) => set({ priority: e.target.value })}>
                  {options([['', uiText('全部优先级')], ...priorities()])}
                </select>
              </label>
              <button onClick={clearFilters}><X size={14} aria-hidden="true" />{uiText('清空筛选')}</button>
            </div>
          </details>
        </div>
      )}
      <div className="planner-card corilo-forest-card">
        {!narrow && (
          <div className="planner-quick-add-wrap" ref={quickWrap}>
            <form className="planner-quick-add" aria-label={uiText('快速添加任务')} onSubmit={submitQuickAdd}>
              <Plus size={16} aria-hidden="true" />
              <input
                ref={quickInput}
                type="text"
                maxLength={200}
                aria-label={uiText('快速添加任务')}
                placeholder={uiText('添加任务，回车保存')}
                value={quickTitle}
                onChange={(e) => {
                  const next = e.target.value;
                  setQuickTitle(next);
                  if (!next.trim() && ignoredSmartText) setIgnoredSmartText('');
                }}
                onCompositionStart={() => { quickComposing.current = true; }}
                onCompositionEnd={() => { quickComposing.current = false; }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === 'Escape') {
                    if (quickPop) { e.preventDefault(); setQuickPop(''); }
                    else if (quickTitle) { e.preventDefault(); setQuickTitle(''); setIgnoredSmartText(''); }
                  }
                }}
              />
              {smartMatch && (
                <button type="button" className="planner-quick-chip planner-smart-chip" title={smartMatch.matchedText} onClick={() => setIgnoredSmartText(smartMatch.matchedText)}>
                  <Sparkles size={11} aria-hidden="true" />{smartMatch.matchedText}<X size={10} aria-hidden="true" />
                </button>
              )}
              {quickOverrides.listId && quickListObj && (
                <span className="planner-quick-chip">
                  <span className="planner-list-dot" style={{ '--planner-list-color': resolveListColor(quickListObj.name, quickListObj.color) }} />
                  {quickListObj.name}
                </span>
              )}
              {effectiveQuick.priority !== 'normal' && (
                <span className="planner-quick-chip" data-priority={effectiveQuick.priority}>
                  <Flag size={11} aria-hidden="true" />{uiText(effectiveQuick.priority === 'urgent' ? '紧急' : '高')}
                </span>
              )}
              <button
                type="button"
                className="planner-icon-button planner-quick-date-btn"
                aria-label={uiText('日期设置')}
                aria-expanded={quickPop === 'date'}
                data-active={Boolean(quickDateLabel && !smartMatch) || undefined}
                title={quickDateLabel || uiText('日期设置')}
                onClick={() => setQuickPop(quickPop === 'date' ? '' : 'date')}
              >
                <CalendarDays size={16} aria-hidden="true" />
                {quickDateLabel && !smartMatch && <span>{quickDateLabel}</span>}
              </button>
              <button
                type="button"
                className="planner-icon-button planner-quick-chevron"
                aria-label={uiText('更多')}
                aria-expanded={quickPop === 'menu'}
                data-priority={effectiveQuick.priority !== 'normal' ? effectiveQuick.priority : undefined}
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
              <div
                className="planner-quick-popover planner-quick-menu"
                role="dialog"
                aria-label={uiText('更多')}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    setQuickPop('');
                    setMenuListsOpen(false);
                    quickInput.current?.focus({ preventScroll: true });
                  }
                }}
              >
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
                <button type="button" className="planner-qm-row" aria-expanded={menuListsOpen} onClick={() => setMenuListsOpen(!menuListsOpen)}>
                  <ListTodo size={15} aria-hidden="true" />
                  <span className="planner-qm-row-text">{quickListObj?.name || uiText('收集箱')}</span>
                  <ChevronRight size={14} className="planner-qm-chevron" aria-hidden="true" />
                </button>
                {menuListsOpen && (
                  <div className="planner-qm-lists">
                    <button type="button" aria-pressed={!effectiveQuick.listId} onClick={() => { setQuickOverrides((old) => ({ ...old, listId: null })); setMenuListsOpen(false); }}>
                      {uiText('收集箱')}
                    </button>
                    {lists.map((l) => (
                      <button key={l.id} type="button" aria-pressed={effectiveQuick.listId === l.id} onClick={() => { setQuickOverrides((old) => ({ ...old, listId: l.id })); setMenuListsOpen(false); }}>
                        <span className="planner-list-dot" style={{ '--planner-list-color': resolveListColor(l.name, l.color) }} />
                        {l.name}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {filtered && (
          <div className="planner-list-summary">
            <span>{uiText('{count} 项任务', { count: s.total })}</span>
            <button onClick={clearFilters}>{uiText('清空筛选')}</button>
          </div>
        )}
        {!s.items.length && !(collection && s.completedTotal) && (
          <div className="planner-empty">
            <CheckCheck size={34} strokeWidth={1.3} aria-hidden="true" />
            <h2>{uiText(filtered ? '没有找到匹配的任务' : '这里还没有任务')}</h2>
            <p>{uiText(filtered ? '试试其他关键词，或清空筛选。' : '记下一件要做的事，慢慢来。')}</p>
          </div>
        )}

        {[...groups].map(([group, items]) => {
          const expanded = !collapsed.has(group);
          const toggle = () => setCollapsed(previous => {
            const next = new Set(previous);
            if (next.has(group)) next.delete(group);
            else next.add(group);
            return next;
          });
          return (
            <section className="planner-task-group" key={group || 'tasks'}>
              {group && <GroupHeading label={group} count={s.counts[group] ?? items.length} expanded={expanded} toggle={toggle} overdue={group === '逾期截止'} />}
              {expanded && <TaskRows {...rowProps} items={items} alreadySorted />}
            </section>
          );
        })}

        {collection && s.completedTotal > 0 && (
          <section className="planner-completed-group">
            <GroupHeading label="已完成" count={s.completedTotal} expanded={Boolean(s.completedExpanded)} toggle={() => set({ completedExpanded: !s.completedExpanded })} />
            {s.completedExpanded && <TaskRows {...rowProps} items={s.completedItems ?? []} />}
          </section>
        )}
      </div>

      {ctxMenu && (() => {
        const { task, x, y } = ctxMenu;
        const today = Temporal.Now.plainDateISO(s.zone);
        const todayIso = today.toString();
        const tomorrowIso = today.add({ days: 1 }).toString();
        const nextWeekIso = today.add({ days: 7 }).toString();
        const curDate = extractStartDate(task, s.zone);
        const apply = (patch) => {
          setCtxMenu(null);
          void quickUpdateTask?.(task, patch);
        };
        return (
          <div ref={ctxRef} className="planner-context-menu" role="menu" style={{ left: `${x}px`, top: `${y}px` }}>
            <div className="planner-qm-section">
              <div className="planner-qm-label">{uiText('日期')}</div>
              <div className="planner-dp-shortcuts">
                <button type="button" role="menuitem" title={uiText('今天')} aria-label={uiText('今天')} data-active={curDate === todayIso || undefined} onClick={() => apply({ startAt: todayIso, endAt: null, allDay: true })}>
                  <Sun size={16} aria-hidden="true" />
                </button>
                <button type="button" role="menuitem" title={uiText('明天')} aria-label={uiText('明天')} data-active={curDate === tomorrowIso || undefined} onClick={() => apply({ startAt: tomorrowIso, endAt: null, allDay: true })}>
                  <Sunrise size={16} aria-hidden="true" />
                </button>
                <button type="button" role="menuitem" title={uiText('下周')} aria-label={uiText('下周')} data-active={curDate === nextWeekIso || undefined} onClick={() => apply({ startAt: nextWeekIso, endAt: null, allDay: true })}>
                  <CalendarPlus size={16} aria-hidden="true" />
                </button>
                <button type="button" role="menuitem" title={uiText('无日期')} aria-label={uiText('无日期')} data-active={!curDate || undefined} onClick={() => apply({ startAt: null, endAt: null, allDay: true })}>
                  <Moon size={15} aria-hidden="true" />
                </button>
              </div>
            </div>
            <div className="planner-qm-section">
              <div className="planner-qm-label">{uiText('优先级')}</div>
              <div className="planner-qm-flags">
                {[['urgent', '紧急'], ['high', '高'], ['normal', '普通']].map(([key, label]) => (
                  <button key={key} type="button" role="menuitemradio" data-priority={key} aria-label={uiText(label)} title={uiText(label)} aria-checked={task.priority === key} onClick={() => apply({ priority: key })}>
                    <Flag size={15} aria-hidden="true" />
                  </button>
                ))}
              </div>
            </div>
            <div className="planner-qm-divider" />
            <button type="button" role="menuitem" className="planner-qm-row" aria-expanded={ctxListsOpen} onClick={() => setCtxListsOpen(!ctxListsOpen)}>
              <ListTodo size={15} aria-hidden="true" />
              <span className="planner-qm-row-text">{uiText('移动到清单')}</span>
              <ChevronRight size={14} className="planner-qm-chevron" aria-hidden="true" />
            </button>
            {ctxListsOpen && (
              <div className="planner-qm-lists">
                <button type="button" role="menuitemradio" aria-checked={!task.listId} onClick={() => apply({ listId: null })}>{uiText('收集箱')}</button>
                {lists.map((l) => (
                  <button key={l.id} type="button" role="menuitemradio" aria-checked={task.listId === l.id} onClick={() => apply({ listId: l.id })}>
                    <span className="planner-list-dot" style={{ '--planner-list-color': resolveListColor(l.name, l.color) }} />
                    {l.name}
                  </button>
                ))}
              </div>
            )}
            <div className="planner-qm-divider" />
            <button type="button" role="menuitem" className="planner-qm-row planner-overflow-danger" onClick={() => apply({ deletedAt: new Date().toISOString() })}>
              <Trash2 size={15} aria-hidden="true" />
              <span className="planner-qm-row-text">{uiText('删除任务')}</span>
            </button>
          </div>
        );
      })()}
    </>
  );
}
