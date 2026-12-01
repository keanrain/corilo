import { uiText, useTodosLocale } from './i18n.mjs';
import React, { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { Bell, CalendarClock, Check, Ellipsis, Maximize2, Minimize2, Trash2, X } from 'lucide-react';
import TextareaAutosize from 'react-textarea-autosize';
import { closePropertyPanel, hasStagedDates, hasPlannerDraft, plannerDraftChanged, plannerRelativeDateLabel } from './planner-present.mjs';
import { TaskProperties, shortcutLabels } from './planner-task-properties.jsx';
import { PlannerLatest } from './planner-latest.jsx';
import { useLinkedTaskLabel } from "./planner-fields.jsx";
import { strip } from "./planner-record.mjs";
import { shiftStart } from "./planner-dates.mjs";
import { toggleAllDay, formEnd, storageEnd, eventEndError } from "./planner-form.mjs";
import { PlannerTimeField } from "./planner-time-field.jsx";
import { reminderShortcuts } from "./planner-time.mjs";

function formatEventSlot(value, language, zone) {
  if (!value?.start) return '';
  try {
    const z = value.timeZone || zone || 'UTC';
    if (value.allDay) {
      const startLabel = plannerRelativeDateLabel(value.start, language, z);
      const endIso = formEnd(value);
      const range = endIso && endIso !== value.start
        ? `${startLabel} – ${plannerRelativeDateLabel(endIso, language, z)}`
        : startLabel;
      return `${range} · ${uiText('全天')}`;
    }
    const startLabel = plannerRelativeDateLabel(value.start, language, z);
    if (!value.end) return startLabel;
    const dayFmt = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: z });
    const startDay = dayFmt.format(new Date(value.start));
    const endDay = dayFmt.format(new Date(value.end));
    if (startDay === endDay) {
      const endTime = new Intl.DateTimeFormat(language, { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: z }).format(new Date(value.end));
      return `${startLabel}–${endTime}`;
    }
    return `${startLabel} – ${plannerRelativeDateLabel(value.end, language, z)}`;
  } catch {
    return '';
  }
}

