import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Context } from "@deepseek-ai/cordis";
import Tools from "@deepseek-ai/dsh-tools";
import { SessionDataService } from "@deepseek-ai/dsh-session-data";
import SessionProjections from "@deepseek-ai/dsh-session-projection";
import SystemPrompt from "@deepseek-ai/dsh-system-prompt";
import { NativeToolRegistry, ToolExecutionPipeline } from "@deepseek-ai/dsh-tools/pipeline";
import CommandRuntime from "@deepseek-ai/dsh-commands";
import * as todosPlugin from "../index.mjs";
import { ScheduleService } from "../schedule-service.mjs";
import { registerScheduleApi } from "../schedule-api.mjs";
import { scanReminders } from "../reminders.mjs";

test("requestId idempotency works on ScheduleService and HTTP API while rejecting invalid and unknown fields", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "corilo-todos-idemp-"));
  const store = await ScheduleService.open(root);
  t.after(async () => {
    store.close();
    await rm(root, { recursive: true, force: true });
  });

  // Service-level idempotency
  const first = await store.createTask({ title: "Idempotent task" }, { requestId: "req-1" });
  const second = await store.createTask({ title: "Idempotent task" }, { requestId: "req-1" });
  assert.equal(second.id, first.id);
  assert.equal((await store.tasks({ view: "all", timeZone: "UTC" })).items.length, 1);

  // Different requestId inserts a separate task
  const third = await store.createTask({ title: "Second task" }, { requestId: "req-2" });
  assert.notEqual(third.id, first.id);
  assert.equal((await store.tasks({ view: "all", timeZone: "UTC" })).items.length, 2);

  // Invalid requestIds rejected with 400
  for (const bad of ["", "   ", "a".repeat(129), "bad\nline", "bad\u0000nul", "bad\x7fdel", 123, null]) {
    await assert.rejects(
      store.createTask({ title: "Should fail" }, { requestId: bad }),
      (e) => e.status === 400,
    );
  }

  // Unknown fields inside value still rejected
  await assert.rejects(
    store.createTask({ title: "Bad", notePath: "a.md" }, { requestId: "req-bad-note" }),
    (e) => e.status === 400,
  );
  await assert.rejects(
    store.createTask({ title: "Bad", status: "cancelled" }, { requestId: "req-bad-status" }),
    (e) => e.status === 400,
  );
  await assert.rejects(
    store.createTask({ title: "Bad", recurrence: "daily" }, { requestId: "req-bad-rec" }),
    (e) => e.status === 400,
  );

  // HTTP API route /api/corilo-todos/v2/tasks/create
  const routes = new Map();
  const fakeCtx = {
    effect(fn) {
      fn();
    },
    connection: {
      fetch: {
        register(route) {
          routes.set(route.path, route);
          return () => routes.delete(route.path);
        },
      },
    },
  };
  registerScheduleApi(fakeCtx, store);
  const createRoute = routes.get("/api/corilo-todos/v2/tasks/create");
  assert.ok(createRoute);

  const post = async (body) => {
    const req = new Request("http://localhost/api/corilo-todos/v2/tasks/create", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-corilo-todos-id": store.identity,
      },
      body: JSON.stringify(body),
    });
    const res = await createRoute.fetch(req);
    return res.json();
  };

  const http1 = await post({ value: { title: "HTTP idempotent" }, requestId: "http-req-1" });
  assert.equal(http1.ok, true);
  const http2 = await post({ value: { title: "HTTP idempotent" }, requestId: "http-req-1" });
  assert.equal(http2.ok, true);
  assert.equal(http2.value.id, http1.value.id);
  assert.equal((await store.tasks({ view: "all", timeZone: "UTC" })).items.length, 3);

  const httpBadReqId = await post({ value: { title: "Bad" }, requestId: "bad\nid" });
  assert.equal(httpBadReqId.ok, false);
  assert.equal(httpBadReqId.error.code, "schedule/400");

  const httpUnknownTop = await post({ value: { title: "Bad" }, requestId: "ok-id", extra: true });
  assert.equal(httpUnknownTop.ok, false);
  assert.equal(httpUnknownTop.error.code, "schedule/400");

  const httpNotePath = await post({ value: { title: "Bad", notePath: "x.md" }, requestId: "ok-id-2" });
  assert.equal(httpNotePath.ok, false);
  assert.equal(httpNotePath.error.code, "schedule/400");

  // Bounded cache (500 entries) evicts oldest and store.close() clears cache
  const evictFirst = await store.createTask({ title: "Evict 0" }, { requestId: "cap-0" });
  for (let i = 1; i <= 505; i++) {
    await store.createTask({ title: `Cap ${i}` }, { requestId: `cap-${i}` });
  }
  assert.equal(store._idempotencyCache.size, 500);
  const afterEvict = await store.createTask({ title: "Evict 0 replay" }, { requestId: "cap-0" });
  assert.notEqual(afterEvict.id, evictFirst.id);

  store.close();
  assert.equal(store._idempotencyCache.size, 0);
});

