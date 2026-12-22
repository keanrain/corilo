import { useEffect, useRef } from "react";
import { uiText } from "./i18n.mjs";
import { Temporal } from "./planner-dates.mjs";
import { newTaskDefaults } from "./planner-defaults.mjs";
import { strip } from "./planner-record.mjs";
import { plannerDraftChanged } from "./planner-present.mjs";
import { classifyTask } from "../task-service.mjs";

function classifyForSummary(task, zone) {
  const isTrashed = Boolean(task?.deletedAt);
  const isDone = !isTrashed && task?.status === "done";
  const active = !isTrashed && task?.status === "open";
  let isToday = false;
  let isFuture = false;
  if (active && task.startAt) {
    try {
      const c = classifyTask(task, zone || "UTC", Temporal.Now.instant().toString());
      isToday = Boolean(c.group);
      isFuture = Boolean(c.future);
    } catch {}
  }
  return {
    active,
    isDone,
    isTrashed,
    isToday,
    isFuture,
    isInbox: active && !task.listId,
    listId: active ? task.listId ?? null : null,
  };
}

function patchSummaryOptimistic(summary, oldTask, nextTask, zone) {
  if (!summary) return summary;
  const prev = classifyForSummary(oldTask, zone);
  const next = classifyForSummary(nextTask, zone);
  const clamp = (n) => Math.max(0, n);
  const views = {
    inbox: clamp((summary.views?.inbox ?? 0) + (next.isInbox ? 1 : 0) - (prev.isInbox ? 1 : 0)),
    today: clamp((summary.views?.today ?? 0) + (next.isToday ? 1 : 0) - (prev.isToday ? 1 : 0)),
    future: clamp((summary.views?.future ?? 0) + (next.isFuture ? 1 : 0) - (prev.isFuture ? 1 : 0)),
    all: clamp((summary.views?.all ?? 0) + (next.active ? 1 : 0) - (prev.active ? 1 : 0)),
  };
  const lists = (summary.lists ?? []).map((l) => ({
    ...l,
    count: clamp((l.count ?? 0) + (next.listId === l.id ? 1 : 0) - (prev.listId === l.id ? 1 : 0)),
  }));
  return {
    ...summary,
    views,
    lists,
    doneCount: clamp((summary.doneCount ?? 0) + (next.isDone ? 1 : 0) - (prev.isDone ? 1 : 0)),
    trashCount: clamp((summary.trashCount ?? 0) + (next.isTrashed ? 1 : 0) - (prev.isTrashed ? 1 : 0)),
  };
}

// Keep the key with the draft, including after a lost acknowledgement. Two deliberate
// submissions of the same task must still be independent once the first succeeds.
function creationAttempt(previous, value) {
  const payload = JSON.stringify(value);
  if (previous?.payload === payload) return previous;
  const requestId = crypto.randomUUID?.()
    ?? Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
  return { payload, requestId };
}

