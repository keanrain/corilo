import { uiText, useTodosLocale } from './i18n.mjs';
import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Bell, CalendarDays, Check, Flag, Inbox, ListTodo, Plus, X } from 'lucide-react';
import { closePropertyPanel, isTaskOverdue, plannerRelativeDateLabel, resolveListColor } from './planner-present.mjs';
import { PlannerDatePicker, extractStartDate, formatTimeRange } from './planner-date-picker.jsx';

const priorities = () => [
  ['normal', uiText('普通')],
  ['high', uiText('高')],
  ['urgent', uiText('紧急')],
];

export function TaskProperties({
  s,
  set,
  call,
  refresh,
  setUI,
  edit,
  panel,
  returnToText,
  compact = false,
  extraTools = null,
  only = null,
  placement = 'down',
}) {
  const language = useTodosLocale();
  const controlsId = useId();
  const { value, ui = {} } = s.editor;
  const trigger = useRef(null);
  const keyboard = useRef(false);
  const wrapRef = useRef(null);
  const panelRef = useRef(null);
  const [creatingList, setCreatingList] = useState(false);

  const visible = only ?? ['dates', 'priority', 'list'];
  const showDates = visible.includes('dates');
  const showPriority = visible.includes('priority');
  const showList = visible.includes('list');

  const lists = s.summary?.lists ?? [];
  const currentList = lists.find((l) => l.id === value.listId);
  const currentListName = currentList?.name || '';

  function hide() {
    setUI(closePropertyPanel);
    trigger.current?.focus({ preventScroll: true });
  }
  function show(name, event) {
    trigger.current = event.currentTarget;
    keyboard.current = event.detail === 0;
    if (panel === name) { hide(); return; }
    setUI({ panel: name, dateError: '', listName: null, listError: '' });
  }
  const ownPanel = visible.includes(panel);
  useLayoutEffect(() => {
    if (!ownPanel) return;
    const menu = panelRef.current;
    const first = menu?.querySelector('[role="tab"][aria-selected="true"]') ?? menu?.querySelector('input, select, button');
    first?.focus({ preventScroll: true });
  }, [ownPanel, panel]);
  useEffect(() => {
    if (!ownPanel) return;
    function onPointerDown(e) {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) hide();
    }
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [ownPanel]);

  const control = (name, label, iconNode, caption, { iconOnly = false, activeValue = '', overdue = false, suffix = null, style } = {}) => (
    <button
      type="button"
      aria-label={uiText(label)}
      title={caption || uiText(label)}
      aria-describedby={caption ? controlsId + name : undefined}
      data-property={name}
      data-value={activeValue || undefined}
      data-overdue={overdue || undefined}
      data-icon-only={iconOnly || undefined}
      style={style}
      aria-expanded={panel === name}
      onClick={(e) => show(name, e)}
    >
      {iconNode}
      {!iconOnly && caption && <span id={controlsId + name}>{caption}</span>}
      {suffix}
    </button>
  );

  async function createInlineList() {
    const name = (ui.listName ?? '').trim();
    if (!name || creatingList) return;
    if ([...name].length > 100) { setUI({ listError: '清单名称最多可写 100 个字符' }); return; }
    setCreatingList(true);
    try {
      const created = await call('lists/create', { name });
      edit('listId', created.id);
      setUI({ panel: '', listName: null, listError: '' });
      void refresh();
      returnToText();
    } catch (e) {
      setUI({ listError: e.message });
    } finally {
      setCreatingList(false);
    }
  }

  function commitDates(nextDates) {
    set((old) => ({
      editor: { ...old.editor, saveError: null, value: { ...old.editor.value, ...nextDates } },
      error: '',
    }));
    hide();
    returnToText();
  }

  const startDate = extractStartDate(value, s.zone);
  const isOverdue = isTaskOverdue(value, s.zone);
  const dateLabel = startDate ? plannerRelativeDateLabel(startDate, language, s.zone) : '';
  const timeRange = formatTimeRange(value, s.zone);
  const dateCaption = [dateLabel, timeRange].filter(Boolean).join(' ');
  const hasReminder = Boolean(value.reminderAt);
  const priorityCaption = priorities().find(([key]) => key === value.priority)?.[1];
  const listIcon = !compact && only !== null
    ? (currentListName
        ? <span className="planner-list-dot" aria-hidden="true" style={{ '--planner-list-color': resolveListColor(currentListName, currentList?.color) }} />
        : <Inbox size={15} aria-hidden="true" />)
    : <ListTodo size={15} aria-hidden="true" />;

  return (
    <div
      ref={wrapRef}
      className="planner-task-properties"
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (ownPanel && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); hide(); }
      }}
    >
      <div className="planner-editor-tools">
        {showDates && control('dates', '日期设置', <CalendarDays size={15} aria-hidden="true" />, dateCaption || (compact ? '' : uiText('日期')), {
          iconOnly: compact && !dateCaption,
          activeValue: dateCaption || hasReminder ? 'set' : '',
          overdue: isOverdue,
          suffix: hasReminder ? <Bell size={12} className="planner-pill-bell" aria-hidden="true" /> : null,
        })}
        {showPriority && control('priority', '选择优先级', <Flag size={15} aria-hidden="true" />, priorityCaption, {
          iconOnly: compact || only !== null,
          activeValue: value.priority !== 'normal' ? value.priority : '',
        })}
        {showList && control('list', '选择清单', listIcon, currentListName || uiText('收集箱'), {
          iconOnly: compact,
          activeValue: value.listId ? 'set' : '',
          style: currentListName ? { '--planner-list-color': resolveListColor(currentListName, currentList?.color) } : undefined,
        })}
        {extraTools}
      </div>
      {ownPanel && (
        <div ref={panelRef} className={`planner-floating-popover planner-floating-${panel}`} data-placement={placement} data-keyboard={keyboard.current || undefined}>
          {panel === 'dates' && (
            <PlannerDatePicker
              value={value}
              zone={s.zone}
              error={ui.dateError}
              onApply={(next) => commitDates(next)}
              onClear={(cleared) => commitDates(cleared)}
              onCancel={hide}
            />
          )}
          {panel === 'priority' && (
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
                    aria-pressed={value.priority === key}
                    onClick={() => { edit('priority', key); hide(); returnToText(); }}
                  >
                    <Flag size={16} aria-hidden="true" />
                  </button>
                ))}
              </div>
            </div>
          )}
          {panel === 'list' && (
            <div className="planner-list-popover">
              <div className="planner-qm-lists">
                <button
                  type="button"
                  aria-pressed={!value.listId}
                  onClick={() => { edit('listId', null); hide(); returnToText(); }}
                >
                  {uiText('收集箱')}
                </button>
                {lists.map((l) => (
                  <button
                    key={l.id}
                    type="button"
                    aria-pressed={value.listId === l.id}
                    onClick={() => { edit('listId', l.id); hide(); returnToText(); }}
                  >
                    <span className="planner-list-dot" style={{ '--planner-list-color': resolveListColor(l.name, l.color) }} />
                    {l.name}
                  </button>
                ))}
              </div>
              <div className="planner-qm-divider" />
              {ui.listName == null ? (
                <button
                  type="button"
                  className="planner-qm-row"
                  onClick={() => {
                    setUI({ listName: '', listError: '' });
                    requestAnimationFrame(() => panelRef.current?.querySelector('.planner-inline-list-name')?.focus({ preventScroll: true }));
                  }}
                >
                  <Plus size={14} aria-hidden="true" />
                  <span className="planner-qm-row-text">{uiText('新建清单')}</span>
                </button>
              ) : (
                <div className="planner-inline-new-list">
                  <input
                    className="planner-inline-list-name"
                    aria-label={uiText('清单名称')}
                    placeholder={uiText('清单名称')}
                    maxLength={100}
                    disabled={creatingList}
                    value={ui.listName}
                    onChange={(e) => setUI({ listName: e.target.value, listError: '' })}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); void createInlineList(); }
                      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setUI({ listName: null, listError: '' }); }
                    }}
                  />
                  <button type="button" className="planner-primary" disabled={creatingList || !ui.listName.trim()} aria-label={uiText('创建')} onClick={() => void createInlineList()}>
                    <Check size={14} aria-hidden="true" />
                  </button>
                  <button type="button" disabled={creatingList} aria-label={uiText('取消')} onClick={() => setUI({ listName: null, listError: '' })}>
                    <X size={14} aria-hidden="true" />
                  </button>
                </div>
              )}
              {ui.listError && <p className="planner-alert" role="alert">{uiText(ui.listError)}</p>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
