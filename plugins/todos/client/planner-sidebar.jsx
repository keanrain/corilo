import React, { useEffect, useRef, useState } from 'react';
import { Bell, CalendarDays, CalendarRange, CheckCheck, CircleCheck, Download, Ellipsis, Inbox, Keyboard, ListTodo, Pencil, Plus, RefreshCw, Settings, Sun, Trash2 } from 'lucide-react';
import { uiError, uiText } from './i18n.mjs';
import { LIST_COLORS, resolveListColor } from './planner-present.mjs';
import { usePlannerPopover } from './use-planner-popover.mjs';

export const plannerViews = {
  today: ['今天', Sun],
  future: ['未来', CalendarRange],
  inbox: ['收集箱', Inbox],
  all: ['全部', ListTodo],
  calendar: ['日历', CalendarDays],
  reminders: ['提醒', Bell],
  done: ['已完成', CircleCheck],
  trash: ['回收站', Trash2],
};

export function PlannerSidebar({
  s,
  set,
  refresh,
  exportData,
  onOpenSettings,
  onNavigate,
  onOpenCreateList = null,
  onOpenRenameList = null,
  onUpdateList = null,
  onDeleteList = null,
  onDropTask = null,
  onOpenShortcuts = null,
}) {
  const actions = usePlannerPopover();
  const sidebar = useRef(null);
  const listMenuRef = useRef(null);
  const [dropTarget, setDropTarget] = useState('');
  const [menuListId, setMenuListId] = useState('');
  const [menuFlipUp, setMenuFlipUp] = useState(false);
  const [listActionError, setListActionError] = useState('');
  const [listBusy, setListBusy] = useState(false);

  useEffect(() => {
    if (!s.drawer) return;
    const toggle = sidebar.current.closest('.corilo-planner').querySelector('.planner-drawer-toggle');
    sidebar.current.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
    return () => toggle?.focus({ preventScroll: true });
  }, [s.drawer]);

  useEffect(() => {
    if (!menuListId) return;
    function onPointerDown(e) {
      if (listMenuRef.current && !listMenuRef.current.contains(e.target)) {
        setMenuListId('');
        setListActionError('');
      }
    }
    function onKeyDown(e) {
      if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        e.stopPropagation();
        listMenuRef.current?.querySelector('.planner-list-more-btn')?.focus({ preventScroll: true });
        setMenuListId('');
        setListActionError('');
      }
    }
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuListId]);

  function onDrawerKey(event) {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || !s.drawer) return;
    if (event.key === 'Escape' && !menuListId) {
      event.preventDefault();
      set({ drawer: false });
    }
    if (event.key !== 'Tab') return;
    const controls = [...sidebar.current.querySelectorAll('button:enabled, input:enabled, summary')]
      .filter(el => el.checkVisibility());
    const first = controls[0], last = controls.at(-1);
    if (event.shiftKey && event.target === first || !event.shiftKey && event.target === last) {
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus();
    }
  }

  async function pickListColor(entry, color) {
    if (listBusy || !onUpdateList) return;
    setListBusy(true);
    setListActionError('');
    try {
      await onUpdateList(entry.id, { color });
    } catch (err) {
      setListActionError(err.message);
    } finally {
      setListBusy(false);
    }
  }

  function openListDialog(action, entry) {
    if (listBusy || !action) return;
    listMenuRef.current?.querySelector('.planner-list-more-btn')?.focus({ preventScroll: true });
    setMenuListId('');
    setListActionError('');
    action(entry);
  }

  const go = (change) => onNavigate({ query: '', priority: '', ...change, drawer: false });
  const count = (key) => {
    if (key === 'done') return 0;
    if (key === 'reminders') return s.summary?.unreadReminders || 0;
    return s.summary?.views?.[key];
  };
  const dropProps = (id, target) => {
    if (!onDropTask) return {};
    return {
      'data-drop-target': dropTarget === id ? 'true' : undefined,
      onDragOver: (e) => {
        if (!e.dataTransfer?.types?.includes('application/x-corilo-task')) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        if (dropTarget !== id) setDropTarget(id);
      },
      onDragLeave: (e) => {
        if (!e.currentTarget.contains(e.relatedTarget) && dropTarget === id) setDropTarget('');
      },
      onDrop: (e) => {
        const raw = e.dataTransfer?.getData('application/x-corilo-task');
        setDropTarget('');
        if (!raw) return;
        e.preventDefault();
        try {
          const { id: taskId } = JSON.parse(raw);
          if (taskId) void onDropTask(taskId, target);
        } catch {}
      },
    };
  };
  const item = (key) => {
    const [label, Icon] = plannerViews[key];
    const active = s.view === key && !(key === 'all' && s.listId);
    const n = count(key);
    const droppable = key === 'today' || key === 'inbox' || key === 'future';
    return (
      <button key={key} data-view={key} aria-pressed={active} {...(droppable ? dropProps(`view:${key}`, { type: 'view', key }) : {})} onClick={() => go({ view: key, listId: '', listName: '' })}>
        <Icon size={17} strokeWidth={1.8} aria-hidden="true" /><span className="planner-side-label">{uiText(label)}</span>
        {n ? (
          <span className={key === 'reminders' ? 'planner-side-badge' : 'planner-side-count'} aria-hidden="true">{n}</span>
        ) : null}
      </button>
    );
  };
  const trashCount = s.summary?.trashCount || 0;
  return <>
    {s.drawer && <button className="planner-scrim" aria-label={uiText('关闭清单栏')} onClick={() => set({ drawer: false })} />}
    <aside ref={sidebar} onKeyDown={onDrawerKey} className={`planner-sidebar${s.drawer ? ' is-open' : ''}`} aria-label={uiText('任务视图')}>
      <div className="planner-brand">
        <CheckCheck size={19} strokeWidth={1.8} aria-hidden="true" /><span>{uiText('待办')}</span>
        <details className="planner-brand-actions" ref={actions}>
          <summary className="planner-icon-button" aria-label={uiText('更多')} title={uiText('更多')}><Ellipsis size={18} aria-hidden="true" /></summary>
          <div className="planner-brand-menu" onClick={() => {
            actions.current.open = false;
            actions.current.querySelector('summary').focus();
          }}>
            <button type="button" onClick={() => go({ view: 'trash', listId: '', listName: '' })}>
              <Trash2 size={15} aria-hidden="true" />
              <span className="planner-brand-menu-label">{uiText('回收站')}</span>
              {trashCount > 0 && <span className="planner-side-count">{trashCount}</span>}
            </button>
            {onOpenShortcuts && (
              <button type="button" onClick={() => onOpenShortcuts()}>
                <Keyboard size={15} aria-hidden="true" />
                <span className="planner-brand-menu-label">{uiText('快捷键')}</span>
              </button>
            )}
            <div className="planner-qm-divider" />
            <button type="button" onClick={() => refresh()}><RefreshCw size={15} aria-hidden="true" />{uiText('刷新')}</button>
            {onOpenSettings && (
              <button type="button" onClick={onOpenSettings}><Settings size={15} aria-hidden="true" />{uiText('待办设置')}</button>
            )}
            <button type="button" onClick={exportData}><Download size={15} aria-hidden="true" />{uiText('导出')}</button>
          </div>
        </details>
      </div>
      <nav className="planner-side-nav">
        <div className="planner-side-group">{['today', 'future', 'inbox', 'all', 'calendar'].map(item)}</div>
        <div className="planner-side-group">
          <div className="planner-side-heading-row">
            <h2 className="planner-side-heading">{uiText('清单')}</h2>
            {onOpenCreateList && (
              <button
                type="button"
                className="planner-icon-button planner-new-list-toggle"
                aria-label={uiText('新建清单')}
                title={uiText('新建清单')}
                aria-haspopup="dialog"
                disabled={Boolean(s.saving)}
                onClick={() => onOpenCreateList()}
              >
                <Plus size={15} aria-hidden="true" />
              </button>
            )}
          </div>
          {s.summary?.lists?.map((entry) => {
            const open = menuListId === entry.id;
            const dotColor = resolveListColor(entry.name, entry.color);
            return (
              <div key={entry.id} className="planner-side-list-row" data-menu-open={open || undefined} ref={open ? listMenuRef : null}>
                <button
                  type="button"
                  data-list={entry.name}
                  aria-pressed={s.view === 'all' && s.listId === entry.id}
                  {...dropProps(`list:${entry.id}`, { type: 'list', id: entry.id })}
                  onClick={() => go({ view: 'all', listId: entry.id, listName: entry.name })}
                >
                  <span className="planner-list-dot" aria-hidden="true" style={{ '--planner-list-color': dotColor }} />
                  <span className="planner-side-label">{entry.name}</span>
                  <span className="planner-side-count" aria-hidden="true">{entry.count}</span>
                </button>
                {(onUpdateList || onDeleteList || onOpenRenameList) && (
                  <button
                    type="button"
                    className="planner-icon-button planner-list-more-btn"
                    aria-label={uiText('清单操作')}
                    title={uiText('清单操作')}
                    aria-expanded={open}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (open) {
                        setMenuListId('');
                        setListActionError('');
                      } else {
                        const rect = e.currentTarget.getBoundingClientRect();
                        const navRect = sidebar.current?.querySelector('.planner-side-nav')?.getBoundingClientRect();
                        const limit = Math.min(window.innerHeight, navRect?.bottom ?? window.innerHeight);
                        setMenuFlipUp(rect.bottom + 180 > limit);
                        setMenuListId(entry.id);
                        setListActionError('');
                      }
                    }}
                  >
                    <Ellipsis size={14} aria-hidden="true" />
                  </button>
                )}
                {open && (
                  <div className="planner-list-action-menu" data-flip-up={menuFlipUp || undefined} role="dialog" aria-label={uiText('清单操作')}>
                    {(onOpenRenameList || onUpdateList) && (
                      <button
                        type="button"
                        className="planner-qm-row"
                        onClick={() => openListDialog(onOpenRenameList, entry)}
                      >
                        <Pencil size={14} aria-hidden="true" />
                        <span className="planner-qm-row-text">{uiText('重命名')}</span>
                      </button>
                    )}
                    {onUpdateList && (
                      <div className="planner-color-section">
                        <span className="planner-qm-label">{uiText('颜色')}</span>
                        <div className="planner-color-swatches">
                          {LIST_COLORS.map((c) => (
                            <button
                              key={c}
                              type="button"
                              className="planner-color-swatch"
                              aria-label={c}
                              aria-pressed={entry.color === c}
                              disabled={listBusy}
                              style={{ '--swatch-color': c }}
                              onClick={() => void pickListColor(entry, c)}
                            />
                          ))}
                        </div>
                      </div>
                    )}
                    {onDeleteList && (
                      <>
                        <div className="planner-qm-divider" />
                        <button
                          type="button"
                          className="planner-qm-row planner-overflow-danger"
                          disabled={listBusy}
                          onClick={() => openListDialog(onDeleteList, entry)}
                        >
                          <Trash2 size={14} aria-hidden="true" />
                          <span className="planner-qm-row-text">{uiText('删除清单')}</span>
                        </button>
                      </>
                    )}
                    {listActionError && <p className="planner-alert" role="alert">{uiError(listActionError)}</p>}
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <div className="planner-side-group">{['reminders', 'done'].map(item)}</div>
      </nav>
    </aside>
  </>;
}
