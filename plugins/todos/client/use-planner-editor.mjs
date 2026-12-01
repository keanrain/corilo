import { useEffect, useMemo, useRef } from "react";
import { v4 as uuid } from "uuid";
import { Temporal } from "./planner-dates.mjs";
import { newTaskDefaults } from "./planner-defaults.mjs";
import { strip } from "./planner-record.mjs";
import { draftKey, hasPlannerDraft, hasPropertyDraft, plannerDraftChanged } from "./planner-present.mjs";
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
    if (!discard && editor.kind === "task" && editor.item && !editor.conflict &&
      !editor.saveError && plannerDraftChanged(editor)) {
      // Finish a valid edit before switching rows. On failure keep its original
      // version, error, and inputs together so it can be resumed and retried.
      await save();
      if (sequence !== navigation.current || get().pending) return false;
    }
    const active = get().editor;
    const keep = !discard && hasPlannerDraft(active);
    set(old => {
      const drafts = { ...old.drafts };
      const key = draftKey(active.kind, active.item, active.initial);
      if (keep) drafts[key] = active;
      else delete drafts[key];
      return { editor: null, drafts, error: "", notice: keep ? "已保留草稿" : "" };
    });
    if (focus) returnFocus.current?.focus({ preventScroll: true });
    return true;
  }

  async function open(kind, item = null, defaults = {}) {
    const repositioning = kind === "event" && item && Object.hasOwn(defaults, "start");
    const trigger = document.activeElement;
    const current = get().editor;
    if (!repositioning && current?.kind === kind && item && item.id === current.item?.id) return true;
    if (current && !await closeEditor({ focus: false })) return false;
    const { pending, busy, drafts, zone, view, list } = get();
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
    const key = draftKey(kind, item, defaults);
    const restored = drafts?.[key];
    const remaining = { ...drafts };
    delete remaining[key];
    // Retain the draft's base version. An agent or another tab may have edited
    // the record while this editor was closed.
    const conflict = Boolean(restored?.conflict || (item && restored && restored.item.version !== item.version));
    const next = restored
      ? { ...restored, conflict, latest: conflict ? null : restored.latest }
      : { kind, item, value, initial: structuredClone(value) };
    if (restored && repositioning) {
      next.value = { ...restored.value, ...defaults };
      const eventTimes = { ...restored.ui?.eventTimes };
      delete eventTimes.start;
      delete eventTimes.end;
      next.ui = { ...restored.ui, eventTimes };
    }
    set({ editor: next, drafts: remaining, error: next.saveError || "",
      notice: conflict ? "版本冲突，请查看最新记录" : next.saveError ? "保存失败"
        : repositioning ? "调整尚未保存，请核对并保存" : restored ? "未保存" : "" });
    return true;
  }
  const edit = (k, v) => set(old => {
    const editor = old.editor;
    const eventTimes = { ...editor.ui?.eventTimes };
    if (editor.kind === "event") {
      delete eventTimes[k];
      if (k === "timeZone") { delete eventTimes.start; delete eventTimes.end; }
    }
    return {
      editor: { ...editor, saveError: null, ui: { ...editor.ui, eventTimes }, value: { ...editor.value, [k]: v } },
      notice: old.pending || editor.conflict ? old.notice : "未保存",
      error: editor.conflict || old.pending ? old.error : "",
    };
  });
  async function accept(value, p) {
    const e = get().editor;
    const settled = { pending: null, error: "" };
    if (p.operation === "quick-add") {
      const stripped = strip(value);
      set({
        ...settled,
        editor: { kind: "task", item: value, value: stripped, initial: structuredClone(stripped), ui: { field: "body" } },
        notice: "已添加",
      });
    } else if (p.operation === "event-cancel") {
      set({ ...settled, editor: null, notice: "已保存" });
    } else if (p.operation === "task-status") {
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
      const localProperties = hasPropertyDraft(e.ui);
      set({
        ...settled,
        editor: !changed && !localProperties && e.kind === "task" && !e.item ? null
          : { ...e, item: value, value: changed ? e.value : strip(value), saveError: null, conflict: false, latest: null },
        notice: changed || localProperties ? "提交快照已保存，后续输入仍未保存" : "已保存",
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
        ...(p.operation !== "task-status" && p.operation !== "quick-add" && old.editor
          ? { editor: { ...old.editor, saveError: e.message, ...(e.code === "schedule/409"
            ? { conflict: true, latest: null, latestRequest: null } : {}) } }
          : {}),
        pending: e.unknown ? p : null,
        error: e.message,
        notice: e.unknown
          ? "保存结果未知，请先核对操作"
          : e.code === "schedule/409"
            ? p.operation === "task-status" ? "任务已更新，请核对后重试" : "版本冲突，请查看最新记录"
            : "保存失败",
      }));
      if (p.operation === "task-status" && e.code === "schedule/409") {
        const id = p.args.id;
        if (get().editor?.kind === "task" && get().editor.item?.id === id) {
          try {
            const latest = await call("tasks/read", { id }, AbortSignal.timeout(PLANNER_READ_TIMEOUT_MS));
            set(({ editor }) => {
              if (editor?.kind !== "task" || editor.item?.id !== id) return;
              if (hasPlannerDraft(editor)) {
                return { editor: { ...editor, conflict: true, latest }, notice: "版本冲突，请查看最新记录" };
              }
              return { editor: { ...editor, item: latest, value: strip(latest) }, error: "" };
            });
          } catch (readError) {
            set({ error: readError.message });
          }
        }
        await refresh();
      }
    } finally {
      set({ busy: false });
      if (!get().editor && p.method === 'tasks/create' && p.operation !== 'quick-add') requestAnimationFrame(() => {
        if (!get().editor && document.activeElement === document.body) returnFocus.current?.focus({ preventScroll: true });
      });
    }
  }
  async function quickAddTask(rawTitle, overrides = {}) {
    const trimmed = rawTitle.trim();
    if (!trimmed) return false;
    if ([...trimmed].length > 200) {
      set({ error: "文字为空或超出长度限制" });
      return false;
    }
    const current = get().editor;
    if (current && !await closeEditor({ focus: false })) return false;
    const { busy, pending, zone, view, list } = get();
    if (busy || pending) return false;
    const value = {
      title: trimmed,
      body: "",
      status: "open",
      plannedDate: null,
      due: null,
      priority: "normal",
      list: "",
      reminderAt: null,
      ...newTaskDefaults({ view, list, zone }),
      ...overrides,
    };
    const p = {
      operation: "quick-add",
      method: "tasks/create",
      args: { requestId: uuid(), value },
      snapshot: structuredClone(value),
    };
    return Boolean(await submit(p));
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
  async function cancelEvent() {
    const { editor, pending, busy } = get();
    if (pending || busy || editor?.kind !== "event" || !editor.item || editor.conflict) return false;
    const p = {
      operation: "event-cancel",
      method: "calendar/update",
      args: {
        requestId: uuid(),
        id: editor.item.id,
        expected: editor.item.version,
        patch: { status: "cancelled" },
      },
    };
    return Boolean(await submit(p));
  }
  async function save(event) {
    event?.preventDefault();
    const { busy, pending, editor } = get();
    if (composing.current || pending || busy || !editor) return;
    const { kind, item, value } = editor;
    if (editor.conflict) return false;
    if (item && !plannerDraftChanged(editor) && !editor.conflict) {
      set({ notice: "已保存" });
      dismiss.schedule("已保存");
      return true;
    }
    if (!value.title.trim() || [...value.title].length > 200 || [...value.body].length > 20000) {
      const message = !value.title.trim() ? "待办标题不能为空。" : "文字为空或超出长度限制";
      set({ editor: { ...editor, saveError: message }, error: message, notice: "保存失败" });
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
  const value = editor?.value;
  const item = editor?.item;
  useEffect(() => {
    if (editor?.kind !== "task" || !editor.item || editor.conflict || editor.saveError || state.busy ||
      state.pending || state.error || !plannerDraftChanged(editor) || !editor.value.title.trim()) return;
    const timer = setTimeout(() => {
      const current = get().editor;
      if (current?.value === value && current.item === item && !composing.current) void save();
    }, 1200);
    return () => clearTimeout(timer);
  }, [value, item, editor?.kind, editor?.conflict, editor?.saveError, state.busy, state.pending, state.error, state.compositionEnd]);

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
    cancelEvent,
    quickAddTask,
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
