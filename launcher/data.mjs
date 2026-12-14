import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { bindTopic } from '../packages/learn-anything/src/host/instance.js';
import { checkout, configured, directory, inside, layout } from './instance.mjs';
import { checkStores, status } from './databases.mjs';
import { equal, exclusive, manifest, newDirectory, publish, stat, tree, verify } from './snapshot.mjs';

const flags = {
  status: [], check: [], backup: ['output'], restore: ['from', 'plugin', 'preview', 'apply'],
  migrate: ['output', 'superagent-root', 'preview', 'apply'],
};

function parse([command, ...args]) {
  if (!Object.hasOwn(flags, command)) throw new Error('Unknown data command. Run --help.');
  const options = { command };
  while (args.length) {
    const flag = args.shift();
    const key = flag.slice(2);
    if (!flag.startsWith('--') || !['directory', ...flags[command]].includes(key) || Object.hasOwn(options, key)) {
      throw new Error('Unknown or duplicate option. Run --help.');
    }
    const value = ['apply', 'preview'].includes(key) ? true : args.shift();
    if (!value || value !== true && value.startsWith('--')) throw new Error('Missing option value');
    options[key] = value;
  }
  if (!options.directory) throw new Error('Use --directory with an absolute path');
  if (options.preview && options.apply) throw new Error('Choose either --preview or --apply');
  if (options.output && command === 'migrate' && !options.apply) throw new Error('--output requires --apply for migration');
  return options;
}

async function staged(parent, action) {
  const temp = await mkdtemp(join(parent, '.corilo-stage-'));
  try { return await action(temp); }
  finally { await rm(temp, { recursive: true, force: true }); }
}

async function backup(paths, output) {
  const root = paths.instance;
  const dest = await newDirectory(output, [root]);
  return exclusive(root, () => staged(dirname(dest), async stage => {
    await checkStores(await configured(root));
    const entries = await tree(root, join(stage, 'instance'), { lease: true });
    await manifest(stage, root, entries);
    await verify(stage);
    equal(await tree(root, null, { lease: true }), entries);
    await publish(stage, dest);
    return { backup: dest, files: entries.length, verified: true };
  }));
}

const parts = {
  notes: ['notes', 'state'],
  todos: ['todos', 'data/todos'],
  superagent: ['assistant', 'superagent', 'data/superagent'],
  learning: ['learning', 'data/learning'],
};

async function restore(options) {
  const { plugin } = options;
  if (plugin && !Object.hasOwn(parts, plugin)) throw new Error('Unknown plugin');
  const from = await directory(options.from, { existing: true, writable: false });
  const dest = await newDirectory(options.directory, [from]);
  const backup = await verify(from);
  const selected = key => !plugin || parts[plugin].some(part => inside(part, key) || inside(key, part));
  const entries = backup.entries.filter(([key]) => selected(key));
  if (plugin && !entries.some(([key]) => parts[plugin].some(part => inside(part, key)))) {
    throw new Error('Requested plugin data is absent from this snapshot');
  }
  const report = { preview: !options.apply, plugin: plugin || 'instance', files: entries.length,
    original: backup.source, destination: dest, isolated: plugin !== undefined || dest !== backup.source };
  if (!options.apply) return report;
  return staged(dirname(dest), async stage => {
    const target = join(stage, 'restored');
    equal(await tree(join(from, 'instance'), target, { include: selected }), entries);
    equal(await tree(target), entries);
    await publish(target, dest);
    return report;
  });
}

async function moveDatabase(file, target) {
  for (const suffix of ['', '-wal', '-shm']) {
    if (await stat(file + suffix)) await publish(file + suffix, target + suffix);
  }
}

