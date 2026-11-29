import { uiText } from './i18n.mjs';
import { useEffect, useMemo, useRef } from "react";
import { v4 as uuid } from "uuid";
import { Temporal } from "./planner-dates.mjs";
import { newTaskDefaults } from "./planner-defaults.mjs";
import { strip } from "./planner-record.mjs";
import { plannerDraftChanged } from "./planner-present.mjs";
import { PLANNER_READ_TIMEOUT_MS } from "./planner-api.mjs";
import { createNoticeDismisser } from "./planner-notices.mjs";
import { eventEndError } from "./planner-form.mjs";
export function usePlannerEditor({ get, set, call, refresh }) {
  const title = useRef(),
    returnFocus = useRef(),
    composing = useRef(false);
  // Success notices fade after a few seconds; everything else persists.
  const dismiss = useMemo(() => createNoticeDismisser({ get, set }), [get, set]);
  useEffect(() => {
    dismiss.schedule(get().notice);
    return dismiss.dispose;
  }, [dismiss, get]);
  const saving = useRef(null);
  const navigation = useRef(0);

  // Complete a pending autosave before leaving a detail. Only the most recent
  // navigation can act; an edit made during the write stays in its own editor.
  async function closeEditor({ discard = false, focus = true } = {}) {
    const sequence = ++navigation.current;
    if (saving.current) await saving.current;
    const { editor, pending, busy } = get();
    if (sequence !== navigation.current || pending || busy) return false;
    if (!editor) return true;
    let taskDraft = get().taskDraft;
    if (editor.kind === "task" && !editor.item) {
      taskDraft = !discard && plannerDraftChanged(editor) ? editor : null;
    } else if (plannerDraftChanged(editor)) {
      if (editor.kind === "event") {
        if (!window.confirm(uiText("关闭编辑并放弃未提交的修改？"))) return false;
      } else {
        if (editor.conflict || !await save()) return false;
        if (sequence !== navigation.current || plannerDraftChanged(get().editor)) return false;
      }
    }
    set({ editor: null, taskDraft, error: "", notice: "" });
    if (focus) returnFocus.current?.focus({ preventScroll: true });
    return true;
  }

  async function open(kind, item = null, defaults = {}) {
    const repositioning = kind === "event" && item && Object.hasOwn(defaults, "start");
    const trigger = document.activeElement;
    const current = get().editor;
    if (kind === "task" && current?.kind === kind && item && item.id === current.item?.id) return true;
    if (current && !await closeEditor({ focus: false })) return false;
    const { pending, busy, taskDraft, zone, view, list } = get();
    if (pending || busy) return;
    returnFocus.current = trigger;
    const day = Temporal.Now.plainDateISO(zone).toString();
    const value = item
      ? { ...strip(item), ...defaults }
      : kind === "task"
        ? {
            title: "",
            body: "",
            status: "open",
            plannedDate: null,
            due: null,
            priority: "normal",
            list: "",
            reminderAt: null,
            ...newTaskDefaults({ view, list, zone }),
            ...defaults,
          }
        : {
            title: "",
            body: "",
            status: "active",
            allDay: true,
            start: day,
            end: Temporal.PlainDate.from(day).add({ days: 1 }).toString(),
            timeZone: zone,
            taskId: null,
            location: "",
            reminderAt: null,
            ...defaults,
          };
    const restored = kind === "task" && !item ? taskDraft : null;
    set({ editor: restored || { kind, item, value, initial: structuredClone(value) },
      ...(restored ? { taskDraft: null } : {}), error: "",
      notice: repositioning ? "调整尚未保存，请核对并保存" : restored ? "未保存" : "" });
    setTimeout(() => title.current?.focus(), 0);
    return true;
  }
  const edit = (k, v) =>
    set((old) => ({
      editor: { ...old.editor, value: { ...old.editor.value, [k]: v } },
      notice: "未保存",
      error: old.editor.conflict || old.pending ? old.error : "",
    }));
  async function accept(value, p) {
    const e = get().editor;
    const settled = { pending: null, error: "" };
    if (p.operation === "task-status") {
      const active = e?.kind === "task" && e.item?.id === value.id;
      // A row action can finish while someone is typing in its open details.
      // Move the version forward without replacing that text or a newer status.
      const changedStatus = active && e.value.status !== p.previousStatus;
      const updated = active ? { ...e, item: value, value: { ...e.value,
        status: changedStatus ? e.value.status : value.status } } : e;
      set({ ...settled, ...(active ? { editor: updated } : {}),
        undoTask: value.status === "done" ? value : null,
        notice: updated ? (plannerDraftChanged(updated) ? "未保存" : "已保存")
          : value.status === "done" ? "任务已完成" : "任务已恢复" });
    } else if (e) {
      const changed = JSON.stringify(e.value) !== JSON.stringify(p.snapshot);
      set({
        ...settled,
        editor: !changed && e.kind === "task" && !e.item ? null
          : { ...e, item: value, value: changed ? e.value : strip(value), conflict: false, latest: null },
        notice: changed ? "提交快照已保存，后续输入仍未保存" : "已保存",
      });

    } else set(settled);
    dismiss.schedule(get().notice);
    await refresh();
  }
  async function submit(p) {
    const { busy, pending } = get();
    if (busy || (pending && pending !== p)) return;
    set({ busy: true, pending: p, error: "" });
    try {
      await accept(await call(p.method, p.args), p);
      return true;
    } catch (e) {
      set((old) => ({
        ...(e.code === "schedule/409" && p.operation !== "task-status" && old.editor
          ? { editor: { ...old.editor, conflict: true, latest: null, latestRequest: null } }
          : {}),
        pending: e.unknown ? p : null,
        error: e.message,
        notice: e.unknown
          ? "保存结果未知，请先核对操作"
          : e.code === "schedule/409"
            ? p.operation === "task-status" ? "任务已更新，请核对后重试" : "版本冲突，请查看最新记录"
            : "保存失败",
      }));
      if (p.operation === "task-status" && e.code === "schedule/409") await refresh();
    } finally {
      set({ busy: false });
      if (!get().editor && p.method === 'tasks/create') requestAnimationFrame(() => {
        if (!get().editor && document.activeElement === document.body) returnFocus.current?.focus({ preventScroll: true });
      });
    }
  }
  async function toggleTask(item) {
    const { editor, pending, busy } = get();
    if (pending || busy) return;
    let expected = item.version;
    if (editor?.kind === "task" && editor.item?.id === item.id) {
      if (editor.conflict) return;
      if (plannerDraftChanged(editor)) {
        if (!await save() || plannerDraftChanged(get().editor)) return;
      }
      const saved = get().editor;
      if (saved?.item?.id !== item.id) return;
      expected = saved.item.version;
    }
    const p = {
      operation: "task-status",
      method: "tasks/update",
      previousStatus: item.status,
      args: { requestId: uuid(), id: item.id, expected,
        patch: { status: item.status === "open" ? "done" : "open" } },
    };
    await submit(p);
  }
  async function save(event) {
    event?.preventDefault();
    const { busy, pending, editor } = get();
    if (composing.current || pending || busy || !editor) return;
    const { kind, item, value } = editor;
    if (item && !plannerDraftChanged(editor) && !editor.conflict) {
      set({ notice: "已保存" });
      dismiss.schedule("已保存");
      return true;
    }
    if (!value.title.trim() || [...value.title].length > 200 || [...value.body].length > 20000) {
      set({ error: !value.title.trim() ? "待办标题不能为空。" : "文字为空或超出长度限制" });
      return false;
    }
    if (kind === "event" && eventEndError(value)) return false;
    const p = {
      method: `${kind === "task" ? "tasks" : "calendar"}/${item ? "update" : "create"}`,
      args: item
        ? {
            requestId: uuid(),
            id: item.id,
            expected: item.version,
            patch: value,
          }
        : { requestId: uuid(), value },
      snapshot: structuredClone(value),
    };
    const request = submit(p);
    saving.current = request;
    try { return await request; }
    finally { if (saving.current === request) saving.current = null; }
  }

  const state = get();
  const editor = state.editor;
  useEffect(() => {
    if (editor?.kind !== "task" || !editor.item || editor.conflict || state.busy ||
      state.pending || state.error || !plannerDraftChanged(editor) || !editor.value.title.trim()) return;
    const timer = setTimeout(() => {
      if (get().editor === editor && !composing.current) void save();
    }, 1200);
    return () => clearTimeout(timer);
  }, [editor, state.busy, state.pending, state.error]);

  async function reconcile() {
    const { pending: p, busy } = get();
    if (!p || busy) return;
    set({ busy: true });
    try {
      const r = await call("requests/read", { requestId: p.args.requestId });
      if (r.found) await accept(r.value, p);
      else set({ notice: "未找到回执，可重试原请求" });
    } catch (e) {
      set({ error: e.message });
    } finally {
      set({ busy: false });
    }
  }
  async function latest() {
    const { editor, busy, pending } = get();
    if (busy || pending || !editor?.conflict || !editor.item) return;
    const request = Symbol();
    set({ editor: { ...editor, latest: null, latestRequest: request } });
    try {
      const item = await call(
        `${editor.kind === "task" ? "tasks" : "calendar"}/read`,
        { id: editor.item.id },
        AbortSignal.timeout(PLANNER_READ_TIMEOUT_MS),
      );
      const current = get().editor;
      if (current?.conflict && current.latestRequest === request) {
        set({ editor: { ...current, latest: item, latestRequest: null } });
      }
    } catch (e) {
      const current = get().editor;
      if (current?.conflict && current.latestRequest === request) {
        set({ editor: { ...current, latestRequest: null }, error: e.message });
      }
    }
  }
  return {
    open,
    closeEditor,
    toggleTask,
    edit,
    save,
    title,
    returnFocus,
    composing,
    latest,
    reconcile,
    submit,
  };
}
