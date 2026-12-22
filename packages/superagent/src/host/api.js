import { createHash } from 'node:crypto';
import { SuperagentError, fail } from './store.js';

const json = (value, status = 200) =>
  Response.json(value, { status, headers: { 'cache-control': 'no-store' } });

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function allowedFields(args, allowed) {
  if (!isObject(args)) throw fail('请求体必须是 JSON 对象');
  for (const key of Object.keys(args)) {
    if (!allowed.includes(key)) throw fail(`未知参数：${key}`);
  }
  return args;
}

// A file excerpt can be used in prompts, but must never be edited as a complete file.
function editableMemory(snapshot) {
  if (snapshot.truncated) throw fail('记忆文件超过编辑上限，请先在磁盘上精简。', 413);
  const { path, exists, content } = snapshot;
  const revision = createHash('sha256').update(JSON.stringify([path, exists, content])).digest('hex');
  return { ...snapshot, revision };
}

export function superagentMethods(runtime) {
  return {
    overview: [
      ['status', 'limit'],
      (args) => runtime.getOverview(args),
    ],
    status: [
      [],
      () => runtime.getStatusSummary(),
    ],
    capabilities: [
      [],
      () => runtime.getCapabilities(),
    ],
    'learning/resume': [
      ['topicId', 'requestId', 'coordinatorSessionId'],
      async ({ topicId, requestId, coordinatorSessionId }, signal) => {
        if (!runtime.learningTopics) throw fail('学习入口不可用', 503);
        if (!coordinatorSessionId || coordinatorSessionId !== runtime.store.getMasterSessionId()) {
          throw fail('学习入口仅供已绑定的 SuperAgent 主对话使用', 403);
        }
        const resolved = await runtime.sessionController?.resolveAgent(coordinatorSessionId);
        const agent = resolved?.agent;
        if (agent?.id !== coordinatorSessionId) throw fail('学习主对话不可用', 403);
        const topics = await runtime.authorizeLearning(agent, signal);
        return topics.open({ topicId, requestId, signal, mode: 'resume' });
      },
    ],
    'master/ensure': [
      ['cwd'],
      (args) => runtime.ensureMasterSession(args),
    ],
    'master/prompt': [
      ['prompt', 'cwd'],
      (args, signal) => runtime.promptMasterSession(args, signal),
    ],
    'master/bind': [
      ['sessionId'],
      (args) => runtime.bindMasterSession(args.sessionId),
    ],
    'goals/save': [
      ['id', 'title', 'note', 'status'],
      (args) => runtime.saveGoal(args),
    ],
    'goals/delete': [
      ['id'],
      (args) => runtime.deleteGoal(args.id),
    ],
    'tasks/dispatch': [
      ['title', 'brief', 'role', 'cwd', 'provider', 'model', 'dedupeKey'],
      (args) => runtime.dispatchTask(args),
    ],
    'tasks/read': [
      ['id'],
      (args) => runtime.getTaskWithReports(args.id),
    ],
    'tasks/message': [
      ['id', 'message'],
      (args) => runtime.messageWorker(args.id, args.message),
    ],
    'tasks/decide': [
      ['id', 'choice', 'note'],
      (args) => runtime.decideTask(args.id, args.choice, args.note || ''),
    ],
    'tasks/retry': [
      ['id', 'note'],
      (args) => runtime.retryTask(args.id, args.note || ''),
    ],
    'tasks/cancel': [
      ['id', 'reason'],
      (args) => runtime.cancelTask(args.id, args.reason || ''),
    ],
    'tasks/clear-finished': [
      ['status'],
      (args) => runtime.clearFinishedTasks(args),
    ],
    'schedules/playbook': [
      ['playbookId', 'timeZone', 'time', 'weekdays', 'cwd', 'topic', 'locale'],
      (args) => runtime.createPlaybookSchedule(args),
    ],
    'schedules/create': [
      ['title', 'prompt', 'timing', 'kind', 'time', 'timeZone', 'weekdays', 'expression', 'everySeconds', 'every_seconds', 'cwd'],
      (args) => runtime.createSchedule(args),
    ],
    'schedules/update': [
      ['id', 'patch', 'title', 'prompt', 'timing', 'kind', 'time', 'timeZone', 'weekdays', 'expression', 'everySeconds', 'every_seconds', 'active', 'expectedUpdatedAt'],
      (args) => runtime.updateSchedule(args),
    ],
    'schedules/history': [
      ['id', 'limit', 'before'],
      (args) => runtime.getScheduleHistory(args),
    ],
    'schedules/delete-inactive': [
      [],
      () => runtime.deleteInactiveSchedules(),
    ],
    'schedules/toggle': [
      ['id', 'active'],
      (args) => runtime.toggleSchedule(args.id, args.active),
    ],
    'schedules/run': [
      ['id'],
      (args) => runtime.runScheduleNow(args.id),
    ],
    'schedules/delete': [
      ['id'],
      (args) => runtime.deleteSchedule(args.id),
    ],
    'memory/read': [
      [],
      () => editableMemory(runtime.readMemory()),
    ],
    'memory/write': [
      ['content', 'expectedRevision'],
      ({ content, expectedRevision }) => {
        const current = editableMemory(runtime.readMemory());
        // Legacy callers may create a missing file, but cannot overwrite one.
        if (expectedRevision !== current.revision && (current.exists || expectedRevision !== undefined)) {
          throw fail('记忆文件或路径已更改，请核对最新内容后再保存。', 409);
        }
        return editableMemory(runtime.writeMemory(content));
      },
    ],
    pause: [
      ['paused'],
      (args) => {
        if (typeof args.paused !== 'boolean') throw fail('paused 必须是布尔值');
        return runtime.setPaused(args.paused);
      },
    ],
    'settings/update': [
      [
        'paused',
        'maxConcurrent',
        'maxRuntimeMinutes',
        'maxTaskTokens',
        'maxDailyTokens',
        'maxTaskTurns',
        'defaultCwd',
        'defaultProvider',
        'defaultModel',
        'researcherProvider',
        'researcherModel',
        'memoryPath',
        'workspaces',
        'customPrompt',
      ],
      (args) => runtime.updateSettings(args),
    ],
  };
}

export function registerSuperagentApi(ctx, runtime) {
  const methods = superagentMethods(runtime);
  for (const [name, [allowed, handler]] of Object.entries(methods)) {
    ctx.effect(() =>
      ctx.connection.fetch.register({
        path: `/api/corilo-superagent/${name}`,
        methods: ['POST'],
        requestBody: 'buffered',
        async fetch(request) {
          if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
            return new Response('JSON required', { status: 415 });
          }
          let body;
          try {
            body = await request.json();
          } catch {
            return new Response('Invalid JSON', { status: 400 });
          }
          try {
            request.signal?.throwIfAborted?.();
            allowedFields(body, allowed);
            const value = await handler(body, request.signal);
            return json({ ok: true, value });
          } catch (error) {
            if (error instanceof SuperagentError) {
              return json({ ok: false, error: { code: error.code, message: error.message } });
            }
            const message = error instanceof Error ? error.message : '服务暂不可用';
            return json({ ok: false, error: { code: 'superagent/500', message } });
          }
        },
      }),
    );
  }
}
