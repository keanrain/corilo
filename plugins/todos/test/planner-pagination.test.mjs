import test from "node:test";
import assert from "node:assert/strict";
import { loadPlannerTasks } from "../client/planner-queries.mjs";
test("calendar offers subsequent task pages and polling retains loaded tasks", async () => {
  const records = Array.from({ length: 205 }, (_, id) => ({ id: String(id) }));
  let calls = [];
  const call = async (method, args) => {
    assert.equal(method, "tasks/list");
    calls.push(args);
    const offset = Number(args.cursor ?? 0);
    return {
      items: records.slice(offset, offset + 100),
      nextCursor: offset + 100 < records.length ? String(offset + 100) : null,
      total: records.length,
      counts: {},
    };
  };
  let model = { view: "calendar", zone: "UTC", items: [], cursor: null };
  model = { ...model, ...(await loadPlannerTasks(call, model)) };
  assert.equal(model.items.length, 100);
  model = { ...model, ...(await loadPlannerTasks(call, model, true)) };
  assert.equal(model.items.length, 200);
  model = { ...model, ...(await loadPlannerTasks(call, model, true)) };
  assert.equal(model.items.length, 205);
  const refreshed = await loadPlannerTasks(call, model);
  assert.deepEqual(refreshed.items, records);
  const switched = await loadPlannerTasks(call, {
    ...model,
    view: "all",
    query: "",
    list: "",
    priority: "",
  });
  assert.equal(switched.items.length, 100);
  assert.equal(calls[1].cursor, "100");
  assert.equal(calls[2].cursor, "200");
});

test("completed rows in a collection are lazy and keep a separate page cursor", async () => {
  const requests = [];
  const call = async (_method, args) => {
    requests.push(args);
    const completed = Boolean(args.completed);
    const start = Number(args.cursor ?? 0);
    const total = completed ? 103 : 101;
    const length = Math.min(100, total - start);
    return {
      items: Array.from({ length }, (_, i) => ({ id: start + i, completed })),
      counts: {}, total, completedTotal: 103,
      nextCursor: start + length < total ? String(start + length) : null,
    };
  };
  let model = { view: "inbox", zone: "UTC", completedExpanded: false };
  model = { ...model, ...(await loadPlannerTasks(call, model)) };
  assert.equal(requests.length, 1);
  assert.equal(model.completedTotal, 103);
  assert.deepEqual(model.completedItems, []);
  model.completedExpanded = true;
  model = { ...model, ...(await loadPlannerTasks(call, model)) };
  assert.equal(model.completedItems.length, 100);
  model = { ...model, ...(await loadPlannerTasks(call, model, "completed")) };
  assert.equal(model.items.length, 100);
  assert.equal(model.completedItems.length, 103);
  assert.ok(model.completedItems.every(item => item.completed));
  model = { ...model, ...(await loadPlannerTasks(call, model, true)) };
  assert.equal(model.items.length, 101);
  assert.equal(model.completedItems.length, 103);
});