export function usePlannerEditor({ get, set, call, refresh, showToast, mounted }) {
  const title = useRef();
  const returnFocus = useRef();
  const composing = useRef(false);
  const saving = useRef(null);
  const inFlight = useRef(new Map());

  async function closeEditor({ discard = false, focus = true } = {}) {
    if (saving.current && !(await saving.current) && !discard) return false;
    const { editor } = get();
    if (!editor) return true;
    if (!discard && editor.item && plannerDraftChanged(editor)) {
      if (!(await save())) return false;
      // Input can change while the save request is in flight.
      const current = get().editor;
      if (current && (current.item?.id !== editor.item.id || plannerDraftChanged(current))) return false;
    }
    set({ editor: null, error: "" });
    if (focus) returnFocus.current?.focus({ preventScroll: true });
    return true;
  }

  async function open(_kind, item = null, defaults = {}, { focusEditor = true } = {}) {
    const current = get().editor;
    if (current?.item && item && item.id === current.item.id) return true;
    if (current && !(await closeEditor({ focus: false }))) return false;
    const { zone, view, listId } = get();
    returnFocus.current = document.activeElement;
    const value = item
      ? { ...strip(item), ...defaults }
      : {
          title: "",
          body: "",
          status: "open",
          priority: "normal",
          listId: null,
          startAt: null,
          endAt: null,
          allDay: true,
          reminderAt: null,
          sortOrder: 0,
          deletedAt: null,
          ...newTaskDefaults({ view, listId, zone }),
          ...defaults,
        };
    const next = {
      kind: "task",
      item,
      value,
      initial: structuredClone(value),
      ui: focusEditor ? {} : { autoFocus: false },
    };
    set({ editor: next, error: "" });
    return true;
  }

  const edit = (k, v) =>
    set((old) => {
      if (!old.editor) return;
      return {
        editor: {
          ...old.editor,
          saveError: null,
          value: { ...old.editor.value, [k]: v },
        },
        error: "",
      };
    });

  async function save(event, overridePatch = null) {
    event?.preventDefault();
    const { editor, busy } = get();
    if (composing.current || !editor) return false;
    // requestSubmit() bypasses a disabled submit button. Read the live store
    // so repeated submissions in the same render cannot start another write.
    if (busy) return saving.current ?? false;
    const { item } = editor;
    const value = overridePatch ? { ...editor.value, ...overridePatch } : editor.value;
    if (item && !overridePatch && !plannerDraftChanged(editor)) return true;
    if (!value.title.trim() || [...value.title].length > 200 || [...value.body].length > 20000) {
      const message = !value.title.trim() ? "待办标题不能为空。" : "文字为空或超出长度限制";
      set({ editor: { ...editor, saveError: message }, error: message });
      return false;
    }
    const snapshot = structuredClone(value);
    const attempt = item ? null : creationAttempt(editor.createAttempt, snapshot);
    const run = (async () => {
      set({ busy: true, error: "", ...(attempt ? { editor: { ...editor, createAttempt: attempt } } : {}) });
      try {
        const saved = item
          ? await call("tasks/update", { id: item.id, patch: snapshot })
          : await call("tasks/create", { value: snapshot, requestId: attempt.requestId });
        set((old) => {
          const e = old.editor;
          if (!e) return { busy: false };
          const same = item ? e.item?.id === item.id : e.createAttempt === attempt;
          if (!same) return { busy: false };
          const changedWhileSaving = JSON.stringify(e.value) !== JSON.stringify(editor.value);
          if (!item && !changedWhileSaving) return { editor: null, busy: false };
          return {
            busy: false,
            editor: {
              ...e,
              item: saved,
              createAttempt: null,
              value: changedWhileSaving ? e.value : strip(saved),
              saveError: null,
            },
          };
        });
        await refresh();
        return true;
      } catch (err) {
        set((old) => ({
          busy: false,
          error: err.message,
          ...(old.editor ? { editor: { ...old.editor, saveError: err.message } } : {}),
        }));
        return false;
      }
    })();
    saving.current = run;
    try {
      return await run;
    } finally {
      if (saving.current === run) saving.current = null;
    }
  }

  async function quickAddTask(rawTitle, overrides = {}) {
    // Acquire before closeEditor can yield, and hold until the form can reset.
    if (get().quickAdding || get().busy) return false;
    set({ quickAdding: true });
    try {
      return await createQuickTask(rawTitle, overrides);
    } finally {
      set({ quickAdding: false });
    }
  }

  async function createQuickTask(rawTitle, overrides) {
    const trimmed = rawTitle.trim();
    if (!trimmed) return false;
    if ([...trimmed].length > 200) {
      set({ error: "文字为空或超出长度限制" });
      return false;
    }
    const current = get().editor;
    if (current && !(await closeEditor({ focus: false }))) return false;
    const { zone, view, listId, selectionVersion, quickAttempt } = get();
    const value = {
      title: trimmed,
      body: "",
      status: "open",
      priority: "normal",
      listId: null,
      startAt: null,
      endAt: null,
      allDay: true,
      reminderAt: null,
      sortOrder: 0,
      deletedAt: null,
      ...newTaskDefaults({ view, listId, zone }),
      ...overrides,
    };
    // The quick form has its own lock. An unrelated editor must remain free to autosave.
    const attempt = creationAttempt(quickAttempt, value);
    set({ quickAttempt: attempt, error: "" });
    try {
      const created = await call("tasks/create", { value, requestId: attempt.requestId });
      const current = get();
      const openCreated = mounted.current && !current.editor && current.selectionVersion === selectionVersion;
      const stripped = strip(created);
      set({
        quickDraft: null,
        quickAttempt: null,
        ...(openCreated ? {
          editor: { kind: "task", item: created, value: stripped, initial: structuredClone(stripped), ui: { field: "body" } },
        } : {}),
      });
      await refresh();
      if (!openCreated || get().editor?.item?.id !== created.id) return true;

      // Check whether the created task appears in the current view; if not, notify gently with a jump action.
      const info = classifyForSummary(created, zone);
      const visibleHere =
        (view === "today" && info.isToday) ||
        (view === "future" && info.isFuture) ||
        (view === "inbox" && info.isInbox) ||
        (view === "all" && (!listId || created.listId === listId));
      if (!visibleHere) {
        let target = { view: "inbox", listId: "", listName: "", label: uiText("收集箱") };
        if (info.isToday) target = { view: "today", listId: "", listName: "", label: uiText("今天") };
        else if (info.isFuture) target = { view: "future", listId: "", listName: "", label: uiText("未来") };
        else if (created.listId) {
          target = { view: "all", listId: created.listId, listName: created.listName || "", label: created.listName || uiText("全部") };
        }
        showToast?.({
          kind: "info",
          text: uiText("已添加到「{target}」", { target: target.label }),
          actionLabel: uiText("查看"),
          onAction: () => {
            void closeEditor({ focus: false }).then(closed => {
              if (!closed) return;
              set({
                view: target.view,
                listId: target.listId,
                listName: target.listName,
                query: "",
                priority: "",
                completedExpanded: false,
                loading: true,
              });
            });
          },
        });
      }
      return true;
    } catch (err) {
      if (get().editor) showToast?.({ kind: "info", text: uiText("添加待办失败") });
      else set({ error: err.message });
      return false;
    }
  }

  // Optimistic update helper for instant local feel (serialized per task id).
  async function quickUpdateTask(item, patch, { restoring = false } = {}) {
    if (!item) return false;
    while (inFlight.current.has(item.id)) {
      await inFlight.current.get(item.id).catch(() => {});
    }
    let resolveRun;
    const taskRun = new Promise((resolve) => { resolveRun = resolve; });
    inFlight.current.set(item.id, taskRun);
    try {
      const { editor, zone } = get();
      if (editor?.item?.id === item.id && plannerDraftChanged(editor)) {
        if (!(await save())) return false;
      }
      const latestEditor = get().editor;
      const baseItem =
        get().items.find((t) => t.id === item.id) ||
        get().completedItems?.find((t) => t.id === item.id) ||
        (latestEditor?.item?.id === item.id ? latestEditor.item : null) ||
        item;
      const deleting = Boolean(patch.deletedAt);
      const completing = patch.status === "done" && baseItem.status !== "done";
      const reopening = patch.status === "open" && baseItem.status === "done";
      const optimisticItem = { ...baseItem, ...patch };

      // Apply optimistic state immediately
      set((old) => {
        const active = old.editor?.item?.id === baseItem.id;
        const applyPatch = (t) => (t.id === baseItem.id ? { ...t, ...patch } : t);
        let nextItems = old.items;
        if (deleting || restoring || (reopening && old.view === "done")) {
          nextItems = old.items.filter((t) => t.id !== baseItem.id);
        } else {
          nextItems = old.items.map(applyPatch);
        }
        const nextCompleted =
          deleting || reopening
            ? (old.completedItems ?? []).filter((t) => t.id !== baseItem.id)
            : (old.completedItems ?? []).map(applyPatch);
        let nextEditor = old.editor;
        if (active) {
          if (deleting) {
            nextEditor = null;
          } else {
            const merged = { ...old.editor.value };
            for (const key of Object.keys(patch)) {
              if (Object.hasOwn(merged, key)) merged[key] = patch[key];
            }
            nextEditor = { ...old.editor, item: { ...old.editor.item, ...patch }, value: merged };
          }
        }
        return {
          items: nextItems,
          completedItems: nextCompleted,
          editor: nextEditor,
          summary: patchSummaryOptimistic(old.summary, baseItem, optimisticItem, zone),
        };
      });

      if (completing) {
        showToast?.({
          kind: "undo",
          text: `${uiText("任务已完成")} · ${baseItem.title}`,
          actionLabel: uiText("撤销完成"),
          onAction: () => { void toggleTask(optimisticItem); },
        });
      } else if (deleting) {
        showToast?.({
          kind: "undo",
          text: `${uiText("任务已删除")} · ${baseItem.title}`,
          actionLabel: uiText("撤销删除"),
          onAction: () => { void restoreDeletedTask(optimisticItem); },
        });
      } else if (restoring || reopening) {
        showToast?.({
          kind: "info",
          text: uiText("任务已恢复"),
        });
      }

      try {
        const saved = await call("tasks/update", { id: baseItem.id, patch });
        set((old) => {
          if (old.editor?.item?.id !== saved.id) return {};
          const stripped = strip(saved);
          const merged = { ...old.editor.value };
          for (const key of Object.keys(patch)) {
            if (Object.hasOwn(stripped, key)) merged[key] = stripped[key];
          }
          return {
            editor: { ...old.editor, item: saved, value: merged, saveError: null },
          };
        });
        await refresh();
        return true;
      } catch (err) {
        set({ error: err.message });
        await refresh();
        return false;
      }
    } finally {
      if (inFlight.current.get(item.id) === taskRun) inFlight.current.delete(item.id);
      resolveRun();
    }
  }

  async function toggleTask(item) {
    if (!item) return false;
    const nextStatus = item.status === "open" ? "done" : "open";
    return quickUpdateTask(item, { status: nextStatus });
  }

  async function deleteItem() {
    const { editor } = get();
    if (!editor?.item) return false;
    return quickUpdateTask(editor.item, { deletedAt: new Date().toISOString() });
  }

  async function restoreDeletedTask(item) {
    if (!item) return false;
    return quickUpdateTask(item, { deletedAt: null }, { restoring: true });
  }

  async function duplicateTask(item) {
    const { busy, duplicating, pendingCopies, selectionVersion } = get();
    if (!item || busy || duplicating) return false;
    const suffix = uiText(" (副本)");
    const maxBase = Math.max(1, 200 - [...suffix].length);
    const baseTitle = [...item.title].slice(0, maxBase).join("");
    const value = {
      title: `${baseTitle}${suffix}`,
      body: item.body ?? "",
      status: "open",
      priority: item.priority ?? "normal",
      listId: item.listId ?? null,
      startAt: item.startAt ?? null,
      endAt: item.endAt ?? null,
      allDay: item.allDay ?? true,
      reminderAt: null,
      sortOrder: 0,
      deletedAt: null,
    };
    // Two different source tasks can have exactly the same copied fields.
    const attempt = creationAttempt(pendingCopies.get(item.id), value);
    const copies = new Map(pendingCopies).set(item.id, attempt);
    set({ duplicating: true, pendingCopies: copies, error: "" });
    try {
      const created = await call("tasks/create", { value, requestId: attempt.requestId });
      const remaining = new Map(copies);
      remaining.delete(item.id);
      const current = get();
      const showCopy = mounted.current && current.selectionVersion === selectionVersion &&
        (!current.editor || (current.editor.item?.id === item.id && !plannerDraftChanged(current.editor)));
      const stripped = strip(created);
      set({
        duplicating: false,
        pendingCopies: remaining,
        ...(showCopy ? {
          editor: { kind: "task", item: created, value: stripped, initial: structuredClone(stripped), ui: {} },
        } : {}),
      });
      await refresh();
      showToast?.({ kind: "info", text: uiText("已创建副本") });
      return true;
    } catch (err) {
      set({ duplicating: false, error: err.message });
      return false;
    }
  }

  async function reorderVisibleTasks(orderedIds) {
    if (!Array.isArray(orderedIds) || orderedIds.length < 2) return false;
    const prevItems = get().items;
    const byId = new Map(prevItems.map((t) => [t.id, t]));
    const reordered = orderedIds.map((id) => byId.get(id)).filter(Boolean);
    const seen = new Set(reordered.map((t) => t.id));
    for (const t of prevItems) {
      if (!seen.has(t.id)) reordered.push(t);
    }
    set({ items: reordered });
    try {
      await call("tasks/reorder", { ids: orderedIds });
      await refresh();
      return true;
    } catch (err) {
      set({ items: prevItems, error: err.message });
      return false;
    }
  }

  async function rescheduleAllOverdue() {
    try {
      const res = await call("tasks/reschedule-overdue", { timeZone: get().zone });
      await refresh();
      if (res.count > 0) {
        showToast?.({
          kind: "info",
          text: uiText("已将 {count} 项逾期任务顺延到今天", { count: res.count }),
        });
      }
      return true;
    } catch (err) {
      set({ error: err.message });
      return false;
    }
  }

  async function purgeDeletedTask(item) {
    if (!item) return false;
    set((old) => ({
      items: old.items.filter((t) => t.id !== item.id),
      editor: old.editor?.item?.id === item.id ? null : old.editor,
    }));
    try {
      await call("tasks/purge", { id: item.id });
      await refresh();
      showToast?.({ kind: "info", text: uiText("已彻底删除") });
      return true;
    } catch (err) {
      set({ error: err.message });
      await refresh();
      return false;
    }
  }

  async function emptyAllTrash(snapshot) {
    const { emptyingTrash, items, view, query, listId, priority, trashSnapshot } = get();
    if (emptyingTrash || view !== "trash" || !items.length || query || priority || listId
      || !snapshot || snapshot !== trashSnapshot) return false;
    set({ emptyingTrash: true, error: "" });
    try {
      await call("tasks/empty-trash", { snapshot });
      if (get().trashSnapshot === snapshot) set({ items: [] });
      await refresh();
      showToast?.({ kind: "info", text: uiText("回收站已清空") });
      return true;
    } catch (err) {
      set({ error: err.message });
      await refresh();
      return false;
    } finally {
      set({ emptyingTrash: false });
    }
  }

  // Quiet autosave for open existing work items (400ms debounce).
  const state = get();
  const editor = state.editor;
  const value = editor?.value;
  const item = editor?.item;
  useEffect(() => {
    if (!editor?.item || editor.saveError || state.busy || !plannerDraftChanged(editor) || !editor.value.title.trim())
      return;
    const timer = setTimeout(() => {
      const current = get().editor;
      if (current?.value === value && current.item === item && !composing.current) void save();
    }, 400);
    return () => clearTimeout(timer);
  }, [value, item, editor?.saveError, state.busy, state.compositionEnd]);

  return {
    open,
    closeEditor,
    toggleTask,
    deleteItem,
    quickUpdateTask,
    restoreDeletedTask,
    quickAddTask,
    duplicateTask,
    reorderVisibleTasks,
    rescheduleAllOverdue,
    purgeDeletedTask,
    emptyAllTrash,
    edit,
    save,
    title,
    returnFocus,
    composing,
  };
}
