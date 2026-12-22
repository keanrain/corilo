import { uiText } from './i18n.mjs';
import { loadPlannerTasks } from "./planner-queries.mjs";
import { useSyncExternalStore, useEffect, useRef, useMemo, useCallback } from "react";
import { createPlannerApi, PLANNER_READ_TIMEOUT_MS } from "./planner-api.mjs";
import { usePlannerEditor } from "./use-planner-editor.mjs";
import styles from "./planner.css";
import editorStyles from "./planner-editor.css";
import { deviceZone } from "./planner-zone.mjs";

let retained;
function plannerStore(identity) {
  if (retained && retained.get().identity === identity) return retained;
  const listeners = new Set();
  let snapshot = {
    identity,
    view: "today",
    zone: deviceZone(),
    items: [],
    completedItems: [],
    events: [],
    summary: null,
    drawer: false,
    navCollapsed: false,
    notifications: [],
    upcoming: [],
    query: "",
    listId: "",
    listName: "",
    priority: "",
    completedExpanded: false,
    completedTotal: 0,
    total: 0,
    counts: {},
    offset: null,
    range: null,
    editor: null,
    busy: false,
    quickAdding: false,
    emptyingTrash: false,
    loading: false,
    loaded: false,
    error: "",
    toast: null,
  };
  const get = () => snapshot;
  function set(change) {
    const patch = typeof change === "function" ? change(snapshot) : change;
    if (!patch) return;
    snapshot = { ...snapshot, ...patch };
    for (const listener of listeners) listener();
  }
  function subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }
  const call = createPlannerApi(identity);
  let generation = 0;

  async function refresh(more = false) {
    const m = get();
    const g = ++generation;
    if (!more) set({ loading: true });
    const signal = AbortSignal.timeout(PLANNER_READ_TIMEOUT_MS);
    const read = (method, args) => call(method, args, signal);
    try {
      let change;
      if (m.view === "reminders") {
        const [p, upcoming] = await Promise.all([
          read("reminders/list", { offset: more ? m.offset : 0 }),
          more ? null : read("reminders/upcoming", {}),
        ]);
        change = {
          notifications: more ? [...m.notifications, ...p.items] : p.items,
          offset: p.nextOffset,
          ...(upcoming ? { upcoming: upcoming.items } : {}),
        };
      } else if (m.view === "calendar") {
        if (!m.range) {
          if (g === generation) set({ loading: false });
          return;
        }
        const [tasks, cal] = await Promise.all([
          loadPlannerTasks(read, m),
          read("calendar/range", { ...m.range, timeZone: m.zone }),
        ]);
        change = { ...tasks, events: cal.items };
      } else {
        change = await loadPlannerTasks(read, m);
      }
      if (!more) {
        try { change = { ...change, summary: await read("tasks/summary", { timeZone: m.zone }) }; } catch {}
      }
      if (g === generation) {
        set({ ...change, loading: false, loaded: true });
        if (!more && change.summary) {
          return {
            summary: change.summary,
            todayItems:
              m.view === "today" && !m.query && !m.listId && !m.priority
                ? change.items
                : undefined,
          };
        }
      }
    } catch (e) {
      if (g === generation) set({ loading: false, loaded: true, error: signal.aborted ? "刷新超时，请重试" : e.message });
    }
    return null;
  }
  retained = { get, set, subscribe, call, refresh };
  return retained;
}

const MUTATING_METHODS = new Set([
  "tasks/create",
  "tasks/update",
  "tasks/reorder",
  "tasks/reschedule-overdue",
  "tasks/purge",
  "tasks/empty-trash",
  "lists/create",
  "lists/update",
  "lists/delete",
  "reminders/read",
  "reminders/read-all",
]);

export function usePlanner(identity, controller = null) {
  const { get, set, subscribe, call: rawCall, refresh: rawRefresh } = useMemo(() => plannerStore(identity), [identity]);
  const s = useSyncExternalStore(subscribe, get);
  const mounted = useRef(true);
  const controllerRef = useRef(controller);
  controllerRef.current = controller;
  const mutatedRef = useRef(false);

  const call = useCallback(
    async (method, args, signal) => {
      const value = await rawCall(method, args, signal);
      if (MUTATING_METHODS.has(method)) mutatedRef.current = true;
      return value;
    },
    [rawCall],
  );

  const refresh = useCallback(
    async (more = false) => {
      const synced = await rawRefresh(more);
      if (synced) {
        const mutated = mutatedRef.current;
        mutatedRef.current = false;
        controllerRef.current?.syncFromPlanner?.({ ...synced, mutated });
      }
    },
    [rawRefresh],
  );

  const showToast = useCallback((toast) => {
    if (!toast) {
      set({ toast: null });
      return;
    }
    set({
      toast: {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        kind: "info",
        duration: toast.kind === "undo" ? 7000 : 3200,
        ...toast,
        createdAt: Date.now(),
      },
    });
  }, [set]);

  const editor = usePlannerEditor({ get, set, call, refresh, showToast });
  const editorRef = useRef(editor);
  editorRef.current = editor;

  const notify = useCallback(async () => {
    if (controller) {
      await controller.claimNow();
      return;
    }
    if (typeof window === "undefined" || !("Notification" in window) || Notification.permission !== "granted") return;
    try {
      let more = true;
      while (more && mounted.current) {
        const p = await rawCall("reminders/claim");
        for (const n of p.items) {
          const notif = new Notification(n.source.title, {
            tag: n.id,
            body: uiText("可里站内提醒，请打开页面查看"),
          });
          notif.onclick = () => {
            try { window.focus(); } catch {}
            void rawCall("tasks/read", { id: n.source.id })
              .then((task) => editorRef.current.open("task", task))
              .catch(() => {});
          };
        }
        more = p.hasMore;
      }
    } catch (e) {
      set({ error: e.message });
    }
  }, [controller, rawCall, set]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    const sheet = document.createElement("style");
    sheet.textContent = styles + editorStyles;
    document.head.append(sheet);
    return () => {
      sheet.remove();
    };
  }, []);

  useEffect(() => {
    if (!controller) return;
    const openRequested = (taskOrId) => {
      if (!taskOrId) return;
      if (typeof taskOrId === "string") {
        void rawCall("tasks/read", { id: taskOrId })
          .then((task) => editorRef.current.open("task", task))
          .catch(() => {});
      } else {
        void editorRef.current.open("task", taskOrId);
      }
    };
    const pending = controller.consumePendingOpenTask?.();
    if (pending) openRequested(pending);
    const offOpen = controller.subscribeOpenTask?.((taskOrId) => {
      controller.consumePendingOpenTask?.();
      openRequested(taskOrId);
    });
    const offExternal = controller.subscribeExternalMutation?.(() => {
      if (!get().busy) void refresh();
    });
    return () => {
      offOpen?.();
      offExternal?.();
    };
  }, [controller, get, rawCall, refresh]);

  useEffect(() => {
    void refresh();
  }, [refresh, s.view, s.query, s.listId, s.priority, s.zone, s.range, s.completedExpanded]);

  return { s, set, call, refresh, notify, showToast, ...editor };
}
