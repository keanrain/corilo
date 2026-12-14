import path from 'node:path';
import { constants } from 'node:fs';
import { access, lstat, readFile, realpath } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';

export const checkout = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
export const notesRoot = path.join(checkout, 'plugins/notes');
export const todosRoot = path.join(checkout, 'plugins/todos');
export const inside = (parent, child) => child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);
const fail = message => { throw new Error(message); };

export async function directory(input, { existing = false, writable = true } = {}) {
  if (typeof input !== 'string' || !path.isAbsolute(input) || input.includes('\0')) fail('Instance directory must be an absolute path.');
  const resolved = path.resolve(input);
  if (resolved === path.parse(resolved).root) fail('The instance directory cannot be the filesystem root.');
  let current = path.parse(resolved).root, nearest = current, missing = false;
  for (const part of resolved.slice(current.length).split(path.sep)) {
    current = path.join(current, part);
    const stat = await lstat(current).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (!stat) { missing = true; break; }
    if (!stat.isDirectory() || stat.isSymbolicLink() || await realpath(current) !== current) fail('The instance path cannot contain links or non-directory components.');
    nearest = current;
  }
  if (existing && missing) fail('The instance directory does not exist. Run init first.');
  await access(nearest, constants.R_OK | (writable ? constants.W_OK : 0)).catch(() => fail('The instance directory or its existing parent is not readable/writable.'));
  return resolved;
}
export async function layout(input, existing = false) {
  const instance = await directory(input, { existing });
  if (inside(checkout, instance) || inside(instance, checkout)) fail('Instance data must be separate from the source checkout. Choose a directory outside the repository.');
  const result = {
    instance, notes: path.join(instance, 'notes'), state: path.join(instance, 'state'), legacyTodos: path.join(instance, 'todos'),
    data: path.join(instance, 'data'), todos: path.join(instance, 'data/todos'),
    assistant: path.join(instance, 'assistant'), learning: path.join(instance, 'learning'),
    superagent: path.join(instance, 'data/superagent'), records: path.join(instance, 'data/learning'),
    harness: path.join(instance, 'runtime/harness'), agents: path.join(instance, 'runtime/agents'),
    workspace: path.join(instance, 'workspace'), notesConfig: path.join(instance, 'notes.patch.json'), config: path.join(instance, 'corilo.patch.json'),
  };
  for (const key of ['notes', 'state', 'legacyTodos', 'todos', 'assistant', 'learning', 'superagent', 'records', 'harness', 'agents', 'workspace']) await directory(result[key]);
  return result;
}
export function environment(locations) {
  const env = { ...process.env, DSH_HOME: locations.harness, DSH_AGENTS_HOME: locations.agents };
  // Never let a parent shell silently switch a legacy instance to an empty store.
  if (locations.unified) env.CORILO_INSTANCE_ROOT = locations.instance;
  else delete env.CORILO_INSTANCE_ROOT;
  return env;
}
export const overlay = (locations, withHistory = false, dual = false) => [{ insert: [
  { id: 'corilo-notes', name: path.join(notesRoot, 'index.mjs'), config: { root: locations.notes, ...(withHistory ? { stateRoot: locations.state } : {}) } },
  ...(dual ? [{ id: 'corilo-todos', name: path.join(todosRoot, 'index.mjs'), config: { root: locations.todos, notesRoot: locations.notes } }] : []),
] }, { id: 'workspace-controller', config: { documentsDirectory: locations.workspace } }];
export async function configured(input) {
  const locations = await layout(input, true);
  const stat = await lstat(locations.config).catch(() => fail('The combined configuration is missing. Run init first; existing instances are not migrated automatically.'));
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 65536) fail('The combined configuration must be a regular, unlinked file no larger than 64 KiB.');
  let data;
  try { data = JSON.parse(await readFile(locations.config, 'utf8')); } catch { fail('The combined configuration is invalid. Preserve and inspect the original file.'); }
  // An earlier v3 launcher wrote a redundant flag. Ignore only that known value
  // during comparison, without rewriting the instance configuration.
  const todos = data?.[0]?.insert?.[1];
  if (todos?.id === 'corilo-todos' && todos.config?.planner === true) delete todos.config.planner;
  const dual = todos?.id === 'corilo-todos';
  const unified = dual && todos.config?.root === locations.todos;
  if (!unified) locations.todos = locations.legacyTodos;
  if (![false, true].some(history => isDeepStrictEqual(data, overlay(locations, history, dual)))) {
    fail('The combined configuration does not match the current checkout or instance paths; no automatic migration or additional plugins will run.');
  }
  if (dual) {
    const other = unified ? locations.legacyTodos : path.join(locations.data, 'todos');
    const stray = await lstat(path.join(other, 'todos.sqlite')).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (stray) fail('Conflicting Todos layout. Preserve both locations and inspect the configuration before starting.');
  }
  return { ...locations, dual, unified };
}
