#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const repoRoot = resolve(root, '../..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

const localDsh = join(repoRoot, 'plugins/todos/node_modules/@deepseek-ai/dsh/lib/bin.js');
const dshBin = process.env.SUPERAGENT_DSH || (existsSync(localDsh) ? localDsh : '');
const dsh = dshBin ? [process.execPath, dshBin] : ['npx', '-y', `@deepseek-ai/dsh@${pkg.engines.dsh}`];

const work = mkdtempSync(join(tmpdir(), 'sa-boot-'));
const env = {
  ...process.env,
  DSH_HOME: join(work, 'home'),
  HOME: join(work, 'user-home'),
  MOCK_OUT: join(work, 'requests'),
  MOCK_PORT: process.env.MOCK_PORT ?? '18801',
};
mkdirSync(env.HOME, { recursive: true });
mkdirSync(env.MOCK_OUT, { recursive: true });
mkdirSync(join(work, 'ws'), { recursive: true });

function run(args, opts = {}) {
  const r = spawnSync(dsh[0], [...dsh.slice(1), ...args], {
    env: { ...env, ...opts.env },
    cwd: opts.cwd ?? work,
    encoding: 'utf8',
  });
  if (r.status !== 0) {
    throw new Error(`dsh ${args.join(' ')} failed:\n${r.stdout}\n${r.stderr}`);
  }
  return opts.stdout ? r.stdout : r.stderr;
}

try {
  assert.equal(run(['--version'], { stdout: true }).trim(), pkg.engines.dsh, 'Unexpected DSH host version');
  run(['--profile', 'boot', '--from-default-profile', 'headless', '--dump-config']);
  run(['plugin', '--profile', 'boot', 'add', root]);
  run(['plugin', '--profile', 'boot', 'add', join(here, 'driver')]);

  const mock = spawn(process.execPath, [join(here, 'mock-llm.mjs')], {
    env,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((ok) => mock.stdout.once('data', ok));

  let log;
  try {
    log = run(['--profile', 'boot', 'x'], {
      cwd: join(work, 'ws'),
      env: {
        DEEPSEEK_API_KEY: 'sk-test',
        DEEPSEEK_BASE_URL: `http://127.0.0.1:${env.MOCK_PORT}`,
        DSH_PERMISSION_MODE: 'danger-full-access',
      },
    });
  } finally {
    mock.kill();
  }

  const requests = readdirSync(env.MOCK_OUT)
    .sort()
    .map((f) => JSON.parse(readFileSync(join(env.MOCK_OUT, f), 'utf8')));

  assert.match(log, /all 3 superagent presets resolved/);
  assert.match(log, /researcher read-only tool isolation verified/);
  assert.match(log, /coordinator <-> worker E2E loop passed/);
  assert.match(log, /native schedule create\/pause\/resume\/delete passed/);
  assert.match(log, /permanent deletion released the Main and Worker tree/);

  const memFile = join(env.HOME, '.dsh', 'corilo-superagent', 'memory.md');
  assert.ok(existsSync(memFile), 'personal memory.md should be persisted on disk');
  assert.match(readFileSync(memFile, 'utf8'), /Verify presets and usage ledger/);

  const dbPath = join(env.HOME, '.dsh', 'corilo-superagent', 'superagent.db');
  assert.ok(existsSync(dbPath), 'superagent.db should be persisted on disk');
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const tasks = db.prepare('SELECT id, title, status, role, cwd, total_tokens, worker_session_id FROM tasks').all();
  const meta = db.prepare('SELECT value FROM meta WHERE key = ?');
  assert.equal(meta.get('master_session_id').value, log.match(/replacement coordinator: (\S+)/)[1]);
  assert.equal(tasks[0].worker_session_id, null);
  assert.equal(db.prepare("SELECT count(*) AS n FROM meta WHERE key LIKE 'worker_parent:%'").get().n, 0);
  db.close();
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].status, 'done');
  assert.equal(tasks[0].cwd, join(dirname(dbPath), 'tasks', tasks[0].id));
  assert.equal(readFileSync(join(tasks[0].cwd, 'boot-report.md'), 'utf8').trim(), 'Native worker report');
  assert.equal(existsSync(join(work, 'ws', 'boot-report.md')), false);
  assert.ok(tasks[0].total_tokens > 0, `expected > 0 tokens logged in SQLite, got ${tasks[0].total_tokens}`);

  const workerReqs = requests.filter((r) => String(JSON.stringify(r.system || '')).includes('Superagent Worker Assignment'));
  assert.ok(workerReqs.length >= 1, 'real LLM request captured from Superagent Worker Session');

  const firstTools = workerReqs[0].tools.map(tool => tool.name);
  assert.ok(firstTools.includes('superagent_report'), 'first Worker request must expose the reporting tool');
  assert.ok(firstTools.includes('write') && firstTools.includes('read'), 'Worker execution preset must be active');
  assert.ok(!firstTools.includes('superagent_dispatch'), 'a Worker must not inherit coordinator tools');

  console.log(`superagent boot check passed (${requests.length} LLM requests captured, ${tasks[0].total_tokens} tokens persisted)`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
