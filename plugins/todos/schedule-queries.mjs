import { fields, text, classifyTask, taskClock } from "./task-service.mjs";
import { fail, zone, instant, dayStart, Temporal } from "./date-values.mjs";

const SELECT_TASK = `
  SELECT t.*, COALESCE(l.name, '') AS list_name
  FROM tasks t
  LEFT JOIN lists l ON l.id = t.list_id
`;

export function hydrateTask(row) {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    status: row.status,
    priority: row.priority,
    listId: row.list_id ?? null,
    listName: row.list_name ?? "",
    startAt: row.start_at ?? null,
    endAt: row.end_at ?? null,
    allDay: Boolean(row.all_day),
    reminderAt: row.reminder_at ?? null,
    sortOrder: row.sort_order ?? 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at ?? null,
    deletedAt: row.deleted_at ?? null,
  };
}

export function queryTasks(store, args = {}) {
  fields(args, ["view", "query", "listId", "priority", "completed", "timeZone", "now"]);
  const {
    view = "all",
    query = "",
    listId = "",
    priority = "",
    completed = false,
    timeZone = "UTC",
  } = args;
  if (!["inbox", "today", "future", "all", "done", "trash"].includes(view))
    throw fail("任务视图无效");
  text(query, 256);
  if (priority && !["normal", "high", "urgent"].includes(priority))
    throw fail("优先级无效");
  zone(timeZone);

  const now = instant(args.now ?? new Date().toISOString());
  const clock = taskClock(timeZone, now);
  const isTrash = view === "trash";
  const status = completed || view === "done" ? "done" : "open";
  const collection = view === "inbox" || (view === "all" && Boolean(listId));

  const where = isTrash
    ? `t.deleted_at IS NOT NULL
    AND (? = '' OR t.list_id = ?)
    AND (? = '' OR t.priority = ?)
    AND (? = '' OR instr(corilo_casefold(t.title || char(10) || t.body), corilo_casefold(?)) > 0)`
    : `t.deleted_at IS NULL AND t.status = ?
    AND (? = 0 OR t.list_id IS NULL)
    AND (? = '' OR t.list_id = ?)
    AND (? = '' OR t.priority = ?)
    AND (? = '' OR instr(corilo_casefold(t.title || char(10) || t.body), corilo_casefold(?)) > 0)`;
  const filters = isTrash
    ? [listId, listId, priority, priority, query, query]
    : [Number(view === "inbox"), listId, listId, priority, priority, query, query];
  const orderBy = isTrash
    ? "ORDER BY t.deleted_at DESC, t.updated_at DESC"
    : view === "done"
      ? "ORDER BY t.completed_at DESC, t.updated_at DESC"
      : "ORDER BY t.sort_order ASC, t.created_at DESC";

  const rows = store.db
    .prepare(`${SELECT_TASK} WHERE ${where} ${orderBy}`)
    .all(...(isTrash ? filters : [status, ...filters]))
    .map(hydrateTask);

  const classified = rows.map((t) => ({
    ...t,
    classification: classifyTask(t, timeZone, now, clock),
  }));

  let items = classified;
  if (view === "today") {
    items = classified.filter((t) => Boolean(t.classification.group));
    const rank = { 逾期截止: 0, 今日安排: 1 };
    const prio = { urgent: 0, high: 1, normal: 2 };
    items.sort(
      (a, b) =>
        rank[a.classification.group] - rank[b.classification.group] ||
        (!a.allDay && a.startAt ? a.startAt : "~").localeCompare(
          !b.allDay && b.startAt ? b.startAt : "~",
        ) ||
        prio[a.priority] - prio[b.priority] ||
        b.createdAt.localeCompare(a.createdAt),
    );
  } else if (view === "future") {
    items = classified
      .filter((t) => Boolean(t.classification.future))
      .sort(
        (a, b) =>
          a.classification.future.localeCompare(b.classification.future) ||
          (!a.allDay && a.startAt ? a.startAt : "~").localeCompare(
            !b.allDay && b.startAt ? b.startAt : "~",
          ) ||
          b.createdAt.localeCompare(a.createdAt),
      );
  }

  const counts = {};
  for (const t of items) {
    const g = view === "today" ? t.classification.group : view === "future" ? t.classification.future : null;
    if (g) counts[g] = (counts[g] ?? 0) + 1;
  }

  let completedTotal = 0;
  if (collection && !completed) {
    completedTotal = store.db
      .prepare(`SELECT count(*) AS n FROM tasks t WHERE ${where}`)
      .get("done", ...filters).n;
  }

  return { items, total: items.length, counts, completedTotal };
}

