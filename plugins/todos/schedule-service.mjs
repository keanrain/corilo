import { createHash, randomUUID } from "node:crypto";
import { SQLiteStore } from "./sqlite-store.mjs";
import { fields, text, taskValue, classifyTask, taskClock } from "./task-service.mjs";
import {
  installQueryFunctions,
  hydrateTask,
  queryTasks,
  queryTaskSummary,
  queryCalendar,
} from "./schedule-queries.mjs";
import {
  notifications as listNotifications,
  upcomingReminders as listUpcomingReminders,
  readNotification as markNotificationRead,
  markAllNotificationsRead as markAllRead,
} from "./reminders.mjs";
import { fail, Temporal, date, dayAt, instant, zone } from "./date-values.mjs";

const MAX_IDEMPOTENCY_CACHE = 500;

// Bind confirmation to membership and deletion versions without sending a large ID list.
function trashSnapshot(items) {
  const versions = items.map(({ id, deletedAt, updatedAt }) => [id, deletedAt, updatedAt]);
  versions.sort(([a], [b]) => a.localeCompare(b));
  return createHash("sha256").update(JSON.stringify(versions)).digest("hex");
}

function validateRequestId(requestId) {
  if (
    typeof requestId !== "string" ||
    !requestId.trim() ||
    !requestId.isWellFormed() ||
    [...requestId].length > 128 ||
    /[\u0000-\u001f\u007f]/.test(requestId)
  ) {
    throw fail("请求标识无效");
  }
  return requestId;
}

export class ScheduleService extends SQLiteStore {
  static async open(root, options = {}) {
    const store = await this.openDatabase(root, options);
    installQueryFunctions(store.db);
    return store;
  }

  close() {
    this._idempotencyCache?.clear();
    super.close();
  }

  getTaskRow(id) {
    const row = this.db
      .prepare(`SELECT t.*, COALESCE(l.name, '') AS list_name FROM tasks t LEFT JOIN lists l ON l.id = t.list_id WHERE t.id = ?`)
      .get(id);
    if (!row) throw fail("记录不存在", 404);
    return hydrateTask(row);
  }

  async readTask(id) {
    await this.check();
    return this.getTaskRow(id);
  }

  assertListExists(listId) {
    if (listId && !this.db.prepare("SELECT 1 FROM lists WHERE id=?").get(listId)) {
      throw fail("清单不存在", 404);
    }
  }

