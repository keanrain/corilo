import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { ScheduleService } from "../schedule-service.mjs";
import { scheduleMethods } from "../schedule-api.mjs";
import { scheduleSchema, hasTaskLists } from "../schedule-schema.mjs";
import { TodoStore } from "../storage.mjs";

test("named lists survive emptying, repeat creation, export and reopening an old planner library", async (t) => {
  const root = await mkdtemp("/tmp/corilo-planner-lists-");
  let store = await TodoStore.open(root, { schemaDefinition: scheduleSchema, format: 2 });
  t.after(async () => {
    store.close();
    await rm(root, { recursive: true });
  });
  const identity = store.identity;
  store.close();
  store = await ScheduleService.open(root);
  assert.equal(store.identity, identity);
  const task = await store.mutate("task", { requestId: randomUUID(), value: { title: "旧任务", list: "旧清单", status: "done" } });
  assert.deepEqual((await store.taskSummary()).lists, [{ name: "旧清单", count: 0 }]);
  assert.equal(hasTaskLists(store.db), false);

  const [, create] = scheduleMethods(store)["lists/create"];
  await assert.rejects(create({ name: " " }), { status: 400 });
  await assert.rejects(create({ name: "a".repeat(101) }), { status: 400 });
  assert.equal(hasTaskLists(store.db), false);
  const name = "工作";
  assert.deepEqual(await Promise.all([create({ name: " 工作 " }), create({ name })]), [{ name }, { name }]);
  const moved = await store.mutate("task", { id: task.id, expected: task.version, requestId: randomUUID(), patch: { list: name, status: "open" } });
  assert.deepEqual((await store.taskSummary()).lists, [{ name, count: 1 }]);
  await store.mutate("task", { id: task.id, expected: moved.version, requestId: randomUUID(), patch: { list: "" } });
  store.close();
  store = await ScheduleService.open(root);
  assert.equal(store.identity, identity);
  assert.deepEqual((await store.taskSummary()).lists, [{ name, count: 0 }]);
  assert.deepEqual((await store.export()).lists, [name]);
});
