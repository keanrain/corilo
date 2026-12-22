import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { ScheduleService } from "../schedule-service.mjs";
import { date, localInstant, shiftStart, dueInstant } from "../date-values.mjs";
import {
  scanReminders,
  notifications,
  claimNotifications,
} from "../reminders.mjs";

async function fixture(t) {
  const root = await mkdtemp("/tmp/corilo-planner-");
  const store = await ScheduleService.open(root);
  t.after(async () => {
    store.close();
    await rm(root, { recursive: true });
  });
  return { root, store };
}

test("date validation rejects invalid dates and DST gaps/ambiguity; date deadline ends next local day", () => {
  assert.throws(() => date("2026-02-30"));
  assert.throws(() => localInstant("2026-03-08T02:30", "America/New_York"));
  assert.throws(() => localInstant("2026-11-01T01:30", "America/New_York"));
  assert.equal(
    dueInstant({
      kind: "date",
      date: "2026-03-08",
      timeZone: "America/New_York",
    }),
    "2026-03-09T04:00:00Z",
  );
});

test("start changes retain timed duration and all-day day count", () => {
  assert.equal(
    shiftStart(
      {
        allDay: false,
        start: "2026-11-20T10:00Z",
        end: "2026-11-20T11:00Z",
        timeZone: "UTC",
      },
      "2026-11-21T12:00Z",
    ).end,
    "2026-11-21T13:00:00Z",
  );
  assert.equal(
    shiftStart(
      {
        allDay: true,
        start: "2026-03-07",
        end: "2026-03-10",
        timeZone: "America/New_York",
      },
      "2026-11-01",
    ).end,
    "2026-11-04",
  );
});

test("v3 rejects old v1 database without changing its bytes", async (t) => {
  const root = await mkdtemp("/tmp/corilo-v1-");
  t.after(() => rm(root, { recursive: true }));
  const old = new DatabaseSync(root + "/todos.sqlite");
  old.exec("PRAGMA application_id=0x434f5444; PRAGMA user_version=1; CREATE TABLE todos(title TEXT); INSERT INTO todos VALUES ('old');");
  old.close();
  const before = await readFile(root + "/todos.sqlite");
  await assert.rejects(ScheduleService.open(root), /v1.*0\.12\.0/);
  assert.deepEqual(await readFile(root + "/todos.sqlite"), before);
});

test("v3 rejects a v2 database marker without writing to the file", async (t) => {
  const root = await mkdtemp("/tmp/corilo-v2-");
  t.after(() => rm(root, { recursive: true }));
  const file = root + "/todos.sqlite";
  const db = new DatabaseSync(file);
  db.exec("PRAGMA application_id=0x434f5444; PRAGMA user_version=2;");
  db.close();
  const before = await readFile(file);
  await assert.rejects(ScheduleService.open(root), /v2.*0\.10\.1/);
  assert.deepEqual(await readFile(file), before);
});

test("task fields persist across restart and validate time ranges", async (t) => {
  const { root, store } = await fixture(t);
  const work = await store.createList({ name: "work" });
  const item = await store.createTask({
    title: "task",
    body: "notes",
    priority: "high",
    listId: work.id,
    startAt: "2026-11-15",
    endAt: "2026-11-17",
    allDay: true,
  });
  assert.equal(item.listId, work.id);
  assert.equal(item.listName, "work");
  assert.equal(item.startAt, "2026-11-15");
  assert.equal(item.endAt, "2026-11-17");
  assert.equal(item.allDay, true);

  await assert.rejects(
    store.createTask({ title: "bad range", startAt: "2026-11-15", endAt: "2026-11-15", allDay: true }),
    (e) => e.status === 400,
  );
  await assert.rejects(
    store.createTask({ title: "no start", endAt: "2026-11-16", allDay: true }),
    (e) => e.status === 400,
  );

  const done = await store.updateTask(item.id, { status: "done" });
  assert.ok(done.completedAt);

  const other = await ScheduleService.open(root);
  try {
    const reread = await other.readTask(item.id);
    assert.equal(reread.status, "done");
    assert.equal(reread.listName, "work");
    assert.equal(reread.startAt, "2026-11-15");
  } finally {
    other.close();
  }
});

test("today includes overdue and today items; done and soft-deleted are excluded", async (t) => {
  const { store } = await fixture(t);
  const earlier = await store.createTask({
    title: "earlier",
    startAt: "2026-11-10",
    allDay: true,
  });
  await store.createTask({
    title: "today timed",
    startAt: "2026-11-15T14:00:00Z",
    endAt: "2026-11-15T15:00:00Z",
    allDay: false,
  });
  const q = { view: "today", timeZone: "UTC", now: "2026-11-15T12:00Z" };
  assert.deepEqual((await store.tasks(q)).counts, {
    逾期截止: 1,
    今日安排: 1,
  });
  await store.updateTask(earlier.id, { deletedAt: "2026-11-15T12:01:00Z" });
  assert.equal((await store.tasks(q)).total, 1);
  assert.equal((await store.tasks({ view: "all" })).total, 1);
  await store.updateTask(earlier.id, { deletedAt: null });
  assert.equal((await store.tasks(q)).total, 2);
});

