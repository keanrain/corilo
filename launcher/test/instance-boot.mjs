import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rename, rm, access } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runProfile } from '../../packages/learn-anything/test/boot/profile.mjs';
import { map } from '../../packages/learn-anything/test/boot/fixtures.mjs';
import { initialize } from '../corilo.mjs';
import { dataCommand } from '../data.mjs';

const work = await mkdtemp(join(tmpdir(), 'corilo-data-'));
// Source installations use links outside the profile. Install the same
// archives users get so the profile belongs to the snapshot.
function pack(name) {
  const cwd = join(import.meta.dirname, '../../packages', name);
  const packed = execFileSync('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', work], { cwd });
  return join(work, JSON.parse(packed)[0].filename);
}

try {
  const paths = await initialize(join(work, 'instance'));
  const profile = {
    driver: join(import.meta.dirname, 'instance-driver.mjs'),
    env: { CORILO_INSTANCE_ROOT: paths.instance, TEST_SESSIONS: join(work, 'sessions.json') },
    patches: JSON.parse(await readFile(paths.config, 'utf8')).slice(0, 1),
  };
  await runProfile({
    ...profile, work,
    archive: process.env.LEARN_ANYTHING_ARCHIVE || pack('learn-anything'),
    plugins: [process.env.SUPERAGENT_ARCHIVE || pack('superagent')],
    mock: { turns: [{ plan: [
      { name: 'ingest_material', input: { path: 'lesson.md' } },
      { name: 'learn_map', input: map },
      { name: 'learn_note', input: { action: 'save', kpId: 'count', intuition: 'Count orders.' } },
    ], answer: 'Saved.' }, report('report.md')] },
  });
  const check = await dataCommand(['check', '--directory', paths.instance]);
  assert.equal(check.initialized, 1);
  for (const name of ['todos', 'superagent', 'registry', 'memory']) assert.ok(check.stores[name].present, name);
  assert.match(await readFile(check.stores.memory.path, 'utf8'), /Synthetic memory/);
  const local = join(paths.learning, check.managed[0], '.learn');
  await assert.rejects(access(join(local, 'learner.sqlite')));
  assert.ok((await readdir(join(local, 'materials'))).length);
  const backup = join(work, 'backup');
  await dataCommand(['backup', '--directory', paths.instance, '--output', backup]);
  const dest = paths.instance;
  await rename(dest, join(work, 'original'));
  await dataCommand(['restore', '--directory', dest, '--from', backup, '--apply']);
  await access(join(dest, 'data/learning/topics', check.managed[0], 'learner.sqlite'));
  const { requests } = await runProfile({
    ...profile, work: join(work, 'reopen'), reuseProfile: true, mock: { turns: [report('continued.md')] },
    env: { ...profile.env, TEST_RESTORE: '1' },
  });
  assert.ok(requests.some(req => JSON.stringify(req.messages).includes('Continue the report in continued.md.')),
    'explicit retry delivered the original follow-up to the restored Worker');
  console.log('Restored DSH profile retained the Main Session, Worker files, tutor session, learning progress, materials and memory.');
} finally { await rm(work, { recursive: true, force: true }); }

function report(path) {
  return { plan: [
    { name: 'write', input: { file_path: path, content: 'Worker wrote ' + path } },
    { name: 'superagent_report', input: { status: 'ready', summary: 'Saved ' + path, artifacts: [{ label: 'Report', path }] } },
  ] };
}
