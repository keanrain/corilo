import { fields } from "./task-service.mjs";
import {
  notifications,
  upcomingReminders,
  readNotification,
  claimNotifications,
  markAllNotificationsRead,
} from "./reminders.mjs";

export function scheduleMethods(store) {
  return {
    identity: [[], () => ({ id: store.identity, format: 3, requestId: true })],
    "tasks/list": [
      ["view", "query", "listId", "priority", "completed", "timeZone"],
      (a) => store.tasks(a),
    ],
    "tasks/summary": [["timeZone"], (a) => store.taskSummary(a)],
    "tasks/read": [["id"], (a) => store.readTask(a.id)],
    "tasks/create": [
      ["value", "requestId"],
      (a) =>
        store.createTask(
          a.value,
          a.requestId !== undefined ? { requestId: a.requestId } : undefined,
        ),
    ],
    "tasks/update": [["id", "patch"], (a) => store.updateTask(a.id, a.patch)],
    "tasks/reorder": [["ids"], (a) => store.reorderTasks(a.ids)],
    "tasks/reschedule-overdue": [["timeZone", "targetDate"], (a) => store.rescheduleOverdue(a)],
    "tasks/purge": [["id"], (a) => store.purgeTask(a.id)],
    "tasks/empty-trash": [["snapshot"], (a) => store.emptyTrash(a.snapshot)],
    "lists/create": [["name", "color"], (a) => store.createList(a)],
    "lists/update": [["id", "name", "color", "sortOrder"], (a) => store.updateList(a)],
    "lists/delete": [["id"], (a) => store.deleteList(a)],
    "calendar/range": [["start", "end", "timeZone"], (a) => store.calendar(a)],
    "reminders/list": [["offset", "unread"], (a) => notifications(store, a)],
    "reminders/upcoming": [[], () => upcomingReminders(store)],
    "reminders/read": [["id"], (a) => readNotification(store, a.id)],
    "reminders/read-all": [[], () => markAllNotificationsRead(store)],
    "reminders/claim": [[], () => claimNotifications(store)],
    export: [[], () => store.export()],
  };
}

export function registerScheduleApi(ctx, store) {
  for (const [name, [allowed, run]] of Object.entries(scheduleMethods(store)))
    ctx.effect(() =>
      ctx.connection.fetch.register({
        path: `/api/corilo-todos/v2/${name}`,
        methods: ["POST"],
        requestBody: "buffered",
        async fetch(request) {
          const json = (value) =>
            Response.json(value, { headers: { "cache-control": "no-store" } });
          if (
            name !== "identity" &&
            request.headers.get("x-corilo-todos-id") !== store.identity
          )
            return json({
              ok: false,
              error: {
                code: "schedule/library-changed",
                message: "资料库已改变，请重新加载",
              },
            });
          try {
            if (
              request.headers.get("content-type")?.split(";")[0].trim() !==
              "application/json"
            )
              return new Response("JSON required", { status: 415 });
            const raw = await request.text();
            if (raw.length > 128000)
              return new Response("Too large", { status: 413 });
            let args;
            try {
              args = JSON.parse(raw);
            } catch {
              return new Response("Invalid JSON", { status: 400 });
            }
            fields(args, allowed);
            request.signal.throwIfAborted();
            const value = await run(args);
            return json({ ok: true, value });
          } catch (error) {
            const status = [400, 404, 409, 413].includes(error.status)
              ? error.status
              : 503;
            return json({
              ok: false,
              error: {
                code: `schedule/${status}`,
                message: status === 503 ? "服务暂不可用" : error.message,
              },
            });
          }
        },
      }),
    );
}
