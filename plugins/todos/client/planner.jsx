import { uiError, uiText, useTodosLocale } from './i18n.mjs';
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowUpDown, Check, Keyboard, Menu, Plus, Search, Trash2, X } from 'lucide-react';
import { usePlannerKeyboardInset } from './use-planner-keyboard-inset.mjs';
import { usePlanner } from './use-planner.mjs';
import { Temporal } from './planner-dates.mjs';
import { LIST_COLORS } from './planner-present.mjs';
import { flattenVisibleTasks } from './planner-task-order.mjs';
import { PlannerTaskList } from './planner-task-list.jsx';
import { PlannerCalendar } from './planner-calendar.jsx';
import { PlannerReminders } from './planner-reminders.jsx';
import { PlannerEditor } from './planner-editor.jsx';
import { PlannerSidebar, plannerViews } from './planner-sidebar.jsx';

function PlannerToast({ toast, onDismiss }) {
  const duration = toast.duration || 7000;
  const remaining = useRef(duration);
  const [seconds, setSeconds] = useState(() => Math.ceil(duration / 1000));
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const paused = hovered || focused;

  useEffect(() => {
    if (paused) return;
    const end = performance.now() + remaining.current;
    const timer = setTimeout(onDismiss, remaining.current);
    const tick = toast.kind === 'undo' && setInterval(() => {
      setSeconds(Math.max(1, Math.ceil((end - performance.now()) / 1000)));
    }, 250);
    return () => {
      clearTimeout(timer);
      if (tick) clearInterval(tick);
      remaining.current = Math.max(0, end - performance.now());
    };
  }, [paused, onDismiss, toast.kind]);

  return (
    <div
      className="planner-toast"
      role="status"
      aria-live="polite"
      data-kind={toast.kind || 'info'}
      data-paused={paused || undefined}
      style={{ '--toast-duration': `${duration}ms` }}
      onPointerEnter={(e) => setHovered(e.pointerType !== 'touch')}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false); }}
    >
      <span className="planner-toast-text" title={toast.text}>{toast.text}</span>
      {toast.kind === 'undo' && (
        <span className="planner-toast-time" aria-hidden="true">{uiText('{seconds} 秒', { seconds })}</span>
      )}
      {toast.actionLabel && toast.onAction && (
        <button
          type="button"
          className="planner-toast-action"
          onClick={() => {
            onDismiss();
            toast.onAction();
          }}
        >
          {toast.actionLabel}
        </button>
      )}
      <button type="button" className="planner-icon-button planner-toast-close" aria-label={uiText('关闭')} onClick={() => onDismiss()}>
        <X size={14} aria-hidden="true" />
      </button>
      <span className="planner-toast-bar" aria-hidden="true" />
    </div>
  );
}

// Keep focus in the active modal even while a request disables all its controls.
function useModalFocus(open, initial, onClose, busy = false) {
  useLayoutEffect(() => {
    if (!open) return;
    const previous = document.activeElement;
    const dialog = initial.current.closest('[role="dialog"]');
    const shell = dialog.closest('.corilo-planner');
    dialog.tabIndex = -1;
    const containFocus = (e) => {
      if (!dialog.contains(e.target)) {
        (initial.current?.disabled ? dialog : initial.current)?.focus({ preventScroll: true });
      }
    };
    initial.current.focus({ preventScroll: true });
    document.addEventListener('focusin', containFocus);
    return () => {
      document.removeEventListener('focusin', containFocus);
      const trigger = previous?.isConnected && previous !== document.body && !previous.disabled
        ? previous : shell?.querySelector('.planner-drawer-toggle');
      trigger?.focus({ preventScroll: true });
    };
  }, [open, initial]);

  useLayoutEffect(() => {
    if (!open) return;
    const dialog = initial.current.closest('[role="dialog"]');
    if (!dialog.contains(document.activeElement)) {
      (busy ? dialog : initial.current).focus({ preventScroll: true });
    }
    function onKeyDown(e) {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape' && e.target.tagName !== 'SELECT') {
        e.preventDefault();
        e.stopPropagation();
        if (!busy) onClose();
      }
      if (e.key !== 'Tab') return;
      const controls = dialog.querySelectorAll('button:enabled, input:enabled, textarea:enabled, select:enabled');
      const first = controls[0], last = controls[controls.length - 1];
      if (!first || !dialog.contains(e.target) || e.target === dialog || e.target === (e.shiftKey ? first : last)) {
        e.preventDefault();
        ((e.shiftKey ? last : first) ?? dialog).focus({ preventScroll: true });
      }
    }
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [open, initial, busy, onClose]);
}