test("reminder restart scan is durable and cross-process claims do not duplicate over 100 notifications", async (t) => {
  const { root, store } = await fixture(t);
  const at = new Date(Date.now() + 3600000).toISOString();
  for (let i = 0; i < 105; i++)
    await store.createTask({ title: `reminder ${i}`, reminderAt: at });
  const other = await ScheduleService.open(root);
  try {
    await scanReminders(other, new Date(Date.now() + 3601000).toISOString());
    assert.equal((await notifications(store)).items.length, 100);
    const a = await claimNotifications(store);
    const b = await claimNotifications(other);
    assert.equal(a.items.length, 100);
    assert.equal(b.items.length, 5);
    assert.equal(new Set([...a.items, ...b.items].map((x) => x.id)).size, 105);
    assert.equal((await claimNotifications(store)).items.length, 0);
  } finally {
    other.close();
  }
});

test("completing or soft-deleting cancels pending reminders and restoring regenerates future ones", async (t) => {
  const { store } = await fixture(t);
  const at = new Date(Date.now() + 3600000).toISOString();
  let task = await store.createTask({
    title: "scheduled block",
    allDay: false,
    startAt: at,
    endAt: new Date(Date.now() + 7200000).toISOString(),
    reminderAt: at,
  });
  const pendingCount = () =>
    store.db.prepare("SELECT count(*) n FROM reminders WHERE state='pending'").get().n;
  assert.equal(pendingCount(), 1);

  task = await store.updateTask(task.id, { status: "done" });
  assert.equal(pendingCount(), 0);

  task = await store.updateTask(task.id, { status: "open" });
  assert.equal(pendingCount(), 1);

  task = await store.updateTask(task.id, { deletedAt: new Date().toISOString() });
  assert.equal(pendingCount(), 0);

  await store.updateTask(task.id, { deletedAt: null });
  assert.equal(pendingCount(), 1);
});

test("task summary counts open tasks per smart view and per named list", async (t) => {
  const { store } = await fixture(t);
  const now = "2026-11-18T04:00:00Z";
  const work = await store.createList({ name: "工作" });
  const rehab = await store.createList({ name: "康复" });
  await store.createTask({ title: "今天的事", startAt: "2026-11-18", allDay: true, listId: work.id });
  await store.createTask({ title: "明天的事", startAt: "2026-11-19", allDay: true, listId: work.id });
  await store.createTask({ title: "随手记下" });
  await store.createTask({ title: "康复训练", listId: rehab.id });
  const done = await store.createTask({ title: "做完了", listId: rehab.id });
  await store.updateTask(done.id, { status: "done" });

  const summary = await store.taskSummary({ timeZone: "Asia/Shanghai", now });
  assert.deepEqual(summary.views, { inbox: 1, today: 1, future: 1, all: 4 });
  assert.deepEqual(
    summary.lists.map(({ name, count }) => ({ name, count })),
    [
      { name: "工作", count: 2 },
      { name: "康复", count: 1 },
    ],
  );
  for (const view of ["inbox", "today", "future", "all"])
    assert.equal(
      (await store.tasks({ view, timeZone: "Asia/Shanghai", now })).total,
      summary.views[view],
    );
});

test("inbox membership follows listId even when scheduled, completed, or restored", async (t) => {
  const { store } = await fixture(t);
  const work = await store.createList({ name: "工作" });
  const now = "2026-11-29T10:00:00Z";
  const today = { view: "today", now, timeZone: "UTC" };
  const inbox = { ...today, view: "inbox" };
  const workView = { ...today, view: "all", listId: work.id };

  let task = await store.createTask({ title: "review", body: "agenda\n\ncheck figures" });
  task = await store.updateTask(task.id, { startAt: "2026-11-29", allDay: true });
  assert.equal((await store.tasks(inbox)).items[0].id, task.id);
  assert.equal((await store.tasks(today)).items[0].id, task.id);

  task = await store.updateTask(task.id, { listId: work.id });
  assert.equal((await store.tasks(inbox)).total, 0);
  assert.equal((await store.tasks(today)).items[0].listName, "工作");
  assert.equal((await store.tasks({ ...workView, query: "figures" })).total, 1);

  task = await store.updateTask(task.id, { status: "done" });
  assert.equal((await store.tasks(workView)).completedTotal, 1);
  assert.equal((await store.tasks(inbox)).completedTotal, 0);
  assert.equal((await store.tasks({ ...workView, completed: true })).items[0].id, task.id);
  assert.equal((await store.tasks(today)).total, 0);

  task = await store.updateTask(task.id, { listId: null });
  assert.equal((await store.tasks({ ...inbox, completed: true })).items[0].id, task.id);

  task = await store.updateTask(task.id, { status: "open" });
  assert.equal((await store.tasks(inbox)).items[0].id, task.id);
  assert.equal((await store.tasks(inbox)).completedTotal, 0);
  assert.equal((await store.taskSummary({ now, timeZone: "UTC" })).views.today, 1);
});

