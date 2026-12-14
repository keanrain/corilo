#!/usr/bin/env node
// Source-checkout launcher: compose notes and todos planner (or retain an existing configuration), then delegate
// boot, authentication and model settings to the pinned Harness.
import path from 'node:path';
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

import { exclusive } from './snapshot.mjs';
import { configured, environment, layout, notesRoot, overlay, todosRoot } from './instance.mjs';
const exec = promisify(execFile);
const notesCli = path.join(notesRoot, 'cli.mjs');
const fail = message => { throw new Error(message); };
async function bundledClient(packageRoot, name) {
  const manifest = JSON.parse(await readFile(path.join(packageRoot, 'package.json'), 'utf8'));
  const bundle = await readFile(path.join(packageRoot, 'lib/client.js'), 'utf8').catch(() => fail(`The ${name} client is missing. Run npm --prefix plugins/${name} run build.`));
  if (!bundle.includes('window.__ModuleLoader__.load') || !bundle.includes(manifest.name)) fail(`The ${name} client bundle format is incompatible. Rebuild the client.`);
  return manifest;
}
async function dependencies(dual = false) {
  for (const [root, name] of [[notesRoot, 'notes'], ...(dual ? [[todosRoot, 'todos']] : [])]) {
    const require = createRequire(path.join(root, 'package.json'));
    try { require.resolve('@deepseek-ai/dsh/package.json'); }
    catch { fail(`The ${name} dependencies are missing. Run npm --prefix plugins/${name} ci --ignore-scripts.`); }
    await bundledClient(root, name);
  }
}
async function runNotes(command, locations) {
  try {
    return await exec(process.execPath, [notesCli, command, ...(command === 'init' ? ['--directory', locations.instance] : ['--config', locations.notesConfig])], {
      cwd: locations.instance, env: environment(locations), maxBuffer: 1024 * 1024,
    });
  } catch (error) { fail(error.stderr?.trim() || 'Notes preflight failed. Check Node and the directories using the plugin quick-start guide.'); }
}
export async function initialize(input) {
  const locations = { ...await layout(input), unified: true };
  await dependencies(true);
  for (const filename of [locations.config, locations.notesConfig]) {
    if (await lstat(filename).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; })) fail('Configuration already exists and will not be overwritten. Run check/start; manage older instances using their original guide.');
  }
  for (const root of [locations.legacyTodos, locations.data, locations.learning, locations.assistant, path.join(locations.instance, 'superagent')]) {
    if (await lstat(root).catch(error => { if (error.code !== 'ENOENT') throw error; })) {
      fail('An existing data directory was found. Preserve its configuration and inspect it before initialization.');
    }
  }
  await mkdir(locations.instance, { recursive: true, mode: 0o700 });
  await runNotes('init', locations);
  await writeFile(locations.config, JSON.stringify(overlay(locations, false, true), null, 2) + '\n', { flag: 'wx', mode: 0o600 }).catch(() => fail('Could not create the combined configuration; notes.patch.json is preserved. No data was deleted or overwritten. Inspect the instance before retrying.'));
  return locations;
}
export async function inspect(input) {
  const locations = await configured(input);
  const { dual } = locations;
  await dependencies(dual);
  const checked = JSON.parse((await runNotes('check', locations)).stdout);
  if (checked.root !== locations.notes || checked.stateRoot && checked.stateRoot !== locations.state || checked.harnessHome !== locations.harness || checked.agentsHome !== locations.agents) {
    fail('Notes configuration paths do not match the combined instance. Preserve and inspect the original configuration.');
  }
  if (dual) { const todo = JSON.parse(await readFile(path.join(todosRoot, 'package.json'), 'utf8'));
    if (todo.peerDependencies?.['@deepseek-ai/dsh'] !== checked.harness) fail('The two plugins declare different Harness versions. Restore the pinned dependencies.'); }
  return { ...locations, node: checked.node, harnessVersion: checked.harness, git: checked.git, noteState: checked.state, todosValidation: dual ? 'on-start' : 'not-loaded', client: 'built' };
}
export async function start(input, port = '3000') {
  const { instance } = await layout(input, true);
  return exclusive(instance, async () => launch(await inspect(instance), port));
}

