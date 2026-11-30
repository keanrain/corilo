import React, { useEffect, useRef, useState } from 'react';
import { Bell, CalendarDays, CalendarRange, Check, CheckCheck, Download, Ellipsis, Inbox, ListTodo, Plus, RefreshCw, Sun, X } from 'lucide-react';
import { uiText } from './i18n.mjs';
import { plannerListColor } from './planner-present.mjs';

import { usePlannerPopover } from './use-planner-popover.mjs';

export const plannerViews = {
  today: ['今天', Sun], future: ['未来', CalendarRange], inbox: ['收集箱', Inbox], all: ['全部', ListTodo],
  calendar: ['日历', CalendarDays], reminders: ['提醒', Bell],
};

export function PlannerSidebar({ s, set, refresh, exportData, onNavigate, onCreateList }) {
  const actions = usePlannerPopover();
  const sidebar = useRef(null);
  const createButton = useRef(null);
  const [draft, setDraft] = useState(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!s.drawer) return;
    const toggle = sidebar.current.closest('.corilo-planner').querySelector('.planner-drawer-toggle');
    sidebar.current.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
    return () => toggle?.focus({ preventScroll: true });
  }, [s.drawer]);

  function onDrawerKey(event) {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || !s.drawer) return;
    if (event.key === 'Escape') {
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

  function cancelCreate() {
    setDraft(null);
    setError('');
    requestAnimationFrame(() => createButton.current?.focus());
  }

  async function createList(event) {
    event.preventDefault();
    if (creating || !draft.trim()) return;
    setCreating(true);
    setError('');
    try {
      await onCreateList(draft.trim());
      setDraft(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setCreating(false);
    }
  }

  const go = (change) => onNavigate({ query: '', priority: '', ...change, drawer: false });
  const count = (key) => s.summary?.views?.[key];
  const item = (key) => {
    const [label, Icon] = plannerViews[key];
    const active = s.view === key && !(key === 'all' && s.collectionName);
    const n = count(key);
    return <button key={key} data-view={key} aria-pressed={active} onClick={() => go({ view: key, list: '' })}>
      <Icon size={17} strokeWidth={1.7} aria-hidden="true" /><span className="planner-side-label">{uiText(label)}</span>
      {n ? <span className="planner-side-count" aria-hidden="true">{n}</span> : null}
    </button>;
  };
  return <>
    {s.drawer && <button className="planner-scrim" aria-label={uiText('关闭清单栏')} onClick={() => set({ drawer: false })} />}
    <aside ref={sidebar} onKeyDown={onDrawerKey} className={`planner-sidebar${s.drawer ? ' is-open' : ''}`} aria-label={uiText('任务视图')}>
      <div className="planner-brand">
        <CheckCheck size={19} strokeWidth={1.7} aria-hidden="true" /><span>{uiText('待办')}</span>
        <details className="planner-brand-actions" ref={actions}>
          <summary className="planner-icon-button" aria-label={uiText('更多')} title={uiText('更多')}><Ellipsis size={18} aria-hidden="true" /></summary>
          <div className="planner-brand-menu" onClick={() => {
            actions.current.open = false;
            actions.current.querySelector('summary').focus();
          }}>
            <button type="button" onClick={() => refresh()}><RefreshCw size={15} aria-hidden="true" />{uiText('刷新')}</button>
            <button type="button" onClick={exportData}><Download size={15} aria-hidden="true" />{uiText('导出')}</button>
          </div>
        </details>
      </div>
      <nav className="planner-side-nav">
        <div className="planner-side-group">{['today', 'inbox'].map(item)}</div>
        <div className="planner-side-group">
          <div className="planner-side-heading-row">
            <h2 className="planner-side-heading">{uiText('清单')}</h2>
            <button type="button" className="planner-icon-button planner-new-list-toggle" ref={createButton}
              aria-label={uiText('新建清单')} title={uiText('新建清单')}
              aria-expanded={draft !== null}
              disabled={s.busy || Boolean(s.pending)}
              onClick={() => draft === null ? setDraft('') : cancelCreate()}>
              <Plus size={15} aria-hidden="true" />
            </button>
          </div>
          {draft !== null && <form className="planner-new-list" aria-label={uiText('新建清单')} onSubmit={createList}>
            <input aria-label={uiText('清单名称')} placeholder={uiText('清单名称')} value={draft}
              autoFocus required maxLength={100} disabled={creating} onChange={event => setDraft(event.target.value)}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancelCreate(); }
              }} />
            <button type="submit" disabled={creating || !draft.trim()} aria-label={uiText('添加')}><Check size={16} aria-hidden="true" /></button>
            <button type="button" disabled={creating} aria-label={uiText('取消')} onClick={cancelCreate}><X size={16} aria-hidden="true" /></button>
            {error && <p role="alert" className="planner-alert">{uiText(error)}</p>}
          </form>}
          {s.summary?.lists?.map((entry) => <button key={entry.name} data-list={entry.name} aria-pressed={s.view === 'all' && s.collectionName === entry.name} onClick={() => go({ view: 'all', list: entry.name })}>
            <span className="planner-list-dot" aria-hidden="true" style={{ '--planner-list-color': plannerListColor(entry.name) }} /><span className="planner-side-label">{entry.name}</span>
            <span className="planner-side-count" aria-hidden="true">{entry.count}</span>
          </button>)}
        </div>
        <div className="planner-side-group">{['future', 'all', 'calendar', 'reminders'].map(item)}</div>
      </nav>
    </aside>
  </>;
}
