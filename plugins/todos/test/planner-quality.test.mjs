import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { ScheduleService } from "../schedule-service.mjs";
import { scanReminders, notifications, upcomingReminders } from "../reminders.mjs";

async function fixture(t) {
  const root = await mkdtemp("/tmp/corilo-quality-");
  const store = await ScheduleService.open(root);
  t.after(async () => {
    store.close();
    await rm(root, { recursive: true });
  });
  return store;
}

const start = Date.parse("2026-11-15T00:00:00Z");

test("ordinary edit after due but before scan retains reminder and updates snapshot", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const s = await fixture(t);
  const task = await s.createTask({
    title: "task",
    reminderAt: "2026-11-15T00:01:00Z",
  });
  const job = s.db.prepare("SELECT id FROM reminders").get().id;
  t.mock.timers.setTime(start + 61000);
  const next = await s.updateTask(task.id, { body: "still remind me" });
  await scanReminders(s);
  const page = await notifications(s);
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].id, job);
  assert.equal(page.items[0].source.body, next.body);
  await s.updateTask(next.id, { title: "another edit" });
  await scanReminders(s);
  assert.equal((await notifications(s)).items.length, 1);
});

test("completing or soft-deleting suppresses overdue reminder before scan", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const s = await fixture(t);
  const task = await s.createTask({
    title: "block",
    allDay: true,
    startAt: "2026-11-15",
    endAt: "2026-11-16",
    reminderAt: "2026-11-15T00:01:00Z",
  });
  t.mock.timers.setTime(start + 61000);
  await s.updateTask(task.id, { status: "done" });
  await scanReminders(s);
  assert.equal((await notifications(s)).items.length, 0);
  await s.updateTask(task.id, { status: "open" });
  await scanReminders(s);
  assert.equal((await notifications(s)).items.length, 0);
});

test("rescheduling replaces pending reminder and never delivers the superseded time", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const s = await fixture(t);
  const task = await s.createTask({
    title: "task",
    reminderAt: "2026-11-15T00:01:00Z",
  });
  await s.updateTask(task.id, { reminderAt: "2026-11-15T00:02:00Z" });
  await scanReminders(s, "2026-11-15T00:01:30Z");
  assert.equal((await notifications(s)).items.length, 0);
  await scanReminders(s, "2026-11-15T00:02:30Z");
  assert.equal((await notifications(s)).items.length, 1);
});

test("ongoing all-day items appear today and tomorrow; exclusive ends do not", async (t) => {
  const s = await fixture(t);
  const task = await s.createTask({
    title: "multi day",
    allDay: true,
    startAt: "2026-11-14",
    endAt: "2026-11-17",
  });
  const q = { timeZone: "Asia/Taipei", now: "2026-11-15T04:00:00Z" };
  assert.equal((await s.tasks({ ...q, view: "today" })).items[0]?.id, task.id);
  assert.equal(
    (await s.tasks({ ...q, view: "future" })).items[0]?.classification.future,
    "2026-11-16",
  );
  assert.equal(
    (await s.tasks({ ...q, view: "today", now: "2026-11-17T04:00:00Z" })).items[0]?.classification.group,
    "逾期截止",
  );
});

test("timed overlap uses local midnight and exclusive ends across DST", async (t) => {
  const s = await fixture(t);
  await s.createTask({
    title: "overnight",
    allDay: false,
    startAt: "2026-11-01T03:00:00Z",
    endAt: "2026-11-01T07:00:00Z",
  });
  assert.equal(
    (
      await s.tasks({
        view: "today",
        timeZone: "America/New_York",
        now: "2026-11-01T12:00:00Z",
      })
    ).total,
    1,
  );
  assert.equal(
    (
      await s.tasks({
        view: "today",
        timeZone: "Asia/Taipei",
        now: "2026-11-02T00:00:00Z",
      })
    ).items[0]?.classification.group,
    "逾期截止",
  );
  const boundary = await s.createTask({
    title: "ends midnight",
    allDay: false,
    startAt: "2026-10-31T23:00:00Z",
    endAt: "2026-11-01T04:00:00Z",
  });
  assert.equal(
    (
      await s.tasks({
        view: "today",
        timeZone: "America/New_York",
        now: "2026-11-01T12:00:00Z",
      })
    ).items.find((x) => x.id === boundary.id)?.classification.group,
    "逾期截止",
  );
});