function ShortcutsDialog({ open, onClose }) {
  const closeBtn = useRef(null);
  useModalFocus(open, closeBtn, onClose);

  if (!open) return null;
  const rows = [
    ['N', '快速新建任务'],
    ['/ / ⌘K', '搜索任务'],
    ['↑ / ↓', '切换选中任务'],
    ['Esc', '关闭详情或弹窗'],
    ['?', '快捷键说明'],
  ];
  return (
    <div className="planner-modal-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="planner-modal-dialog planner-shortcuts-dialog" role="dialog" aria-modal="true" aria-label={uiText('快捷键')}>
        <div className="planner-modal-head">
          <span className="planner-modal-title"><Keyboard size={16} aria-hidden="true" />{uiText('快捷键')}</span>
          <button ref={closeBtn} type="button" className="planner-icon-button" aria-label={uiText('关闭')} onClick={onClose}>
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <ul className="planner-shortcuts-list">
          {rows.map(([keys, label]) => (
            <li key={keys}>
              <span>{uiText(label)}</span>
              <kbd>{keys}</kbd>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function ListDialog({ open, mode = 'create', list = null, onSubmit, onClose }) {
  const inputRef = useRef(null);
  const [name, setName] = useState('');
  const [color, setColor] = useState(LIST_COLORS[0]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setName(list?.name || '');
    setColor(list?.color || (mode === 'create' ? LIST_COLORS[0] : ''));
    setBusy(false);
    setError('');
    if (mode === 'rename') {
      const frame = requestAnimationFrame(() => inputRef.current?.select());
      return () => cancelAnimationFrame(frame);
    }
  }, [open, mode, list?.id, list?.name, list?.color]);

  useModalFocus(open, inputRef, onClose, busy);

  if (!open) return null;

  async function handleSubmit(e) {
    e.preventDefault();
    const trimmed = name.trim();
    if (busy || !trimmed) return;
    if ([...trimmed].length > 100) {
      setError('清单名称最多可写 100 个字符');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onSubmit(trimmed, color);
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const dialogTitle = uiText(mode === 'rename' ? '重命名' : '新建清单');
  return (
    <div className="planner-modal-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="planner-modal-dialog planner-list-modal" role="dialog" aria-modal="true" aria-label={dialogTitle}>
        <div className="planner-modal-head">
          <span className="planner-modal-title">{dialogTitle}</span>
          <button type="button" className="planner-icon-button" aria-label={uiText('关闭')} disabled={busy} onClick={onClose}>
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <form className="planner-list-modal-form" onSubmit={handleSubmit}>
          <label>
            {uiText('清单名称')}
            <input
              ref={inputRef}
              aria-label={uiText('清单名称')}
              placeholder={uiText('清单名称')}
              value={name}
              maxLength={100}
              required
              disabled={busy}
              onChange={(e) => { setName(e.target.value); if (error) setError(''); }}
            />
          </label>
          <div className="planner-color-section">
            <span className="planner-qm-label">{uiText('颜色')}</span>
            <div className="planner-color-swatches">
              {LIST_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  className="planner-color-swatch"
                  aria-label={c}
                  aria-pressed={color === c}
                  disabled={busy}
                  style={{ '--swatch-color': c }}
                  onClick={() => setColor(c)}
                />
              ))}
            </div>
          </div>
          {error && <p className="planner-alert" role="alert">{uiError(error)}</p>}
          <div className="planner-modal-footer">
            <button type="button" disabled={busy} onClick={onClose}>{uiText('取消')}</button>
            <button type="submit" className="planner-primary" disabled={busy || !name.trim()}>
              {uiText(mode === 'rename' ? '保存' : '添加')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function ConfirmDeleteDialog({ target, trashSnapshot, busy, error, onConfirm, onClose }) {
  const cancelBtn = useRef(null);
  useModalFocus(true, cancelBtn, onClose, busy);

  const empty = target.kind === 'empty';
  const stale = empty && target.snapshot !== trashSnapshot;
  const list = target.kind === 'list';
  const title = uiText(empty ? '清空回收站' : list ? '删除清单' : '彻底删除');
  const message = empty
    ? uiText('确定彻底删除全部 {count} 项已删除任务？此操作无法撤销。', { count: target.count })
    : list
      ? uiText('删除清单「{name}」？此操作无法撤销。', { name: target.entry.name })
      : uiText('彻底删除任务「{title}」？此操作无法撤销。', { title: target.task.title });

  return (
    <div className="planner-modal-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="planner-modal-dialog planner-confirm-dialog" role="dialog" aria-modal="true" aria-label={title}>
        <div className="planner-modal-head">
          <span className="planner-modal-title">{title}</span>
          <button type="button" className="planner-icon-button" aria-label={uiText('关闭')} disabled={busy} onClick={onClose}>
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        <p className="planner-modal-copy">{message}</p>
        {(error || (stale && !busy)) && (
          <p className="planner-alert" role="alert">{uiError(error || '回收站内容已变化，请关闭弹窗并重新确认。')}</p>
        )}
        <div className="planner-modal-footer">
          <button ref={cancelBtn} type="button" disabled={busy} onClick={onClose}>{uiText('取消')}</button>
          <button type="button" className="planner-danger-button" disabled={busy || stale} onClick={onConfirm}>
            {uiText(empty ? '确认清空' : '确认删除')}
          </button>
        </div>
      </div>
    </div>
  );
}

const PRIORITY_LABELS = { urgent: '紧急', high: '高', normal: '普通' };

export function Planner({ identity, controller = null }) {
  const language = useTodosLocale();
  const planner = usePlanner(identity, controller);
  const { s, get, set, open, refresh, call, quickUpdateTask, showToast } = planner;
  const dismissToast = useCallback(() => showToast(null), [showToast]);
  const taskView = !['calendar', 'reminders'].includes(s.view);
  const sortableView = taskView && s.view !== 'trash';
  const createLabel = uiText('新建任务');
  const shell = useRef(null);
  const sortWrap = useRef(null);
  const searchWrap = useRef(null);
  const keyboardMenu = useRef(false);
  usePlannerKeyboardInset(shell, Boolean(s.editor));
  const [narrow, setNarrow] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [sortBy, setSortBy] = useState('default'); // 'default' | 'date' | 'priority'
  const [sortOpen, setSortOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [listDialog, setListDialog] = useState(null); // null | { mode: 'create' } | { mode: 'rename', entry }
  const [deleteTarget, setDeleteTarget] = useState(null);
  function requestDelete(target) {
    set({ error: '' });
    setDeleteTarget(target);
  }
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
    if (keyboardMenu.current) sortWrap.current?.querySelector('[aria-checked="true"]')?.focus({ preventScroll: true });
    function onPointerDown(e) {
      if (sortWrap.current && !sortWrap.current.contains(e.target)) setSortOpen(false);
    }
    function onKeyDown(e) {
      if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        e.stopPropagation();
        setSortOpen(false);
        sortWrap.current?.querySelector('.planner-sort-toggle')?.focus({ preventScroll: true });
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
    if (!searchOpen) return;
    function onPointerDown(e) {
      if (searchWrap.current && !searchWrap.current.contains(e.target)) setSearchOpen(false);
    }
    function onKeyDown(e) {
      if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        e.stopPropagation();
        setSearchOpen(false);
        searchWrap.current?.querySelector('.planner-search-toggle')?.focus({ preventScroll: true });
      }
    }
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [searchOpen]);

  async function navigate(change) {
    if (get().deleting) return false;
    if (s.editor && !(await planner.closeEditor({ focus: false }))) return false;
    const sameView = s.view === change.view && s.listId === (change.listId ?? '') && !s.query && !s.priority && !s.completedExpanded;
    setSearchOpen(false);
    setSortOpen(false);
    setDeleteTarget(null);
    setCollapsed(new Set());
    set({
      query: '',
      priority: '',
      completedExpanded: false,
      loading: true,
      ...change,
      drawer: false,
    });
    if (sameView) await refresh();
    return true;
  }

  useEffect(() => {
    function handleKey(event) {
      if (event.target !== document.body && !shell.current?.contains(event.target)) return;
      if (shortcutsOpen || listDialog || deleteTarget) return;
      const typing = event.target.closest('input,textarea,select,[contenteditable="true"]');
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' && !event.altKey && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        keyboardMenu.current = true;
        setSortOpen(false);
        if (!taskView) {
          void navigate({ view: 'all', listId: '', listName: '' }).then(() => {
            setSearchOpen(true);
            requestAnimationFrame(() => searchWrap.current?.querySelector('input')?.focus({ preventScroll: true }));
          });
        } else {
          setSearchOpen(true);
          requestAnimationFrame(() => searchWrap.current?.querySelector('input')?.focus({ preventScroll: true }));
        }
        return;
      }
      if (event.key === '?' && !typing && !event.repeat && !event.isComposing && event.keyCode !== 229 && !event.ctrlKey && !event.altKey && !event.metaKey) {
        event.preventDefault();
        setShortcutsOpen(true);
        return;
      }
      if (event.key.toLowerCase() === 'n' && !typing && !event.repeat && !event.isComposing && event.keyCode !== 229
        && !event.ctrlKey && !event.altKey && !event.metaKey && !s.editor && !s.drawer && s.view !== 'trash') {
        event.preventDefault();
        const quick = !narrow && taskView && s.view !== 'done' && shell.current?.querySelector('.planner-quick-add input');
        if (quick) quick.focus({ preventScroll: true });
        else void open('task');
      } else if (event.key === '/' && !typing && !event.repeat && !event.isComposing && event.keyCode !== 229
        && !event.ctrlKey && !event.altKey && !event.metaKey && !s.editor && !s.drawer && taskView) {
        event.preventDefault();
        keyboardMenu.current = true;
        setSortOpen(false);
        setSearchOpen(true);
        requestAnimationFrame(() => searchWrap.current?.querySelector('input')?.focus({ preventScroll: true }));
      } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !typing && !event.isComposing && event.keyCode !== 229
        && !event.ctrlKey && !event.altKey && !event.metaKey && !s.drawer && !sortOpen && !searchOpen && !s.editor?.ui?.panel
        && !event.target.closest('[role="menu"], [role="dialog"]') && taskView && s.view !== 'trash' && s.items.length > 0) {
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
  }, [open, s.editor, s.drawer, s.items, s.view, s.zone, sortBy, sortOpen, searchOpen, collapsed, narrow, taskView, shortcutsOpen, listDialog, deleteTarget]);

  async function createList(name, color = '') {
    const list = await call('lists/create', { name, ...(color ? { color } : {}) });
    if (!(await navigate({ view: 'all', listId: list.id, listName: list.name }))) await refresh();
  }

  async function updateList(id, patch) {
    const updated = await call('lists/update', { id, ...patch });
    if (s.listId === id && updated.name) set({ listName: updated.name });
    await refresh();
    return updated;
  }

  async function confirmDelete() {
    const { kind, snapshot, task, entry } = deleteTarget;
    const current = get();
    if (current.deleting || (kind === 'empty' && (!snapshot || snapshot !== current.trashSnapshot))) return;
    let returnToToday = false;
    set({ deleting: true, error: '' });
    try {
      if (kind === 'list') {
        await call('lists/delete', { id: entry.id });
        returnToToday = get().listId === entry.id;
      } else if (kind === 'task') {
        await call('tasks/purge', { id: task.id });
        showToast({ kind: 'info', text: uiText('已彻底删除') });
      } else {
        await call('tasks/empty-trash', { snapshot });
        showToast({ kind: 'info', text: uiText('回收站已清空') });
      }
      if (!returnToToday) await refresh();
      setDeleteTarget(null);
    } catch (err) {
      set({ error: err.message });
      await refresh();
    } finally {
      set({ deleting: false });
    }
    if (returnToToday) await navigate({ view: 'today', listId: '', listName: '' });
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
      showToast?.({ kind: 'info', text: uiText('已导出数据') });
    } catch (e) { set({ error: e.message }); }
  }

  const filtered = Boolean(s.query || s.priority);
  const filterChipLabel = [
    s.query.trim(),
    s.priority ? uiText(PRIORITY_LABELS[s.priority] || s.priority) : '',
  ].filter(Boolean).join(' · ');

  const viewEntry = plannerViews[s.view] || plannerViews.all;
  const title = s.view === 'all' && s.listName ? s.listName : uiText(viewEntry[0]);
  return (
    <section ref={shell} tabIndex={-1} data-nav-collapsed={Boolean(s.navCollapsed)} className={`corilo-planner corilo-shell-grain${s.editor ? ' is-editing' : ''}`} aria-label={uiText('任务与日历')}>
      <div className="planner-layout">
        <PlannerSidebar
          onNavigate={navigate}
          onOpenCreateList={() => setListDialog({ mode: 'create' })}
          onOpenRenameList={(entry) => setListDialog({ mode: 'rename', entry })}
          onUpdateList={updateList}
          onDeleteList={(entry) => requestDelete({ kind: 'list', entry })}
          onDropTask={handleDropTask}
          onOpenShortcuts={() => setShortcutsOpen(true)}
          s={s}
          set={set}
          refresh={refresh}
          exportData={exportData}
        />
        <div className="planner-body">
          <div className="planner-main">
            <div className="planner-content planner-card corilo-forest-card">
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
                    {s.view === 'trash' && !filtered && !s.listId && s.trashSnapshot && s.items.length > 0 && (
                      <button
                        type="button"
                        className="planner-heading-danger-btn"
                        aria-label={uiText('清空回收站')}
                        title={uiText('清空回收站')}
                        disabled={s.loading || s.deleting}
                        onClick={() => requestDelete({ kind: 'empty', snapshot: s.trashSnapshot, count: s.items.length })}
                      >
                        <Trash2 size={14} aria-hidden="true" />
                        <span>{uiText('清空回收站')}</span>
                      </button>
                    )}
                    {filtered && !searchOpen && (
                      <div className="planner-filter-chip">
                        <button
                          type="button"
                          className="planner-filter-chip-open"
                          onClick={(e) => {
                            keyboardMenu.current = e.detail === 0;
                            setSortOpen(false);
                            setSearchOpen(true);
                            requestAnimationFrame(() => searchWrap.current?.querySelector('input')?.focus({ preventScroll: true }));
                          }}
                        >
                          <span className="planner-filter-chip-text">{filterChipLabel}</span>
                          <small>{s.total}</small>
                        </button>
                        <button
                          type="button"
                          className="planner-icon-button planner-filter-chip-clear"
                          aria-label={uiText('清空筛选')}
                          title={uiText('清空筛选')}
                          onClick={() => set({ query: '', priority: '' })}
                        >
                          <X size={12} aria-hidden="true" />
                        </button>
                      </div>
                    )}
                    {sortableView && (
                      <div ref={sortWrap} className="planner-sort-wrap">
                        <button
                          type="button"
                          className="planner-icon-button planner-sort-toggle"
                          aria-label={uiText('排序')}
                          title={uiText('排序')}
                          aria-expanded={sortOpen}
                          data-active={sortBy !== 'default' || undefined}
                          onClick={(e) => {
                            keyboardMenu.current = e.detail === 0;
                            setSearchOpen(false);
                            setSortOpen(!sortOpen);
                          }}
                        >
                          <ArrowUpDown size={16} aria-hidden="true" />
                        </button>
                        {sortOpen && (
                          <div data-keyboard={keyboardMenu.current || undefined} className="planner-floating-popover planner-sort-menu" role="menu">
                            {[['default', '默认排序'], ['date', '按日期'], ['priority', '按优先级']].map(([key, label]) => (
                              <button key={key} type="button" role="menuitemradio" aria-checked={sortBy === key} className="planner-qm-row" onClick={() => {
                                setSortBy(key);
                                setSortOpen(false);
                                sortWrap.current?.querySelector('.planner-sort-toggle')?.focus({ preventScroll: true });
                              }}>
                                <span className="planner-qm-row-text">{uiText(label)}</span>
                                {sortBy === key && <Check size={14} aria-hidden="true" />}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                    <div ref={searchWrap} className="planner-search-wrap">
                      <button
                        type="button"
                        className="planner-icon-button planner-search-toggle"
                        aria-label={uiText('搜索任务')}
                        title={uiText('搜索任务')}
                        aria-expanded={searchOpen}
                        data-active={searchOpen || filtered || undefined}
                        onClick={(e) => {
                          keyboardMenu.current = e.detail === 0;
                          setSortOpen(false);
                          if (searchOpen) {
                            setSearchOpen(false);
                          } else {
                            setSearchOpen(true);
                            requestAnimationFrame(() => searchWrap.current?.querySelector('input')?.focus({ preventScroll: true }));
                          }
                        }}
                      >
                        <Search size={17} aria-hidden="true" />
                      </button>
                      {searchOpen && (
                        <div data-keyboard={keyboardMenu.current || undefined} className="planner-floating-popover planner-search-popover" role="dialog" aria-label={uiText('搜索任务')}>
                          <label className="planner-search">
                            <Search size={16} aria-hidden="true" />
                            <span className="planner-sr-only">{uiText('搜索')}</span>
                            <input
                              autoFocus
                              placeholder={uiText('搜索任务')}
                              value={s.query}
                              onChange={(e) => set({ query: e.target.value })}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                                  e.preventDefault();
                                  setSearchOpen(false);
                                  searchWrap.current?.querySelector('.planner-search-toggle')?.focus({ preventScroll: true });
                                }
                              }}
                            />
                            {s.query && (
                              <button
                                type="button"
                                className="planner-icon-button planner-search-clear"
                                aria-label={uiText('清除搜索')}
                                onClick={() => set({ query: '' })}
                              >
                                <X size={14} aria-hidden="true" />
                              </button>
                            )}
                          </label>
                          <div className="planner-search-section">
                            <div className="planner-qm-label">{uiText('优先级')}</div>
                            <div className="planner-priority-pills" role="group" aria-label={uiText('优先级')}>
                              {[['', '全部'], ['urgent', '紧急'], ['high', '高'], ['normal', '普通']].map(([key, label]) => (
                                <button
                                  key={key || 'all'}
                                  type="button"
                                  data-priority={key || undefined}
                                  aria-pressed={s.priority === key}
                                  onClick={() => set({ priority: key })}
                                >
                                  {uiText(label)}
                                </button>
                              ))}
                            </div>
                          </div>
                          {filtered && (
                            <div className="planner-search-footer">
                              <span>{uiText('{count} 项任务', { count: s.total })}</span>
                              <button type="button" onClick={() => { set({ query: '', priority: '' }); setSearchOpen(false); }}>
                                {uiText('清空筛选')}
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                )}
                {!narrow && s.view === 'calendar' && (
                  <button type="button" className="planner-icon-button planner-calendar-add" aria-label={createLabel} title={createLabel} onClick={() => open('task')}>
                    <Plus size={18} aria-hidden="true" />
                  </button>
                )}
              </header>
              {!s.editor && !deleteTarget && s.error && (
                <div className="planner-floating-alert" role="alert">
                  <span>{uiError(s.error)}</span>
                  <button type="button" className="planner-icon-button planner-floating-alert-close" aria-label={uiText('关闭')} onClick={() => set({ error: '' })}>
                    <X size={14} aria-hidden="true" />
                  </button>
                </div>
              )}
              {taskView && (
                <div className="planner-card-scroll">
                  <PlannerTaskList
                    {...planner}
                    onRequestPurge={(task) => requestDelete({ kind: 'task', task })}
                    narrow={narrow}
                    sortBy={sortBy}
                    collapsed={collapsed}
                    setCollapsed={setCollapsed}
                  />
                </div>
              )}
              {s.view === 'calendar' && <PlannerCalendar {...planner} />}
              {s.view === 'reminders' && (
                <div className="planner-card-scroll">
                  <PlannerReminders {...planner} />
                </div>
              )}
            </div>
          </div>
          {narrow && !s.editor && s.view !== 'trash' && (
            <button className="planner-primary planner-fab" aria-label={createLabel} title={createLabel} onClick={() => open('task')}>
              <Plus size={24} aria-hidden="true" />
            </button>
          )}
          {s.toast && <PlannerToast key={s.toast.id} toast={s.toast} onDismiss={dismissToast} />}
          {s.editor && <PlannerEditor key={s.editor.item?.id ?? 'new'} {...planner} narrow={narrow} />}
        </div>
      </div>
      <ListDialog
        open={Boolean(listDialog)}
        mode={listDialog?.mode || 'create'}
        list={listDialog?.entry || null}
        onSubmit={async (name, color) => {
          if (listDialog?.mode === 'rename' && listDialog.entry) {
            await updateList(listDialog.entry.id, {
              name,
              ...(color && color !== listDialog.entry.color ? { color } : {}),
            });
          } else {
            await createList(name, color);
          }
        }}
        onClose={() => setListDialog(null)}
      />
      {deleteTarget && (
        <ConfirmDeleteDialog
          target={deleteTarget}
          trashSnapshot={s.trashSnapshot}
          error={s.error}
          busy={s.deleting}
          onConfirm={confirmDelete}
          onClose={() => setDeleteTarget(null)}
        />
      )}
      <ShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
    </section>
  );
}