test("all 13 Agent tools including requestId, lists, reminders, and reschedule_overdue work via real Cordis pipeline and unregister cleanly", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "corilo-todos-tools13-"));
  const ctx = new Context();
  t.after(async () => {
    await ctx.fiber.dispose();
    await rm(root, { recursive: true, force: true });
  });
  await ctx.plugin(SessionDataService);
  await ctx.plugin(SessionProjections);
  await ctx.plugin(SystemPrompt);
  await ctx.plugin(Tools);
  ctx.tools.setRoot(new NativeToolRegistry());
  const fiber = await ctx.plugin(todosPlugin, { root });

  assert.equal(ctx.tools.getAll().length, 13);
  const pipeline = new ToolExecutionPipeline(ctx, ctx.tools);
  let seq = 0;
  const call = async (name, args) => {
    const p = await pipeline.prepare({
      callId: String(++seq),
      name,
      arguments: args,
      signal: new AbortController().signal,
    });
    return pipeline.complete(p.exec, p.kind === "dispatch" ? await pipeline.dispatch(p.exec) : p);
  };

  // 1. corilo_todos_create with requestId idempotency + validation
  const c1 = await call("corilo_todos_create", { title: "Tool idemp", requestId: "tool-req-1" });
  assert.equal(c1.isError, false, JSON.stringify(c1));
  const c2 = await call("corilo_todos_create", { title: "Tool idemp", requestId: "tool-req-1" });
  assert.equal(c2.isError, false, JSON.stringify(c2));
  assert.equal(c2.value.id, c1.value.id);
  assert.equal((await call("corilo_todos_create", { title: "Bad", requestId: "" })).isError, true);
  assert.equal((await call("corilo_todos_create", { title: "Bad", notePath: "x.md" })).isError, true);
  assert.equal((await call("corilo_todos_update", { id: c1.value.id, patch: { requestId: "nope" } })).isError, true);

  // 2. Lists create / update / delete tools
  const list = await call("corilo_todos_lists_create", { name: "Work", color: "#2f7d5b" });
  assert.equal(list.isError, false, JSON.stringify(list));
  assert.equal(list.value.name, "Work");
  assert.equal(list.value.color, "#2f7d5b");

  const updatedList = await call("corilo_todos_lists_update", {
    id: list.value.id,
    name: "Deep Work",
    color: "#3b82f6",
    sortOrder: 5,
  });
  assert.equal(updatedList.isError, false, JSON.stringify(updatedList));
  assert.equal(updatedList.value.name, "Deep Work");
  assert.equal(updatedList.value.sortOrder, 5);

  // Put a task in the list -> delete should fail (409)
  const inList = await call("corilo_todos_create", { title: "In list", listId: list.value.id });
  assert.equal(inList.isError, false);
  const blockedDelete = await call("corilo_todos_lists_delete", { id: list.value.id });
  assert.equal(blockedDelete.isError, true);

  // Move task out -> delete succeeds
  await call("corilo_todos_update", { id: inList.value.id, patch: { listId: null } });
  const deletedList = await call("corilo_todos_lists_delete", { id: list.value.id });
  assert.equal(deletedList.isError, false, JSON.stringify(deletedList));
  assert.equal(deletedList.value.id, list.value.id);

  // 3. Reminders upcoming / list / read tools
  const futureReminder = new Date(Date.now() + 3600_000).toISOString();
  const withUpcoming = await call("corilo_todos_create", {
    title: "Upcoming reminder",
    reminderAt: futureReminder,
  });
  assert.equal(withUpcoming.isError, false, JSON.stringify(withUpcoming));
  const upcoming = await call("corilo_todos_reminders_upcoming", {});
  assert.equal(upcoming.isError, false, JSON.stringify(upcoming));
  assert.equal(upcoming.value.items.length, 1);
  assert.equal(upcoming.value.items[0].source.id, withUpcoming.value.id);

  // Create two tasks with reminders and scan them via direct store to produce notifications
  const soon1 = new Date(Date.now() + 60_000).toISOString();
  const soon2 = new Date(Date.now() + 120_000).toISOString();
  const rTask1 = await call("corilo_todos_create", { title: "Due reminder 1", reminderAt: soon1 });
  const rTask2 = await call("corilo_todos_create", { title: "Due reminder 2", reminderAt: soon2 });
  const scanner = await ScheduleService.open(root);
  try {
    await scanReminders(scanner, new Date(Date.now() + 180_000).toISOString());
  } finally {
    scanner.close();
  }

  const unreadList = await call("corilo_todos_reminders_list", { unread: true, offset: 0 });
  assert.equal(unreadList.isError, false, JSON.stringify(unreadList));
  assert.equal(unreadList.value.items.length, 2);

  // Mark one reminder read by id
  const oneId = unreadList.value.items.find((n) => n.source.id === rTask1.value.id).id;
  const readOne = await call("corilo_todos_reminders_read", { id: oneId });
  assert.equal(readOne.isError, false, JSON.stringify(readOne));
  assert.equal(readOne.value.id, oneId);
  assert.equal((await call("corilo_todos_reminders_list", { unread: true })).value.items.length, 1);

  // Mark remaining reminders read with all: true
  const readAll = await call("corilo_todos_reminders_read", { all: true });
  assert.equal(readAll.isError, false, JSON.stringify(readAll));
  assert.equal(readAll.value.count, 1);
  assert.equal((await call("corilo_todos_reminders_list", { unread: true })).value.items.length, 0);
  assert.ok(rTask2.value.id);

  // 4. Reschedule overdue tool
  const overdueTask = await call("corilo_todos_create", {
    title: "Overdue item",
    startAt: "2020-01-05",
    allDay: true,
  });
  assert.equal(overdueTask.isError, false, JSON.stringify(overdueTask));
  const rescheduled = await call("corilo_todos_reschedule_overdue", {
    targetDate: "2030-05-01",
    timeZone: "UTC",
  });
  assert.equal(rescheduled.isError, false, JSON.stringify(rescheduled));
  assert.equal(rescheduled.value.count, 1);
  assert.deepEqual(rescheduled.value.ids, [overdueTask.value.id]);
  const afterReschedule = await call("corilo_todos_read", { id: overdueTask.value.id });
  assert.equal(afterReschedule.value.startAt, "2030-05-01");

  // Clean unregister on fiber.dispose()
  await fiber.dispose();
  assert.equal(ctx.tools.getAll().length, 0);
});

