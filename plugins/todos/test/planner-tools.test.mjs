import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { Context } from "@deepseek-ai/cordis";
import Tools from "@deepseek-ai/dsh-tools";
import { SessionDataService } from '@deepseek-ai/dsh-session-data';
import SessionProjections from '@deepseek-ai/dsh-session-projection';
import SystemPrompt from "@deepseek-ai/dsh-system-prompt";
import { NativeToolRegistry, ToolExecutionPipeline } from "@deepseek-ai/dsh-tools/pipeline";
import * as plugin from "../index.mjs";

test("real Cordis planner tools manage unified work items, calendar range, soft-delete and export", async (t) => {
  const root = await mkdtemp("/tmp/corilo-planner-tools-");
  const ctx = new Context();
  t.after(async () => {
    await ctx.fiber.dispose();
    await rm(root, { recursive: true });
  });
  await ctx.plugin(SessionDataService);
  await ctx.plugin(SessionProjections);
  await ctx.plugin(SystemPrompt);
  await ctx.plugin(Tools);
  ctx.tools.setRoot(new NativeToolRegistry());
  await ctx.plugin(plugin, { root, planner: true });
  const pipeline = new ToolExecutionPipeline(ctx, ctx.tools);
  let sequence = 0;
  async function call(name, args) {
    const p = await pipeline.prepare({
      callId: String(++sequence),
      name,
      arguments: args,
      signal: new AbortController().signal,
    });
    const r = await pipeline.complete(
      p.exec,
      p.kind === "dispatch" ? await pipeline.dispatch(p.exec) : p,
    );
    assert.equal(r.isError, false, JSON.stringify(r));
    return r.value;
  }

  const task = await call("corilo_todos_create", {
    title: "planner focus block",
    startAt: "2026-11-20T09:00:00Z",
    endAt: "2026-11-20T10:30:00Z",
    allDay: false,
    priority: "high",
  });
  assert.equal(task.title, "planner focus block");
  assert.equal(task.allDay, false);

  const cal = await call("corilo_calendar_list", {
    start: "2026-11-20T00:00:00Z",
    end: "2026-11-21T00:00:00Z",
    timeZone: "UTC",
  });
  assert.equal(cal.items.length, 1);
  assert.equal(cal.items[0].id, task.id);

  const read = await call("corilo_todos_read", { id: task.id });
  assert.equal(read.id, task.id);

  const done = await call("corilo_todos_update", {
    id: task.id,
    patch: { status: "done" },
  });
  assert.equal(done.status, "done");
  assert.equal(
    (await call("corilo_todos_list", { view: "done", timeZone: "UTC" })).items.length,
    1,
  );

  await call("corilo_todos_update", {
    id: task.id,
    patch: { deletedAt: "2026-11-20T12:00:00Z" },
  });
  assert.equal(
    (await call("corilo_todos_list", { view: "done", timeZone: "UTC" })).items.length,
    0,
  );

  const exported = await call("corilo_todos_export", {});
  assert.equal(exported.format, 3);
  assert.equal(exported.tasks.length, 1);
});
