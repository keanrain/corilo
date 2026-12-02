import { useEffect, useRef } from "react";
import { newTaskDefaults } from "./planner-defaults.mjs";
import { strip } from "./planner-record.mjs";
import { plannerDraftChanged } from "./planner-present.mjs";

export function usePlannerEditor({ get, set, call, refresh }) {
  const title = useRef();
  const returnFocus = useRef();
  const composing = useRef(false);
  const saving = useRef(null);

  async function closeEditor({ discard = false, focus = true } = {}) {
    if (saving.current) await saving.current;
    const { editor } = get();
    if (!editor) return true;
    if (!discard && editor.item && plannerDraftChanged(editor) && editor.value.title.trim()) {
      await save();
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

  async function save(event) {
    event?.preventDefault();
    const { editor } = get();
    if (composing.current || !editor) return false;
    const { item, value } = editor;
    if (item && !plannerDraftChanged(editor)) return true;
    if (!value.title.trim() || [...value.title].length > 200 || [...value.body].length > 20000) {
      const message = !value.title.trim() ? "待办标题不能为空。" : "文字为空或超出长度限制";
      set({ editor: { ...editor, saveError: message }, error: message });
      return false;
    }
    const snapshot = structuredClone(value);
    const run = (async () => {
      set({ busy: true, error: "" });
      try {
        const saved = item
          ? await call("tasks/update", { id: item.id, patch: snapshot })
          : await call("tasks/create", { value: snapshot });
        set((old) => {
          const e = old.editor;
          if (!e) return { busy: false };
          const same = item ? e.item?.id === item.id : !e.item;
          if (!same) return { busy: false };
          const changedWhileSaving = JSON.stringify(e.value) !== JSON.stringify(snapshot);
          if (!item && !changedWhileSaving) return { editor: null, busy: false };
          return {
            busy: false,
            editor: {
              ...e,
              item: saved,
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
    const trimmed = rawTitle.trim();
    if (!trimmed) return false;
    if ([...trimmed].length > 200) {
      set({ error: "文字为空或超出长度限制" });
      return false;
    }
    const current = get().editor;
    if (current && !(await closeEditor({ focus: false }))) return false;
    const { zone, view, listId } = get();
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
    set({ busy: true, error: "" });
    try {
      const created = await call("tasks/create", { value });
      const stripped = strip(created);
      set({
        busy: false,
        editor: { kind: "task", item: created, value: stripped, initial: structuredClone(stripped), ui: { field: "body" } },
      });
      await refresh();
      return true;
    } catch (err) {
      set({ busy: false, error: err.message });
      return false;
    }
  }

  // Optimistic update helper for instant local feel.
  async function quickUpdateTask(item, patch, { restoring = false } = {}) {
    if (!item) return false;
    const { editor } = get();
    if (editor?.item?.id === item.id && plannerDraftChanged(editor)) {
      if (!(await save())) return false;
    }
    const deleting = Boolean(patch.deletedAt);
    const completing = patch.status === "done";
    // Apply optimistic state immediately
    set((old) => {
      const active = old.editor?.item?.id === item.id;
      const applyPatch = (t) => (t.id === item.id ? { ...t, ...patch } : t);
      const nextItems = deleting
        ? old.items.filter((t) => t.id !== item.id)
        : old.items.map(applyPatch);
      const nextCompleted = deleting
        ? (old.completedItems ?? []).filter((t) => t.id !== item.id)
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
        ...(deleting ? { undoTask: null, undoDeletedTask: { ...item, ...patch } } : {}),
        ...(completing ? { undoDeletedTask: null, undoTask: { ...item, ...patch } } : {}),
        ...(patch.status === "open" ? { undoTask: null } : {}),
        ...(restoring ? { undoDeletedTask: null } : {}),
      };
    });
    try {
      const saved = await call("tasks/update", { id: item.id, patch });
      set((old) => {
        if (old.editor?.item?.id !== saved.id) return;
        const stripped = strip(saved);
        const merged = { ...old.editor.value };
        for (const key of Object.keys(patch)) {
          if (Object.hasOwn(stripped, key)) merged[key] = stripped[key];
        }
        return { editor: { ...old.editor, item: saved, value: merged, saveError: null } };
      });
      await refresh();
      return true;
    } catch (err) {
      set({ error: err.message });
      await refresh();
      return false;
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
    edit,
    save,
    title,
    returnFocus,
    composing,
  };
}