  async createTask(value, options = {}) {
    const hasRequestId =
      options !== undefined &&
      options !== null &&
      options.requestId !== undefined;
    const requestId = hasRequestId ? validateRequestId(options.requestId) : null;
    const clean = taskValue(value);
    await this.check();
    const cacheKey = requestId ? `${this.identity}:${requestId}` : null;
    const fingerprint = cacheKey
      ? createHash("sha256").update(JSON.stringify(clean)).digest("hex")
      : null;
    if (cacheKey && this._idempotencyCache?.has(cacheKey)) {
      const entry = this._idempotencyCache.get(cacheKey);
      if (entry.fingerprint !== fingerprint) {
        throw fail("请求标识已用于不同的任务内容", 409);
      }
      return { ...entry.task };
    }
    const created = this.transaction(() => {
      this.assertListExists(clean.listId);
      const id = randomUUID();
      const now = new Date().toISOString();
      const completedAt = clean.status === "done" ? now : null;
      this.db
        .prepare(
          `INSERT INTO tasks (id, title, body, status, priority, list_id, start_at, end_at, all_day, reminder_at, sort_order, created_at, updated_at, completed_at, deleted_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          id,
          clean.title,
          clean.body,
          clean.status,
          clean.priority,
          clean.listId,
          clean.startAt,
          clean.endAt,
          clean.allDay ? 1 : 0,
          clean.reminderAt,
          clean.sortOrder,
          now,
          now,
          completedAt,
          clean.deletedAt,
        );
      const next = this.getTaskRow(id);
      this.syncReminder(next, now, null);
      return next;
    });
    if (cacheKey) {
      this._idempotencyCache ??= new Map();
      if (this._idempotencyCache.size >= MAX_IDEMPOTENCY_CACHE) {
        const oldestKey = this._idempotencyCache.keys().next().value;
        this._idempotencyCache.delete(oldestKey);
      }
      this._idempotencyCache.set(cacheKey, { fingerprint, task: { ...created } });
    }
    return created;
  }

  async updateTask(id, patch) {
    if (!id || typeof id !== "string") throw fail("标识无效");
    if (!patch || typeof patch !== "object" || !Object.keys(patch).length)
      throw fail("更新内容为空");
    await this.check();
    return this.transaction(() => {
      const old = this.getTaskRow(id);
      const clean = taskValue({
        title: old.title,
        body: old.body,
        status: old.status,
        priority: old.priority,
        listId: old.listId,
        startAt: old.startAt,
        endAt: old.endAt,
        allDay: old.allDay,
        reminderAt: old.reminderAt,
        sortOrder: old.sortOrder,
        deletedAt: old.deletedAt,
        ...patch,
      });
      this.assertListExists(clean.listId);
      const now = new Date().toISOString();
      const completedAt =
        clean.status === "done"
          ? old.status === "done"
            ? old.completedAt
            : now
          : null;
      this.db
        .prepare(
          `UPDATE tasks SET title=?, body=?, status=?, priority=?, list_id=?, start_at=?, end_at=?, all_day=?, reminder_at=?, sort_order=?, updated_at=?, completed_at=?, deleted_at=? WHERE id=?`,
        )
        .run(
          clean.title,
          clean.body,
          clean.status,
          clean.priority,
          clean.listId,
          clean.startAt,
          clean.endAt,
          clean.allDay ? 1 : 0,
          clean.reminderAt,
          clean.sortOrder,
          now,
          completedAt,
          clean.deletedAt,
          id,
        );
      const next = this.getTaskRow(id);
      this.syncReminder(next, now, old);
      return next;
    });
  }

  syncReminder(item, now, old = null) {
    const enabled = Boolean(item.reminderAt && item.status === "open" && !item.deletedAt);
    const pending = this.db
      .prepare("SELECT id, due_at FROM reminders WHERE owner_id=? AND state='pending'")
      .all(item.id);
    const retained = enabled
      ? pending.find((job) => Temporal.Instant.compare(job.due_at, item.reminderAt) === 0)
      : null;
    for (const job of pending) {
      if (job.id !== retained?.id)
        this.db.prepare("UPDATE reminders SET state='cancelled' WHERE id=?").run(job.id);
    }
    if (retained) {
      this.db
        .prepare("UPDATE reminders SET snapshot=? WHERE id=?")
        .run(JSON.stringify(item), retained.id);
      return;
    }
    if (!enabled || Temporal.Instant.compare(item.reminderAt, now) <= 0) return;
    if (old?.reminderAt === item.reminderAt && old.status === item.status && !old.deletedAt)
      return;
    this.db
      .prepare("INSERT INTO reminders VALUES (?,?,?,'pending',?)")
      .run(randomUUID(), item.id, item.reminderAt, JSON.stringify(item));
  }

  async tasks(args = {}) {
    await this.check();
    const result = queryTasks(this, args);
    if (args.view === "trash" && !args.query && !args.priority && !args.listId) {
      result.trashSnapshot = trashSnapshot(result.items);
    }
    return result;
  }

  async taskSummary(args = {}) {
    await this.check();
    return queryTaskSummary(this, args);
  }

  async calendar(args) {
    await this.check();
    return queryCalendar(this, args);
  }

  async createList(args) {
    fields(args, ["name", "color"]);
    const name = text(args.name, 100, true);
    const color = text(args.color ?? "", 32);
    await this.check();
    return this.transaction(() => {
      const existing = this.db.prepare("SELECT id, name, color, sort_order FROM lists WHERE name=?").get(name);
      if (existing) return { id: existing.id, name: existing.name, color: existing.color, sortOrder: existing.sort_order };
      const id = randomUUID();
      const now = new Date().toISOString();
      const maxOrder = this.db.prepare("SELECT COALESCE(MAX(sort_order), -1) AS m FROM lists").get().m;
      this.db
        .prepare("INSERT INTO lists (id, name, color, sort_order, created_at) VALUES (?,?,?,?,?)")
        .run(id, name, color, maxOrder + 1, now);
      return { id, name, color, sortOrder: maxOrder + 1 };
    });
  }

  async updateList(args) {
    fields(args, ["id", "name", "color", "sortOrder"]);
    if (!args.id || typeof args.id !== "string") throw fail("清单标识无效");
    await this.check();
    return this.transaction(() => {
      const cur = this.db.prepare("SELECT * FROM lists WHERE id=?").get(args.id);
      if (!cur) throw fail("清单不存在", 404);
      const name = args.name !== undefined ? text(args.name, 100, true) : cur.name;
      const color = args.color !== undefined ? text(args.color, 32) : cur.color;
      const sortOrder = args.sortOrder !== undefined ? args.sortOrder : cur.sort_order;
      if (!Number.isSafeInteger(sortOrder)) throw fail("排序值无效");
      if (this.db.prepare("SELECT id FROM lists WHERE name=? AND id<>?").get(name, args.id)) {
        throw fail("清单名称已存在", 409);
      }
      this.db.prepare("UPDATE lists SET name=?, color=?, sort_order=? WHERE id=?").run(name, color, sortOrder, args.id);
      return { id: args.id, name, color, sortOrder };
    });
  }

  async deleteList(args) {
    fields(args, ["id"]);
    if (!args.id || typeof args.id !== "string") throw fail("清单标识无效");
    await this.check();
    return this.transaction(() => {
      const activeCount = this.db
        .prepare("SELECT count(*) AS n FROM tasks WHERE list_id=? AND deleted_at IS NULL")
        .get(args.id).n;
      if (activeCount > 0) throw fail("清单内仍有任务，请先移出后再删除", 409);
      const res = this.db.prepare("DELETE FROM lists WHERE id=?").run(args.id);
      if (!res.changes) throw fail("清单不存在", 404);
      return { id: args.id };
    });
  }

  async reorderTasks(ids) {
    if (
      !Array.isArray(ids) ||
      ids.length === 0 ||
      ids.length > 500 ||
      !ids.every((id) => typeof id === "string" && id.trim())
    ) {
      throw fail("排序参数无效");
    }
    await this.check();
    return this.transaction(() => {
      const stmt = this.db.prepare(
        "UPDATE tasks SET sort_order=? WHERE id=? AND deleted_at IS NULL",
      );
      let count = 0;
      for (let i = 0; i < ids.length; i++) {
        count += stmt.run((i + 1) * 10, ids[i]).changes;
      }
      return { count };
    });
  }

  async rescheduleOverdue(args = {}) {
    fields(args, ["timeZone", "targetDate", "now"]);
    const timeZone = zone(args.timeZone ?? "UTC");
    const now = instant(args.now ?? new Date().toISOString());
    const targetDate = args.targetDate
      ? date(args.targetDate)
      : dayAt(now, timeZone);
    await this.check();
    return this.transaction(() => {
      const rows = this.db
        .prepare(
          `SELECT t.*, COALESCE(l.name, '') AS list_name FROM tasks t LEFT JOIN lists l ON l.id = t.list_id WHERE t.deleted_at IS NULL AND t.status = 'open' AND t.start_at IS NOT NULL`,
        )
        .all()
        .map(hydrateTask);
      const clock = taskClock(timeZone, now);
      const overdue = rows.filter(
        (t) => classifyTask(t, timeZone, now, clock).overdue,
      );
      const updatedAt = new Date().toISOString();
      const stmt = this.db.prepare(
        "UPDATE tasks SET start_at=?, end_at=?, reminder_at=?, updated_at=? WHERE id=?",
      );
      const ids = [];
      for (const t of overdue) {
        let nextStart;
        let nextEnd = null;
        let nextReminder = null;
        if (t.allDay) {
          nextStart = targetDate;
          if (t.endAt) {
            const days = Temporal.PlainDate.from(t.startAt).until(t.endAt).days;
            nextEnd = Temporal.PlainDate.from(targetDate)
              .add({ days })
              .toString();
          }
          if (t.reminderAt) {
            const deltaDays = Temporal.PlainDate.from(t.startAt).until(targetDate).days;
            nextReminder = Temporal.Instant.from(t.reminderAt)
              .toZonedDateTimeISO(timeZone)
              .add({ days: deltaDays })
              .toInstant()
              .toString();
          }
        } else {
          const origZdt =
            Temporal.Instant.from(t.startAt).toZonedDateTimeISO(timeZone);
          const nextZdt = Temporal.PlainDate.from(targetDate).toZonedDateTime({
            timeZone,
            plainTime: origZdt.toPlainTime(),
          });
          nextStart = nextZdt.toInstant().toString();
          if (t.endAt) {
            const durationMs =
              Temporal.Instant.from(t.endAt).epochMilliseconds -
              Temporal.Instant.from(t.startAt).epochMilliseconds;
            nextEnd = nextZdt
              .toInstant()
              .add({ milliseconds: durationMs })
              .toString();
          }
          if (t.reminderAt) {
            const offsetMs =
              Temporal.Instant.from(t.reminderAt).epochMilliseconds -
              Temporal.Instant.from(t.startAt).epochMilliseconds;
            nextReminder = nextZdt
              .toInstant()
              .add({ milliseconds: offsetMs })
              .toString();
          }
        }
        stmt.run(nextStart, nextEnd, nextReminder, updatedAt, t.id);
        const next = this.getTaskRow(t.id);
        this.syncReminder(next, now, t);
        ids.push(t.id);
      }
      return { count: ids.length, ids };
    });
  }

  async purgeTask(id) {
    if (!id || typeof id !== "string") throw fail("标识无效");
    await this.check();
    return this.transaction(() => {
      const res = this.db
        .prepare("DELETE FROM tasks WHERE id=? AND deleted_at IS NOT NULL")
        .run(id);
      if (!res.changes) throw fail("记录不存在", 404);
      return { id };
    });
  }

  async emptyTrash(snapshot) {
    // Preserve the original no-argument API for older clients. Planner always supplies a snapshot.
    if (snapshot !== undefined && (typeof snapshot !== "string" || !/^[0-9a-f]{64}$/.test(snapshot))) {
      throw fail("回收站快照无效");
    }
    await this.check();
    return this.transaction(() => {
      if (snapshot !== undefined) {
        const current = this.db.prepare(
          "SELECT id, deleted_at AS deletedAt, updated_at AS updatedAt FROM tasks WHERE deleted_at IS NOT NULL",
        ).all();
        if (trashSnapshot(current) !== snapshot) {
          throw fail("回收站内容已变化，请关闭弹窗并重新确认。", 409);
        }
      }
      const res = this.db
        .prepare("DELETE FROM tasks WHERE deleted_at IS NOT NULL")
        .run();
      return { count: res.changes };
    });
  }

  async notifications(args = {}) {
    return listNotifications(this, args);
  }

  async upcomingReminders() {
    return listUpcomingReminders(this);
  }

  async readNotification(id) {
    return markNotificationRead(this, id);
  }

  async markAllNotificationsRead() {
    return markAllRead(this);
  }

  async export() {
    await this.check();
    const lists = this.db.prepare("SELECT id, name, color, sort_order FROM lists ORDER BY sort_order ASC, name ASC").all();
    const tasks = this.db
      .prepare("SELECT t.*, COALESCE(l.name, '') AS list_name FROM tasks t LEFT JOIN lists l ON l.id = t.list_id ORDER BY t.created_at DESC")
      .all()
      .map(hydrateTask);
    return {
      format: 3,
      identity: this.identity,
      exportedAt: new Date().toISOString(),
      lists,
      tasks,
    };
  }
}
