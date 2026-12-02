import test from "node:test";
import assert from "node:assert/strict";
import { loadPlannerTasks } from "../client/planner-queries.mjs";

test("loadPlannerTasks fetches full view in a single call and maps calendar to all", async () => {
  const records = Array.from({ length: 120 }, (_, id) => ({ id: String(id) }));
  const calls = [];
  const call = async (method, args) => {
    assert.equal(method, "tasks/list");
    calls.push(args);
    return {
      items: records,
      total: records.length,
      counts: {},
      completedTotal: 0,
    };
  };

  const cal = await loadPlannerTasks(call, {
    view: "calendar",
    zone: "UTC",
    query: "ignored",
    listId: "ignored",
    priority: "high",
  });
  assert.equal(cal.items.length, 120);
  assert.deepEqual(calls[0], { view: "all", timeZone: "UTC" });

  const filtered = await loadPlannerTasks(call, {
    view: "all",
    zone: "Asia/Shanghai",
    query: "report",
    listId: "list-1",
    priority: "urgent",
  });
  assert.equal(filtered.total, 120);
  assert.deepEqual(calls[1], {
    view: "all",
    timeZone: "Asia/Shanghai",
    query: "report",
    listId: "list-1",
    priority: "urgent",
  });
});

test("completed rows in a collection are loaded lazily only when expanded", async () => {
  const requests = [];
  const call = async (_method, args) => {
    requests.push(args);
    const completed = Boolean(args.completed);
    return {
      items: completed
        ? [{ id: "d1", status: "done" }, { id: "d2", status: "done" }]
        : [{ id: "o1", status: "open" }],
      counts: {},
      total: completed ? 2 : 1,
      completedTotal: 2,
    };
  };

  const collapsed = await loadPlannerTasks(call, {
    view: "inbox",
    zone: "UTC",
    completedExpanded: false,
  });
  assert.equal(requests.length, 1);
  assert.equal(collapsed.completedTotal, 2);
  assert.deepEqual(collapsed.completedItems, []);

  const expanded = await loadPlannerTasks(call, {
    view: "inbox",
    zone: "UTC",
    completedExpanded: true,
  });
  assert.equal(requests.length, 3);
  assert.equal(expanded.items.length, 1);
  assert.equal(expanded.completedItems.length, 2);
  assert.ok(expanded.completedItems.every((item) => item.status === "done"));
});
