import { uiText } from './i18n.mjs';
import React, { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { Maximize2, Minimize2, X } from 'lucide-react';
import TextareaAutosize from 'react-textarea-autosize';
import { hasPlannerDraft, plannerDraftChanged } from './planner-present.mjs';
import { TaskProperties, shortcutLabels } from './planner-task-properties.jsx';
import { PlannerLatest } from './planner-latest.jsx';
import { options, useLinkedTaskLabel } from "./planner-fields.jsx";
import { strip } from "./planner-record.mjs";
import { shiftStart } from "./planner-dates.mjs";
import { toggleAllDay, formEnd, storageEnd, eventEndError, moreHasValue } from "./planner-form.mjs";
import { PlannerTimeField } from "./planner-time-field.jsx";
import { reminderShortcuts } from "./planner-time.mjs";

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
  latest,
  reconcile,
  submit,
}) {
  const form = useRef(null);
  const body = useRef(null);
  const lastText = useRef(null);
  const ui = s.editor.ui || {};
  const { kind, item } = s.editor;
  const task = kind === 'task';
  const creation = !item;
  const autosave = task && !creation;
  const expanded = Boolean(ui.expanded);
  const panel = ui.panel || '';
  const hasUnappliedProperties = panel === 'dates' || (panel === 'list' && ui.listName != null) ||
    Object.entries(ui.eventTimes ?? {}).some(([key, draft]) => draft?.source === (s.editor.value[key] ?? null) &&
      draft.zone === (key === 'reminderAt' ? s.zone : s.editor.value.timeZone));
  const bodyTooLong = [...s.editor.value.body].length > 20000;
  const dirty = plannerDraftChanged(s.editor);
  const hasDraft = hasPlannerDraft(s.editor);
  const endError = task ? '' : eventEndError(s.editor.value);
  const hasFolded = moreHasValue(kind, s.editor.value, s.zone);
  const moreOpen = ui.moreOpen ?? hasFolded;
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
  useLayoutEffect(() => {
    const saved = originalUI.current;
    const el = saved.field === 'body' ? body.current : title.current;
    lastText.current = el;
    if (saved.panel) {
      const nameInput = saved.panel === 'list' && saved.listName != null && form.current.querySelector('.planner-inline-list-name');
      const input = nameInput || form.current.querySelector('.planner-property-panel input, .planner-property-panel select, .planner-property-panel button');
      input?.focus({ preventScroll: true });
    } else {
      el?.focus({ preventScroll: true });
      if (Number.isInteger(saved.selectionStart)) el?.setSelectionRange(saved.selectionStart, saved.selectionEnd, saved.selectionDirection);
    }
    if (saved.bodyScroll) body.current.scrollTop = saved.bodyScroll;
    if (saved.scrollTop) form.current.scrollTop = saved.scrollTop;
  }, []);
  const previousFolded = useRef(hasFolded);
  useEffect(() => {
    if (!previousFolded.current && hasFolded) setUI({ moreOpen: true });
    previousFolded.current = hasFolded;
  }, [hasFolded, setUI]);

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
      setUI({ panel: '', dates: null, dateTimes: null, dateError: '', listName: null, listError: '' });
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
      <div className="planner-editor-heading"><div className="planner-editor-heading-copy"><h2>{task ? uiText(s.editor.item ? "任务详情" : "新建任务") : uiText("日程详情")}</h2>
          {autosave && <span className="planner-autosave-status" role="status">{uiText(feedback)}</span>}
          {autosave && s.editor.saveError && !s.editor.conflict && !s.pending &&
            <button type="submit" disabled={s.busy || bodyTooLong || hasUnappliedProperties}>{uiText("重试保存")}</button>}
        </div>
        <div className="planner-editor-actions">
          <button type="button" className="planner-icon-button" aria-label={uiText("关闭详情")} disabled={s.busy || Boolean(s.pending)} onClick={() => closeEditor()}><X size={18} aria-hidden="true" /></button>
          <button type="button" className="planner-icon-button" aria-label={uiText(expanded ? "收起编辑器" : "展开编辑器")} aria-expanded={expanded}
            onClick={() => { setExpanded(!expanded); returnToText(); }}>{expanded ? <Minimize2 size={16}/> : <Maximize2 size={16}/>}</button>
        </div>
      </div>
      {s.error && <p className="planner-alert" role="alert">{uiText(s.error)}</p>}
      <label className="planner-editor-title"><span className="planner-sr-only">{uiText("标题")}</span><TextareaAutosize
          ref={title}
          onFocus={rememberSelection}
          onSelect={rememberSelection}
          aria-label={uiText("标题")}
          minRows={1}
          maxRows={5}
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
          minRows={expanded ? 9 : 2}
          maxRows={expanded ? 35 : 12}
          placeholder={uiText("描述")}
          aria-label={uiText("说明")}
          aria-invalid={bodyTooLong || undefined}
          value={s.editor.value.body}
          onChange={(e) => edit("body", e.target.value)}
        />
      </label>
      {bodyTooLong && <p className="planner-alert" role="alert">{uiText("描述最多可写 20,000 个字符")}</p>}
      {task ? <TaskProperties s={s} set={set} call={call} refresh={refresh} setUI={setUI} edit={edit} open={open} panel={panel} returnToText={returnToText}/> : (
        <div className="planner-editor-properties">
          <label>{uiText("全天")}<input
              type="checkbox"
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
          </label>
          {s.editor.value.allDay ? (
            <label>{uiText("开始")}<input
                type="date"
                value={s.editor.value.start}
                onChange={(e) => moveStart(e.target.value)}
              />
            </label>
          ) : (
            <PlannerTimeField {...clockProps("start")} label={uiText("开始")} value={s.editor.value.start}
              zone={s.editor.value.timeZone} onChange={moveStart} />
          )}
          {s.editor.value.allDay
            ? <label>{uiText("结束")}<input type="date" value={formEnd(s.editor.value) ?? ""}
                aria-invalid={endError ? "true" : undefined}
                onChange={(e) => edit("end", storageEnd(e.target.value))} /></label>
            : <PlannerTimeField {...clockProps("end")} label={uiText("结束")} value={s.editor.value.end}
                zone={s.editor.value.timeZone} onChange={(end) => edit("end", end)} />}
          {!s.editor.value.allDay &&
            [30, 60].map((minutes) => (
              <button
                key={minutes}
                type="button"
                onClick={() => {
                  try {
                    const value = shiftStart(
                      s.editor.value,
                      s.editor.value.start,
                      minutes,
                    );
                    set((old) => ({
                      editor: {
                        ...old.editor,
                        value: { ...old.editor.value, ...value },
                      },
                    }));
                  } catch (e) {
                    set({ error: e.message });
                  }
                }}
              >
                {minutes}{" "}{uiText("分钟")}</button>
            ))}
        </div>
      )}
      {endError && <p className="planner-alert" role="alert">{uiText(endError)}</p>}
      {!task && <PlannerTimeField {...clockProps("reminderAt")} label={uiText("提醒")} value={s.editor.value.reminderAt} zone={s.zone}
        clearable warnPast onChange={(at) => edit("reminderAt", at)}>
        <div className="planner-time-shortcuts">
          {reminderShortcuts(s.editor.value, s.editor.kind, s.zone).map((shortcut) => (
            <button key={shortcut.key} type="button" onClick={() => edit("reminderAt", shortcut.instant)}>{uiText(shortcutLabels[shortcut.key])}</button>
          ))}
        </div>
      </PlannerTimeField>}
      <details className="planner-editor-more" open={moreOpen || undefined}
        onToggle={e => { if (e.currentTarget.open !== Boolean(moreOpen)) setUI({ moreOpen: e.currentTarget.open }); }}>
        <summary>{uiText("更多")}</summary>
        <div className="planner-editor-more-fields">
      <label>{uiText("状态")}<select
          aria-label={uiText("状态")}
          value={s.editor.value.status}
          onChange={(e) => edit("status", e.target.value)}
        >
          {options(
            s.editor.kind === "task"
              ? [
                  ["open", uiText("未完成")],
                  ["done", uiText("完成")],
                  ["cancelled", uiText("取消")],
                ]
              : [
                  ["active", uiText("有效")],
                  ["cancelled", uiText("取消")],
                ],
          )}
        </select>
      </label>
          {!task && (
            <>
          {field(uiText("日程原时区"), "timeZone")}
          {field(uiText("地点"), "location")}
          <label>{uiText("关联任务")}<select
              aria-label={uiText("关联任务")}
              value={s.editor.value.taskId ?? ""}
              onChange={(e) => edit("taskId", e.target.value || null)}
            >
              {options([
                ["", uiText("独立事件")],
                ...(taskId && !listedTask ? [[taskId, linkedTaskLabel]] : []),
                ...s.items.map((t) => [t.id, t.id === taskId ? linkedTaskLabel : t.title]),
              ])}
            </select>
          </label>

            </>
          )}
        </div>
      </details>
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
      <footer data-autosave={autosave || undefined}>
        {!autosave && <p className="planner-editor-save-state" role="status">{uiText(feedback)}</p>}
        {!autosave && <button type="submit" disabled={s.busy || Boolean(s.pending) || Boolean(endError) || bodyTooLong || hasUnappliedProperties || Boolean(s.editor.conflict) || !s.editor.value.title.trim()}>
          {uiText(creation ? (s.busy ? "创建中…" : "创建") : (s.busy ? "保存中…" : "保存"))}
        </button>}
        {hasDraft && <button type="button" disabled={s.busy || Boolean(s.pending)}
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
      </footer>
    </form></>
  );
}
