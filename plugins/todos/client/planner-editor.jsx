import { uiError, uiText } from './i18n.mjs';
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Copy, Ellipsis, Maximize2, Sparkles, Trash2, X } from 'lucide-react';
import TextareaAutosize from 'react-textarea-autosize';
import { closePropertyPanel } from './planner-present.mjs';
import { parseSmartDate } from './planner-smart-date.mjs';
import { TaskProperties } from './planner-task-properties.jsx';

export function PlannerEditor({
  s,
  set,
  call,
  refresh,
  edit,
  save,
  title,
  composing,
  closeEditor,
  deleteItem,
  duplicateTask,
  narrow = false,
}) {
  const form = useRef(null);
  const body = useRef(null);
  const lastText = useRef(null);
  const overflowWrapRef = useRef(null);
  const scrimConsumed = useRef(false);
  const ui = s.editor.ui || {};
  const { item } = s.editor;
  const creation = !item;
  const expanded = Boolean(ui.expanded);
  const compactCreate = narrow && creation && !expanded;
  const panel = ui.panel || '';
  const bodyTooLong = [...s.editor.value.body].length > 20000;
  const moreOpen = Boolean(ui.moreOpen);
  const originalUI = useRef(ui);
  const [ignoredSmartText, setIgnoredSmartText] = useState('');

  const setUI = useCallback(patch => {
    set(old => {
      const editor = old.editor;
      if (!editor || editor.item?.id !== item?.id) return;
      const previous = editor.ui || {};
      const next = typeof patch === 'function' ? patch(previous) : patch;
      if (!next || Object.entries(next).every(([key, value]) => previous[key] === value)) return;
      return { editor: { ...editor, ui: { ...previous, ...next } } };
    });
  }, [set, item?.id]);

  function returnToText() {
    (lastText.current || body.current)?.focus({ preventScroll: true });
  }
  function rememberSelection(event) {
    const el = event.currentTarget;
    lastText.current = el;
    setUI({
      field: el === body.current ? 'body' : 'title',
      selectionStart: el.selectionStart,
      selectionEnd: el.selectionEnd,
      selectionDirection: el.selectionDirection,
    });
  }

  useEffect(() => {
    if (panel !== 'overflow') return;
    overflowWrapRef.current?.querySelector('[role="menuitem"]')?.focus({ preventScroll: true });
    function onPointerDown(e) {
      if (overflowWrapRef.current && !overflowWrapRef.current.contains(e.target)) {
        setUI(closePropertyPanel);
      }
    }
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [panel, setUI]);

  useLayoutEffect(() => {
    const saved = originalUI.current;
    const el = saved.field === 'body' ? body.current : title.current;
    lastText.current = el;
    if (saved.panel) {
      const input = form.current.querySelector('.planner-floating-popover input, .planner-floating-popover select, .planner-floating-popover button');
      input?.focus({ preventScroll: true });
    } else if (saved.autoFocus !== false) {
      el?.focus({ preventScroll: true });
      if (Number.isInteger(saved.selectionStart)) el?.setSelectionRange(saved.selectionStart, saved.selectionEnd, saved.selectionDirection);
    }
    if (saved.bodyScroll) body.current.scrollTop = saved.bodyScroll;
    if (saved.scrollTop) form.current.scrollTop = saved.scrollTop;
  }, []);

  const manualDate = JSON.stringify(s.editor.value.startAt) !== JSON.stringify(s.editor.initial?.startAt)
    || JSON.stringify(s.editor.value.endAt) !== JSON.stringify(s.editor.initial?.endAt)
    || JSON.stringify(s.editor.value.reminderAt) !== JSON.stringify(s.editor.initial?.reminderAt);
  const rawSmart = compactCreate && !manualDate ? parseSmartDate(s.editor.value.title, s.zone) : null;
  useEffect(() => {
    if (!rawSmart && ignoredSmartText) setIgnoredSmartText('');
  }, [rawSmart, ignoredSmartText]);
  const smartMatch = rawSmart && rawSmart.matchedText !== ignoredSmartText ? rawSmart : null;

  function onKeyDown(event) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape' && event.target.tagName === 'SELECT') return;
    if (event.key === 'Escape' && panel && !event.defaultPrevented) {
      event.preventDefault(); event.stopPropagation();
      setUI(closePropertyPanel);
      if (panel === 'overflow') overflowWrapRef.current?.querySelector('.planner-editor-overflow-btn')?.focus({ preventScroll: true });
      else returnToText();
      return;
    }
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.defaultPrevented) {
      event.preventDefault();
      form.current?.requestSubmit();
      return;
    }
    if (event.key === 'Escape' && !event.defaultPrevented) {
      event.preventDefault(); event.stopPropagation();
      if (expanded) { setUI({ expanded: false }); returnToText(); }
      else void closeEditor();
    }
  }

  function handleFormSubmit(event) {
    if (panel === 'dates') { event.preventDefault(); return; }
    const smartOverride = compactCreate && smartMatch
      ? {
          title: smartMatch.cleanTitle,
          ...(smartMatch.timeRange
            ? { startAt: smartMatch.timeRange.startAt, endAt: smartMatch.timeRange.endAt, allDay: false, reminderAt: null }
            : { startAt: smartMatch.plannedDate, endAt: null, allDay: true, ...(smartMatch.reminderAt ? { reminderAt: smartMatch.reminderAt } : {}) }),
        }
      : null;
    void save(event, smartOverride);
  }

  return (
    <>
      <button
        type="button"
        className="planner-editor-scrim"
        aria-label={uiText("关闭详情")}
        tabIndex={-1}
        onPointerDown={(e) => {
          if (panel || moreOpen) {
            e.stopPropagation();
            scrimConsumed.current = true;
            setUI((prev) => ({ ...closePropertyPanel(prev), moreOpen: false }));
          } else {
            scrimConsumed.current = false;
          }
        }}
        onClick={() => {
          if (scrimConsumed.current) {
            scrimConsumed.current = false;
            return;
          }
          void closeEditor();
        }}
      />
      <form
        ref={form}
        className="planner-editor corilo-forest-card"
        data-kind="task"
        data-expanded={expanded || undefined}
        data-compact-create={compactCreate || undefined}
        onKeyDown={onKeyDown}
        onScroll={e => { if (e.target === form.current) setUI({ scrollTop: e.target.scrollTop }); }}
        aria-label={uiText("事项详情")}
        onSubmit={handleFormSubmit}
        onCompositionStart={() => (composing.current = true)}
        onCompositionEnd={() => {
          composing.current = false;
          set(old => ({ compositionEnd: (old.compositionEnd || 0) + 1 }));
        }}
      >
        {narrow && !compactCreate && !expanded && <div className="planner-sheet-handle" aria-hidden="true" />}
        {!compactCreate && (
          <div className="planner-editor-top-bar">
            <TaskProperties
              s={s}
              set={set}
              call={call}
              refresh={refresh}
              setUI={setUI}
              edit={edit}
              panel={panel}
              returnToText={returnToText}
              only={['dates', 'priority']}
              placement="down"
            />
            <button type="button" className="planner-icon-button planner-editor-close" aria-label={uiText("关闭详情")} onClick={() => closeEditor()}>
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        )}
        {s.error && <p className="planner-alert" role="alert">{uiError(s.error)}</p>}
        <label className="planner-editor-title">
          <span className="planner-sr-only">{uiText("标题")}</span>
          <TextareaAutosize
            ref={title}
            onFocus={rememberSelection}
            onSelect={rememberSelection}
            aria-label={uiText("标题")}
            minRows={1}
            maxRows={compactCreate ? 3 : 5}
            placeholder={uiText("要做什么？")}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                event.preventDefault();
                if (creation) form.current?.requestSubmit();
                else body.current?.focus({ preventScroll: true });
              }
            }}
            required
            maxLength={200}
            value={s.editor.value.title}
            onChange={(e) => {
              edit("title", e.target.value);
              if (!e.target.value.trim() && ignoredSmartText) setIgnoredSmartText('');
            }}
          />
        </label>
        {compactCreate && smartMatch && (
          <div className="planner-compact-smart-row">
            <button type="button" className="planner-quick-chip planner-smart-chip" title={smartMatch.matchedText} onClick={() => setIgnoredSmartText(smartMatch.matchedText)}>
              <Sparkles size={11} aria-hidden="true" />{smartMatch.matchedText}<X size={10} aria-hidden="true" />
            </button>
          </div>
        )}
        <label className="planner-editor-description">
          <span className="planner-sr-only">{uiText("说明")}</span>
          <TextareaAutosize
            ref={body}
            onFocus={rememberSelection}
            onSelect={rememberSelection}
            onScroll={e => setUI({ bodyScroll: e.currentTarget.scrollTop })}
            minRows={compactCreate ? 1 : expanded ? 10 : 6}
            maxRows={compactCreate ? 4 : expanded ? 35 : 20}
            placeholder={uiText("描述")}
            aria-label={uiText("说明")}
            aria-invalid={bodyTooLong || undefined}
            value={s.editor.value.body}
            onChange={(e) => edit("body", e.target.value)}
          />
        </label>
        {bodyTooLong && <p className="planner-alert" role="alert">{uiText("描述最多可写 20,000 个字符")}</p>}
        {compactCreate && (
          <TaskProperties
            s={s} set={set} call={call} refresh={refresh} setUI={setUI} edit={edit} panel={panel} returnToText={returnToText}
            compact
            extraTools={
              <>
                <button type="button" className="planner-compact-more" aria-label={uiText("更多")} title={uiText("更多")} aria-expanded={moreOpen} onClick={() => setUI({ panel: '', moreOpen: !moreOpen })}>
                  <Ellipsis size={16} aria-hidden="true" />
                </button>
                <button type="submit" className="planner-primary planner-compact-submit" disabled={s.busy || bodyTooLong || panel === 'dates' || !s.editor.value.title.trim()}>
                  {uiText(s.busy ? "创建中…" : "创建")}
                </button>
              </>
            }
          />
        )}
        {compactCreate && moreOpen && (
          <div className="planner-compact-more-panel">
            <button type="button" className="planner-qm-row" onClick={() => { setUI({ expanded: true, moreOpen: false, panel: '' }); returnToText(); }}>
              <Maximize2 size={15} aria-hidden="true" />
              <span className="planner-qm-row-text">{uiText("展开编辑器")}</span>
            </button>
          </div>
        )}
        {!compactCreate && (
          <footer className="planner-editor-footer-bar">
            <TaskProperties
              s={s}
              set={set}
              call={call}
              refresh={refresh}
              setUI={setUI}
              edit={edit}
              panel={panel}
              returnToText={returnToText}
              only={['list']}
              placement="up"
            />
            <div className="planner-editor-actions">
              {item ? (
                <div ref={overflowWrapRef} className="planner-editor-overflow-wrap">
                  <button
                    type="button"
                    className="planner-icon-button planner-editor-overflow-btn"
                    aria-label={uiText("更多")}
                    title={uiText("更多")}
                    aria-expanded={panel === 'overflow'}
                    aria-haspopup="menu"
                    onClick={() => setUI({ panel: panel === 'overflow' ? '' : 'overflow' })}
                  >
                    <Ellipsis size={16} aria-hidden="true" />
                  </button>
                  {panel === 'overflow' && (
                    <div className="planner-floating-popover planner-editor-overflow-menu" data-placement="up" role="menu">
                      {duplicateTask && (
                        <button
                          type="button"
                          role="menuitem"
                          className="planner-qm-row"
                          onClick={() => { setUI(closePropertyPanel); void duplicateTask(item); }}
                        >
                          <Copy size={15} aria-hidden="true" />
                          <span className="planner-qm-row-text">{uiText("创建副本")}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        role="menuitem"
                        className="planner-qm-row planner-overflow-danger"
                        onClick={() => { setUI(closePropertyPanel); void deleteItem?.(); }}
                      >
                        <Trash2 size={15} aria-hidden="true" />
                        <span className="planner-qm-row-text">{uiText("删除任务")}</span>
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <button type="submit" className="planner-primary" disabled={s.busy || bodyTooLong || panel === 'dates' || !s.editor.value.title.trim()}>
                  {uiText(s.busy ? "创建中…" : "创建")}
                </button>
              )}
            </div>
          </footer>
        )}
      </form>
    </>
  );
}
