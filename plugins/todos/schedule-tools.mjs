import { defineTool } from "@deepseek-ai/dsh-tools";
import { output, string } from "./task-tools.mjs";

export function scheduleTools(store) {
  return [
    defineTool({
      name: "corilo_calendar_list",
      description:
        "按时间范围查询带 startAt 的工作项。写入与修改统一使用 corilo_todos_create / corilo_todos_update。",
      parameters: { start: string, end: string, timeZone: string },
      output,
      async execute(args, exec) {
        exec.signal?.throwIfAborted();
        return store.calendar(args);
      },
    }),
  ];
}
