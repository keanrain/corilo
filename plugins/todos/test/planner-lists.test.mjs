import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { ScheduleService } from "../schedule-service.mjs";
import { scheduleMethods } from "../schedule-api.mjs";

test("lists support create, idempotent name, rename, non-empty delete guard, reopen and export", async (t) => {
  const root = await mkdtemp("/tmp/corilo-planner-lists-");
  let store = await ScheduleService.open(root);
  t.after(async () => {
    store.close();
    await rm(root, { recursive: true });
  });
  const identity = store.identity;

  const methods = scheduleMethods(store);
  const [, create] = methods["lists/create"];
  const [, update] = methods["lists/update"];
  const [, del] = methods["lists/delete"];

  await assert.rejects(create({ name: " " }), { status: 400 });
  await assert.rejects(create({ name: "a".repeat(101) }), { status: 400 });

  const [a, b] = await Promise.all([create({ name: " 工作 " }), create({ name: "工作" })]);
  assert.equal(a.id, b.id);
  assert.equal(a.name, "工作");

  const task = await store.createTask({ title: "周报", listId: a.id });
  assert.equal(task.listName, "工作");
  assert.deepEqual(
    (await store.taskSummary()).lists.map(({ id, name, count }) => ({ id, name, count })),
    [{ id: a.id, name: "工作", count: 1 }],
  );

  // Rename list and verify JOIN reflects new listName immediately
  const renamed = await update({ id: a.id, name: "项目", color: "#4f7c58" });
  assert.equal(renamed.name, "项目");
  assert.equal(renamed.color, "#4f7c58");
  assert.equal((await store.readTask(task.id)).listName, "项目");

  // Cannot delete a non-empty list
  await assert.rejects(del({ id: a.id }), { status: 409 });

  // Move task back to inbox; list survives emptying and persists across reopen
  await store.updateTask(task.id, { listId: null });
  store.close();
  store = await ScheduleService.open(root);
  assert.equal(store.identity, identity);
  assert.deepEqual(
    (await store.taskSummary()).lists.map(({ id, name, count }) => ({ id, name, count })),
    [{ id: a.id, name: "项目", count: 0 }],
  );
  const exported = await store.export();
  assert.equal(exported.format, 3);
  assert.deepEqual(exported.lists.map((l) => l.name), ["项目"]);

  // Duplicate rename returns 409 and unknown listId on task create returns 404
  const reopened = scheduleMethods(store);
  const [, createAfterReopen] = reopened["lists/create"];
  const [, updateAfterReopen] = reopened["lists/update"];
  const [, delAfterReopen] = reopened["lists/delete"];
  const second = await createAfterReopen({ name: "学习" });
  await assert.rejects(updateAfterReopen({ id: second.id, name: "项目" }), { status: 409 });
  await assert.rejects(store.createTask({ title: "无效清单", listId: "missing-list" }), { status: 404 });

  // Empty list can now be deleted; deleting again returns 404
  await delAfterReopen({ id: a.id });
  await delAfterReopen({ id: second.id });
  assert.deepEqual((await store.taskSummary()).lists, []);
  await assert.rejects(delAfterReopen({ id: a.id }), { status: 404 });
});
