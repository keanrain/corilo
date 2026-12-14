// Offline instance snapshots. Enumerate the actual tree on restore. A manifest
// is an integrity check, never an instruction to read or write a path.
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, lstat, mkdir, open, readFile, readdir, readlink, realpath, rename, symlink, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { checkout, directory, inside } from './instance.mjs';

export const stat = file => lstat(file).catch(error => {
  if (error.code !== 'ENOENT') throw error;
  return null;
});

export async function newDirectory(path, sources) {
  const dest = await directory(path);
  if (await stat(dest)) throw new Error('Destination already exists. Choose a new directory.');
  if ([...sources, checkout].some(root => inside(root, dest) || inside(dest, root))) {
    throw new Error('Destination overlaps the source or checkout.');
  }
  await directory(dirname(dest), { existing: true });
  return dest;
}

const lockName = '.corilo-operation';
export async function exclusive(root, action) {
  const path = join(root, lockName);
  const fd = await open(path, 'wx', 0o600).catch(error => {
    if (error.code !== 'EEXIST') throw error;
    throw new Error('Instance busy. Stop the launcher and verify no other operation is active before inspecting .corilo-operation.');
  });
  let owner = root;
  try {
    await fd.writeFile(String(process.pid));
    return await action(moved => { owner = moved; });
  } finally {
    const current = join(owner, lockName);
    const info = await stat(current);
    const original = await fd.stat();
    await fd.close();
    if (info && info.dev === original.dev && info.ino === original.ino) await unlink(current);
  }
}

async function copyAndHash(source, dest, info) {
  const file = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const opened = await file.stat();
    if (!opened.isFile() || opened.ino !== info.ino || opened.dev !== info.dev || opened.nlink !== info.nlink) {
      throw new Error('Source file changed while opening');
    }
    const hash = createHash('sha256');
    const target = dest && await open(dest, 'wx', 0o600);
    try {
      for await (const chunk of file.createReadStream({ autoClose: false })) {
        hash.update(chunk);
        if (target) await target.writeFile(chunk);
      }
      await target?.sync();
    } finally { await target?.close(); }
    if (dest) await chmod(dest, info.mode & 0o777);
    return hash.digest('hex');
  } finally { await file.close(); }
}

// npm installs files as hardlinks and .bin entries as relative symlinks.
// Flatten package hardlinks and keep only links confined to this dependency tree.
export async function tree(root, dest, { include = () => true, lease = false } = {}) {
  const entries = [];
  if (dest) await mkdir(dest, { mode: 0o700 });
  async function visit(relative = '') {
    const here = join(root, relative);
    if (await realpath(here) !== here) throw new Error('Linked directory in snapshot');
    for (const name of (await readdir(here)).sort()) {
      const key = join(relative, name);
      if (lease && key === lockName) continue;
      if (!include(key)) continue;
      const source = join(root, key), target = dest && join(dest, key);
      const info = await lstat(source);
      const parts = key.split(sep);
      const deps = parts.length > 5 && parts.slice(0, 3).join('/') === 'runtime/harness/profiles' && parts[4] === 'node_modules';
      if (info.isDirectory()) {
        if (target) await mkdir(target, { mode: 0o700 });
        entries.push([key, 'directory', info.mode & 0o777]);
        await visit(key);
        if (target) await chmod(target, info.mode & 0o777);
      } else if (deps && info.isSymbolicLink()) {
        const link = await readlink(source);
        const base = join(root, ...parts.slice(0, 5));
        if (isAbsolute(link) || !inside(base, resolve(dirname(source), link)) || !inside(base, await realpath(source))) {
          throw new Error('Plugin dependency links must stay inside the installed profile');
        }
        if (target) await symlink(link, target);
        entries.push([key, 'link', link]);
      } else {
        if (!info.isFile() || (info.nlink !== 1 && !deps)) throw new Error('Instance contains a link or special file');
        entries.push([key, info.size, info.mode & 0o777, await copyAndHash(source, target, info)]);
      }
    }
  }
  await visit();
  return entries;
}

export function equal(actual, expected) {
  if (!isDeepStrictEqual(actual, expected)) throw new Error('Snapshot mismatch. Check integrity and stop all writers before retrying.');
}

export async function manifest(folder, root, entries) {
  const value = { format: 'corilo-instance-v1', source: root, created: new Date().toISOString(), entries };
  await writeFile(join(folder, 'manifest.json'), JSON.stringify(value) + '\n', { flag: 'wx', mode: 0o600 });
}

export async function verify(folder) {
  const path = join(folder, 'manifest.json');
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1) throw new Error('Invalid backup manifest');
  const data = JSON.parse(await readFile(path, 'utf8'));
  if (data.format !== 'corilo-instance-v1' || !isAbsolute(data.source)) throw new Error('Unsupported backup');
  equal(await tree(join(folder, 'instance')), data.entries);
  return data;
}

export async function publish(stage, dest) {
  if (await stat(dest)) throw new Error('Destination appeared during operation');
  await rename(stage, dest);
}
