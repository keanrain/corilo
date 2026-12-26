import { randomUUID } from 'node:crypto';
import { schema, checkSchema } from './schema.js';
import { accessSync, constants, existsSync, mkdirSync, lstatSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const TASK_STATUSES = ['queued', 'running', 'waiting_human', 'done', 'failed', 'cancelled'];
export const TASK_ROLES = ['worker', 'researcher'];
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

export function checkWorkingDirectory(cwd, writable = false) {
  if (!isAbsolute(cwd)) throw fail('工作目录必须是绝对路径');
  try {
    if (lstatSync(cwd).isDirectory() && realpathSync(cwd) === cwd) {
      accessSync(cwd, constants.R_OK | constants.X_OK | (writable ? constants.W_OK : 0));
      return cwd;
    }
  } catch {
    // Report the intended directory without exposing filesystem error details.
  }
  throw fail(`无法使用工作目录：${cwd}。请检查目录、链接和访问权限。`);
}

export function cleanCwd(value, workspaces, tasksDir, writable) {
  const raw = cleanText(value, { required: true, label: '工作目录' });
  const path = Object.hasOwn(workspaces, raw) ? workspaces[raw] : raw;
  if (!isAbsolute(path)) throw fail('工作目录必须是绝对路径（或已配置的工作区别名）');
  const cwd = resolve(path);
  if (tasksDir && (cwd === tasksDir || cwd.startsWith(tasksDir + sep))) {
    throw fail('任务目录为 SuperAgent 保留，请指定项目目录或继续原任务。');
  }
  return checkWorkingDirectory(cwd, writable);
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

function cleanDecisionOptions(list) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) throw fail('options 必须是字符串数组');
  if (list.length > 8) throw fail('决策选项最多 8 项');
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const label = cleanText(item, { max: 120, required: true, label: '决策选项' });
    if (!seen.has(label)) {
      seen.add(label);
      out.push(label);
    }
  }
  return out;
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

