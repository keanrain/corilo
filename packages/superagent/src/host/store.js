import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const TASK_STATUSES = ['queued', 'running', 'waiting_human', 'done', 'failed', 'cancelled'];
export const REPORT_KINDS = ['progress', 'ready', 'blocked', 'failed', 'dropped', 'system'];
export const EFFECT_KINDS = ['launch_worker', 'deliver_worker', 'relay_main'];

export class SuperagentError extends Error {
  constructor(message, status = 400, code = 'superagent/error') {
    super(message);
    this.name = 'SuperagentError';
    this.status = status;
    this.code = code;
  }
}

export function fail(message, status = 400, code = `superagent/${status}`) {
  return new SuperagentError(message, status, code);
}

function cleanText(value, { max = 2000, required = false, label = '文本' } = {}) {
  if (value === undefined || value === null) {
    if (required) throw fail(`${label}不能为空`);
    return '';
  }
  if (typeof value !== 'string') throw fail(`${label}必须是字符串`);
  const trimmed = value.trim();
  if (required && !trimmed) throw fail(`${label}不能为空`);
  if ([...trimmed].length > max) throw fail(`${label}长度超过限制（最多 ${max} 字符）`);
  return trimmed;
}

function cleanCwd(value, defaultCwd = '', workspaces = {}) {
  const raw = typeof value === 'string' && value.trim() ? value.trim() : defaultCwd;
  if (!raw) return '';
  if (workspaces && Object.hasOwn(workspaces, raw)) {
    return resolve(workspaces[raw]);
  }
  if (!isAbsolute(raw)) throw fail('工作目录必须是绝对路径（或已配置的工作区别名）');
  return resolve(raw);
}

function cleanArtifacts(list) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) throw fail('artifacts 必须是数组');
  if (list.length > 20) throw fail('单次汇报最多附带 20 个产物');
  return list.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw fail('artifact 条目格式无效');
    const label = cleanText(item.label, { max: 120, required: true, label: '产物名称' });
    const path = cleanText(item.path, { max: 1000, required: true, label: '产物路径或链接' });
    const kind = cleanText(item.kind || 'file', { max: 40, required: false, label: '产物类型' }) || 'file';
    return { label, path, kind };
  });
}

function cleanWorkspaces(map) {
  if (map === undefined || map === null) return {};
  if (typeof map !== 'object' || Array.isArray(map)) throw fail('工作区映射必须是键值对象');
  const entries = Object.entries(map);
  if (entries.length > 50) throw fail('工作区映射最多 50 项');
  const out = {};
  for (const [aliasRaw, dirRaw] of entries) {
    const alias = cleanText(aliasRaw, { max: 60, required: true, label: '工作区别名' });
    if (/[/\\]/.test(alias)) throw fail(`工作区别名不能包含路径分隔符：${alias}`);
    const dir = cleanText(dirRaw, { max: 1000, required: true, label: `工作区 ${alias} 路径` });
    if (!isAbsolute(dir)) throw fail(`工作区 ${alias} 路径必须是绝对路径`);
    out[alias] = resolve(dir);
  }
  return out;
}

function parseJson(raw, fallback) {
  if (!raw) return fallback;
  try { return JSON.parse(raw); } catch { return fallback; }
}

function hydrateTask(row) {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    brief: row.brief,
    cwd: row.cwd,
    status: row.status,
    workerSessionId: row.worker_session_id || null,
    provider: row.provider || null,
    model: row.model || null,
    dedupeKey: row.dedupe_key || null,
    dependsOn: parseJson(row.depends_on_json, []),
    isolateWorktree: Boolean(row.isolate_worktree),
    worktreePath: row.worktree_path || null,
    worktreeBranch: row.worktree_branch || null,
    artifacts: parseJson(row.artifacts_json, []),
    idleNudges: row.idle_nudges || 0,
    transientRetries: row.transient_retries || 0,
    lastSummary: row.last_summary || '',
    humanAction: row.human_action || '',
    error: row.error || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    startedAt: row.started_at || null,
    finishedAt: row.finished_at || null,
  };
}