test("host slash command /todo validates empty input, creates an inbox task directly, and unregisters on dispose", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "corilo-todos-cmd-"));
  const ctx = new Context();
  t.after(async () => {
    await ctx.fiber.dispose();
    await rm(root, { recursive: true, force: true });
  });
  await ctx.plugin(SessionDataService);
  await ctx.plugin(SessionProjections);
  await ctx.plugin(SystemPrompt);
  await ctx.plugin(Tools);
  await ctx.plugin(CommandRuntime);
  ctx.tools.setRoot(new NativeToolRegistry());
  const fiber = await ctx.plugin(todosPlugin, { root });

  const events = [];
  const fakeAgent = {
    session: {
      id: "sess-test-1",
      append(type, data) {
        events.push({ type, data });
        return events.length;
      },
    },
  };

  const descriptors = ctx.commands.list(fakeAgent);
  const todoCmd = descriptors.find((d) => d.name === "todo");
  assert.ok(todoCmd, "/todo command should be registered");
  assert.equal(todoCmd.input?.hint, "Task title to add to Inbox");

  // Empty input rejected
  const emptyExec = await ctx.commands.execute(
    fakeAgent,
    "/todo    ",
    [],
    new AbortController().signal,
  );
  assert.equal(emptyExec.result.kind, "error");
  assert.ok(emptyExec.result.text.length > 0);

  // Valid input creates an open Inbox task with 0 LLM calls
  const okExec = await ctx.commands.execute(
    fakeAgent,
    "/todo   Review weekly roadmap  ",
    [],
    new AbortController().signal,
  );
  assert.equal(okExec.result.kind, "success");
  assert.match(okExec.result.text, /Review weekly roadmap/);

  await fiber.dispose();
  assert.equal(ctx.commands.find(fakeAgent, "todo"), undefined);

  // Verify persisted in SQLite
  const reopened = await ScheduleService.open(root);
  try {
    const inbox = await reopened.tasks({ view: "inbox", timeZone: "UTC" });
    assert.equal(inbox.items.length, 1);
    assert.equal(inbox.items[0].title, "Review weekly roadmap");
    assert.equal(inbox.items[0].status, "open");
    assert.equal(inbox.items[0].listId, null);
  } finally {
    reopened.close();
  }
});
