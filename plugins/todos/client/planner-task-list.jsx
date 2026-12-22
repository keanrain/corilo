import { uiText, useTodosLocale } from './i18n.mjs';
import React from 'react';
import { Bell, CalendarDays, CalendarPlus, Check, CheckCheck, ChevronDown, ChevronRight, Copy, CornerDownLeft, Ellipsis, Flag, ListTodo, Moon, Plus, RotateCcw, Sparkles, Sun, Sunrise, Trash2, X } from 'lucide-react';
import { isTaskOverdue, plannerFutureGroupHeading, plannerRelativeDateLabel, resolveListColor } from './planner-present.mjs';
import { newTaskDefaults } from './planner-defaults.mjs';
import { Temporal } from './planner-dates.mjs';
import { parseSmartDate } from './planner-smart-date.mjs';
import { groupAndSortTasks, sortTasks } from './planner-task-order.mjs';
import { PlannerDatePicker, extractStartDate, formatTimeRange } from './planner-date-picker.jsx';

const EMPTY_COPY = {
  today: ['今天还没有任务', '试试输入「今天下午3点 交报告」。'],
  future: ['未来还没有安排', '试试输入「明天上午10点 开会」。'],
  inbox: ['收集箱是空的', '试试添加「买咖啡豆」，稍后再安排时间。'],
  done: ['还没有已完成任务', '回看已经完成的事。'],
  trash: ['回收站是空的', '已删除的任务会暂留在这里。'],
  default: ['这里还没有任务', '试试输入「明天下午3点 取快递」。'],
};

