import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import React from "react";
import * as jsxRuntime from "react/jsx-runtime";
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
  // Equivalent canonical payload (trimmed title + explicit defaults) also replays cached task
  const secondCanonical = await store.createTask(
    { title: "  Idempotent task  ", body: "", priority: "normal", allDay: true },
    { requestId: "req-1" },
  );
  assert.equal(secondCanonical.id, first.id);
  assert.equal((await store.tasks({ view: "all", timeZone: "UTC" })).items.length, 1);

  // Reusing same requestId with DIFFERENT payload must reject with 409 (never silently drop)
  await assert.rejects(
    store.createTask({ title: "Completely different task" }, { requestId: "req-1" }),
    (e) => e.status === 409,
  );
  await assert.rejects(
    store.createTask({ title: "Idempotent task", priority: "urgent" }, { requestId: "req-1" }),
    (e) => e.status === 409,
  );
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

  // HTTP API routes /api/corilo-todos/v2/identity & /tasks/create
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

  const identityRoute = routes.get("/api/corilo-todos/v2/identity");
  assert.ok(identityRoute);
  const identityRes = await (
    await identityRoute.fetch(
      new Request("http://localhost/api/corilo-todos/v2/identity", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    )
  ).json();
  assert.deepEqual(identityRes, {
    ok: true,
    value: { id: store.identity, format: 3, requestId: true },
  });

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

  const missingId = await post({ value: { title: "Missing request ID" } });
  assert.equal(missingId.error.code, "schedule/400");
  assert.equal((await store.tasks({ view: "all" })).total, 2);
  const http1 = await post({ value: { title: "HTTP idempotent" }, requestId: "http-req-1" });
  assert.equal(http1.ok, true);
  const http2 = await post({ value: { title: "HTTP idempotent" }, requestId: "http-req-1" });
  assert.equal(http2.ok, true);
  assert.equal(http2.value.id, http1.value.id);
  assert.equal((await store.tasks({ view: "all", timeZone: "UTC" })).items.length, 3);

  // HTTP 409 conflict when reusing requestId with different payload
  const httpConflict = await post({
    value: { title: "HTTP different payload" },
    requestId: "http-req-1",
  });
  assert.equal(httpConflict.ok, false);
  assert.equal(httpConflict.error.code, "schedule/409");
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
  assert.match(todoCmd.input?.hint, /任务标题.*日期和时间.*Task title.*date and time/);
  assert.match(todoCmd.description, /今日及逾期/);
  assert.match(todoCmd.description, /browse/i);
  assert.match(todoCmd.description, /smart/i);

  // Empty input rejected
  const emptyExec = await ctx.commands.execute(
    fakeAgent,
    "/todo    ",
    [],
    new AbortController().signal,
  );
  assert.equal(emptyExec.result.kind, "error");
  assert.ok(emptyExec.result.text.length > 0);

  // Valid plain input creates an open Inbox task with 0 LLM calls
  const okExec = await ctx.commands.execute(
    fakeAgent,
    "/todo   Review weekly roadmap  ",
    [],
    new AbortController().signal,
  );
  assert.equal(okExec.result.kind, "success");
  assert.match(okExec.result.text, /Review weekly roadmap/);

  // Smart date with colloquial Chinese time
  const zhSmartExec = await ctx.commands.execute(
    fakeAgent,
    "/todo 明天下午3点 开会",
    [],
    new AbortController().signal,
  );
  assert.equal(zhSmartExec.result.kind, "success");
  assert.match(zhSmartExec.result.text, /开会/);
  assert.match(zhSmartExec.result.text, /明天下午3点/);

  // Smart date with English 12h time
  const enSmartExec = await ctx.commands.execute(
    fakeAgent,
    "/todo tomorrow 3pm dentist",
    [],
    new AbortController().signal,
  );
  assert.equal(enSmartExec.result.kind, "success");
  assert.match(enSmartExec.result.text, /dentist/);
  assert.match(enSmartExec.result.text, /tomorrow 3pm/);

  // Smart date with timed range
  const rangeExec = await ctx.commands.execute(
    fakeAgent,
    "/todo 明天 14:00-15:30 产品评审",
    [],
    new AbortController().signal,
  );
  assert.equal(rangeExec.result.kind, "success");
  assert.match(rangeExec.result.text, /产品评审/);
  assert.match(rangeExec.result.text, /14:00-15:30/);

  await fiber.dispose();
  assert.equal(ctx.commands.find(fakeAgent, "todo"), undefined);

  // Verify persisted in SQLite
  const reopened = await ScheduleService.open(root);
  try {
    const all = await reopened.tasks({ view: "all", timeZone: "UTC" });
    assert.equal(all.items.length, 4);
    const plain = all.items.find((i) => i.title === "Review weekly roadmap");
    assert.ok(plain);
    assert.equal(plain.status, "open");
    assert.equal(plain.listId, null);
    assert.equal(plain.startAt, null);

    const zhTask = all.items.find((i) => i.title === "开会");
    assert.ok(zhTask);
    assert.equal(zhTask.allDay, true);
    assert.match(zhTask.startAt, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(zhTask.reminderAt && zhTask.reminderAt.endsWith("Z"));

    const enTask = all.items.find((i) => i.title === "dentist");
    assert.ok(enTask);
    assert.equal(enTask.allDay, true);
    assert.match(enTask.startAt, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(enTask.reminderAt && enTask.reminderAt.endsWith("Z"));

    const rangeTask = all.items.find((i) => i.title === "产品评审");
    assert.ok(rangeTask);
    assert.equal(rangeTask.allDay, false);
    assert.ok(rangeTask.startAt && rangeTask.endAt);
    assert.equal(rangeTask.reminderAt, null);
  } finally {
    reopened.close();
  }
});

test("package.json injects settings-general and built lib/client.js registers settings.section and settings.section.icon for corilo-todos", async () => {
  const pkgRoot = fileURLToPath(new URL("../", import.meta.url));
  const pkg = JSON.parse(await readFile(path.join(pkgRoot, "package.json"), "utf8"));
  assert.ok(
    Array.isArray(pkg.dsh?.client?.inject) &&
      pkg.dsh.client.inject.includes("@deepseek-ai/dsh-client-ui-settings-general"),
    "dsh.client.inject must include @deepseek-ai/dsh-client-ui-settings-general",
  );

  const clientCode = await readFile(path.join(pkgRoot, "lib/client.js"), "utf8");
  assert.match(clientCode, /settings\.section\.icon/);
  assert.match(clientCode, /settings\.section/);
  assert.match(clientCode, /corilo-todos-export\.json/);

  let loadedModule = null;
  const fakeWindow = {
    __ModuleLoader__: {
      load(entry) {
        loadedModule = entry;
      },
    },
  };
  const fakeElement = () => ({
    textContent: "",
    style: {},
    sheet: {
      cssRules: [],
      insertRule() {},
    },
    setAttribute() {},
    appendChild() {},
    remove() {},
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
  });
  const fakeDocument = {
    visibilityState: "hidden",
    documentElement: fakeElement(),
    head: {
      append() {},
      appendChild() {},
      insertBefore() {},
      querySelector() {
        return null;
      },
      querySelectorAll() {
        return [];
      },
    },
    body: fakeElement(),
    createElement: fakeElement,
    createTextNode() {
      return {};
    },
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    getElementsByTagName() {
      return [];
    },
    addEventListener() {},
    removeEventListener() {},
  };
  const sandbox = {
    window: fakeWindow,
    self: fakeWindow,
    globalThis: fakeWindow,
    document: fakeDocument,
    navigator: { userAgent: "node" },
    HTMLElement: class {},
    Element: class {},
    Node: class {},
    fetch: async () => ({
      ok: false,
      json: async () => ({ ok: false }),
    }),
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    AbortSignal,
    URL,
    Blob,
    Intl,
    console,
  };
  fakeWindow.document = fakeDocument;
  fakeWindow.window = fakeWindow;
  vm.runInNewContext(clientCode, sandbox);
  assert.ok(loadedModule && loadedModule.id === "@corilo/dsh-todos");
  const mod = loadedModule.factory((id) => {
    if (id === "react") return React;
    if (id === "react/jsx-runtime") return jsxRuntime;
    if (id === "react-dom" || id === "react-dom/client") return {};
    throw new Error(`Unexpected require: ${id}`);
  });
  assert.equal(typeof mod.apply, "function");

  const registeredSlots = [];
  const effects = [];
  const ctx = {
    effect(fn) {
      const cleanup = fn();
      if (typeof cleanup === "function") effects.push(cleanup);
      return () => {
        if (typeof cleanup === "function") cleanup();
      };
    },
    inject() {},
    get() {
      return undefined;
    },
    on() {
      return () => {};
    },
    locale: {
      register() {
        return () => {};
      },
      bind() {
        return (key) => key;
      },
      getSnapshot() {
        return { active: "zh", revision: 0 };
      },
      subscribe() {
        return () => {};
      },
    },
    slots: {
      inject(_name, fn) {
        const dispose = fn();
        return typeof dispose === "function" ? dispose : () => {};
      },
      register(options, Component) {
        const entry = { options, Component, disposed: false };
        registeredSlots.push(entry);
        return () => {
          entry.disposed = true;
        };
      },
    },
  };

  let section;
  let icon;
  let selectionAction;
  let taskTriggerSource;
  const fetchLog = [];
  sandbox.fetch = async (url) => {
    const pathPart = String(url).replace(/^.*api\/corilo-todos\/v2\//, "");
    fetchLog.push(pathPart);
    if (pathPart === "identity") {
      return {
        ok: true,
        json: async () => ({ ok: true, value: { id: "id-test-1234", format: 3, requestId: true } }),
      };
    }
    if (pathPart === "reminders/claim") {
      return { ok: true, json: async () => ({ ok: true, value: { items: [], hasMore: false } }) };
    }
    if (pathPart === "tasks/summary") {
      return {
        ok: true,
        json: async () => ({
          ok: true,
          value: { views: { inbox: 0, today: 0, upcoming: 0, completed: 0, trash: 0 }, lists: [], unreadReminders: 0 },
        }),
      };
    }
    if (pathPart === "tasks/list") {
      return {
        ok: true,
        json: async () => ({
          ok: true,
          value: {
            items: [
              { id: "uuid-task-1", title: "Buy milk", priority: "normal", startAt: null, allDay: true },
            ],
            total: 1,
          },
        }),
      };
    }
    return { ok: true, json: async () => ({ ok: true, value: { items: [] } }) };
  };
  ctx.inject = (deps, fn) => {
    if (Array.isArray(deps) && deps.includes("inputTriggers")) {
      fn({
        effect: (e) => {
          const cleanup = e();
          if (typeof cleanup === "function") effects.push(cleanup);
        },
        inputTriggers: {
          registerSource(source) {
            taskTriggerSource = source;
            return () => {};
          },
        },
      });
    }
  };
  mod.apply(ctx);
  try {
    section = registeredSlots.find(
      (entry) =>
        entry.options?.name === "settings.section" && entry.options?.id === "corilo-todos",
    );
    assert.ok(section, "settings.section for corilo-todos must be registered");
    assert.equal(section.options.order, 61);
    assert.equal(typeof section.options.label, "function");
    assert.equal(section.options.label(), "待办");
    assert.equal(typeof section.options.inject, "function");
    assert.equal(typeof section.Component, "function");
    const controller = section.options.inject().controller;
    assert.ok(controller);
    assert.equal(typeof controller.syncFromPlanner, "function");

    // Idle root poll must make ONLY identity + reminders/claim + tasks/summary (no reminders/upcoming, reminders/list, tasks/list)
    await controller.poll({ claim: true });
    assert.ok(!fetchLog.includes("reminders/upcoming"), "poll must not call reminders/upcoming");
    assert.ok(!fetchLog.includes("reminders/list"), "idle poll must skip reminders/list");
    assert.ok(!fetchLog.includes("tasks/list"), "idle poll must skip tasks/list");

    // M1: selection-actions order must be 30 (no tie with Notes order 20)
    selectionAction = registeredSlots.find(
      (entry) =>
        entry.options?.name === "conversation.chat.selection-actions" &&
        entry.options?.id === "corilo-todos-add",
    );
    assert.ok(selectionAction, "corilo-todos-add selection action must be registered");
    assert.equal(selectionAction.options.order, 30);

    // M7: @task candidates must use task.title as name and task.id strictly as value
    assert.ok(taskTriggerSource, "corilo-task input trigger source must be registered");
    const candidates = await taskTriggerSource.candidates(null, { query: "", signal: undefined });
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].name, "Buy milk");
    assert.equal(candidates[0].value, "uuid-task-1");
    assert.notEqual(candidates[0].name, "uuid-task-1");

    icon = registeredSlots.find(
      (entry) =>
        entry.options?.name === "settings.section.icon" && entry.options?.id === "corilo-todos",
    );
    assert.ok(icon, "settings.section.icon for corilo-todos must be registered");
    assert.equal(typeof icon.Component, "function");
    const svgEl = icon.Component({ size: 16 });
    assert.equal(svgEl.type, "svg");
    assert.equal(svgEl.props.width, 16);
    assert.equal(svgEl.props.height, 16);
  } finally {
    for (const cleanup of effects) cleanup();
  }
  assert.equal(section.disposed, true);
  assert.equal(icon.disposed, true);
});