function cleanMemoryPath(value) {
  if (value === undefined || value === null) return '';
  const trimmed = cleanText(value, { max: 1000, label: '记忆文件路径' });
  if (!trimmed) return '';
  if (!isAbsolute(trimmed)) throw fail('记忆文件路径必须是绝对路径');
  if (trimmed.split(/[/\\]/).includes('..')) throw fail('记忆文件路径不允许包含父目录跳转（..）');
  const resolved = resolve(trimmed);
  if (!/\.(md|markdown)$/i.test(resolved)) throw fail('记忆文件必须是 Markdown（.md 或 .markdown）文件');
  return resolved;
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
    role: row.role,
    parentTaskId: row.parent_task_id || null,
    reviewEnabled: Boolean(row.review_enabled),
    reviewStatus: row.review_status || '',
    workerSessionId: row.worker_session_id || null,
    provider: row.provider || null,
    model: row.model || null,
    dedupeKey: row.dedupe_key || null,
    dependsOn: parseJson(row.depends_on_json, []),
    isolateWorktree: Boolean(row.isolate_worktree),
    worktreePath: row.worktree_path || null,
    worktreeBranch: row.worktree_branch || null,
    worktreeMerged: Boolean(row.worktree_merged),
    worktreeCleaned: Boolean(row.worktree_cleaned),
    artifacts: parseJson(row.artifacts_json, []),
    decisionOptions: parseJson(row.decision_options_json, []),
    idleNudges: row.idle_nudges || 0,
    transientRetries: row.transient_retries || 0,
    inputTokens: row.input_tokens || 0,
    outputTokens: row.output_tokens || 0,
    totalTokens: row.total_tokens || 0,
    turns: row.turns || 0,
    steps: row.steps || 0,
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
    options: parseJson(row.decision_options_json, []),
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

function todayKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export class SuperagentStore {
  constructor(dbPath, { maxConcurrent = 3, defaultCwd = '', heartbeatMuteValve = false, heartbeatHostWatch = false, heartbeatPollMinutes = 15 } = {}) {
    this.dbPath = dbPath;
    const configured = defaultCwd.trim();
    if (configured && !isAbsolute(configured)) throw fail('默认工作目录必须是绝对路径');
    this.defaultCwd = configured ? resolve(configured) : '';
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
      for (const suffix of ['', '-wal', '-shm', '-journal']) {
        const file = lstatSync(dbPath + suffix, { throwIfNoEntry: false });
        if (file && (!file.isFile() || file.nlink !== 1 || (suffix && !existsSync(dbPath)))) {
          throw new Error('Unsafe SuperAgent database or orphan sidecar');
        }
      }
    }
    const existing = dbPath !== ':memory:' && existsSync(dbPath);
    if (existing) {
      const source = new DatabaseSync(dbPath, { readOnly: true });
      try { checkSchema(source); } finally { source.close(); }
    }
    this.db = new DatabaseSync(dbPath);
    try {
      if (existing) checkSchema(this.db);
      this.db.exec('PRAGMA busy_timeout = 5000; PRAGMA trusted_schema = OFF; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON;');
      this.transaction(() => {
        if (!existing) this.db.exec(schema);
        this.initMeta(maxConcurrent, heartbeatMuteValve, heartbeatHostWatch, heartbeatPollMinutes);
      });
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  initMeta(defaultMaxConcurrent, defaultHeartbeatMuteValve = false, defaultHeartbeatHostWatch = false, defaultHeartbeatPollMinutes = 15) {
    const initMeta = this.db.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)');
    initMeta.run('paused', '0');
    initMeta.run('heartbeat_mute_valve', defaultHeartbeatMuteValve ? '1' : '0');
    initMeta.run('heartbeat_host_watch', defaultHeartbeatHostWatch ? '1' : '0');
    const safePoll = typeof defaultHeartbeatPollMinutes === 'number'
      && Number.isInteger(defaultHeartbeatPollMinutes)
      && defaultHeartbeatPollMinutes >= 1
      && defaultHeartbeatPollMinutes <= 1440
      ? defaultHeartbeatPollMinutes
      : 15;
    initMeta.run('heartbeat_poll_minutes', String(safePoll));
    initMeta.run('max_concurrent', String(Math.max(1, Math.min(20, Number(defaultMaxConcurrent) || 3))));
    initMeta.run('max_runtime_minutes', '60');
    initMeta.run('default_provider', '');
    initMeta.run('default_model', '');
    initMeta.run('researcher_provider', '');
    initMeta.run('researcher_model', '');
    initMeta.run('auto_review', '0');
    initMeta.run('max_task_tokens', '0');
    initMeta.run('max_daily_tokens', '0');
    initMeta.run('max_task_turns', '0');
    initMeta.run('memory_path', '');
    initMeta.run('workspaces_json', '{}');
    initMeta.run('custom_prompt', '');
    initMeta.run('goals_json', '[]');
    initMeta.run('identity', randomUUID());
  }

  close() {
    this.db.close();
  }

  transaction(fn) {
    // Effect settlement and its task report must commit together.
    if (this.db.isTransaction) return fn();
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

  listGoals({ includeCompleted = false } = {}) {
    const raw = parseJson(this.getMeta('goals_json', '[]'), []);
    const list = Array.isArray(raw) ? raw.filter((item) => item && typeof item === 'object' && typeof item.id === 'string' && typeof item.title === 'string') : [];
    const normalized = list.map((item) => ({
      id: item.id,
      title: item.title,
      note: typeof item.note === 'string' ? item.note : '',
      status: item.status === 'done' ? 'done' : 'active',
      createdAt: item.createdAt || null,
      updatedAt: item.updatedAt || item.createdAt || null,
    }));
    const filtered = includeCompleted ? normalized : normalized.filter((g) => g.status === 'active');
    return filtered.sort((a, b) => {
      if (a.status !== b.status) return a.status === 'active' ? -1 : 1;
      return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
    });
  }

  saveGoal(input = {}) {
    if (!input || typeof input !== 'object') throw fail('目标参数无效');
    let id = '';
    if (input.id !== undefined && input.id !== null) {
      if (typeof input.id !== 'string' || !input.id.trim()) throw fail('目标 ID 不能为空');
      id = input.id.trim();
    }
    const status = input.status === undefined ? undefined : String(input.status).trim();
    if (status !== undefined && status !== 'active' && status !== 'done') {
      throw fail('无效的目标状态（可选：active, done）');
    }

    return this.transaction(() => {
      const all = this.listGoals({ includeCompleted: true });
      const now = new Date().toISOString();

      if (id) {
        const idx = all.findIndex((g) => g.id === id);
        if (idx === -1) throw fail('关注目标不存在', 404);
        const current = all[idx];
        const nextStatus = status || current.status;
        if (current.status === 'done' && nextStatus === 'active') {
          const activeCount = all.filter((g) => g.status === 'active').length;
          if (activeCount >= 30) {
            throw fail('进行中的关注目标最多保留 30 项，请先完成或移除旧目标');
          }
        }
        const nextTitle = input.title !== undefined
          ? cleanText(input.title, { max: 160, required: true, label: '目标名称' })
          : current.title;
        const nextNote = input.note !== undefined
          ? cleanText(input.note, { max: 1000, required: false, label: '目标备注' })
          : current.note;
        const updated = {
          ...current,
          title: nextTitle,
          note: nextNote,
          status: nextStatus,
          updatedAt: now,
        };
        all[idx] = updated;
        const activeItems = all.filter((g) => g.status === 'active');
        const doneItems = all
          .filter((g) => g.status === 'done')
          .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
          .slice(0, 30);
        this.setMeta('goals_json', JSON.stringify([...activeItems, ...doneItems]));
        return updated;
      }

      const cleanTitle = cleanText(input.title, { max: 160, required: true, label: '目标名称' });
      const cleanNote = cleanText(input.note, { max: 1000, required: false, label: '目标备注' });
      const activeCount = all.filter((g) => g.status === 'active').length;
      if ((status || 'active') === 'active' && activeCount >= 30) {
        throw fail('进行中的关注目标最多保留 30 项，请先完成或移除旧目标');
      }
      const created = {
        id: `goal-${randomUUID().slice(0, 8)}`,
        title: cleanTitle,
        note: cleanNote,
        status: status || 'active',
        createdAt: now,
        updatedAt: now,
      };
      const activeItems = [created, ...all.filter((g) => g.status === 'active')];
      const doneItems = all
        .filter((g) => g.status === 'done')
        .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
        .slice(0, 30);
      this.setMeta('goals_json', JSON.stringify([...activeItems, ...doneItems]));
      return created;
    });
  }

  deleteGoal(id) {
    const cleanId = typeof id === 'string' ? id.trim() : '';
    if (!cleanId) throw fail('目标 ID 不能为空');
    return this.transaction(() => {
      const all = this.listGoals({ includeCompleted: true });
      const next = all.filter((g) => g.id !== cleanId);
      if (next.length === all.length) throw fail('关注目标不存在', 404);
      this.setMeta('goals_json', JSON.stringify(next));
      return { id: cleanId, deleted: true };
    });
  }

  get identity() {
    return this.getMeta('identity');
  }

  getMasterSessionId() {
    return this.getMeta('master_session_id') || null;
  }

  setMasterSessionId(sessionId) {
    if (!sessionId || typeof sessionId !== 'string') throw fail('主对话 ID 无效');
    this.setMeta('master_session_id', sessionId);
    return sessionId;
  }

  getWorkerParent(workerSessionId) {
    if (!workerSessionId || typeof workerSessionId !== 'string') return null;
    return this.getMeta(`worker_parent:${workerSessionId}`) || null;
  }

  setWorkerParent(workerSessionId, parentSessionId) {
    if (!workerSessionId || typeof workerSessionId !== 'string') return;
    if (!parentSessionId || typeof parentSessionId !== 'string') return;
    this.setMeta(`worker_parent:${workerSessionId}`, parentSessionId);
  }

  isPaused() {
    return this.getMeta('paused', '0') === '1';
  }

  setPaused(paused) {
    this.setMeta('paused', paused ? '1' : '0');
    return Boolean(paused);
  }

  isHeartbeatMuteValveEnabled() {
    return this.getMeta('heartbeat_mute_valve', '0') === '1';
  }

  setHeartbeatMuteValve(enabled) {
    if (typeof enabled !== 'boolean') throw fail('heartbeatMuteValve 必须是布尔值');
    this.setMeta('heartbeat_mute_valve', enabled ? '1' : '0');
    return enabled;
  }

  normalizeHeartbeatKey(raw) {
    const clean = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    const sanitized = clean.replace(/[^a-z0-9:_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
    return sanitized || 'default';
  }

  getHeartbeatSnapshot(scheduleKey = 'default') {
    const key = this.normalizeHeartbeatKey(scheduleKey);
    const raw = parseJson(this.getMeta(`heartbeat_snapshot:${key}`, ''), null);
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  }

  setHeartbeatSnapshot(scheduleKey, snapshot) {
    const key = this.normalizeHeartbeatKey(scheduleKey);
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
      throw fail('心跳快照格式无效');
    }
    this.setMeta(`heartbeat_snapshot:${key}`, JSON.stringify(snapshot));
    this.pruneHeartbeatSnapshots();
    return snapshot;
  }

  deleteHeartbeatSnapshot(scheduleKey) {
    const key = this.normalizeHeartbeatKey(scheduleKey);
    this.db.prepare('DELETE FROM meta WHERE key = ?').run(`heartbeat_snapshot:${key}`);
  }

  pruneHeartbeatSnapshots(maxKeys = 64) {
    const limit = Number.isInteger(maxKeys) && maxKeys > 0 ? maxKeys : 64;
    const rows = this.db.prepare("SELECT key, value FROM meta WHERE key LIKE 'heartbeat_snapshot:%'").all();
    if (rows.length <= limit) return 0;
    const protectedKeys = new Set(['heartbeat_snapshot:default', 'heartbeat_snapshot:host-watch']);
    const candidates = [];
    let keptProtected = 0;
    for (const row of rows) {
      if (protectedKeys.has(row.key)) {
        keptProtected += 1;
        continue;
      }
      const parsed = parseJson(row.value, null);
      const ts = parsed && typeof parsed.capturedAt === 'string' ? Date.parse(parsed.capturedAt) : NaN;
      candidates.push({ key: row.key, ts: Number.isFinite(ts) ? ts : 0 });
    }
    const allowedOthers = Math.max(0, limit - keptProtected);
    if (candidates.length <= allowedOthers) return 0;
    candidates.sort((a, b) => (b.ts - a.ts) || a.key.localeCompare(b.key));
    const toDelete = candidates.slice(allowedOthers);
    const del = this.db.prepare('DELETE FROM meta WHERE key = ?');
    for (const item of toDelete) del.run(item.key);
    return toDelete.length;
  }

  getHeartbeatStats() {
    const raw = parseJson(this.getMeta('heartbeat_stats_json', ''), null);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return {
        totalChecks: 0,
        mutedCount: 0,
        lastCheckedAt: null,
        lastMutedAt: null,
        lastReason: '',
        lastScheduleKey: '',
      };
    }
    return {
      totalChecks: Number.isSafeInteger(raw.totalChecks) && raw.totalChecks >= 0 ? raw.totalChecks : 0,
      mutedCount: Number.isSafeInteger(raw.mutedCount) && raw.mutedCount >= 0 ? raw.mutedCount : 0,
      lastCheckedAt: typeof raw.lastCheckedAt === 'string' ? raw.lastCheckedAt : null,
      lastMutedAt: typeof raw.lastMutedAt === 'string' ? raw.lastMutedAt : null,
      lastReason: typeof raw.lastReason === 'string' ? raw.lastReason : '',
      lastScheduleKey: typeof raw.lastScheduleKey === 'string' ? raw.lastScheduleKey : '',
    };
  }

  recordHeartbeatCheck({ scheduleKey = 'default', muted = false, reason = '', checkedAt = new Date().toISOString() } = {}) {
    const key = this.normalizeHeartbeatKey(scheduleKey);
    return this.transaction(() => {
      const current = this.getHeartbeatStats();
      const next = {
        totalChecks: current.totalChecks + 1,
        mutedCount: current.mutedCount + (muted === true ? 1 : 0),
        lastCheckedAt: checkedAt,
        lastMutedAt: muted === true ? checkedAt : current.lastMutedAt,
        lastReason: typeof reason === 'string' ? reason.slice(0, 80) : '',
        lastScheduleKey: key,
      };
      this.setMeta('heartbeat_stats_json', JSON.stringify(next));
      return next;
    });
  }

  isHeartbeatHostWatchEnabled() {
    return this.getMeta('heartbeat_host_watch', '0') === '1';
  }

  setHeartbeatHostWatch(enabled) {
    if (typeof enabled !== 'boolean') throw fail('heartbeatHostWatch 必须是布尔值');
    this.setMeta('heartbeat_host_watch', enabled ? '1' : '0');
    return enabled;
  }

  getHeartbeatPollMinutes() {
    const n = Number(this.getMeta('heartbeat_poll_minutes', '15'));
    return Number.isInteger(n) && n >= 1 && n <= 1440 ? n : 15;
  }

  setHeartbeatPollMinutes(minutes) {
    if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
      throw fail('heartbeatPollMinutes 必须是 1 到 1440 之间的整数');
    }
    this.setMeta('heartbeat_poll_minutes', String(minutes));
    return minutes;
  }

  getHostWatchStats() {
    const raw = parseJson(this.getMeta('heartbeat_host_watch_stats_json', ''), null);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return {
        totalTicks: 0,
        silentTicks: 0,
        wakeCount: 0,
        lastTickAt: null,
        lastWakeAt: null,
        lastReason: '',
        lastDelivery: '',
      };
    }
    return {
      totalTicks: Number.isSafeInteger(raw.totalTicks) && raw.totalTicks >= 0 ? raw.totalTicks : 0,
      silentTicks: Number.isSafeInteger(raw.silentTicks) && raw.silentTicks >= 0 ? raw.silentTicks : 0,
      wakeCount: Number.isSafeInteger(raw.wakeCount) && raw.wakeCount >= 0 ? raw.wakeCount : 0,
      lastTickAt: typeof raw.lastTickAt === 'string' ? raw.lastTickAt : null,
      lastWakeAt: typeof raw.lastWakeAt === 'string' ? raw.lastWakeAt : null,
      lastReason: typeof raw.lastReason === 'string' ? raw.lastReason : '',
      lastDelivery: typeof raw.lastDelivery === 'string' ? raw.lastDelivery : '',
    };
  }

  recordHostWatchTick({ woke = false, reason = '', delivery = '', checkedAt = new Date().toISOString() } = {}) {
    return this.transaction(() => {
      const current = this.getHostWatchStats();
      const next = {
        totalTicks: current.totalTicks + 1,
        silentTicks: current.silentTicks + (woke === true ? 0 : 1),
        wakeCount: current.wakeCount + (woke === true ? 1 : 0),
        lastTickAt: checkedAt,
        lastWakeAt: woke === true ? checkedAt : current.lastWakeAt,
        lastReason: typeof reason === 'string' ? reason.slice(0, 80) : '',
        lastDelivery: typeof delivery === 'string' ? delivery.slice(0, 40) : '',
      };
      this.setMeta('heartbeat_host_watch_stats_json', JSON.stringify(next));
      return next;
    });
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
    return this.getMeta('default_cwd') || this.defaultCwd;
  }

  getMaxRuntimeMinutes() {
    const n = Number(this.getMeta('max_runtime_minutes', '60'));
    return Number.isInteger(n) && n >= 0 ? n : 60;
  }

  getMaxTaskTokens() {
    const n = Number(this.getMeta('max_task_tokens', '0'));
    return Number.isInteger(n) && n >= 0 ? n : 0;
  }

  getMaxDailyTokens() {
    const n = Number(this.getMeta('max_daily_tokens', '0'));
    return Number.isInteger(n) && n >= 0 ? n : 0;
  }

  getMaxTaskTurns() {
    const n = Number(this.getMeta('max_task_turns', '0'));
    return Number.isInteger(n) && n >= 0 ? n : 0;
  }

  getMemoryPath() {
    return this.getMeta('memory_path', '');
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
      heartbeatMuteValve: this.isHeartbeatMuteValveEnabled(),
      heartbeatHostWatch: this.isHeartbeatHostWatchEnabled(),
      heartbeatPollMinutes: this.getHeartbeatPollMinutes(),
      maxConcurrent: this.getMaxConcurrent(),
      maxRuntimeMinutes: this.getMaxRuntimeMinutes(),
      // The settings form edits only the saved override, never a computed default.
      defaultCwd: this.getMeta('default_cwd'),
      defaultProvider: this.getMeta('default_provider', ''),
      defaultModel: this.getMeta('default_model', ''),
      researcherProvider: this.getMeta('researcher_provider', ''),
      researcherModel: this.getMeta('researcher_model', ''),
      maxTaskTokens: this.getMaxTaskTokens(),
      maxDailyTokens: this.getMaxDailyTokens(),
      maxTaskTurns: this.getMaxTaskTurns(),
      memoryPath: this.getMemoryPath(),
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
      if (patch.maxTaskTokens !== undefined) {
        const n = Number(patch.maxTaskTokens);
        if (!Number.isInteger(n) || n < 0 || n > 50_000_000) throw fail('单任务 Token 预算必须在 0 到 50,000,000 之间（0 表示不限）');
        this.setMeta('max_task_tokens', String(n));
      }
      if (patch.maxDailyTokens !== undefined) {
        const n = Number(patch.maxDailyTokens);
        if (!Number.isInteger(n) || n < 0 || n > 200_000_000) throw fail('每日 Token 预算必须在 0 到 200,000,000 之间（0 表示不限）');
        this.setMeta('max_daily_tokens', String(n));
      }
      if (patch.maxTaskTurns !== undefined) {
        const n = Number(patch.maxTaskTurns);
        if (!Number.isInteger(n) || n < 0 || n > 500) throw fail('单任务最大轮次必须在 0 到 500 之间（0 表示不限）');
        this.setMeta('max_task_turns', String(n));
      }
      if (patch.paused !== undefined) {
        if (typeof patch.paused !== 'boolean') throw fail('paused 必须是布尔值');
        this.setMeta('paused', patch.paused ? '1' : '0');
      }
      if (patch.heartbeatMuteValve !== undefined) {
        this.setHeartbeatMuteValve(patch.heartbeatMuteValve);
      }
      if (patch.heartbeatHostWatch !== undefined) {
        this.setHeartbeatHostWatch(patch.heartbeatHostWatch);
      }
      if (patch.heartbeatPollMinutes !== undefined) {
        this.setHeartbeatPollMinutes(patch.heartbeatPollMinutes);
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
      if (patch.researcherProvider !== undefined || patch.researcherModel !== undefined) {
        const nextProvider = patch.researcherProvider !== undefined
          ? cleanText(patch.researcherProvider, { max: 100, label: '调研模型提供方' })
          : this.getMeta('researcher_provider', '');
        const nextModel = patch.researcherModel !== undefined
          ? cleanText(patch.researcherModel, { max: 120, label: '调研模型名称' })
          : this.getMeta('researcher_model', '');
        if ((nextProvider && !nextModel) || (!nextProvider && nextModel)) {
          throw fail('调研模型需同时填写 provider 和 model（或同时留空）');
        }
        this.setMeta('researcher_provider', nextProvider);
        this.setMeta('researcher_model', nextModel);
      }
      if (patch.memoryPath !== undefined) {
        const cleanedPath = cleanMemoryPath(patch.memoryPath);
        this.setMeta('memory_path', cleanedPath);
      }
      if (patch.workspaces !== undefined) {
        const cleaned = cleanWorkspaces(patch.workspaces);
        this.setMeta('workspaces_json', JSON.stringify(cleaned));
      }
      if (patch.customPrompt !== undefined) {
        const cleaned = cleanText(patch.customPrompt, { max: 4000, label: '主对话补充指令' });
        this.setMeta('custom_prompt', cleaned);
      }
      return this.getSettings();
    });
  }

  clearFinishedTasks({ status = 'all' } = {}) {
    if (status !== 'all' && status !== 'cancelled') {
      throw fail('无效的清理状态范围');
    }
    const whereClause = status === 'cancelled'
      ? "status = 'cancelled'"
      : "status IN ('done', 'cancelled')";
    return this.transaction(() => {
      const finished = this.db
        .prepare(`SELECT id, worker_session_id FROM tasks WHERE ${whereClause}`)
        .all();
      this.db
        .prepare(`DELETE FROM effects WHERE task_id IN (SELECT id FROM tasks WHERE ${whereClause})`)
        .run();
      const res = this.db
        .prepare(`DELETE FROM tasks WHERE ${whereClause}`)
        .run();
      const delMeta = this.db.prepare('DELETE FROM meta WHERE key = ?');
      for (const row of finished) {
        delMeta.run(`planned_restart:${row.id}`);
        if (row.worker_session_id) delMeta.run(`worker_parent:${row.worker_session_id}`);
      }
      return { count: res.changes, deleted: res.changes };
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

  createTask({
    title,
    brief,
    cwd,
    provider,
    model,
    dedupeKey,
    role = 'worker',
    expectRestart = false,
  } = {}, { tasksDir, researcherCwd } = {}) {
    if (typeof expectRestart !== 'boolean') throw fail('expectRestart 必须是布尔值');
    const cleanTitle = cleanText(title, { max: 160, required: true, label: '任务标题' });
    const cleanBrief = cleanText(brief, { max: 20000, required: true, label: '任务说明' });
    const cleanRole = typeof role === 'string' && role.trim() ? role.trim() : 'worker';
    if (!TASK_ROLES.includes(cleanRole)) throw fail(`无效的任务角色：${cleanRole}`);

    const cleanProvider = cleanText(provider, { max: 100, required: false, label: '模型提供方' }) || null;
    const cleanModel = cleanText(model, { max: 120, required: false, label: '模型名称' }) || null;
    if ((cleanProvider && !cleanModel) || (!cleanProvider && cleanModel)) {
      throw fail('指定模型时需同时提供 provider 和 model');
    }
    const cleanDedupe = cleanText(dedupeKey, { max: 120, required: false, label: '去重键' }) || null;

    const now = new Date().toISOString();

    return this.transaction(() => {
      if (cleanDedupe) {
        const existing = this.findActiveByDedupeKey(cleanDedupe);
        if (existing) return { ...existing, deduplicated: true };
      }

      const id = `sa-${randomUUID().slice(0, 8)}`;
      // A duplicate must keep its original directory even if the Main default changed.
      if (cleanRole === 'researcher' && cwd === undefined) cwd = researcherCwd?.();
      const independent = cleanRole === 'worker' && cwd === undefined;
      if (independent && (!tasksDir || !isAbsolute(tasksDir))) throw fail('独立任务需要绝对路径的任务目录');
      const resolvedCwd = independent ? join(tasksDir, id)
        : cleanCwd(cwd, this.getWorkspaces(), tasksDir, cleanRole === 'worker');

      // Legacy worktree/review/dependency columns remain in SQLite for schema compatibility.
      this.db.prepare(`
        INSERT INTO tasks (
          id, title, brief, cwd, status, role, parent_task_id, review_enabled,
          provider, model, dedupe_key, depends_on_json, isolate_worktree,
          created_at, updated_at
        )
        VALUES (?, ?, ?, ?, 'queued', ?, NULL, 0, ?, ?, ?, '[]', 0, ?, ?)
      `).run(
        id,
        cleanTitle,
        cleanBrief,
        resolvedCwd,
        cleanRole,
        cleanProvider,
        cleanModel,
        cleanDedupe,
        now,
        now,
      );

      if (expectRestart) {
        this.setMeta(`planned_restart:${id}`, JSON.stringify({ expectRestart: true, createdAt: now }));
      }

      this.enqueueEffect('launch_worker', id, { taskId: id });
      return { ...this.getTask(id), expectRestart: Boolean(expectRestart) };
    });
  }

  isPlannedRestart(taskId) {
    if (!taskId || typeof taskId !== 'string') return false;
    return Boolean(this.getMeta(`planned_restart:${taskId}`, ''));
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
    const [enriched] = this.enrichTaskQueueState([task]);
    return { ...enriched, reports };
  }

  enrichTaskQueueState(tasks) {
    if (!tasks.length) return [];
    const paused = this.isPaused();
    const runningCount = this.countRunning();
    const maxConcurrent = this.getMaxConcurrent();

    return tasks.map((t) => {
      let queueReason = null;
      if (t.status === 'queued') {
        if (paused) queueReason = 'paused';
        else if (runningCount >= maxConcurrent) queueReason = 'concurrency_limit';
        else queueReason = 'ready';
      }
      return { ...t, queueReason };
    });
  }

  listTasks({ status = 'all', limit = 50 } = {}) {
    const cap = Math.max(1, Math.min(200, Number(limit) || 50));
    let rows;
    if (status === 'all' || !status) {
      rows = this.db.prepare(`
        SELECT * FROM tasks
        ORDER BY
          CASE WHEN status IN ('waiting_human', 'failed', 'running', 'queued') THEN 0 ELSE 1 END ASC,
          updated_at DESC
        LIMIT ?
      `).all(cap);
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
    return this.enrichTaskQueueState(rows.map(hydrateTask));
  }

  getDecisionInbox() {
    const rows = this.db.prepare(`
      SELECT * FROM tasks
      WHERE status IN ('waiting_human', 'failed')
      ORDER BY
        CASE status
          WHEN 'waiting_human' THEN 0
          ELSE 1
        END ASC,
        updated_at DESC
      LIMIT 30
    `).all();
    return this.enrichTaskQueueState(rows.map(hydrateTask));
  }

  getStats() {
    const rows = this.db.prepare('SELECT status, count(*) AS n FROM tasks GROUP BY status').all();
    const counts = { queued: 0, running: 0, waiting_human: 0, done: 0, failed: 0, cancelled: 0 };
    for (const r of rows) {
      if (Object.hasOwn(counts, r.status)) counts[r.status] = r.n;
    }
    const attention = counts.waiting_human + counts.failed;
    return {
      ...counts,
      total: Object.values(counts).reduce((a, b) => a + b, 0),
      attention,
      inbox: attention,
      active: counts.running + counts.queued,
    };
  }

  getStatusSummary() {
    const stats = this.getStats();
    const paused = this.isPaused();
    const masterSessionId = this.getMasterSessionId();
    const rows = this.db.prepare(`
      SELECT id, title, status, role, created_at, started_at, updated_at, human_action, worker_session_id,
             CASE WHEN status = 'failed' THEN COALESCE(NULLIF(error, ''), last_summary) ELSE last_summary END AS summary
      FROM tasks
      WHERE status IN ('queued', 'running', 'waiting_human', 'failed')
      ORDER BY
        CASE status
          WHEN 'waiting_human' THEN 0
          WHEN 'failed' THEN 1
          WHEN 'running' THEN 2
          ELSE 3
        END ASC,
        updated_at DESC
      LIMIT 30
    `).all();
    return {
      active: stats.active,
      running: stats.running,
      queued: stats.queued,
      waitingHuman: stats.waiting_human,
      inbox: stats.inbox,
      paused,
      masterSessionId,
      tasks: rows.map((row) => ({
        id: row.id,
        title: row.title,
        status: row.status,
        role: row.role,
        createdAt: row.created_at || null,
        startedAt: row.started_at || null,
        updatedAt: row.updated_at,
        humanAction: row.human_action || '',
        summary: String(row.summary || '').replace(/\s+/g, ' ').trim().slice(0, 200),
        workerSessionId: row.worker_session_id || null,
      })),
    };
  }

  markTaskLaunching(taskId, workerSessionId, { parentSessionId = null } = {}) {
    const now = new Date().toISOString();
    return this.transaction(() => {
      const task = this.getTask(taskId);
      if (!task) throw fail('任务不存在', 404);
      this.db.prepare(`
        UPDATE tasks
        SET status = 'running',
            worker_session_id = COALESCE(?, worker_session_id),
            idle_nudges = 0,
            error = '',
            human_action = '',
            decision_options_json = '[]',
            started_at = COALESCE(started_at, ?),
            finished_at = NULL,
            updated_at = ?
        WHERE id = ?
      `).run(workerSessionId, now, now, taskId);
      const effectiveSessionId = workerSessionId || task.workerSessionId;
      if (task.workerSessionId && effectiveSessionId && task.workerSessionId !== effectiveSessionId) {
        this.db.prepare('DELETE FROM meta WHERE key = ?').run(`worker_parent:${task.workerSessionId}`);
      }
      if (effectiveSessionId && parentSessionId) {
        this.setWorkerParent(effectiveSessionId, parentSessionId);
      }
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

  recordUsage(taskId, { inputTokens = 0, outputTokens = 0, totalTokens = 0, turns = 0, steps = 0, day } = {}) {
    const inT = Math.max(0, Math.trunc(Number(inputTokens) || 0));
    const outT = Math.max(0, Math.trunc(Number(outputTokens) || 0));
    const rawTot = Math.max(0, Math.trunc(Number(totalTokens) || 0));
    const totT = rawTot > 0 ? rawTot : inT + outT;
    const turnInc = Math.max(0, Math.trunc(Number(turns) || 0));
    const stepInc = Math.max(0, Math.trunc(Number(steps) || 0));
    const dayKey = day || todayKey();
    const now = new Date().toISOString();

    return this.transaction(() => {
      const task = this.getTask(taskId);
      if (!task) return null;
      this.db.prepare(`
        UPDATE tasks
        SET input_tokens = input_tokens + ?,
            output_tokens = output_tokens + ?,
            total_tokens = total_tokens + ?,
            turns = turns + ?,
            steps = steps + ?,
            updated_at = ?
        WHERE id = ?
      `).run(inT, outT, totT, turnInc, stepInc, now, taskId);

      this.db.prepare(`
        INSERT INTO usage_daily (day, input_tokens, output_tokens, total_tokens, turns, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(day) DO UPDATE SET
          input_tokens = usage_daily.input_tokens + excluded.input_tokens,
          output_tokens = usage_daily.output_tokens + excluded.output_tokens,
          total_tokens = usage_daily.total_tokens + excluded.total_tokens,
          turns = usage_daily.turns + excluded.turns,
          updated_at = excluded.updated_at
      `).run(dayKey, inT, outT, totT, turnInc, now);

      return {
        task: this.getTask(taskId),
        today: this.getTodayUsage(dayKey),
      };
    });
  }

  getTodayUsage(day = todayKey()) {
    const row = this.db.prepare('SELECT * FROM usage_daily WHERE day = ?').get(day);
    return row
      ? {
        day: row.day,
        inputTokens: row.input_tokens || 0,
        outputTokens: row.output_tokens || 0,
        totalTokens: row.total_tokens || 0,
        turns: row.turns || 0,
      }
      : { day, inputTokens: 0, outputTokens: 0, totalTokens: 0, turns: 0 };
  }

  getUsageSummary() {
    const today = this.getTodayUsage();
    const allRow = this.db.prepare('SELECT COALESCE(SUM(total_tokens), 0) AS tokens, COALESCE(SUM(turns), 0) AS turns FROM tasks').get();
    const activeRow = this.db.prepare("SELECT COALESCE(SUM(total_tokens), 0) AS tokens FROM tasks WHERE status IN ('running', 'waiting_human', 'queued')").get();
    return {
      today,
      totalTasksTokens: allRow.tokens || 0,
      totalTasksTurns: allRow.turns || 0,
      activeTasksTokens: activeRow.tokens || 0,
    };
  }

  recordReport(taskId, { kind, summary, humanAction = '', artifacts = [], options = [], qualityNote = '' }) {
    if (!REPORT_KINDS.includes(kind)) throw fail('汇报类型无效');
    const cleanSummary = cleanText(summary, { max: 12000, required: true, label: '汇报摘要' });
    const cleanAction = cleanText(humanAction, { max: 2000, required: false, label: '需要人工确认的问题' });
    const cleanQualityNote = cleanText(qualityNote, { max: 500, required: false, label: '质量提示' });
    const cleanedArtifacts = cleanArtifacts(artifacts);
    const cleanedOptions = kind === 'blocked' ? cleanDecisionOptions(options) : cleanDecisionOptions(options || []);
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
        INSERT INTO reports (id, task_id, kind, summary, human_action, artifacts_json, decision_options_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(reportId, taskId, kind, cleanSummary, cleanAction, JSON.stringify(cleanedArtifacts), JSON.stringify(cleanedOptions), now);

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

      const taskOptions = nextStatus === 'waiting_human'
        ? (kind === 'blocked' ? cleanedOptions : task.decisionOptions)
        : [];

      this.db.prepare(`
        UPDATE tasks
        SET status = ?,
            last_summary = ?,
            human_action = ?,
            error = ?,
            artifacts_json = ?,
            decision_options_json = ?,
            idle_nudges = 0,
            finished_at = ?,
            updated_at = ?
        WHERE id = ?
      `).run(
        nextStatus,
        cleanSummary,
        kind === 'blocked' ? cleanAction : (nextStatus === 'waiting_human' ? task.humanAction : ''),
        errorText,
        JSON.stringify(mergedArtifacts),
        JSON.stringify(taskOptions),
        finishedAt,
        now,
        taskId,
      );

      if (kind === 'ready' || kind === 'failed' || kind === 'dropped') {
        this.db.prepare('DELETE FROM meta WHERE key = ?').run(`planned_restart:${taskId}`);
      }

      const updated = this.getTask(taskId);
      const report = hydrateReport(this.db.prepare('SELECT * FROM reports WHERE id = ?').get(reportId));

      if (kind !== 'progress') {
        this.enqueueEffect('relay_main', taskId, {
          taskId,
          title: updated.title,
          role: updated.role,
          status: updated.status,
          kind,
          summary: cleanSummary,
          humanAction: cleanAction,
          options: taskOptions,
          artifacts: cleanedArtifacts,
          workerSessionId: updated.workerSessionId,
          totalTokens: updated.totalTokens,
          turns: updated.turns,
          ...(cleanQualityNote ? { qualityNote: cleanQualityNote } : {}),
        });
      }

      return { task: updated, report };
    });
  }

  queueMessageToWorker(taskId, message, { delayMs = 0, automatic = false } = {}) {
    const text = cleanText(message, { max: 12000, required: true, label: '消息内容' });
    const now = new Date().toISOString();

    return this.transaction(() => {
      const task = this.getTask(taskId);
      if (!task) throw fail('任务不存在', 404);
      if (task.status === 'cancelled') throw fail('已取消的任务无法发送消息，请先重试', 409);

      if (task.status === 'failed') this.discardUndelivered(taskId);
      if (!task.workerSessionId) {
        const nextBrief = `${task.brief}\n\n[补充说明]\n${text}`;
        this.db.prepare("UPDATE tasks SET brief = ?, decision_options_json = '[]', updated_at = ? WHERE id = ?").run(nextBrief, now, taskId);
        return this.getTask(taskId);
      }

      this.db.prepare(`
        UPDATE tasks
        SET status = 'running',
            human_action = '',
            decision_options_json = '[]',
            error = '',
            finished_at = NULL,
            updated_at = ?
        WHERE id = ?
      `).run(now, taskId);

      this.enqueueEffect('deliver_worker', taskId, {
        taskId,
        workerSessionId: task.workerSessionId,
        ...(automatic ? { automatic } : {}),
        text,
      }, delayMs);

      return this.getTask(taskId);
    });
  }

  discardUndelivered(taskId) {
    this.db.prepare("UPDATE effects SET status = 'done', updated_at = ? WHERE task_id = ? AND status = 'undelivered'")
      .run(new Date().toISOString(), taskId);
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
            decision_options_json = '[]',
            error = '',
            idle_nudges = 0,
            transient_retries = 0,
            finished_at = NULL,
            updated_at = ?
        WHERE id = ?
      `).run(now, taskId);

      // Move only known unsent instructions into this explicit retry, in original order.
      const unsent = this.db.prepare("SELECT payload_json FROM effects WHERE task_id = ? AND status = 'undelivered' ORDER BY rowid")
        .all(taskId).map(row => JSON.parse(row.payload_json));
      this.discardUndelivered(taskId);
      const notes = task.status === 'failed' ? unsent.map(payload => payload.text || payload.note) : [];
      this.enqueueEffect('launch_worker', taskId, {
        taskId,
        retry: true,
        note: [...notes, cleanNote].filter(Boolean).join('\n\n'),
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
            decision_options_json = '[]',
            last_summary = ?,
            finished_at = ?,
            updated_at = ?
        WHERE id = ?
      `).run(cleanReason, now, now, taskId);

      this.db.prepare(`
        UPDATE effects
        SET status = 'done', updated_at = ?
        WHERE task_id = ? AND status IN ('pending', 'undelivered') AND kind IN ('launch_worker', 'deliver_worker')
      `).run(now, taskId);

      this.db.prepare('DELETE FROM meta WHERE key = ?').run(`planned_restart:${taskId}`);

      this.db.prepare(`
        INSERT INTO reports (id, task_id, kind, summary, human_action, artifacts_json, decision_options_json, created_at)
        VALUES (?, ?, 'system', ?, '', '[]', '[]', ?)
      `).run(`rep-${randomUUID().slice(0, 8)}`, taskId, cleanReason, now);

      return this.getTask(taskId);
    });
  }

  dismissTask(taskId, reason = '') {
    const cleanReason = cleanText(reason, { max: 1000, required: false, label: '忽略原因' }) || '已核实并忽略失败记录';
    const now = new Date().toISOString();

    return this.transaction(() => {
      const task = this.getTask(taskId);
      if (!task) throw fail('任务不存在', 404);
      if (task.status !== 'failed') {
        throw fail('仅可忽略终态为失败（failed）的任务', 409);
      }

      this.db.prepare(`
        UPDATE tasks
        SET status = 'cancelled',
            human_action = '',
            decision_options_json = '[]',
            last_summary = ?,
            finished_at = COALESCE(finished_at, ?),
            updated_at = ?
        WHERE id = ?
      `).run(cleanReason, now, now, taskId);

      this.db.prepare(`
        UPDATE effects
        SET status = 'done', updated_at = ?
        WHERE task_id = ? AND status IN ('pending', 'undelivered')
      `).run(now, taskId);

      this.db.prepare('DELETE FROM meta WHERE key = ?').run(`planned_restart:${taskId}`);

      this.db.prepare(`
        INSERT INTO reports (id, task_id, kind, summary, human_action, artifacts_json, decision_options_json, created_at)
        VALUES (?, ?, 'system', ?, '', '[]', '[]', ?)
      `).run(`rep-${randomUUID().slice(0, 8)}`, taskId, cleanReason, now);

      return this.getTask(taskId);
    });
  }

  recoverInterrupted() {
    const now = new Date().toISOString();
    return this.transaction(() => {
      const running = this.db.prepare("SELECT * FROM tasks WHERE status = 'running'").all().map(hydrateTask);
      const delMeta = this.db.prepare('DELETE FROM meta WHERE key = ?');
      for (const task of running) {
        if (this.isPlannedRestart(task.id)) {
          const msg = '计划内主机重启已触发，服务已恢复运行；请核实目标状态。';
          this.db.prepare(`
            UPDATE tasks
            SET status = 'done',
                error = '',
                human_action = '',
                decision_options_json = '[]',
                last_summary = ?,
                finished_at = ?,
                updated_at = ?
            WHERE id = ?
          `).run(msg, now, now, task.id);

          this.db.prepare(`
            UPDATE effects
            SET status = 'done', updated_at = ?
            WHERE task_id = ? AND status IN ('pending', 'undelivered') AND kind IN ('launch_worker', 'deliver_worker')
          `).run(now, task.id);

          delMeta.run(`planned_restart:${task.id}`);

          this.db.prepare(`
            INSERT INTO reports (id, task_id, kind, summary, human_action, artifacts_json, decision_options_json, created_at)
            VALUES (?, ?, 'ready', ?, '', '[]', '[]', ?)
          `).run(`rep-${randomUUID().slice(0, 8)}`, task.id, msg, now);

          this.enqueueEffect('relay_main', task.id, {
            taskId: task.id,
            title: task.title,
            role: task.role,
            status: 'done',
            kind: 'ready',
            summary: msg,
            humanAction: '',
            options: [],
            artifacts: task.artifacts,
            workerSessionId: task.workerSessionId,
            totalTokens: task.totalTokens,
            turns: task.turns,
            qualityNote: '此任务因计划内重启自动结案，未经 Worker 最终自检，请核实目标服务状态。',
          });
          continue;
        }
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
          INSERT INTO reports (id, task_id, kind, summary, human_action, artifacts_json, decision_options_json, created_at)
          VALUES (?, ?, 'system', ?, '', '[]', '[]', ?)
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

  pendingEffect(id) {
    return hydrateEffect(this.db.prepare("SELECT * FROM effects WHERE id = ? AND status = 'pending'").get(id));
  }

  removeDeletedSessions(sessionIds) {
    return this.transaction(() => {
      const detach = this.db.prepare('UPDATE tasks SET worker_session_id = NULL WHERE worker_session_id = ? RETURNING id, status');
      const removeMeta = this.db.prepare('DELETE FROM meta WHERE key = ?');
      for (const id of sessionIds) {
        const task = detach.get(id);
        if (!task) continue;
        removeMeta.run(`worker_parent:${id}`);
        if (task.status === 'running' || task.status === 'waiting_human') {
          this.recordReport(task.id, { kind: 'failed', summary: '执行对话已被永久删除，请检查任务进展后重试。' });
        }
      }
      const masterId = this.getMasterSessionId();
      if (!sessionIds.includes(masterId)) return false;
      // Retire the entire backlog, including failures above, before allowing a new binding.
      this.db.prepare(`
        UPDATE effects SET status = 'dead', last_error = ?, updated_at = ?
        WHERE kind = 'relay_main' AND status = 'pending'
      `).run(`主对话已删除（${masterId}），汇报未能送达`, new Date().toISOString());
      removeMeta.run('master_session_id');
      return true;
    });
  }

  countDeadRelays() {
    return this.db
      .prepare("SELECT count(*) AS n FROM effects WHERE kind = 'relay_main' AND status = 'dead'")
      .get().n;
  }

  listDeadRelays(limit = 10) {
    const safeLimit = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 100) : 10;
    return this.db
      .prepare(`
        SELECT id, task_id AS taskId, last_error AS lastError, attempts, updated_at AS updatedAt
        FROM effects
        WHERE kind = 'relay_main' AND status = 'dead'
        ORDER BY updated_at DESC, id DESC
        LIMIT ?
      `)
      .all(safeLimit);
  }

  completeEffect(id) {
    this.db.prepare("UPDATE effects SET status = 'done', updated_at = ? WHERE id = ? AND status = 'pending'").run(new Date().toISOString(), id);
  }

  failEffect(id, errorMessage, { maxAttempts = 6, rejection, submitted = false } = {}) {
    return this.transaction(() => {
      const effect = this.pendingEffect(id);
      if (!effect) return false;
      const attempts = effect.attempts + 1;
      // Native worker submissions have no idempotency key. Only retry before handoff.
      const unknown = submitted && !rejection;
      const terminal = rejection || unknown || attempts >= maxAttempts;
      const backoffMs = Math.min(60_000, 2000 * (2 ** Math.min(attempts - 1, 5)));
      const now = new Date().toISOString();
      this.db.prepare(`
        UPDATE effects SET status = ?, attempts = ?, next_at = ?, last_error = ?, updated_at = ? WHERE id = ?
      `).run(terminal ? 'dead' : 'pending', attempts, Date.now() + backoffMs, String(errorMessage || '').slice(0, 1000), now, id);
      if (!terminal || effect.kind === 'relay_main') return false;

      const task = this.getTask(effect.taskId);
      if (!task || !['queued', 'running'].includes(task.status)) return false;
      if (effect.kind === 'deliver_worker' && task.workerSessionId !== effect.payload.workerSessionId) return false;

      // Save rejected user instructions and any follow-ups still waiting behind them.
      if (!unknown && !effect.payload.automatic && (effect.payload.text || effect.payload.note)) {
        this.db.prepare("UPDATE effects SET status = 'undelivered' WHERE id = ?").run(id);
      }
      this.db.prepare(`
        UPDATE effects SET status = CASE WHEN json_extract(payload_json, '$.automatic') THEN 'done' ELSE 'undelivered' END,
          updated_at = ? WHERE task_id = ? AND kind = 'deliver_worker' AND status = 'pending'
      `).run(now, task.id);
      const summary = rejection || (unknown
        ? '执行请求已发出，无法确认是否送达。请先检查执行对话和任务文件，确认进度后再决定是否补发。'
        : `执行请求连续 ${attempts} 次未能发出，请检查服务后重试。`);
      this.recordReport(task.id, { kind: 'failed', summary });
      return true;
    });
  }
}
