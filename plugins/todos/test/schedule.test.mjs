import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { ScheduleService } from "../schedule-service.mjs";
import { TodoStore } from "../storage.mjs";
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
  const old = await TodoStore.open(root);
  await old.create({ requestId: randomUUID(), title: "old" });
  old.close();
  const before = await readFile(root + "/todos.sqlite");
  await assert.rejects(ScheduleService.open(root), /格式未知/);
  assert.deepEqual(await readFile(root + "/todos.sqlite"), before);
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