test("built lib/client.js deduplicates badgeCount, guards syncFromPlanner, scopes activityDismissMap, filters/caps @task, emits Undo/todo toasts, and enforces ProposeTodosCard validation parity", async () => {
  const pkgRoot = fileURLToPath(new URL("../", import.meta.url));
  const pkg = JSON.parse(await readFile(path.join(pkgRoot, "package.json"), "utf8"));
  assert.ok(pkg.files.includes("smart-date.mjs"), "package.json files must include smart-date.mjs");

  const clientCode = await readFile(path.join(pkgRoot, "lib/client.js"), "utf8");
  let loadedModule = null;
  const fakeWindow = {
    __ModuleLoader__: {
      load(entry) {
        loadedModule = entry;
      },
    },
  };
  const fakeElement = () => ({
    textContent: "",
    style: {},
    sheet: { cssRules: [], insertRule() {} },
    setAttribute() {},
    appendChild() {},
    remove() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
  });
  const fakeDocument = {
    visibilityState: "hidden",
    documentElement: fakeElement(),
    head: {
      append() {},
      appendChild() {},
      insertBefore() {},
      querySelector() { return null; },
      querySelectorAll() { return []; },
    },
    body: fakeElement(),
    createElement: fakeElement,
    createTextNode() { return {}; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    getElementsByTagName() { return []; },
    addEventListener() {},
    removeEventListener() {},
  };

  let fetchHandler = async () => ({ ok: true, json: async () => ({ ok: true, value: { items: [] } }) });
  const sandbox = {
    window: fakeWindow,
    self: fakeWindow,
    globalThis: fakeWindow,
    document: fakeDocument,
    navigator: { userAgent: "node" },
    HTMLElement: class {},
    Element: class {},
    Node: class {},
    fetch: (url, init) => fetchHandler(url, init),
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    AbortSignal,
    TextEncoder,
    URL,
    Blob,
    Intl,
    console,
  };
  fakeWindow.document = fakeDocument;
  fakeWindow.window = fakeWindow;
  vm.runInNewContext(clientCode, sandbox);
  const testReact = {
    ...React,
    useSyncExternalStore: (subscribe, getSnapshot, getServerSnapshot) =>
      React.useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot ?? getSnapshot),
  };
  const mod = loadedModule.factory((id) => {
    if (id === "react") return testReact;
    if (id === "react/jsx-runtime") return jsxRuntime;
    if (id === "react-dom" || id === "react-dom/client") return {};
    throw new Error(`Unexpected require: ${id}`);
  });

  const registeredSlots = [];
  const effects = [];
  const toasts = [];
  const eventHandlers = new Map();
  let taskTriggerSource = null;
  let actionCardSpec = null;
  let reminderActivity = null;

  const ctx = {
    effect(fn) {
      const cleanup = fn();
      if (typeof cleanup === "function") effects.push(cleanup);
      return () => { if (typeof cleanup === "function") cleanup(); };
    },
    inject(deps, fn) {
      if (deps.includes("sessionPanelActivities")) {
        fn({
          effect: this.effect,
          sessionPanelActivities: {
            register(spec) {
              reminderActivity = spec;
              return () => {};
            },
          },
        });
      }
      if (Array.isArray(deps) && deps.includes("inputTriggers")) {
        fn({
          effect: (e) => { const c = e(); if (typeof c === "function") effects.push(c); },
          inputTriggers: {
            registerSource(source) {
              taskTriggerSource = source;
              return () => {};
            },
          },
        });
      }
      if (Array.isArray(deps) && deps.includes("actionCards")) {
        fn({
          effect: (e) => { const c = e(); if (typeof c === "function") effects.push(c); },
          actionCards: {
            register(spec) {
              actionCardSpec = spec;
              return () => {};
            },
          },
        });
      }
      if (Array.isArray(deps) && deps.includes("contextMenus")) {
        fn({
          effect: (e) => { const c = e(); if (typeof c === "function") effects.push(c); },
          contextMenus: {
            notify(text, success, action) {
              toasts.push({ text, success, action });
            },
          },
        });
      }
    },
    get() { return undefined; },
    on(event, handler) {
      eventHandlers.set(event, handler);
      return () => eventHandlers.delete(event);
    },
    locale: {
      register() { return () => {}; },
      bind() {
        return (key, params) =>
          params ? String(key).replace(/\{(\w+)\}/g, (_, k) => String(params[k] ?? "")) : key;
      },
      getSnapshot() { return { active: "zh", revision: 0 }; },
      subscribe() { return () => {}; },
    },
    slots: {
      inject(_name, fn) {
        const dispose = fn();
        return typeof dispose === "function" ? dispose : () => {};
      },
      register(options, Component) {
        const entry = { options, Component };
        registeredSlots.push(entry);
        return () => {};
      },
    },
  };

  const updateCalls = [];
  const listQueries = [];
  const claimPages = [];
  let claimItems = [
    { id: "notif-1", source: { id: "task-1", title: "Overdue & reminded", status: "open" }, missed: false },
  ];
  let unreadItems = [
    { id: "notif-1", source: { id: "task-1", title: "Overdue & reminded", status: "open" }, missed: false },
    { id: "notif-2", source: { id: "task-2", title: "Only reminded", status: "open" }, missed: false },
  ];
  let todayItems = [
    { id: "task-1", title: "Overdue & reminded", status: "open", classification: { overdue: true, group: "逾期截止" } },
    { id: "task-3", title: "Today normal", status: "open", classification: { overdue: false, group: "今日安排" } },
  ];
  const allOpenTasks = Array.from({ length: 15 }, (_, i) => ({
    id: `t-${i}`,
    title: `Open task ${i}`,
    status: "open",
    priority: "normal",
    startAt: null,
    allDay: true,
    classification:
      i === 13
        ? { overdue: true, group: "逾期截止" }
        : i === 12
          ? { overdue: false, group: "今日安排" }
          : { overdue: false, group: null },
  }));

  fetchHandler = async (url, init) => {
    const method = String(url).replace(/^.*api\/corilo-todos\/v2\//, "");
    const body = init?.body ? JSON.parse(init.body) : {};
    if (method === "identity") {
      return { ok: true, json: async () => ({ ok: true, value: { id: "id-v3-test", format: 3, requestId: true } }) };
    }
    if (method === "reminders/claim") {
      const items = claimPages.shift() ?? claimItems;
      claimItems = [];
      return { ok: true, json: async () => ({ ok: true, value: { items, hasMore: claimPages.length > 0 } }) };
    }
    if (method === "tasks/summary") {
      return {
        ok: true,
        json: async () => ({
          ok: true,
          value: { views: { inbox: 1, today: todayItems.length, upcoming: 0, completed: 0, trash: 0 }, lists: [], unreadReminders: unreadItems.length },
        }),
      };
    }
    if (method === "reminders/list") {
      return { ok: true, json: async () => ({ ok: true, value: { items: unreadItems } }) };
    }
    if (method === "reminders/read") {
      return { ok: true, json: async () => ({ ok: true, value: { ok: true } }) };
    }
    if (method === "tasks/list") {
      listQueries.push(body);
      if (body.view === "today") {
        return { ok: true, json: async () => ({ ok: true, value: { items: todayItems } }) };
      }
      const q = (body.query || "").toLowerCase();
      const filtered = q ? allOpenTasks.filter((t) => t.title.toLowerCase().includes(q)) : allOpenTasks;
      return { ok: true, json: async () => ({ ok: true, value: { items: filtered } }) };
    }
    if (method === "tasks/read") {
      if (body.id === "missing-task") {
        return { ok: false, status: 404, json: async () => ({ ok: false, error: { message: "记录不存在" } }) };
      }
      if (body.id === "task-rich") {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            value: {
              id: "task-rich",
              title: "Prepare launch",
              status: "open",
              priority: "urgent",
              startAt: "2026-12-20",
              endAt: null,
              allDay: true,
              listName: "Work",
              reminderAt: "2026-12-20T01:00:00Z",
              body: "A".repeat(5000),
            },
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          ok: true,
          value: {
            id: body.id,
            title: "Task to defer",
            status: "open",
            priority: "normal",
            startAt: "2026-12-10",
            endAt: null,
            allDay: true,
            reminderAt: "2026-12-10T01:00:00Z",
          },
        }),
      };
    }
    if (method === "tasks/update") {
      updateCalls.push(body);
      return { ok: true, json: async () => ({ ok: true, value: { id: body.id, ...body.patch } }) };
    }
    return { ok: true, json: async () => ({ ok: true, value: {} }) };
  };

  mod.apply(ctx);
  try {
    const section = registeredSlots.find((s) => s.options?.name === "settings.section" && s.options?.id === "corilo-todos");
    const controller = section.options.inject().controller;

    // 1. Deduplicated badgeCount + calm reminder toast (success = true)
    await controller.ensureApi();
    await controller.poll({ claim: true });
    // task-1 is BOTH overdue AND unread reminder; task-2 is unread reminder -> unique count is 2 (not 3)!
    assert.equal(controller.getSnapshot().badgeCount, 2);
    assert.equal(reminderActivity.showOnIsland, false);
    const activityItems = reminderActivity.observe("sess-A").getSnapshot();
    assert.deepEqual(Array.from(activityItems, (item) => item.id), ["task-1", "task-2"]);
    assert.ok(activityItems.every((item) => item.status === "attention"));
    const reminderToast = toasts.find((t) => t.text === "Overdue & reminded");
    assert.ok(reminderToast, "Claimed reminder should emit a toast");
    assert.equal(reminderToast.success, true, "Reminder toast must use calm success=true tone");

    // A backlog spanning multiple claim pages produces one transient alert per channel.
    const notifications = [];
    fakeWindow.Notification = class {
      static permission = "granted";
      constructor(title) { notifications.push({ title, notification: this }); }
    };
    const initialUnread = unreadItems;
    unreadItems = Array.from({ length: 5 }, (_, i) => ({
      id: "missed-" + i, source: { id: "task-" + i, title: "Missed " + i, status: "open" }, missed: true,
    }));
    toasts.length = 0;
    claimPages.push(unreadItems.slice(0, 2), unreadItems.slice(2));
    await controller.poll({ claim: true });
    assert.equal(toasts.length, 1);
    assert.match(toasts[0].text, /5 条待办提醒已到期/);
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].title, toasts[0].text);
    assert.equal(reminderActivity.observe("sess-A").getSnapshot().length, 5);
    await toasts[0].action.run();
    const destination = controller.consumePendingOpenTask();
    assert.equal(destination.description, "open reminders");
    notifications[0].notification.onclick();
    assert.equal(controller.consumePendingOpenTask(), destination);
    fakeWindow.Notification.permission = "denied";
    claimPages.push(unreadItems);
    await controller.poll({ claim: true });
    assert.equal(toasts.length, 2);
    assert.equal(notifications.length, 1);
    unreadItems = initialUnread;
    await controller.poll({ claim: false });

    // 2. Session-scoped activityDismissMap + inject(sessionId) + compact icon-only row action
    const actionsSlot = registeredSlots.find((s) => s.options?.name === "conversation.session.panel.activity.item.actions");
    const contentSlot = registeredSlots.find((s) => s.options?.name === "conversation.session.panel.activity.item.content");
    assert.deepEqual(Object.keys(actionsSlot.options.inject("sess-A")).sort(), ["controller", "sessionId"]);
    assert.equal(actionsSlot.options.inject("sess-A").sessionId, "sess-A");
    assert.equal(contentSlot.options.inject("sess-B").sessionId, "sess-B");

    const { renderToStaticMarkup } = await import("react-dom/server");
    const settingsHtml = renderToStaticMarkup(React.createElement(section.Component, { controller }));
    assert.match(settingsHtml, /任务和提醒保存在本机/);
    assert.doesNotMatch(settingsHtml, /SQLite|Planner v3|id-v3-te/);
    const badge = registeredSlots.find((slot) => slot.options.name === "sidebar.panellist.trailing");
    for (const wide of [true, false]) {
      const html = renderToStaticMarkup(React.createElement(badge.Component, { controller, wide }));
      assert.match(html, /corilo-todos-nav-pill" aria-hidden="true">2</);
    }
    const actionHtml = renderToStaticMarkup(
      React.createElement(actionsSlot.Component, {
        itemId: "task-1",
        controller,
        sessionId: "sess-A",
      }),
    );
    assert.equal((actionHtml.match(/<button\b/g) || []).length, 1, "Collapsed activity row must render only one compact icon button");
    assert.match(actionHtml, /class="corilo-todos-activity-icon-btn"/);
    assert.match(actionHtml, /aria-label="完成：Overdue &amp; reminded"/);
    assert.match(actionHtml, /<svg\b/);
    assert.doesNotMatch(actionHtml, />完成</, "Collapsed row must not render inline text buttons");
    assert.doesNotMatch(actionHtml, />明天</, "Collapsed row must not render inline defer text button");

    let dismissedA = 0;
    let dismissedB = 0;
    const unregA = controller.registerActivityDismiss("sess-A", "item-1", () => { dismissedA++; });
    const unregB = controller.registerActivityDismiss("sess-B", "item-1", () => { dismissedB++; });
    controller.dismissActivityOverlay("sess-A", "item-1");
    assert.equal(dismissedA, 1);
    assert.equal(dismissedB, 0, "Dismissing sess-A must never dismiss sess-B");
    unregA();
    unregB();

    // 3. /todo command/executed emits localized toast with Open Todos action
    toasts.length = 0;
    eventHandlers.get("command/executed")?.("sess-A", "todo", { kind: "success", text: "Added" });
    const cmdToast = toasts.find((t) => t.action?.label === "打开待办");
    assert.ok(cmdToast, "/todo command/executed must emit a toast with 打开待办 action");

    // 4. Island complete & defer emit Undo toasts that revert state
    toasts.length = 0;
    updateCalls.length = 0;
    await controller.completeActivityItem({
      id: "task-1",
      taskId: "task-1",
      task: { id: "task-1", title: "Overdue & reminded", status: "open" },
      notificationIds: ["notif-1"],
    });
    const completeUndo = toasts.find((t) => t.action?.label === "撤销");
    assert.ok(completeUndo, "completeActivityItem must emit an Undo toast");
    await completeUndo.action.run();
    assert.deepEqual(updateCalls.at(-1), { id: "task-1", patch: { status: "open" } });

    toasts.length = 0;
    updateCalls.length = 0;
    await controller.rescheduleActivityItemToTomorrow({
      id: "task-defer",
      taskId: "task-defer",
      task: { id: "task-defer", title: "Task to defer", status: "open" },
      notificationIds: [],
    });
    const deferUndo = toasts.find((t) => t.action?.label === "撤销");
    assert.ok(deferUndo, "rescheduleActivityItemToTomorrow must emit an Undo toast");
    await deferUndo.action.run();
    assert.deepEqual(updateCalls.at(-1), {
      id: "task-defer",
      patch: {
        startAt: "2026-12-10",
        endAt: null,
        allDay: true,
        reminderAt: "2026-12-10T01:00:00Z",
      },
    });

    // 5. syncFromPlanner pollAgain when called while poll() is in flight + syncGen stale-response guard
    await controller.poll({ claim: false });
    let releaseFirstSummary;
    let firstSummaryStarted;
    const firstSummaryPromise = new Promise((r) => { firstSummaryStarted = r; });
    let summaryCount = 0;
    const origFetch = fetchHandler;
    fetchHandler = async (url, init) => {
      const method = String(url).replace(/^.*api\/corilo-todos\/v2\//, "");
      if (method === "tasks/summary") {
        summaryCount++;
        if (summaryCount === 1) {
          firstSummaryStarted();
          await new Promise((r) => { releaseFirstSummary = r; });
        }
      }
      return origFetch(url, init);
    };
    const inFlightPoll = controller.poll({ claim: false });
    await firstSummaryPromise;
    controller.syncFromPlanner({
      summary: { views: { today: 5 }, unreadReminders: 0 },
      mutated: true,
    });
    releaseFirstSummary();
    await inFlightPoll;
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(summaryCount >= 2, "syncFromPlanner during active poll must trigger follow-up poll via pollAgain");

    // Stale syncFromPlanner follow-up must be ignored once a newer syncFromPlanner bumps syncGen
    await controller.poll({ claim: false });
    let releaseStaleToday;
    let staleTodayStarted;
    const staleTodayStartedPromise = new Promise((r) => { staleTodayStarted = r; });
    fetchHandler = async (url, init) => {
      const method = String(url).replace(/^.*api\/corilo-todos\/v2\//, "");
      const body = init?.body ? JSON.parse(init.body) : {};
      if (method === "tasks/list" && body.view === "today") {
        staleTodayStarted();
        await new Promise((r) => { releaseStaleToday = r; });
        return {
          ok: true,
          json: async () => ({
            ok: true,
            value: {
              items: [
                { id: "stale-task", title: "Stale overdue", status: "open", classification: { overdue: true, group: "逾期截止" } },
              ],
            },
          }),
        };
      }
      return origFetch(url, init);
    };
    controller.syncFromPlanner({
      summary: { views: { today: 1 }, unreadReminders: 0 },
      mutated: true,
    });
    await staleTodayStartedPromise;
    // Newer syncFromPlanner arrives with 0 today tasks before stale fetch resolves
    controller.syncFromPlanner({
      summary: { views: { today: 0 }, unreadReminders: 0 },
      todayItems: [],
      mutated: true,
    });
    assert.equal(controller.getSnapshot().badgeCount, 0);
    releaseStaleToday();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(controller.getSnapshot().badgeCount, 0, "Stale syncFromPlanner follow-up must be ignored by syncGen");
    assert.equal(controller.getSnapshot().overdueTasks.length, 0);
    fetchHandler = origFetch;

    // 6. @task prefix filtering, bare-@ cap (10, overdue/today first), TaskTriggerIcon, rich serialize, openReference error toast
    for (const excluded of ["note", "notes", "笔记", "note:abc", "notes:foo", "笔记:计划"]) {
      const res = await taskTriggerSource.candidates(null, { query: excluded, signal: undefined });
      assert.equal(res.length, 0, `@${excluded} must exclude task candidates`);
    }
    const bare = await taskTriggerSource.candidates(null, { query: "", signal: undefined });
    assert.equal(bare.length, 10, "Bare @ must cap open tasks to 10");
    assert.equal(bare[0].value, "t-13", "Overdue task must sort first on bare @");
    assert.equal(bare[1].value, "t-12", "Today task must sort second on bare @");
    assert.equal(typeof bare[0].icon, "function", "@task candidate icon must be a React component, not 'file'");

    const explicitPrefix = await taskTriggerSource.candidates(null, { query: "task:", signal: undefined });
    assert.equal(explicitPrefix.length, 15, "Explicit @task: prefix must not be capped at 10");
    const bareTaskKeyword = await taskTriggerSource.candidates(null, { query: "待办", signal: undefined });
    assert.equal(bareTaskKeyword.length, 15, "Bare @待办 must show open tasks");
    const prefixedFilter = await taskTriggerSource.candidates(null, { query: "todo:Open task 4", signal: undefined });
    assert.equal(prefixedFilter.length, 1);
    assert.equal(prefixedFilter[0].value, "t-4");

    assert.equal(taskTriggerSource.codec.clipboardText("t-4"), "@task:Open task 4");
    assert.equal(taskTriggerSource.codec.clipboardText("unknown-1234"), "待办");
    const serialized = await taskTriggerSource.codec.serialize("task-rich", undefined);
    assert.match(serialized, /listName: Work/);
    assert.match(serialized, /reminderAt: 2026-12-20T01:00:00Z/);
    const bodyPart = serialized.split("\n")[1];
    assert.ok(bodyPart && bodyPart.endsWith("…"));
    assert.ok(new TextEncoder().encode(bodyPart).byteLength <= 4100);

    toasts.length = 0;
    taskTriggerSource.openReference(null, { ref: "missing-task" });
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(
      toasts.some((t) => t.success === false),
      "openReference failure must surface an error toast",
    );

    // 7. ProposeTodosCard client validation parity via taskValue()
    assert.ok(actionCardSpec && typeof actionCardSpec.Body === "function");
    const fallbackEl = React.createElement("div", { id: "fallback" }, "fallback");
    const renderCard = (props) => {
      const bound = actionCardSpec.Body(props);
      return bound && typeof bound.type === "function" ? bound.type(bound.props) : bound;
    };
    for (const invalidItem of [
      { title: "Bad date", startAt: "not-a-date", allDay: true },
      { title: "Bad feb", startAt: "2026-02-30", allDay: true },
      { title: "End without start", endAt: "2026-06-02", allDay: true },
      { title: "Reversed range", startAt: "2026-06-05", endAt: "2026-06-02", allDay: true },
      { title: "Plain date timed", startAt: "2026-06-02", allDay: false },
      { title: "Bad reminder", reminderAt: "tomorrow" },
      { title: "Forbidden note", notePath: "Inbox.md" },
    ]) {
      const rendered = renderCard({
        proposal: { cardId: "c-bad", details: { items: [invalidItem] } },
        fallback: fallbackEl,
      });
      assert.equal(
        rendered,
        fallbackEl,
        `Malformed proposal ${JSON.stringify(invalidItem)} must cleanly render fallback`,
      );
    }
    const validRendered = renderCard({
      proposal: {
        cardId: "c-good",
        details: {
          items: [
            {
              title: "Valid scheduled task",
              startAt: "2026-06-01",
              endAt: "2026-06-02",
              allDay: true,
              reminderAt: "2026-06-01T01:00:00Z",
            },
          ],
        },
      },
      fallback: fallbackEl,
    });
    assert.notEqual(validRendered, fallbackEl, "Valid proposal must render card body");
    const failedHtml = renderToStaticMarkup(React.cloneElement(validRendered, {
      decision: { phase: "failed", data: { error: "internal id-v3-test" } },
    }));
    assert.match(failedHtml, /添加待办失败/);
    assert.doesNotMatch(failedHtml, /id-v3-test/);
  } finally {
    for (const cleanup of effects) cleanup();
  }
});
