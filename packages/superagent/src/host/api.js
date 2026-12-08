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

export function superagentMethods(runtime) {
  return {
    overview: [
      ['status', 'limit'],
      (args) => runtime.getOverview(args),
    ],
    'master/ensure': [
      ['cwd'],
      (args) => runtime.ensureMasterSession(args),
    ],
    'tasks/dispatch': [
      ['title', 'brief', 'cwd', 'provider', 'model', 'dedupeKey', 'dependsOn', 'isolateWorktree'],
      (args) => runtime.dispatchTask(args),
    ],
    'tasks/read': [
      ['id'],
      (args) => runtime.store.getTaskWithReports(args.id),
    ],
    'tasks/message': [
      ['id', 'message'],
      (args) => runtime.messageWorker(args.id, args.message),
    ],
    'tasks/retry': [
      ['id', 'note'],
      (args) => runtime.retryTask(args.id, args.note || ''),
    ],
    'tasks/cancel': [
      ['id', 'reason'],
      (args) => runtime.cancelTask(args.id, args.reason || ''),
    ],
    pause: [
      ['paused'],
      (args) => {
        if (typeof args.paused !== 'boolean') throw fail('paused 必须是布尔值');
        return runtime.setPaused(args.paused);
      },
    ],
    'settings/update': [
      ['paused', 'maxConcurrent', 'maxRuntimeMinutes', 'defaultCwd', 'defaultProvider', 'defaultModel', 'workspaces', 'customPrompt'],
      (args) => runtime.updateSettings(args),
    ],
    'tasks/clear-finished': [
      [],
      () => runtime.clearFinishedTasks(),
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
            const value = await handler(body);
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