// Transform only a private copy. The original instance stays at the same
// absolute path until the fully validated replacement is ready to publish.
async function convert(candidate, original, ids, source, external) {
  const next = { ...await layout(candidate, true), unified: true };
  await mkdir(next.data, { mode: 0o700 });
  if (await stat(next.legacyTodos)) await publish(next.legacyTodos, next.todos);
  const assistant = join(candidate, 'superagent');
  if (external) equal(await tree(source, assistant), external);
  if (await stat(assistant)) {
    await mkdir(next.superagent, { mode: 0o700 });
    await moveDatabase(join(assistant, 'superagent.db'), join(next.superagent, 'superagent.sqlite'));
    await publish(assistant, next.assistant);
  }
  if (await stat(next.learning)) {
    await mkdir(join(next.records, 'topics'), { recursive: true, mode: 0o700 });
    await moveDatabase(join(next.learning, 'topics.sqlite'), join(next.records, 'topics.sqlite'));
    for (const id of ids) {
      const local = join(next.learning, id, '.learn');
      const records = join(next.records, 'topics', id);
      await mkdir(records, { mode: 0o700 });
      if (await stat(local)) {
        // Keep materials beside the work. Preserve legacy backups, markers
        // and any recovery history with the database they belong to.
        for (const name of await readdir(local)) {
          if (name !== 'materials') await publish(join(local, name), join(records, name));
        }
      }
      bindTopic({ workspaces: next.learning, records: next.records }, id);
    }
  }
  const config = JSON.parse(await readFile(next.config, 'utf8'));
  config[0].insert[1].config.root = join(original, 'data', 'todos');
  await writeFile(next.config, JSON.stringify(config, null, 2) + '\n');
  await checkStores(next, { original });
}

async function migrate(paths, options) {
  if (paths.unified) throw new Error('Instance already uses the unified layout.');
  if (!paths.dual) throw new Error('Preserve the single-plugin instance. This migration expects a Notes and Planner v3 launcher configuration.');
  const root = paths.instance;
  const source = options['superagent-root'] && await directory(options['superagent-root'], { existing: true });
  if (source && (inside(checkout, source) || inside(source, checkout) || inside(root, source) || inside(source, root) || await stat(join(root, 'superagent')) ||
      !await stat(join(source, 'superagent.db')))) throw new Error('Expected one separate SuperAgent source with superagent.db');
  const assistant = source || join(root, 'superagent');
  if (await stat(assistant) && (await readdir(await directory(assistant, { existing: true })))
    .some(name => !/^(superagent\.db(-wal|-shm)?|memory\.md)$/.test(name))) {
    throw new Error('SuperAgent import expects only its database, sidecars and memory.md. Preserve other files and worktrees separately.');
  }
  if (await stat(paths.data) || await stat(paths.assistant)) throw new Error('Existing target data. Preserve it before migrating.');
  if (!options.apply) {
    const report = await checkStores(paths, { source, migrating: true });
    await tree(root, null, { lease: true });
    if (source) await tree(source);
    return { ...report, preview: true, destination: paths.data, externalSuperagent: !!source };
  }
  if (!options.output) throw new Error('Provide a new --output backup directory for --apply');
  const dest = await newDirectory(options.output, source ? [root, source] : [root]);
  if ((await stat(dirname(dest))).dev !== (await stat(root)).dev) {
    throw new Error('The migration backup must be on the same filesystem as the instance.');
  }
  return exclusive(root, moved => staged(dirname(root), async stage => {
    const current = await configured(root);
    if (current.unified || !current.dual || await stat(current.data) || await stat(current.assistant)) {
      throw new Error('Instance layout changed. Run migration preview again.');
    }
    const { managed } = await checkStores(current, { source, migrating: true });
    const candidate = join(stage, 'instance');
    const entries = await tree(root, candidate, { lease: true });
    equal(await tree(candidate), entries);
    const external = source && await tree(source);
    await convert(candidate, root, managed, source, external);
    equal(await tree(root, null, { lease: true }), entries);
    if (source) equal(await tree(source), external);
    // Retain the original tree as the backup. Two renames avoid modifying
    // any original bytes. Never remove the backup, even on interruption.
    await mkdir(dest, { mode: 0o700 });
    const saved = join(dest, 'instance');
    await manifest(dest, root, entries);
    await rename(root, saved);
    moved(saved);
    try {
      equal(await tree(saved, null, { lease: true }), entries);
      await publish(candidate, root);
    } catch (error) {
      await publish(saved, root);
      moved(root);
      throw error;
    }
    return { preview: false, backup: dest, destination: paths.data, topics: managed.length,
      externalSuperagentPreserved: !!source };
  }));
}

export async function dataCommand(args) {
  const options = parse(args);
  if (options.command === 'restore') return restore(options);
  const paths = await configured(options.directory);
  switch (options.command) {
    case 'status': return status(paths);
    case 'check': return { ok: true, ...await checkStores(paths) };
    case 'backup': return backup(paths, options.output);
    case 'migrate': return migrate(paths, options);
  }
}