test("reorderTasks persists custom task order and validates input", async (t) => {
  const { store } = await fixture(t);
  const a = await store.createTask({ title: "A" });
  const b = await store.createTask({ title: "B" });
  const c = await store.createTask({ title: "C" });

  await assert.rejects(store.reorderTasks([]), { status: 400 });
  await assert.rejects(store.reorderTasks([" "]), { status: 400 });

  const res = await store.reorderTasks([c.id, a.id, b.id, "non-existent"]);
  assert.equal(res.count, 3);
  const list = await store.tasks({ view: "all" });
  assert.deepEqual(
    list.items.map((x) => x.title),
    ["C", "A", "B"],
  );
});

test("rescheduleOverdue moves single-day, multi-day, and timed overdue items to targetDate while preserving span, duration, and reminder offset", async (t) => {
  const { store } = await fixture(t);
  const zone = "Asia/Shanghai";
  const now = "2026-11-20T04:00:00Z"; // 2026-11-20 12:00 in Shanghai

  const single = await store.createTask({
    title: "overdue single",
    startAt: "2026-11-18",
    allDay: true,
    reminderAt: "2026-11-18T01:00:00Z", // 09:00 Shanghai
  });
  const span = await store.createTask({ title: "overdue span", startAt: "2026-11-15", endAt: "2026-11-18", allDay: true });
  const timed = await store.createTask({
    title: "overdue timed",
    startAt: "2026-11-19T01:30:00Z", // 09:30 Shanghai
    endAt: "2026-11-19T02:45:00Z",   // 10:45 Shanghai (75m)
    allDay: false,
    reminderAt: "2026-11-19T01:15:00Z", // 15m before start
  });
  const ongoing = await store.createTask({ title: "ongoing", startAt: "2026-11-19", endAt: "2026-11-22", allDay: true });
  const future = await store.createTask({ title: "future", startAt: "2026-11-25", allDay: true });

  const res = await store.rescheduleOverdue({ timeZone: zone, now });
  assert.equal(res.count, 3);
  assert.deepEqual(new Set(res.ids), new Set([single.id, span.id, timed.id]));

  const nextSingle = await store.readTask(single.id);
  assert.equal(nextSingle.startAt, "2026-11-20");
  assert.equal(nextSingle.endAt, null);
  assert.equal(nextSingle.reminderAt, "2026-11-20T01:00:00Z");

  const nextSpan = await store.readTask(span.id);
  assert.equal(nextSpan.startAt, "2026-11-20");
  assert.equal(nextSpan.endAt, "2026-11-23");

  const nextTimed = await store.readTask(timed.id);
  assert.equal(nextTimed.startAt, "2026-11-20T01:30:00Z");
  assert.equal(nextTimed.endAt, "2026-11-20T02:45:00Z");
  assert.equal(nextTimed.reminderAt, "2026-11-20T01:15:00Z");

  assert.equal((await store.readTask(ongoing.id)).startAt, "2026-11-19");
  assert.equal((await store.readTask(future.id)).startAt, "2026-11-25");

  // Shifting overdue items to a future targetDate regenerates pending reminders
  const futureTarget = new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
  await store.rescheduleOverdue({ timeZone: zone, now: `${futureTarget}T00:00:00Z`, targetDate: futureTarget });
  const pendingRows = store.db
    .prepare("SELECT owner_id FROM reminders WHERE state='pending' AND owner_id IN (?,?)")
    .all(single.id, timed.id);
  assert.equal(pendingRows.length, 2);

  const { scheduleMethods } = await import("../schedule-api.mjs");
  const routes = scheduleMethods(store);
  for (const r of ["tasks/reorder", "tasks/reschedule-overdue", "tasks/purge", "tasks/empty-trash", "reminders/read-all"]) {
    assert.ok(r in routes, `missing route ${r}`);
  }
});

