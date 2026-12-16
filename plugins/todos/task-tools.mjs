import { defineTool } from "@deepseek-ai/dsh-tools";
import { fields } from "./task-service.mjs";

const output = {
  schema: { type: "object", additionalProperties: true },
  render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }],
};
const string = { type: "string", required: true };
const DEFAULT_DESCRIPTION =
  "个人工作项管理（任务与日程统一模型：startAt/endAt/allDay 表示日期或时间段，deletedAt 表示软删除）。仅按用户明确要求写入。";

export function taskTools(store) {
  const properties = {
    title: { type: "string" },
    body: { type: "string" },
    status: { type: "string", enum: ["open", "done"] },
    priority: { type: "string", enum: ["normal", "high", "urgent"] },
    listId: { oneOf: [{ type: "string" }, { type: "null" }] },
    startAt: { oneOf: [{ type: "string" }, { type: "null" }] },
    endAt: { oneOf: [{ type: "string" }, { type: "null" }] },
    allDay: { type: "boolean" },
    reminderAt: { oneOf: [{ type: "string" }, { type: "null" }] },
    deletedAt: { oneOf: [{ type: "string" }, { type: "null" }] },
  };
  const specs = [
    [
      "list",
      {
        view: { type: "string" },
        query: { type: "string" },
        listId: { type: "string" },
        priority: { type: "string" },
        completed: { type: "boolean" },
        timeZone: string,
      },
      (a) => store.tasks(a),
    ],
    ["read", { id: string }, (a) => store.readTask(a.id)],
    [
      "create",
      { ...properties, requestId: { type: "string" } },
      ({ requestId, ...value }) =>
        store.createTask(
          value,
          requestId !== undefined ? { requestId } : undefined,
        ),
    ],
    [
      "update",
      {
        id: string,
        patch: {
          type: "object",
          required: true,
          properties,
          additionalProperties: false,
        },
      },
      (a) => store.updateTask(a.id, a.patch),
    ],
    ["export", {}, () => store.export()],
    [
      "lists_create",
      { name: string, color: { type: "string" } },
      (a) => store.createList(a),
      "创建个人任务清单（同名清单幂等返回）。仅按用户明确要求写入。",
    ],
    [
      "lists_update",
      {
        id: string,
        name: { type: "string" },
        color: { type: "string" },
        sortOrder: { type: "integer" },
      },
      (a) => store.updateList(a),
      "更新个人任务清单名称、颜色或排序。仅按用户明确要求写入。",
    ],
    [
      "lists_delete",
      { id: string },
      (a) => store.deleteList(a),
      "删除空个人任务清单（仍含任务时拒绝删除）。仅按用户明确要求写入。",
    ],
    [
      "reminders_list",
      { offset: { type: "integer" }, unread: { type: "boolean" } },
      (a) => {
        fields(a, ["offset", "unread"]);
        return store.notifications(a);
      },
      "查询已触发的个人待办提醒通知列表，可筛选未读或分页。",
    ],
    [
      "reminders_upcoming",
      {},
      (a) => {
        fields(a, []);
        return store.upcomingReminders();
      },
      "查询即将到来的个人待办提醒（按到期时间升序）。",
    ],
    [
      "reminders_read",
      { id: { type: "string" }, all: { type: "boolean" } },
      (a) => {
        fields(a, ["id", "all"]);
        return a.all
          ? store.markAllNotificationsRead()
          : store.readNotification(a.id);
      },
      "将单条或全部已触发的个人待办提醒标记为已读。仅按用户明确要求写入。",
    ],
    [
      "reschedule_overdue",
      { targetDate: string, timeZone: string },
      (a) => store.rescheduleOverdue(a),
      "将所有逾期未完成任务顺延到指定日期（保留持续时间与提醒偏移）。仅按用户明确要求写入。",
    ],
  ];
  return specs.map(([action, parameters, run, description = DEFAULT_DESCRIPTION]) =>
    defineTool({
      name: `corilo_todos_${action}`,
      description,
      parameters,
      output,
      async execute(args, exec) {
        exec.signal?.throwIfAborted();
        return run(args);
      },
    }),
  );
}
export { output, string };