function hydrateReport(row) {
  if (!row) return null;
  return {
    id: row.id,
    taskId: row.task_id,
    kind: row.kind,
    summary: row.summary,
    humanAction: row.human_action || '',
    artifacts: parseJson(row.artifacts_json, []),
    createdAt: row.created_at,
  };
}

function hydrateEffect(row) {
  if (!row) return null;
  return {
    id: row.id,
    kind: row.kind,
    taskId: row.task_id || null,
    payload: JSON.parse(row.payload_json),
    status: row.status,
    attempts: row.attempts,
    nextAt: row.next_at,
    lastError: row.last_error || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class SuperagentStore {
  constructor(dbPath, { maxConcurrent = 3, defaultCwd = '' } = {}) {
    this.dbPath = dbPath;
    this.defaultCwd = defaultCwd ? resolve(defaultCwd) : '';
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    this.initSchema(maxConcurrent);
  }

  ensureColumns(table, definitions) {
    const existing = new Set(this.db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
    for (const [col, ddl] of definitions) {
      if (!existing.has(col)) {
        this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`);
      }
    }
  }

  initSchema(defaultMaxConcurrent) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        brief TEXT NOT NULL,
        cwd TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL,
        worker_session_id TEXT,
        provider TEXT,
        model TEXT,
        dedupe_key TEXT,
        depends_on_json TEXT NOT NULL DEFAULT '[]',
        isolate_worktree INTEGER NOT NULL DEFAULT 0,
        worktree_path TEXT,
        worktree_branch TEXT,
        artifacts_json TEXT NOT NULL DEFAULT '[]',
        idle_nudges INTEGER NOT NULL DEFAULT 0,
        transient_retries INTEGER NOT NULL DEFAULT 0,
        last_summary TEXT NOT NULL DEFAULT '',
        human_action TEXT NOT NULL DEFAULT '',
        error TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_tasks_status_updated ON tasks(status, updated_at DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_worker_session ON tasks(worker_session_id) WHERE worker_session_id IS NOT NULL;

      CREATE TABLE IF NOT EXISTS reports (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        summary TEXT NOT NULL,
        human_action TEXT NOT NULL DEFAULT '',
        artifacts_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_reports_task_created ON reports(task_id, created_at ASC);

      CREATE TABLE IF NOT EXISTS effects (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        task_id TEXT,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        attempts INTEGER NOT NULL DEFAULT 0,
        next_at INTEGER NOT NULL,
        last_error TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_effects_pending ON effects(status, next_at ASC, created_at ASC);
    `);

    // Additive columns for existing v0.1 databases
    this.ensureColumns('tasks', [
      ['dedupe_key', 'TEXT'],
      ['depends_on_json', "TEXT NOT NULL DEFAULT '[]'"],
      ['isolate_worktree', 'INTEGER NOT NULL DEFAULT 0'],
      ['worktree_path', 'TEXT'],
      ['worktree_branch', 'TEXT'],
      ['artifacts_json', "TEXT NOT NULL DEFAULT '[]'"],
      ['idle_nudges', 'INTEGER NOT NULL DEFAULT 0'],
      ['transient_retries', 'INTEGER NOT NULL DEFAULT 0'],
    ]);
    this.ensureColumns('reports', [
      ['artifacts_json', "TEXT NOT NULL DEFAULT '[]'"],
    ]);

    const initMeta = this.db.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)');
    initMeta.run('paused', '0');
    initMeta.run('max_concurrent', String(Math.max(1, Math.min(20, Number(defaultMaxConcurrent) || 3))));
    initMeta.run('max_runtime_minutes', '60');
    initMeta.run('default_cwd', this.defaultCwd);
    initMeta.run('default_provider', '');
    initMeta.run('default_model', '');
    initMeta.run('workspaces_json', '{}');
    initMeta.run('custom_prompt', '');
    initMeta.run('identity', randomUUID());
  }

  close() {
    this.db.close();
  }

  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch {}
      throw error;
    }
  }

  getMeta(key, fallback = '') {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
    return row ? row.value : fallback;
  }

  setMeta(key, value) {
    this.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));
  }

  get identity() {
    return this.getMeta('identity');
  }

  getMasterSessionId() {
    return this.getMeta('master_session_id') || null;
  }

  setMasterSessionId(sessionId) {
    if (!sessionId || typeof sessionId !== 'string') throw fail('主 Session ID 无效');
    this.setMeta('master_session_id', sessionId);
    return sessionId;
  }

  isPaused() {
    return this.getMeta('paused', '0') === '1';
  }

  setPaused(paused) {
    this.setMeta('paused', paused ? '1' : '0');
    return Boolean(paused);
  }

  getMaxConcurrent() {
    const n = Number(this.getMeta('max_concurrent', '3'));
    return Number.isInteger(n) && n >= 1 ? n : 3;
  }

  setMaxConcurrent(n) {
    if (!Number.isInteger(n) || n < 1 || n > 20) throw fail('并发上限必须在 1 到 20 之间');
    this.setMeta('max_concurrent', String(n));
    return n;
  }

  getDefaultCwd() {
    return this.getMeta('default_cwd', this.defaultCwd) || this.defaultCwd;
  }

  getMaxRuntimeMinutes() {
    const n = Number(this.getMeta('max_runtime_minutes', '60'));
    return Number.isInteger(n) && n >= 0 ? n : 60;
  }

  getWorkspaces() {
    return parseJson(this.getMeta('workspaces_json', '{}'), {});
  }

  getCustomPrompt() {
    return this.getMeta('custom_prompt', '');
  }

  getSettings() {
    return {
      paused: this.isPaused(),
      maxConcurrent: this.getMaxConcurrent(),
      maxRuntimeMinutes: this.getMaxRuntimeMinutes(),
      defaultCwd: this.getDefaultCwd(),
      defaultProvider: this.getMeta('default_provider', ''),
      defaultModel: this.getMeta('default_model', ''),
      workspaces: this.getWorkspaces(),
      customPrompt: this.getCustomPrompt(),
    };
  }

  updateSettings(patch = {}) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw fail('配置格式无效');
    }
    return this.transaction(() => {
      if (patch.maxConcurrent !== undefined) {
        const n = Number(patch.maxConcurrent);
        if (!Number.isInteger(n) || n < 1 || n > 20) throw fail('并发上限必须在 1 到 20 之间');
        this.setMeta('max_concurrent', String(n));
      }
      if (patch.maxRuntimeMinutes !== undefined) {
        const n = Number(patch.maxRuntimeMinutes);
        if (!Number.isInteger(n) || n < 0 || n > 1440) throw fail('超时时间必须在 0 到 1440 分钟之间（0 表示不限）');
        this.setMeta('max_runtime_minutes', String(n));
      }
      if (patch.paused !== undefined) {
        if (typeof patch.paused !== 'boolean') throw fail('paused 必须是布尔值');
        this.setMeta('paused', patch.paused ? '1' : '0');
      }
      if (patch.defaultCwd !== undefined) {
        const raw = typeof patch.defaultCwd === 'string' ? patch.defaultCwd.trim() : '';
        if (raw && !isAbsolute(raw)) throw fail('默认工作目录必须是绝对路径');
        this.setMeta('default_cwd', raw ? resolve(raw) : '');
      }
      if (patch.defaultProvider !== undefined || patch.defaultModel !== undefined) {
        const nextProvider = patch.defaultProvider !== undefined
          ? cleanText(patch.defaultProvider, { max: 100, label: '默认模型提供方' })
          : this.getMeta('default_provider', '');
        const nextModel = patch.defaultModel !== undefined
          ? cleanText(patch.defaultModel, { max: 120, label: '默认模型名称' })
          : this.getMeta('default_model', '');
        if ((nextProvider && !nextModel) || (!nextProvider && nextModel)) {
          throw fail('默认模型需同时填写 provider 和 model（或同时留空）');
        }
        this.setMeta('default_provider', nextProvider);
        this.setMeta('default_model', nextModel);
      }
      if (patch.workspaces !== undefined) {
        const cleaned = cleanWorkspaces(patch.workspaces);
        this.setMeta('workspaces_json', JSON.stringify(cleaned));
      }
      if (patch.customPrompt !== undefined) {
        const cleaned = cleanText(patch.customPrompt, { max: 4000, label: '自定义总管指令' });
        this.setMeta('custom_prompt', cleaned);
      }
      return this.getSettings();
    });
  }

  clearFinishedTasks() {
    return this.transaction(() => {
      const res = this.db.prepare("DELETE FROM tasks WHERE status IN ('done', 'cancelled')").run();
      return { count: res.changes };
    });
  }

  countRunning() {
    return this.db.prepare("SELECT count(*) AS n FROM tasks WHERE status = 'running'").get().n;
  }

  findActiveByDedupeKey(dedupeKey) {
    if (!dedupeKey) return null;
    const row = this.db
      .prepare("SELECT * FROM tasks WHERE dedupe_key = ? AND status IN ('queued', 'running', 'waiting_human') ORDER BY created_at DESC LIMIT 1")
      .get(dedupeKey);
    return hydrateTask(row);
  }

  createTask({ title, brief, cwd, provider, model, dedupeKey, dependsOn, isolateWorktree } = {}) {
    const cleanTitle = cleanText(title, { max: 160, required: true, label: '任务标题' });
    const cleanBrief = cleanText(brief, { max: 20000, required: true, label: '任务说明' });
    const resolvedCwd = cleanCwd(cwd, this.getDefaultCwd(), this.getWorkspaces());
    const cleanProvider = cleanText(provider, { max: 100, required: false, label: '模型提供方' }) || null;
    const cleanModel = cleanText(model, { max: 120, required: false, label: '模型名称' }) || null;
    if ((cleanProvider && !cleanModel) || (!cleanProvider && cleanModel)) {
      throw fail('指定模型时需同时提供 provider 和 model');
    }
    const cleanDedupe = cleanText(dedupeKey, { max: 120, required: false, label: '去重键' }) || null;
    const deps = dependsOn === undefined || dependsOn === null ? [] : dependsOn;
    if (!Array.isArray(deps) || deps.length > 20 || !deps.every((d) => typeof d === 'string' && d.trim())) {
      throw fail('dependsOn 必须是非空任务 ID 字符串数组（最多 20 项）');
    }
    const uniqueDeps = [...new Set(deps.map((d) => d.trim()))];
    const useWorktree = Boolean(isolateWorktree);

    const now = new Date().toISOString();
    const id = `sa-${randomUUID().slice(0, 8)}`;

    return this.transaction(() => {
      if (cleanDedupe) {
        const existing = this.findActiveByDedupeKey(cleanDedupe);
        if (existing) return { ...existing, deduplicated: true };
      }

      for (const depId of uniqueDeps) {
        if (!this.getTask(depId)) throw fail(`依赖任务不存在：${depId}`, 404);
      }

      this.db.prepare(`
        INSERT INTO tasks (
          id, title, brief, cwd, status, provider, model,
          dedupe_key, depends_on_json, isolate_worktree,
          created_at, updated_at
        )
        VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        cleanTitle,
        cleanBrief,
        resolvedCwd,
        cleanProvider,
        cleanModel,
        cleanDedupe,
        JSON.stringify(uniqueDeps),
        useWorktree ? 1 : 0,
        now,
        now,
      );

      this.enqueueEffect('launch_worker', id, { taskId: id });
      return this.getTask(id);
    });
  }

  getTask(id) {
    if (!id || typeof id !== 'string') return null;
    return hydrateTask(this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id));
  }

  getTaskBySessionId(sessionId) {
    if (!sessionId || typeof sessionId !== 'string') return null;
    return hydrateTask(this.db.prepare('SELECT * FROM tasks WHERE worker_session_id = ?').get(sessionId));
  }

  getTaskWithReports(id) {
    const task = this.getTask(id);
    if (!task) throw fail('任务不存在', 404);
    const reports = this.db
      .prepare('SELECT * FROM reports WHERE task_id = ? ORDER BY created_at ASC')
      .all(id)
      .map(hydrateReport);
    return { ...task, reports };
  }

  listTasks({ status = 'all', limit = 50 } = {}) {
    const cap = Math.max(1, Math.min(200, Number(limit) || 50));
    let rows;
    if (status === 'all' || !status) {
      rows = this.db.prepare('SELECT * FROM tasks ORDER BY updated_at DESC LIMIT ?').all(cap);
    } else if (status === 'attention') {
      rows = this.db.prepare("SELECT * FROM tasks WHERE status IN ('waiting_human', 'failed') ORDER BY updated_at DESC LIMIT ?").all(cap);
    } else if (status === 'active') {
      rows = this.db.prepare("SELECT * FROM tasks WHERE status IN ('running', 'queued') ORDER BY updated_at DESC LIMIT ?").all(cap);
    } else if (status === 'finished') {
      rows = this.db.prepare("SELECT * FROM tasks WHERE status IN ('done', 'cancelled') ORDER BY updated_at DESC LIMIT ?").all(cap);
    } else if (TASK_STATUSES.includes(status)) {
      rows = this.db.prepare('SELECT * FROM tasks WHERE status = ? ORDER BY updated_at DESC LIMIT ?').all(status, cap);
    } else {
      throw fail('无效的任务状态筛选');
    }
    return rows.map(hydrateTask);
  }

  getStats() {
    const rows = this.db.prepare('SELECT status, count(*) AS n FROM tasks GROUP BY status').all();
    const counts = { queued: 0, running: 0, waiting_human: 0, done: 0, failed: 0, cancelled: 0 };
    for (const r of rows) {
      if (Object.hasOwn(counts, r.status)) counts[r.status] = r.n;
    }
    return {
      ...counts,
      total: Object.values(counts).reduce((a, b) => a + b, 0),
      attention: counts.waiting_human + counts.failed,
      active: counts.running + counts.queued,
    };
  }

  markTaskLaunching(taskId, workerSessionId, { worktreePath = null, worktreeBranch = null } = {}) {
    const now = new Date().toISOString();
    return this.transaction(() => {
      const task = this.getTask(taskId);
      if (!task) throw fail('任务不存在', 404);
      this.db.prepare(`
        UPDATE tasks
        SET status = 'running',
            worker_session_id = COALESCE(worker_session_id, ?),
            worktree_path = COALESCE(worktree_path, ?),
            worktree_branch = COALESCE(worktree_branch, ?),
            idle_nudges = 0,
            error = '',
            human_action = '',
            started_at = COALESCE(started_at, ?),
            finished_at = NULL,
            updated_at = ?
        WHERE id = ?
      `).run(workerSessionId, worktreePath, worktreeBranch, now, now, taskId);
      return this.getTask(taskId);
    });
  }

  incrementIdleNudges(taskId) {
    const now = new Date().toISOString();
    return this.transaction(() => {
      this.db.prepare('UPDATE tasks SET idle_nudges = idle_nudges + 1, updated_at = ? WHERE id = ?').run(now, taskId);
      return this.getTask(taskId);
    });
  }

  incrementTransientRetries(taskId) {
    const now = new Date().toISOString();
    return this.transaction(() => {
      this.db.prepare('UPDATE tasks SET transient_retries = transient_retries + 1, updated_at = ? WHERE id = ?').run(now, taskId);
      return this.getTask(taskId);
    });
  }

  recordReport(taskId, { kind, summary, humanAction = '', artifacts = [] }) {
    if (!REPORT_KINDS.includes(kind)) throw fail('汇报类型无效');
    const cleanSummary = cleanText(summary, { max: 12000, required: true, label: '汇报摘要' });
    const cleanAction = cleanText(humanAction, { max: 2000, required: false, label: '需要人工确认的问题' });
    const cleanedArtifacts = cleanArtifacts(artifacts);
    if (kind === 'blocked' && !cleanAction) {
      throw fail('汇报 blocked 时必须说明需要用户决定的问题（human_action）');
    }

    const now = new Date().toISOString();
    const reportId = `rep-${randomUUID().slice(0, 8)}`;

    return this.transaction(() => {
      const task = this.getTask(taskId);
      if (!task) throw fail('任务不存在', 404);
      if (task.status === 'cancelled') throw fail('已取消的任务不能再提交汇报', 409);

      this.db.prepare(`
        INSERT INTO reports (id, task_id, kind, summary, human_action, artifacts_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(reportId, taskId, kind, cleanSummary, cleanAction, JSON.stringify(cleanedArtifacts), now);

      let nextStatus = task.status;
      let finishedAt = task.finishedAt;
      let errorText = task.error;
      if (kind === 'ready') {
        nextStatus = 'done';
        finishedAt = now;
        errorText = '';
      } else if (kind === 'blocked') {
        nextStatus = 'waiting_human';
        finishedAt = null;
      } else if (kind === 'failed') {
        nextStatus = 'failed';
        finishedAt = now;
        errorText = cleanSummary;
      } else if (kind === 'dropped') {
        nextStatus = 'cancelled';
        finishedAt = now;
      }

      const mergedArtifacts = cleanedArtifacts.length
        ? [...task.artifacts, ...cleanedArtifacts].slice(-20)
        : task.artifacts;

      this.db.prepare(`
        UPDATE tasks
        SET status = ?,
            last_summary = ?,
            human_action = ?,
            error = ?,
            artifacts_json = ?,
            idle_nudges = 0,
            finished_at = ?,
            updated_at = ?
        WHERE id = ?
      `).run(
        nextStatus,
        cleanSummary,
        kind === 'blocked' ? cleanAction : '',
        errorText,
        JSON.stringify(mergedArtifacts),
        finishedAt,
        now,
        taskId,
      );

      const updated = this.getTask(taskId);
      const report = hydrateReport(this.db.prepare('SELECT * FROM reports WHERE id = ?').get(reportId));

      if (kind !== 'progress') {
        this.enqueueEffect('relay_main', taskId, {
          taskId,
          title: updated.title,
          status: updated.status,
          kind,
          summary: cleanSummary,
          humanAction: cleanAction,
          artifacts: cleanedArtifacts,
          workerSessionId: updated.workerSessionId,
          worktreeBranch: updated.worktreeBranch,
        });
      }

      return { task: updated, report };
    });
  }

  queueMessageToWorker(taskId, message, { delayMs = 0 } = {}) {
    const text = cleanText(message, { max: 12000, required: true, label: '消息内容' });
    const now = new Date().toISOString();

    return this.transaction(() => {
      const task = this.getTask(taskId);
      if (!task) throw fail('任务不存在', 404);
      if (task.status === 'cancelled') throw fail('已取消的任务无法发送消息，请先重试', 409);

      if (!task.workerSessionId) {
        const nextBrief = `${task.brief}\n\n[补充说明]\n${text}`;
        this.db.prepare('UPDATE tasks SET brief = ?, updated_at = ? WHERE id = ?').run(nextBrief, now, taskId);
        return this.getTask(taskId);
      }

      this.db.prepare(`
        UPDATE tasks
        SET status = 'running',
            human_action = '',
            error = '',
            finished_at = NULL,
            updated_at = ?
        WHERE id = ?
      `).run(now, taskId);

      this.enqueueEffect('deliver_worker', taskId, {
        taskId,
        workerSessionId: task.workerSessionId,
        text,
      }, delayMs);

      return this.getTask(taskId);
    });
  }

  retryTask(taskId, note = '') {
    const cleanNote = cleanText(note, { max: 4000, required: false, label: '重试说明' });
    const now = new Date().toISOString();

    return this.transaction(() => {
      const task = this.getTask(taskId);
      if (!task) throw fail('任务不存在', 404);
      if (!['failed', 'waiting_human', 'cancelled', 'done'].includes(task.status)) {
        throw fail('仅可重试失败、待确认、已取消或已完成的任务', 409);
      }

      this.db.prepare(`
        UPDATE tasks
        SET status = 'queued',
            human_action = '',
            error = '',
            idle_nudges = 0,
            transient_retries = 0,
            finished_at = NULL,
            updated_at = ?
        WHERE id = ?
      `).run(now, taskId);

      this.enqueueEffect('launch_worker', taskId, {
        taskId,
        retry: true,
        note: cleanNote,
      });

      return this.getTask(taskId);
    });
  }

  cancelTask(taskId, reason = '') {
    const cleanReason = cleanText(reason, { max: 1000, required: false, label: '取消原因' }) || '已手动取消';
    const now = new Date().toISOString();

    return this.transaction(() => {
      const task = this.getTask(taskId);
      if (!task) throw fail('任务不存在', 404);
      if (['done', 'cancelled'].includes(task.status)) {
        throw fail('任务已结束，无需取消', 409);
      }

      this.db.prepare(`
        UPDATE tasks
        SET status = 'cancelled',
            human_action = '',
            last_summary = ?,
            finished_at = ?,
            updated_at = ?
        WHERE id = ?
      `).run(cleanReason, now, now, taskId);

      this.db.prepare(`
        UPDATE effects
        SET status = 'done', updated_at = ?
        WHERE task_id = ? AND status = 'pending' AND kind IN ('launch_worker', 'deliver_worker')
      `).run(now, taskId);

      this.db.prepare(`
        INSERT INTO reports (id, task_id, kind, summary, human_action, artifacts_json, created_at)
        VALUES (?, ?, 'system', ?, '', '[]', ?)
      `).run(`rep-${randomUUID().slice(0, 8)}`, taskId, cleanReason, now);

      return this.getTask(taskId);
    });
  }

  recoverInterrupted() {
    const now = new Date().toISOString();
    return this.transaction(() => {
      const running = this.db.prepare("SELECT * FROM tasks WHERE status = 'running'").all().map(hydrateTask);
      for (const task of running) {
        const msg = '主机重启导致执行中断；请检查工作目录后决定是否重试。';
        this.db.prepare(`
          UPDATE tasks
          SET status = 'failed',
              error = ?,
              last_summary = ?,
              finished_at = ?,
              updated_at = ?
          WHERE id = ?
        `).run(msg, msg, now, now, task.id);

        this.db.prepare(`
          INSERT INTO reports (id, task_id, kind, summary, human_action, artifacts_json, created_at)
          VALUES (?, ?, 'system', ?, '', '[]', ?)
        `).run(`rep-${randomUUID().slice(0, 8)}`, task.id, msg, now);
      }
      return running.length;
    });
  }

  findTimedOutRunning(nowMs = Date.now()) {
    const maxMins = this.getMaxRuntimeMinutes();
    if (maxMins <= 0) return [];
    const cutoff = nowMs - maxMins * 60_000;
    const rows = this.db.prepare("SELECT * FROM tasks WHERE status = 'running'").all().map(hydrateTask);
    return rows.filter((t) => {
      const ref = Date.parse(t.updatedAt || t.startedAt || t.createdAt);
      return Number.isFinite(ref) && ref <= cutoff;
    });
  }

  enqueueEffect(kind, taskId, payload, delayMs = 0) {
    if (!EFFECT_KINDS.includes(kind)) throw fail('未知的队列任务类型');
    const now = new Date().toISOString();
    const id = `eff-${randomUUID().slice(0, 8)}`;
    const nextAt = Date.now() + Math.max(0, delayMs);
    this.db.prepare(`
      INSERT INTO effects (id, kind, task_id, payload_json, status, attempts, next_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'pending', 0, ?, ?, ?)
    `).run(id, kind, taskId || null, JSON.stringify(payload), nextAt, now, now);
    return id;
  }

  dueEffects(nowMs = Date.now(), limit = 20) {
    return this.db
      .prepare("SELECT * FROM effects WHERE status = 'pending' AND next_at <= ? ORDER BY next_at ASC, created_at ASC LIMIT ?")
      .all(nowMs, limit)
      .map(hydrateEffect);
  }

  completeEffect(id) {
    this.db.prepare("UPDATE effects SET status = 'done', updated_at = ? WHERE id = ?").run(new Date().toISOString(), id);
  }

  failEffect(id, errorMessage, { maxAttempts = 6 } = {}) {
    const row = this.db.prepare('SELECT attempts FROM effects WHERE id = ?').get(id);
    if (!row) return;
    const attempts = row.attempts + 1;
    const dead = attempts >= maxAttempts;
    const backoffMs = Math.min(60_000, 2000 * (2 ** Math.min(attempts - 1, 5)));
    this.db.prepare(`
      UPDATE effects
      SET status = ?,
          attempts = ?,
          next_at = ?,
          last_error = ?,
          updated_at = ?
      WHERE id = ?
    `).run(dead ? 'dead' : 'pending', attempts, Date.now() + backoffMs, String(errorMessage || '').slice(0, 1000), new Date().toISOString(), id);
  }
}