test("empty trash requires an unchanged unfiltered snapshot", async (t) => {
  const { store } = await fixture(t);
  const { scheduleMethods } = await import("../schedule-api.mjs");
  const methods = scheduleMethods(store);
  const list = (filter = {}) => methods["tasks/list"][1]({ view: "trash", ...filter });
  const empty = (snapshot) => methods["tasks/empty-trash"][1]({ snapshot });
  const deletedAt = "2026-11-15T03:00:00Z";
  const a = await store.createTask({ title: "first", priority: "urgent", deletedAt });
  const b = await store.createTask({ title: "second", deletedAt });
  const trash = await list();
  assert.equal(trash.total, 2);
  assert.ok(trash.trashSnapshot);
  assert.equal((await list()).trashSnapshot, trash.trashSnapshot);
  for (const filter of [{ query: "first" }, { priority: "urgent" }, { listId: "missing" }]) {
    assert.equal((await list(filter)).trashSnapshot, undefined);
  }
  for (const invalid of [undefined, null, "", 2, {}]) {
    await assert.rejects(empty(invalid), { status: 400 });
  }
  await assert.rejects(store.emptyTrash(), { status: 400 });
  assert.equal((await list()).trashSnapshot, trash.trashSnapshot);

  const c = await store.createTask({ title: "added after confirmation", deletedAt });
  await assert.rejects(empty(trash.trashSnapshot), { status: 409 });
  assert.equal((await list()).total, 3);
  const beforeRestore = await list();
  await store.updateTask(b.id, { deletedAt: null });
  await assert.rejects(empty(beforeRestore.trashSnapshot), { status: 409 });
  // An unchanged count cannot authorize deleting a different set of rows.
  await assert.rejects(empty(trash.trashSnapshot), { status: 409 });
  const current = await list();
  assert.deepEqual(new Set(current.items.map((item) => item.id)), new Set([a.id, c.id]));
  await store.updateTask(a.id, { deletedAt: "2026-11-15T04:00:00Z" });
  await assert.rejects(empty(current.trashSnapshot), { status: 409 });
  const final = await list();
  assert.deepEqual(await empty(final.trashSnapshot), { count: 2 });
  assert.equal((await list()).total, 0);
  assert.equal((await store.readTask(b.id)).deletedAt, null);
});

test("trash view, purgeTask, emptyTrash, markAllNotificationsRead, and summary counts work end-to-end", async (t) => {
  const { store } = await fixture(t);
  const { markAllNotificationsRead } = await import("../reminders.mjs");

  const dueAt = new Date(Date.now() + 60_000).toISOString();
  const active = await store.createTask({ title: "active", reminderAt: dueAt });
  const done = await store.createTask({ title: "done" });
  await store.updateTask(done.id, { status: "done" });
  const del1 = await store.createTask({ title: "deleted 1" });
  const del2 = await store.createTask({ title: "deleted 2" });
  await store.updateTask(del1.id, { deletedAt: "2026-11-15T02:00:00Z" });
  await store.updateTask(del2.id, { deletedAt: "2026-11-15T03:00:00Z" });

  await scanReminders(store, new Date(Date.now() + 120_000).toISOString());

  const summary = await store.taskSummary({ timeZone: "UTC", now: "2026-11-15T04:00:00Z" });
  assert.deepEqual(Object.keys(summary.views).sort(), ["all", "future", "inbox", "today"]);
  assert.equal(summary.unreadReminders, 1);
  assert.equal(summary.doneCount, 1);
  assert.equal(summary.trashCount, 2);

  const trash = await store.tasks({ view: "trash", timeZone: "UTC" });
  assert.deepEqual(trash.items.map((x) => x.id), [del2.id, del1.id]);

  await assert.rejects(store.purgeTask(active.id), { status: 404 });
  await store.purgeTask(del1.id);
  const afterPurge = await store.tasks({ view: "trash" });
  assert.equal(afterPurge.total, 1);

  const cleared = await store.emptyTrash(afterPurge.trashSnapshot);
  assert.equal(cleared.count, 1);
  assert.equal((await store.tasks({ view: "trash" })).total, 0);

  const readRes = await markAllNotificationsRead(store);
  assert.equal(readRes.count, 1);
  assert.equal((await store.taskSummary({ timeZone: "UTC" })).unreadReminders, 0);
});

test("future view sorts same-day timed tasks chronologically regardless of creation order", async (t) => {
  const { store } = await fixture(t);
  await store.createTask({
    title: "afternoon",
    allDay: false,
    startAt: "2026-11-16T15:00:00Z",
    endAt: "2026-11-16T16:00:00Z",
  });
  await store.createTask({
    title: "morning",
    allDay: false,
    startAt: "2026-11-16T09:00:00Z",
    endAt: "2026-11-16T10:00:00Z",
  });
  const future = await store.tasks({
    view: "future",
    timeZone: "UTC",
    now: "2026-11-15T08:00:00Z",
  });
  assert.deepEqual(
    future.items.map((x) => x.title),
    ["morning", "afternoon"],
  );
});