async function launch(locations, port) {
  if (!/^\d+$/.test(String(port)) || Number(port) > 65535) fail('Port must be an integer from 0 through 65535.');
  const require = createRequire(path.join(notesRoot, 'package.json'));
  const entry = path.join(path.dirname(require.resolve('@deepseek-ai/dsh/package.json')), 'lib/bin.js');
  const child = spawn(process.execPath, [entry, 'web', '--patch', locations.config, '--no-open', '--port', String(port)], { cwd: locations.instance, env: environment(locations), stdio: 'inherit' });
  const forward = signal => { if (child.exitCode === null && child.signalCode === null) child.kill(signal); };
  const interrupt = () => forward('SIGINT'), terminate = () => forward('SIGTERM');
  process.on('SIGINT', interrupt); process.on('SIGTERM', terminate);
  try {
    return await new Promise((resolve, reject) => {
      child.once('error', () => reject(new Error('Could not start the pinned Harness launcher. Check the installation.')));
      child.once('exit', (code, signal) => resolve(code ?? (signal === 'SIGINT' ? 130 : 143)));
    });
  } finally { process.off('SIGINT', interrupt); process.off('SIGTERM', terminate); }
}
const usage = `Corilo notes and tasks (source-checkout launcher)
node launcher/corilo.mjs init --directory /absolute/corilo-instance
node launcher/corilo.mjs check --directory /absolute/corilo-instance
node launcher/corilo.mjs start --directory /absolute/corilo-instance [--port 3000]

node launcher/corilo.mjs data status|check --directory INSTANCE
node launcher/corilo.mjs data backup --directory INSTANCE --output NEW_BACKUP
node launcher/corilo.mjs data restore --from BACKUP --directory NEW_PATH [--plugin notes|todos|superagent|learning] [--preview | --apply]
node launcher/corilo.mjs data migrate --directory INSTANCE [--superagent-root DIR] [--preview | --output NEW_BACKUP --apply]

Initialization only creates configuration; it does not overwrite existing instances or migrate credentials. Direct editing requires no model key.
`;
export async function main(args) {
  if (!args.length || args.length === 1 && ['--help', '-h'].includes(args[0])) { process.stdout.write(usage); return; }
  const [command, ...rest] = args;
  if (command === 'data') {
    if (!rest.length || rest.length === 1 && ['--help', '-h'].includes(rest[0])) { process.stdout.write(usage); return; }
    const { dataCommand } = await import('./data.mjs');
    const report = await dataCommand(rest);
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    return;
  }
  if (!['init', 'check', 'start'].includes(command)) fail('Unknown command. Run --help.');
  const options = {};
  for (let index = 0; index < rest.length; index += 2) {
    const key = rest[index], value = rest[index + 1];
    if (!['--directory', ...(command === 'start' ? ['--port'] : [])].includes(key) || key in options || !value || value.startsWith('--')) fail('Missing, duplicate or invalid option. Run --help.');
    options[key] = value;
  }
  if (!options['--directory']) fail('Provide --directory with an absolute instance path.');
  if (command === 'init') {
    const locations = await initialize(options['--directory']);
    process.stdout.write(`Created notes and tasks configuration: ${locations.config}\nRun start with the same directory.\n`);
  } else if (command === 'check') process.stdout.write(JSON.stringify({ ok: true, ...await inspect(options['--directory']) }, null, 2) + '\n');
  else process.exitCode = await start(options['--directory'], options['--port']);
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) main(process.argv.slice(2)).catch(error => { process.stderr.write(`Corilo: ${error.message}\n`); process.exitCode = 1; });