export function queryTaskSummary(store, args = {}) {
  fields(args, ["timeZone", "now"]);
  const timeZone = args.timeZone ?? "UTC";
  zone(timeZone);
  const now = instant(args.now ?? new Date().toISOString());
  const clock = taskClock(timeZone, now);

  const openRows = store.db
    .prepare(`SELECT id, status, list_id, start_at, end_at, all_day FROM tasks WHERE deleted_at IS NULL AND status = 'open'`)
    .all();

  let inbox = 0;
  let today = 0;
  let future = 0;
  const listCounts = new Map();

  for (const r of openRows) {
    if (!r.list_id) inbox++;
    else listCounts.set(r.list_id, (listCounts.get(r.list_id) ?? 0) + 1);
    const c = classifyTask(
      { status: r.status, listId: r.list_id, startAt: r.start_at, endAt: r.end_at, allDay: Boolean(r.all_day) },
      timeZone,
      now,
      clock,
    );
    if (c.group) today++;
    if (c.future) future++;
  }

  const lists = store.db
    .prepare(`SELECT id, name, color, sort_order FROM lists ORDER BY sort_order ASC, name ASC`)
    .all()
    .map((l) => ({
      id: l.id,
      name: l.name,
      color: l.color,
      sortOrder: l.sort_order,
      count: listCounts.get(l.id) ?? 0,
    }));

  const unreadReminders = store.db
    .prepare(`SELECT count(*) AS n FROM notifications WHERE read_at IS NULL`)
    .get().n;
  const doneCount = store.db
    .prepare(`SELECT count(*) AS n FROM tasks WHERE deleted_at IS NULL AND status = 'done'`)
    .get().n;
  const trashCount = store.db
    .prepare(`SELECT count(*) AS n FROM tasks WHERE deleted_at IS NOT NULL`)
    .get().n;

  return {
    views: { inbox, today, future, all: openRows.length },
    lists,
    unreadReminders,
    doneCount,
    trashCount,
  };
}

export function queryCalendar(store, args) {
  fields(args, ["start", "end", "timeZone"]);
  zone(args.timeZone);
  const start = instant(args.start);
  const end = instant(args.end);
  const startMs = Temporal.Instant.from(start).epochMilliseconds;
  const endMs = Temporal.Instant.from(end).epochMilliseconds;
  if (endMs <= startMs || endMs - startMs > 367 * 86400000)
    throw fail("日历查询范围需在一年以内");

  const rows = store.db
    .prepare(`${SELECT_TASK} WHERE t.deleted_at IS NULL AND t.status = 'open' AND t.start_at IS NOT NULL`)
    .all()
    .map(hydrateTask);

  const items = [];
  for (const t of rows) {
    const sMs = t.allDay
      ? Temporal.Instant.from(dayStart(t.startAt, args.timeZone)).epochMilliseconds
      : Temporal.Instant.from(t.startAt).epochMilliseconds;
    const eMs = t.endAt
      ? (t.allDay
          ? Temporal.Instant.from(dayStart(t.endAt, args.timeZone)).epochMilliseconds
          : Temporal.Instant.from(t.endAt).epochMilliseconds)
      : sMs + (t.allDay ? 86400000 : 1800000);
    if (eMs > startMs && sMs < endMs) items.push(t);
  }
  return { items };
}

export function installQueryFunctions(db) {
  db.function("corilo_casefold", { deterministic: true }, (value) =>
    String(value ?? "").toLowerCase(),
  );
}