export function PlannerEditor({
  s,
  set,
  call,
  refresh,
  edit,
  save,
  title,
  composing,
  open,
  closeEditor,
  toggleTask,
  cancelEvent,
  latest,
  reconcile,
  submit,
  narrow = false,
}) {
  const form = useRef(null);
  const body = useRef(null);
  const lastText = useRef(null);
  const eventTimeWrapRef = useRef(null);
  const language = useTodosLocale();
  const ui = s.editor.ui || {};
  const { kind, item } = s.editor;
  const task = kind === 'task';
  const creation = !item;
  const expanded = Boolean(ui.expanded);
  const compactCreate = narrow && task && creation && !expanded;
  const autosave = task && !creation;
  const panel = ui.panel || '';
  const hasUnappliedProperties = panel === 'dates' || hasStagedDates(ui) || ui.listName != null ||
    Object.entries(ui.eventTimes ?? {}).some(([key, draft]) => draft?.source === (s.editor.value[key] ?? null) &&
      draft.zone === (key === 'reminderAt' ? s.zone : s.editor.value.timeZone));
  const bodyTooLong = [...s.editor.value.body].length > 20000;
  const dirty = plannerDraftChanged(s.editor);
  const hasDraft = hasPlannerDraft(s.editor);
  const endError = task ? '' : eventEndError(s.editor.value);
  const moreOpen = Boolean(ui.moreOpen);
  const eventSlotSummary = !task ? formatEventSlot(s.editor.value, language, s.zone) : '';
  const wasBusy = useRef(false);
  const originalUI = useRef(ui);
  const setUI = useCallback(patch => {
    set(old => {
      const editor = old.editor;
      if (!editor || editor.kind !== kind || editor.item?.id !== item?.id) return;
      const previous = editor.ui || {};
      const next = typeof patch === 'function' ? patch(previous) : patch;
      if (!next || Object.entries(next).every(([key, value]) => previous[key] === value)) return;
      return { editor: { ...editor, ui: { ...previous, ...next } } };
    });
  }, [set, kind, item?.id]);
  const setExpanded = value => setUI({ expanded: value });
  function returnToText() {
    (lastText.current || body.current)?.focus({ preventScroll: true });
  }
  function rememberSelection(event) {
    const el = event.currentTarget;
    lastText.current = el;
    setUI({ field: el === body.current ? 'body' : 'title', selectionStart: el.selectionStart,
      selectionEnd: el.selectionEnd, selectionDirection: el.selectionDirection });
  }
  function clockProps(key) {
    return { clockDraft: ui.eventTimes?.[key], onClockDraftChange: draft => setUI(previous => {
      const eventTimes = { ...previous.eventTimes };
      if (draft) eventTimes[key] = draft;
      else delete eventTimes[key];
      return { eventTimes };
    }) };
  }
  useEffect(() => {
    if (panel !== 'event-time') return;
    function onPointerDown(e) {
      if (eventTimeWrapRef.current && !eventTimeWrapRef.current.contains(e.target)) {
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
      const nameInput = saved.panel === 'list' && saved.listName != null && form.current.querySelector('.planner-inline-list-name');
      const input = nameInput || form.current.querySelector('.planner-floating-popover input, .planner-floating-popover select, .planner-floating-popover button');
      input?.focus({ preventScroll: true });
    } else {
      el?.focus({ preventScroll: true });
      if (Number.isInteger(saved.selectionStart)) el?.setSelectionRange(saved.selectionStart, saved.selectionEnd, saved.selectionDirection);
    }
    if (saved.bodyScroll) body.current.scrollTop = saved.bodyScroll;
    if (saved.scrollTop) form.current.scrollTop = saved.scrollTop;
  }, []);

  const savingEditor = s.busy && s.pending?.operation !== 'task-status' && s.pending;
  const feedback = savingEditor ? (creation ? '创建中…' : '保存中…')
    : s.editor.conflict ? '版本冲突，请查看最新记录'
    : s.notice || (dirty ? '未保存' : item ? '已保存' : '');
  const taskId = s.editor.value.taskId;
  const previewTaskId = s.editor.latest?.taskId;
  const listedTask = s.items.find((task) => task.id === taskId);
  const linkedTaskLabel = useLinkedTaskLabel(call, taskId, listedTask?.title);
  const previewTaskLabel = useLinkedTaskLabel(
    call,
    previewTaskId === taskId ? null : previewTaskId,
    s.items.find((task) => task.id === previewTaskId)?.title,
  );
  useEffect(() => {
    if (wasBusy.current && !s.busy && document.activeElement === document.body) {
      (form.current?.querySelector('footer button:not(:disabled)') || lastText.current)?.focus({ preventScroll: true });
    }
    wasBusy.current = s.busy;
  }, [s.busy]);
  function onKeyDown(event) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape' && panel && !event.defaultPrevented) {
      event.preventDefault(); event.stopPropagation();
      setUI(closePropertyPanel);
      returnToText(); return;
    }
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.defaultPrevented) {
      event.preventDefault(); form.current?.requestSubmit(); return;
    }
    if (event.key === 'Escape' && !event.defaultPrevented && event.target.tagName !== 'SELECT') {
      event.preventDefault(); event.stopPropagation(); if (expanded) { setExpanded(false); returnToText(); } else void closeEditor();
    }
    if (event.key !== 'Tab' || getComputedStyle(form.current).position !== 'absolute') return;
    const controls = [...form.current.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary')].filter(el =>
      el.checkVisibility ? el.checkVisibility() : el.getClientRects().length && (!el.closest('details:not([open])') || el.tagName === 'SUMMARY'));
    const first = controls[0], last = controls.at(-1);
    if ((event.shiftKey && event.target === first) || (!event.shiftKey && event.target === last)) {
      event.preventDefault(); (event.shiftKey ? last : first)?.focus();
    }
  }
  function moveStart(next) {
    try {
      const shifted = shiftStart(s.editor.value, next);
      set(old => ({ editor: { ...old.editor, saveError: null, ui: { ...old.editor.ui,
        eventTimes: { ...(old.editor.ui?.eventTimes?.reminderAt && { reminderAt: old.editor.ui.eventTimes.reminderAt }) } },
        value: { ...old.editor.value, ...shifted } }, notice: "未保存", error: "" }));
    } catch {
      edit("start", next);
    }
  }
  const field = (label, k, type = "text") => (
    <label>
      {label}
      <input
        type={type}
        list={k === "timeZone" ? "corilo-planner-zones" : undefined}
        value={s.editor.value[k] ?? ""}
        onChange={(e) =>
          edit(
            k,
            e.target.value ||
              (["plannedDate", "reminderAt"].includes(k) ? null : ""),
          )
        }
      />
    </label>
  );
  return (
    <><button type="button" className="planner-editor-scrim" aria-label={uiText("收起详情")} disabled={s.busy || Boolean(s.pending)} onClick={() => closeEditor()}/>
    <form
      ref={form}
      className="planner-editor corilo-forest-card"
      data-kind={s.editor.kind}
      data-expanded={expanded || undefined}
      data-compact-create={compactCreate || undefined}
      onKeyDown={onKeyDown}
      onScroll={e => { if (e.target === form.current) setUI({ scrollTop: e.target.scrollTop }); }}
      aria-label={uiText("事项详情")}
      onSubmit={event => {
        if (hasUnappliedProperties || form.current.querySelector('[data-unfinished="true"]')) { event.preventDefault(); return; }
        void save(event);
      }}
      onCompositionStart={() => (composing.current = true)}
      onCompositionEnd={() => {
        composing.current = false;
        set(old => ({ compositionEnd: (old.compositionEnd || 0) + 1 }));
      }}
    >
      {!compactCreate && (
        <>
          <div className="planner-editor-top-bar">
            {task && item && (
              <button
                type="button"
                className="planner-task-check planner-editor-check"
                role="checkbox"
                data-priority={s.editor.value.priority}
                aria-checked={s.editor.value.status === 'done'}
                aria-label={uiText(s.editor.value.status === 'open' ? '完成：{title}' : '恢复：{title}', { title: s.editor.value.title || item.title })}
                disabled={s.busy || Boolean(s.pending) || Boolean(s.editor.conflict)}
                onClick={() => void toggleTask?.(item)}
              >
                {s.editor.value.status === 'done' && <Check size={12} strokeWidth={2.5} aria-hidden="true" />}
              </button>
            )}
            {task ? (
              <TaskProperties s={s} set={set} call={call} refresh={refresh} setUI={setUI} edit={edit} open={open} panel={panel} returnToText={returnToText} />
            ) : (
              <div ref={eventTimeWrapRef} className="planner-event-time-wrap">
                <button
                  type="button"
                  className="planner-event-time-pill"
                  data-error={endError ? "true" : undefined}
                  aria-label={uiText("日期设置")}
                  aria-expanded={panel === 'event-time'}
                  onClick={() => setUI({ panel: panel === 'event-time' ? '' : 'event-time' })}
                >
                  <CalendarClock size={15} aria-hidden="true" />
                  <span>{eventSlotSummary || uiText("日期设置")}</span>
                  {s.editor.value.reminderAt && <Bell size={12} className="planner-event-bell" aria-hidden="true" />}
                </button>
                {panel === 'event-time' && (
                  <div className="planner-floating-popover planner-floating-event-time" role="dialog" aria-label={uiText("日期设置")}>
                    <div className="planner-event-props">
                      <div className="planner-event-prop-row">
                        <span className="planner-event-prop-label">{uiText("全天")}</span>
                        <label className="planner-switch">
                          <input
                            type="checkbox"
                            aria-label={uiText("全天")}
                            checked={s.editor.value.allDay}
                            onChange={(e) => {
                              try {
                                const next = toggleAllDay(s.editor.value, e.target.checked);
                                set((old) => ({
                                  editor: { ...old.editor, saveError: null, ui: { ...old.editor.ui, eventTimes: null }, value: { ...old.editor.value, ...next } },
                                  error: "",
                                  notice: "未保存",
                                }));
                              } catch (err) {
                                set({ error: err.message });
                              }
                            }}
                          />
                          <span className="planner-switch-track" aria-hidden="true" />
                        </label>
                      </div>
                      {s.editor.value.allDay ? (
                        <>
                          <div className="planner-event-prop-row">
                            <label className="planner-event-inline-date">
                              <span className="planner-event-prop-label">{uiText("开始")}</span>
                              <input type="date" value={s.editor.value.start} onChange={(e) => moveStart(e.target.value)} />
                            </label>
                          </div>
                          <div className="planner-event-prop-row">
                            <label className="planner-event-inline-date">
                              <span className="planner-event-prop-label">{uiText("结束")}</span>
                              <input type="date" value={formEnd(s.editor.value) ?? ""} aria-invalid={endError ? "true" : undefined}
                                onChange={(e) => edit("end", storageEnd(e.target.value))} />
                            </label>
                          </div>
                        </>
                      ) : (
                        <>
                          <PlannerTimeField {...clockProps("start")} label={uiText("开始")} value={s.editor.value.start}
                            zone={s.editor.value.timeZone} showZone={false} onChange={moveStart} />
                          <PlannerTimeField {...clockProps("end")} label={uiText("结束")} value={s.editor.value.end}
                            zone={s.editor.value.timeZone} showZone={false} onChange={(end) => edit("end", end)}>
                            <div className="planner-event-durations">
                              {[30, 60].map((minutes) => {
                                const activeDur = Math.round((Date.parse(s.editor.value.end) - Date.parse(s.editor.value.start)) / 60000) === minutes;
                                return (
                                  <button
                                    key={minutes}
                                    type="button"
                                    data-active={activeDur || undefined}
                                    onClick={() => {
                                      try {
                                        const value = shiftStart(s.editor.value, s.editor.value.start, minutes);
                                        set((old) => {
                                          const eventTimes = { ...old.editor.ui?.eventTimes };
                                          delete eventTimes.end;
                                          return {
                                            editor: {
                                              ...old.editor,
                                              saveError: null,
                                              ui: { ...old.editor.ui, eventTimes },
                                              value: { ...old.editor.value, ...value },
                                            },
                                            error: "",
                                            notice: old.pending || old.editor.conflict ? old.notice : "未保存",
                                          };
                                        });
                                      } catch (e) {
                                        set({ error: e.message });
                                      }
                                    }}
                                  >
                                    {minutes}{" "}{uiText("分钟")}
                                  </button>
                                );
                              })}
                            </div>
                          </PlannerTimeField>
                        </>
                      )}
                      {endError && <p className="planner-alert" role="alert">{uiText(endError)}</p>}
                      <PlannerTimeField {...clockProps("reminderAt")} label={uiText("提醒")} value={s.editor.value.reminderAt} zone={s.zone}
                        showZone={false} clearable warnPast onChange={(at) => edit("reminderAt", at)}>
                        <div className="planner-time-shortcuts">
                          {reminderShortcuts(s.editor.value, s.editor.kind, s.zone).map((shortcut) => (
                            <button key={shortcut.key} type="button" onClick={() => edit("reminderAt", shortcut.instant)}>{uiText(shortcutLabels[shortcut.key])}</button>
                          ))}
                        </div>
                      </PlannerTimeField>
                    </div>
                    <div className="planner-event-popover-footer">
                      <button type="button" className="planner-primary" onClick={() => { setUI(closePropertyPanel); returnToText(); }}>
                        {uiText("完成")}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
            <div className="planner-editor-actions">
              {autosave && s.editor.saveError && !s.editor.conflict && !s.pending && (
                <button type="submit" disabled={s.busy || bodyTooLong || hasUnappliedProperties}>{uiText("重试保存")}</button>
              )}
              {!task && item && (
                <button type="button" className="planner-icon-button planner-delete-event" aria-label={uiText("删除日程")} title={uiText("删除日程")}
                  disabled={s.busy || Boolean(s.pending) || Boolean(s.editor.conflict)} onClick={() => void cancelEvent?.()}>
                  <Trash2 size={15} aria-hidden="true" />
                </button>
              )}
              <button type="button" className="planner-icon-button" aria-label={uiText(expanded ? "收起编辑器" : "展开编辑器")} aria-expanded={expanded}
                onClick={() => { setExpanded(!expanded); returnToText(); }}>{expanded ? <Minimize2 size={16}/> : <Maximize2 size={16}/>}</button>
              <button type="button" className="planner-icon-button" aria-label={uiText("关闭详情")} disabled={s.busy || Boolean(s.pending)} onClick={() => closeEditor()}><X size={18} aria-hidden="true" /></button>
            </div>
          </div>
          <div className="planner-editor-divider" aria-hidden="true" />
        </>
      )}
      {s.error && <p className="planner-alert" role="alert">{uiText(s.error)}</p>}
      {!task && endError && panel !== 'event-time' && <p className="planner-alert" role="alert">{uiText(endError)}</p>}
      <label className="planner-editor-title"><span className="planner-sr-only">{uiText("标题")}</span><TextareaAutosize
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
              form.current?.requestSubmit();
            }
          }}
          required
          maxLength={200}
          value={s.editor.value.title}
          onChange={(e) => edit("title", e.target.value)}
        />
      </label>
      <label className="planner-editor-description"><span className="planner-sr-only">{uiText("说明")}</span><TextareaAutosize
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
      {task && compactCreate && <TaskProperties s={s} set={set} call={call} refresh={refresh} setUI={setUI} edit={edit} open={open} panel={panel} returnToText={returnToText}
        compact={compactCreate}
        extraTools={<>
          <button type="button" className="planner-compact-more" aria-label={uiText("更多")} title={uiText("更多")} aria-expanded={moreOpen} onClick={() => setUI({ panel: '', moreOpen: !moreOpen })}><Ellipsis size={16} aria-hidden="true" /></button>
          <button type="submit" className="planner-primary planner-compact-submit" disabled={s.busy || Boolean(s.pending) || Boolean(endError) || bodyTooLong || hasUnappliedProperties || Boolean(s.editor.conflict) || !s.editor.value.title.trim()}>
            {uiText(s.busy ? "创建中…" : "创建")}
          </button>
        </>} />}
      {compactCreate && moreOpen && <div className="planner-compact-more-panel">
        <button type="button" className="planner-qm-row" onClick={() => { setUI({ expanded: true, moreOpen: false, panel: '' }); returnToText(); }}>
          <Maximize2 size={15} aria-hidden="true" />
          <span className="planner-qm-row-text">{uiText("展开编辑器")}</span>
        </button>
        {hasDraft && <>
          <div className="planner-qm-divider" />
          <button type="button" className="planner-qm-row" disabled={s.busy || Boolean(s.pending)}
            onClick={() => closeEditor({ discard: true })}>
            <span className="planner-qm-row-text">{uiText("放弃草稿")}</span>
          </button>
        </>}
      </div>}
      {s.editor.latest && (
        <section>
          <h3>{uiText("服务器最新内容")}</h3>
          <PlannerLatest kind={s.editor.kind} value={s.editor.latest} zone={s.zone}
            linkedTaskLabel={previewTaskId === taskId ? linkedTaskLabel : previewTaskLabel} />
          <p className="planner-conflict-help">{uiText("保留输入会用当前表单的全部内容替换此版本，请先核对以上字段。")}</p>
          <button
            type="button"
            disabled={s.busy || Boolean(s.pending)}
            onClick={() =>
              set({
                editor: {
                  ...s.editor,
                  item: s.editor.latest,
                  latest: null,
                  saveError: null,
                  conflict: false,
                },
                error: "",
                notice: "未保存",
              })
            }
          >{uiText("保留输入，按最新版本编辑")}</button>
          <button
            type="button"
            disabled={s.busy || Boolean(s.pending)}
            onClick={() =>
              set({
                editor: {
                  ...s.editor,
                  item: s.editor.latest,
                  value: strip(s.editor.latest),
                  ui: { ...ui, panel: '', dates: null, dateTimes: null, eventTimes: null, listName: null, listError: '', dateError: '' },
                  latest: null,
                  saveError: null,
                  conflict: false,
                },
                error: "",
                notice: "",
              })
            }
          >{uiText("采用服务器内容")}</button>
        </section>
      )}
      {(!compactCreate || s.pending) && <footer data-autosave={autosave || undefined}>
        {!autosave && !compactCreate && <p className="planner-editor-save-state" role="status">{uiText(feedback)}</p>}
        {!autosave && !compactCreate && <button type="submit" disabled={s.busy || Boolean(s.pending) || Boolean(endError) || bodyTooLong || hasUnappliedProperties || Boolean(s.editor.conflict) || !s.editor.value.title.trim()}>
          {uiText(creation ? (s.busy ? "创建中…" : "创建") : (s.busy ? "保存中…" : "保存"))}
        </button>}
        {hasDraft && !compactCreate && <button type="button" disabled={s.busy || Boolean(s.pending)}
          onClick={() => closeEditor({ discard: true })}>{uiText("放弃草稿")}</button>}
        {s.editor.item && s.editor.conflict && (
          <button
            type="button"
            disabled={s.busy || Boolean(s.pending)}
            onClick={latest}
          >{uiText("查看最新记录")}</button>
        )}
        {s.pending && (
          <>
            <button type="button" disabled={s.busy} onClick={reconcile}>{uiText("核对操作")}</button>
            {s.notice === "未找到回执，可重试原请求" && (
              <button
                type="button"
                disabled={s.busy}
                onClick={() => submit(s.pending)}
              >{uiText("重试原请求")}</button>
            )}
          </>
        )}
      </footer>}
    </form></>
  );
}
