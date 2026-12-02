import { randomUUID } from "node:crypto";
import { TodoStore } from "./storage.mjs";
import { scheduleSchema } from "./schedule-schema.mjs";
import { fields, text, taskValue } from "./task-service.mjs";
import {
  installQueryFunctions,
  hydrateTask,
  queryTasks,
  queryTaskSummary,
  queryCalendar,
} from "./schedule-queries.mjs";
import { fail, Temporal } from "./date-values.mjs";

export class ScheduleService extends TodoStore {
  static async open(root, options = {}) {
    const store = await TodoStore.open(root, {
      ...options,
      schemaDefinition: scheduleSchema,
      compatibleDefinitions: [],
      format: 3,
      StoreClass: ScheduleService,
    });
    installQueryFunctions(store.db);
    return store;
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

  async createTask(value) {
    const clean = taskValue(value);
    await this.check();
    return this.transaction(() => {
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
    return queryTasks(this, args);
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
