import { defineTool } from "@deepseek-ai/dsh-tools";

const output = {
  schema: { type: "object", additionalProperties: true },
  render: (_args, value) => [{ type: "text", text: JSON.stringify(value) }],
};
const string = { type: "string", required: true };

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
    ["create", properties, (value) => store.createTask(value)],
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
  ];
  return specs.map(([action, parameters, run]) =>
    defineTool({
      name: `corilo_todos_${action}`,
      description:
        "个人工作项管理（任务与日程统一模型：startAt/endAt/allDay 表示日期或时间段，deletedAt 表示软删除）。仅按用户明确要求写入。",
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