function TaskRows({
  items,
  s,
  open,
  toggleTask,
  quickUpdateTask,
  showSource,
  narrow,
  sortBy,
  onContextMenuTask,
  alreadySorted = false,
  todayIso,
  canReorder = false,
  dragTaskId = '',
  dropTarget = null,
  onDragStartTask = null,
  onDragOverTask = null,
  onDragLeaveTask = null,
  onDropTask = null,
  onDragEndTask = null,
}) {
  const language = useTodosLocale();
  const rowId = React.useId();
  const hideRowDate = (task) =>
    (s.view === 'today' && task.classification?.group === '今日安排') || s.view === 'future';
  const ordered = alreadySorted ? items : sortTasks(items, sortBy, s.zone);
  const listById = new Map((s.summary?.lists ?? []).map((l) => [l.id, l]));
  return (
    <ul className="planner-task-rows" aria-label={uiText('待办列表')}>
      {ordered.map((task) => {
        const startDate = extractStartDate(task, s.zone);
        const timeRange = formatTimeRange(task, s.zone);
        const overdue = !task.completedAt && isTaskOverdue(task, s.zone);
        const showDate = Boolean(startDate) && !hideRowDate(task);
        const dateLabel = showDate ? plannerRelativeDateLabel(startDate, language, s.zone) : '';
        const timeText = [dateLabel, timeRange].filter(Boolean).join(' ')
          || (task.completedAt ? plannerRelativeDateLabel(task.completedAt, language, s.zone) : '');
        const timeAttr = (showDate ? startDate : '') || task.startAt || task.completedAt || '';
        const hasMeta = Boolean(showSource || timeText || task.reminderAt);
        const metaId = hasMeta ? `${rowId}-meta-${task.id}` : undefined;
        const listObj = task.listId ? listById.get(task.listId) : null;
        const showMoveToday = task.status === 'open' && (overdue || !(task.allDay && task.startAt === todayIso && !task.endAt)) && !(s.view === 'today' && !overdue);
        const dropPos = dropTarget?.id === task.id ? dropTarget.pos : undefined;
        return (
          <li
            key={task.id}
            data-task-id={task.id}
            data-status={task.status}
            data-priority={task.priority}
            data-selected={s.editor?.item?.id === task.id || undefined}
            data-dragging={dragTaskId === task.id || undefined}
            data-drop-position={dropPos}
            draggable={!narrow}
            onDragStart={(e) => {
              e.dataTransfer.setData('application/x-corilo-task', JSON.stringify({ id: task.id }));
              e.dataTransfer.effectAllowed = 'move';
              onDragStartTask?.(task.id);
            }}
            onDragOver={(e) => {
              if (!canReorder || !dragTaskId || dragTaskId === task.id) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              const rect = e.currentTarget.getBoundingClientRect();
              const pos = e.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
              onDragOverTask?.(task.id, pos);
            }}
            onDragLeave={(e) => {
              if (!canReorder) return;
              if (!e.currentTarget.contains(e.relatedTarget)) onDragLeaveTask?.(task.id);
            }}
            onDrop={(e) => {
              if (!canReorder || !dragTaskId || dragTaskId === task.id) return;
              e.preventDefault();
              onDropTask?.(task.id);
            }}
            onDragEnd={() => onDragEndTask?.()}
            onContextMenu={(e) => {
              if (narrow || !onContextMenuTask) return;
              e.preventDefault();
              onContextMenuTask(task, e.clientX, e.clientY, e.currentTarget.querySelector('.planner-task-open'));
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
            <button
              className="planner-task-open"
              aria-label={task.title}
              aria-describedby={metaId}
              onClick={() => open('task', task)}
            >
              <span className="planner-task-title" title={task.title}>{task.title}</span>
              {hasMeta && (
                <span className="planner-task-meta" id={metaId}>
                  {showSource && (
                    <span className="planner-task-list-name" title={task.listName} style={{ '--planner-list-color': resolveListColor(task.listName || '', listObj?.color) }}>
                      <span className="planner-list-dot" aria-hidden="true" />
                      <span>{task.listName || uiText('收集箱')}</span>
                    </span>
                  )}
                  {timeText && (
                    <time className="planner-task-time" dateTime={timeAttr} title={startDate || undefined} data-overdue={overdue || undefined}>
                      {overdue && <span className="planner-sr-only">{uiText('逾期截止')} </span>}
                      {timeText}
                    </time>
                  )}
                  {task.reminderAt && (
                    <span className="planner-task-bell" title={uiText('提醒')}>
                      <Bell size={12} aria-hidden="true" />
                      <span className="planner-sr-only">{uiText('提醒')}</span>
                    </span>
                  )}
                </span>
              )}
            </button>
            {!narrow && (
              <div className="planner-row-actions">
                {showMoveToday && (
                  <button
                    type="button"
                    className="planner-icon-button"
                    title={uiText('移到今天')}
                    aria-label={uiText('移到今天')}
                    onClick={(e) => {
                      e.stopPropagation();
                      void quickUpdateTask?.(task, { startAt: todayIso, endAt: null, allDay: true });
                    }}
                  >
                    <Sun size={15} aria-hidden="true" />
                  </button>
                )}
                {onContextMenuTask && (
                  <button
                    type="button"
                    className="planner-icon-button"
                    title={uiText('更多')}
                    aria-label={uiText('更多操作')}
                    onClick={(e) => {
                      e.stopPropagation();
                      const rect = e.currentTarget.getBoundingClientRect();
                      onContextMenuTask(task, rect.right - 224, rect.bottom + 4, e.currentTarget, e.detail === 0);
                    }}
                  >
                    <Ellipsis size={15} aria-hidden="true" />
                  </button>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function TrashRows({ items, s, restoreDeletedTask, onRequestPurge }) {
  const language = useTodosLocale();
  const listById = new Map((s.summary?.lists ?? []).map((l) => [l.id, l]));
  return (
    <ul className="planner-task-rows planner-trash-rows" aria-label={uiText('回收站')}>
      {items.map((task) => {
        const listObj = task.listId ? listById.get(task.listId) : null;
        return (
          <li key={task.id} data-task-id={task.id}>
            <div className="planner-trash-copy">
              <span className="planner-task-title" title={task.title}>{task.title}</span>
              <span className="planner-task-meta">
                {task.listName && (
                  <span className="planner-task-list-name" title={task.listName} style={{ '--planner-list-color': resolveListColor(task.listName, listObj?.color) }}>
                    <span className="planner-list-dot" aria-hidden="true" />
                    <span>{task.listName}</span>
                  </span>
                )}
                {task.deletedAt && (
                  <span>
                    {uiText('删除于')}{' '}
                    <time dateTime={task.deletedAt}>{plannerRelativeDateLabel(task.deletedAt, language, s.zone)}</time>
                  </span>
                )}
              </span>
            </div>
            <div className="planner-trash-actions">
              <button type="button" onClick={() => void restoreDeletedTask?.(task)}>
                <RotateCcw size={13} aria-hidden="true" />
                {uiText('恢复')}
              </button>
              <button type="button" className="planner-overflow-danger" onClick={() => void onRequestPurge?.(task)}>
                <Trash2 size={13} aria-hidden="true" />
                {uiText('彻底删除')}
              </button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function GroupHeading({ label, count, expanded, toggle, overdue, action = null }) {
  return (
    <h2 className="planner-group-heading" data-overdue={overdue || undefined}>
      <button type="button" aria-expanded={expanded} onClick={toggle}>
        {label}<small>{count}</small><ChevronDown size={14} aria-hidden="true" />
      </button>
      {action}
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
  duplicateTask,
  reorderVisibleTasks,
  rescheduleAllOverdue,
  onRequestPurge,
  narrow = false,
  sortBy = 'default',
  collapsed: externalCollapsed = null,
  setCollapsed: externalSetCollapsed = null,
}) {
  const language = useTodosLocale();
  const quickWrap = React.useRef(null);
  const quickInput = React.useRef(null);
  const quickTrigger = React.useRef(null);
  const quickKeyboard = React.useRef(false);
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
  const [dragTaskId, setDragTaskId] = React.useState('');
  const [dropTarget, setDropTarget] = React.useState(null); // { id, pos }
  const [showSkeleton, setShowSkeleton] = React.useState(false);

  const lists = s.summary?.lists ?? [];
  const listView = s.view === 'all' && Boolean(s.listId);
  const collection = listView || s.view === 'inbox';
  const filtered = Boolean(s.query || s.priority);
  const isTrash = s.view === 'trash';
  const isDone = s.view === 'done';
  const canQuickAdd = !narrow && !isTrash && !isDone;
  const canReorder = !narrow && sortBy === 'default' && (s.view === 'inbox' || s.view === 'all') && !filtered;
  const todayIso = Temporal.Now.plainDateISO(s.zone || 'UTC').toString();
  const clearFilters = () => set({ query: '', priority: '' });

  React.useEffect(() => {
    const needsWait = s.loading && !s.items.length && !(collection && s.completedTotal);
    if (!needsWait) {
      setShowSkeleton(false);
      return;
    }
    const timer = setTimeout(() => setShowSkeleton(true), 250);
    return () => clearTimeout(timer);
  }, [s.loading, s.items.length, collection, s.completedTotal]);

  const handleReorderDrop = (targetTaskId) => {
    if (!dragTaskId || !dropTarget || dropTarget.id !== targetTaskId) return;
    const ids = s.items.map((t) => t.id).filter((id) => id !== dragTaskId);
    const targetIdx = ids.indexOf(targetTaskId);
    if (targetIdx === -1) return;
    const insertIdx = dropTarget.pos === 'before' ? targetIdx : targetIdx + 1;
    ids.splice(insertIdx, 0, dragTaskId);
    setDragTaskId('');
    setDropTarget(null);
    void reorderVisibleTasks?.(ids);
  };

  const rowProps = {
    s,
    open,
    toggleTask,
    quickUpdateTask,
    showSource: !collection,
    narrow,
    sortBy,
    todayIso,
    canReorder,
    dragTaskId,
    dropTarget,
    onDragStartTask: (id) => setDragTaskId(id),
    onDragOverTask: (id, pos) => setDropTarget((old) => (old?.id === id && old?.pos === pos ? old : { id, pos })),
    onDragLeaveTask: (id) => setDropTarget((old) => (old?.id === id ? null : old)),
    onDropTask: handleReorderDrop,
    onDragEndTask: () => { setDragTaskId(''); setDropTarget(null); },
    onContextMenuTask: (task, x, y, trigger, keyboard = false) => {
      const clampedX = Math.max(8, Math.min(x, window.innerWidth - 236));
      const clampedY = Math.max(8, Math.min(y, window.innerHeight - 320));
      setCtxListsOpen(false);
      setCtxMenu({ task, x: clampedX, y: clampedY, trigger, keyboard });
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

  function toggleQuickPop(e, name) {
    quickTrigger.current = e.currentTarget;
    quickKeyboard.current = e.detail === 0;
    setMenuListsOpen(false);
    setQuickPop(quickPop === name ? '' : name);
  }

  function cancelQuickPop() {
    setQuickPop('');
    setMenuListsOpen(false);
    quickTrigger.current?.focus({ preventScroll: true });
  }

  React.useLayoutEffect(() => {
    if (!quickPop) return;
    const menu = quickWrap.current?.querySelector('.planner-quick-popover');
    const first = menu?.querySelector('[role="tab"][aria-selected="true"]') ?? menu?.querySelector('button:not(:disabled)');
    first?.focus({ preventScroll: true });
  }, [quickPop]);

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
      if (e.key === 'Escape') {
        e.preventDefault();
        setCtxMenu(null);
        ctxMenu.trigger?.focus({ preventScroll: true });
      }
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

  const manualDate = Object.prototype.hasOwnProperty.call(quickOverrides, 'startAt');
  const rawSmartMatch = !manualDate ? parseSmartDate(quickTitle, s.zone) : null;
  React.useEffect(() => {
    if (!rawSmartMatch && ignoredSmartText) setIgnoredSmartText('');
  }, [rawSmartMatch, ignoredSmartText]);
  const smartMatch = rawSmartMatch && rawSmartMatch.matchedText !== ignoredSmartText ? rawSmartMatch : null;

  const smartPatch = smartMatch
    ? smartMatch.timeRange
      ? { startAt: smartMatch.timeRange.startAt, endAt: smartMatch.timeRange.endAt, allDay: false, reminderAt: null }
      : { startAt: smartMatch.plannedDate, endAt: null, allDay: true, ...(smartMatch.reminderAt ? { reminderAt: smartMatch.reminderAt } : {}) }
    : {};

  const effectiveQuick = {
    startAt: null,
    endAt: null,
    allDay: true,
    priority: 'normal',
    listId: null,
    reminderAt: null,
    ...newTaskDefaults({ view: s.view, listId: s.listId, zone: s.zone }),
    ...smartPatch,
    ...quickOverrides,
  };
  const quickStartDate = extractStartDate(effectiveQuick, s.zone);
  const quickTimeRange = formatTimeRange(effectiveQuick, s.zone);
  const quickDateLabel = [quickStartDate ? plannerRelativeDateLabel(quickStartDate, language, s.zone) : '', quickTimeRange].filter(Boolean).join(' ');
  const quickListObj = lists.find((l) => l.id === effectiveQuick.listId);

  async function submitQuickAdd(event) {
    event.preventDefault();
    if (s.quickAdding || s.busy || quickComposing.current || !quickTitle.trim()) return;
    const finalTitle = smartMatch ? smartMatch.cleanTitle : quickTitle;
    const finalOverrides = {
      ...smartPatch,
      ...quickOverrides,
    };
    setQuickPop('');
    const ok = await quickAddTask(finalTitle, finalOverrides);
    if (ok) {
      setQuickTitle('');
      setQuickOverrides({});
      setIgnoredSmartText('');
      setQuickPop('');
      setMenuListsOpen(false);
    }
  }

  const [emptyHeading, emptySub] = filtered
    ? ['没有找到匹配的任务', '试试其他关键词，或清空筛选。']
    : (EMPTY_COPY[s.view] ?? EMPTY_COPY.default);

  return (
    <>
      <div className="planner-task-list-body">
        {canQuickAdd && (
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
                readOnly={s.quickAdding}
                onChange={(e) => {
                  const next = e.target.value;
                  setQuickTitle(next);
                  if (!next.trim() && ignoredSmartText) setIgnoredSmartText('');
                }}
                onCompositionStart={() => { quickComposing.current = true; }}
                onCompositionEnd={() => { quickComposing.current = false; }}
                onKeyDown={(e) => {
                  if (s.quickAdding || e.nativeEvent.isComposing || e.keyCode === 229) return;
                  if (e.key === 'Escape') {
                    if (quickPop) { e.preventDefault(); setQuickPop(''); }
                    else if (quickTitle) { e.preventDefault(); setQuickTitle(''); setIgnoredSmartText(''); }
                  }
                }}
              />
              {smartMatch && (
                <button type="button" className="planner-quick-chip planner-smart-chip" disabled={s.quickAdding} title={smartMatch.matchedText} onClick={() => setIgnoredSmartText(smartMatch.matchedText)}>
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
                disabled={s.quickAdding}
                aria-label={uiText('日期设置')}
                aria-expanded={quickPop === 'date'}
                data-active={Boolean(quickDateLabel && !smartMatch) || undefined}
                title={quickDateLabel || uiText('日期设置')}
                onClick={(e) => toggleQuickPop(e, 'date')}
              >
                <CalendarDays size={16} aria-hidden="true" />
                {quickDateLabel && !smartMatch && <span>{quickDateLabel}</span>}
              </button>
              <button
                type="button"
                className="planner-icon-button planner-quick-chevron"
                disabled={s.quickAdding}
                aria-label={uiText('更多')}
                aria-expanded={quickPop === 'menu'}
                data-priority={effectiveQuick.priority !== 'normal' ? effectiveQuick.priority : undefined}
                onClick={(e) => toggleQuickPop(e, 'menu')}
              >
                <ChevronDown size={15} aria-hidden="true" />
              </button>
              {quickTitle.trim() && (
                <button type="submit" className="planner-primary planner-quick-enter" disabled={s.quickAdding || s.busy} aria-label={uiText('添加')} title={uiText('添加')}>
                  <CornerDownLeft size={14} aria-hidden="true" />
                </button>
              )}
            </form>

            {quickPop === 'date' && (
              <div className="planner-quick-popover" data-keyboard={quickKeyboard.current || undefined}>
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
                  onCancel={cancelQuickPop}
                />
              </div>
            )}

            {quickPop === 'menu' && (
              <div
                className="planner-quick-popover planner-quick-menu"
                data-keyboard={quickKeyboard.current || undefined}
                role="dialog"
                aria-label={uiText('更多')}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    cancelQuickPop();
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

        {showSkeleton && (
          <div className="planner-skeleton" aria-hidden="true">
            <div className="planner-skeleton-row" />
            <div className="planner-skeleton-row" />
            <div className="planner-skeleton-row" />
          </div>
        )}

        {!s.loading && s.loaded && !s.items.length && !(collection && s.completedTotal) && (
          <div className="planner-empty">
            <CheckCheck size={34} strokeWidth={1.3} aria-hidden="true" />
            <h2>{uiText(emptyHeading)}</h2>
            <p>{uiText(emptySub)}</p>
            {filtered && (
              <button type="button" className="planner-empty-action" onClick={clearFilters}>
                {uiText('清空筛选')}
              </button>
            )}
          </div>
        )}

        {isTrash ? (
          s.items.length > 0 && <TrashRows items={s.items} s={s} restoreDeletedTask={restoreDeletedTask} onRequestPurge={onRequestPurge} />
        ) : (
          [...groups].map(([group, items]) => {
            const expanded = !collapsed.has(group);
            const toggle = () => setCollapsed(previous => {
              const next = new Set(previous);
              if (next.has(group)) next.delete(group);
              else next.add(group);
              return next;
            });
            const headingLabel = s.view === 'future'
              ? plannerFutureGroupHeading(group, language, s.zone)
              : uiText(group);
            const overdueAction = group === '逾期截止' && rescheduleAllOverdue ? (
              <button
                type="button"
                className="planner-group-action"
                onClick={() => void rescheduleAllOverdue()}
              >
                {uiText('顺延到今天')}
              </button>
            ) : null;
            return (
              <section className="planner-task-group" key={group || 'tasks'}>
                {group && <GroupHeading label={headingLabel} count={s.counts[group] ?? items.length} expanded={expanded} toggle={toggle} overdue={group === '逾期截止'} action={overdueAction} />}
                {expanded && <TaskRows {...rowProps} items={items} alreadySorted />}
              </section>
            );
          })
        )}

        {collection && s.completedTotal > 0 && (
          <section className="planner-completed-group">
            <GroupHeading label={uiText('已完成')} count={s.completedTotal} expanded={Boolean(s.completedExpanded)} toggle={() => set({ completedExpanded: !s.completedExpanded })} />
            {s.completedExpanded && <TaskRows {...rowProps} items={s.completedItems ?? []} />}
          </section>
        )}
      </div>

      {ctxMenu && (() => {
        const { task, x, y } = ctxMenu;
        const today = Temporal.Now.plainDateISO(s.zone);
        const tomorrowIso = today.add({ days: 1 }).toString();
        const nextWeekIso = today.add({ days: 7 }).toString();
        const curDate = extractStartDate(task, s.zone);
        const apply = (patch) => {
          setCtxMenu(null);
          void quickUpdateTask?.(task, patch);
        };
        return (
          <div ref={ctxRef} className="planner-context-menu" role="menu" data-keyboard={ctxMenu.keyboard || undefined} style={{ left: `${x}px`, top: `${y}px` }}>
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
            {duplicateTask && (
              <button type="button" role="menuitem" className="planner-qm-row" onClick={() => { setCtxMenu(null); void duplicateTask(task); }}>
                <Copy size={15} aria-hidden="true" />
                <span className="planner-qm-row-text">{uiText('创建副本')}</span>
              </button>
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