test("task queries filter by priority and case-insensitive search without pagination truncation", async (t) => {
  const s = await fixture(t);
  for (let i = 0; i < 105; i++)
    await s.createTask({
      title: `Task ${i}`,
      body: "preserved body",
      priority: i % 2 ? "high" : "normal",
    });
  const all = await s.tasks({ view: "all" });
  assert.equal(all.items.length, 105);
  assert.equal(all.total, 105);
  const filtered = await s.tasks({
    view: "all",
    priority: "high",
    query: "task",
  });
  assert.equal(filtered.total, 52);
  const calendar = await s.calendar({
    start: "2026-11-01T00:00:00Z",
    end: "2026-12-01T00:00:00Z",
    timeZone: "UTC",
  });
  assert.equal(calendar.items.length, 0);
});

test("calendar returns range-bounded scheduled items, including timed and all-day edges", async (t) => {
  const s = await fixture(t);
  await s.createTask({
    title: "in",
    allDay: false,
    startAt: "2026-11-15T01:00:00Z",
    endAt: "2026-11-15T02:00:00Z",
  });
  await s.createTask({
    title: "ends at lower bound",
    allDay: false,
    startAt: "2026-11-14T23:00:00Z",
    endAt: "2026-11-15T00:00:00Z",
  });
  await s.createTask({
    title: "all-day in",
    allDay: true,
    startAt: "2026-11-15",
  });
  await s.createTask({
    title: "all-day out",
    allDay: true,
    startAt: "2026-11-16",
  });
  const result = await s.calendar({
    start: "2026-11-15T00:00:00Z",
    end: "2026-11-16T00:00:00Z",
    timeZone: "UTC",
  });
  assert.deepEqual(
    result.items.map((x) => x.title).sort(),
    ["all-day in", "in"],
  );
});

test("upcoming reminders list pending reminders in due order and drop finished or deleted owners", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const s = await fixture(t);
  const later = await s.createTask({ title: "later", reminderAt: "2026-11-15T03:00:00Z" });
  await s.createTask({ title: "sooner", reminderAt: "2026-11-15T01:00:00Z" });
  const done = await s.createTask({ title: "done", reminderAt: "2026-11-15T02:00:00Z" });
  await s.updateTask(done.id, { status: "done" });
  const deleted = await s.createTask({ title: "deleted", reminderAt: "2026-11-15T02:30:00Z" });
  await s.updateTask(deleted.id, { deletedAt: "2026-11-15T00:00:10Z" });
  await s.createTask({
    title: "meeting",
    allDay: false,
    startAt: "2026-11-15T05:00:00Z",
    endAt: "2026-11-15T06:00:00Z",
    reminderAt: "2026-11-15T04:00:00Z",
  });
  let page = await upcomingReminders(s);
  assert.deepEqual(
    page.items.map((r) => r.source.title),
    ["sooner", "later", "meeting"],
  );
  assert.equal(page.items[0].dueAt, "2026-11-15T01:00:00Z");
  assert.equal(page.items[1].source.id, later.id);

  // Once due, a reminder leaves the upcoming list and becomes a notification.
  t.mock.timers.setTime(start + 3600000 + 1000);
  page = await upcomingReminders(s);
  assert.deepEqual(
    page.items.map((r) => r.source.title),
    ["later", "meeting"],
  );
  assert.equal((await notifications(s)).items[0].source.title, "sooner");
});
