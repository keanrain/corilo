import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import Tools from '@deepseek-ai/dsh-tools';
import { SessionDataService } from '@deepseek-ai/dsh-session-data';
import SessionProjections from '@deepseek-ai/dsh-session-projection';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import { NativeToolRegistry, ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline';
import * as notes from '../index.mjs';

test('published Cordis and Harness pipeline load notes tools, validate calls and unload registrations', async t => {
  const root=await mkdtemp(path.join(os.tmpdir(),'corilo-plugin-'));
  const ctx=new Context();
  t.after(async()=>{await ctx.fiber.dispose();await rm(root,{recursive:true,force:true});});
  await ctx.plugin(SessionDataService);
  await ctx.plugin(SessionProjections);
  await ctx.plugin(SystemPrompt);await ctx.plugin(Tools);
  ctx.tools.setRoot(new NativeToolRegistry());
  const fiber=await ctx.plugin(notes,{root});
  assert.equal(ctx.tools.getAll().length,7);
  const pipeline=new ToolExecutionPipeline(ctx, ctx.tools);
  let callId=0;
  const call=async(name,args,signal=new AbortController().signal)=>{
    const prepared=await pipeline.prepare({callId:String(++callId),name,arguments:args,signal});
    const dispatched=prepared.kind==='dispatch'?await pipeline.dispatch(prepared.exec):prepared;
    return pipeline.complete(prepared.exec,dispatched);
  };
  const saved=await call('corilo_notes_save',{path:'项目/测试.md',text:'原文',expected:null});
  assert.equal(saved.isError,false,JSON.stringify(saved));
  const listed=await call('corilo_notes_list',{});
  assert.deepEqual(listed.value.items.map(x=>x.path),['项目/测试.md']);
  const read=await call('corilo_notes_read',{path:'项目/测试.md'});
  assert.equal(read.value.text,'原文');
  const updated=await call('corilo_notes_save',{path:read.value.path,text:'更新',expected:read.value.version});
  assert.equal(updated.isError,false,JSON.stringify(updated));
  const browsed=await call('corilo_notes_browse',{});
  assert.equal(browsed.isError,false);assert.equal(browsed.value.items[0].path,read.value.path);
  const searched=await call('corilo_notes_search',{query:'更新'});
  assert.equal(searched.isError,false);assert.ok(searched.value.items.some(x=>x.path===read.value.path && x.kind==='content'));
  const conflict=await call('corilo_notes_save',{path:read.value.path,text:'不能覆盖',expected:read.value.version});
  assert.equal(conflict.isError,true);
  assert.equal(await readFile(path.join(root,read.value.path),'utf8'),'更新');
  assert.ok(!ctx.tools.getAll().some(x=>x.name==='corilo_notes_capture'));
  assert.equal((await call('corilo_notes_read',{path:123})).isError,true);
  assert.equal((await call('corilo_notes_read',{path:'../private.md'})).isError,true);
  const abort=new AbortController();abort.abort();
  assert.equal((await call('corilo_notes_save',{path:'cancelled.md',text:'no',expected:null},abort.signal)).isError,true);
  const renamed=await call('corilo_notes_rename',{path:read.value.path,to:'项目/已重命名.md',expected:updated.value.version});
  assert.equal(renamed.isError,false,JSON.stringify(renamed));
  assert.equal(renamed.value.path,'项目/已重命名.md');
  assert.equal(await readFile(path.join(root,renamed.value.path),'utf8'),'更新');
  assert.equal((await call('corilo_notes_read',{path:read.value.path})).isError,true);
  assert.equal((await call('corilo_notes_rename',{path:renamed.value.path,to:'other.md',expected:updated.value.version})).isError,true);
  const created=await call('corilo_notes_create',{});
  assert.equal(created.isError,false,JSON.stringify(created));
  assert.equal(created.value.path,'未命名.md');
  assert.equal(created.value.text,'');
  assert.equal(await readFile(path.join(root,created.value.path),'utf8'),'');
  const seeded=await call('corilo_notes_create',{text:'\uFEFF初始原话\r\n  空白  '});
  assert.equal(seeded.isError,false,JSON.stringify(seeded));
  assert.equal(seeded.value.path,'未命名 2.md');
  assert.equal(await readFile(path.join(root,seeded.value.path),'utf8'),'\uFEFF初始原话\r\n  空白  ');
  assert.equal((await call('corilo_notes_create',{},abort.signal)).isError,true);
  const final=await call('corilo_notes_list',{});
  assert.equal(final.value.items.length,3);
  await fiber.dispose();
  assert.equal(ctx.tools.getAll().length,0,'unloading cleans up real registry effects');
  assert.equal((await call('corilo_notes_list',{})).isError,true);
});

const waitFor = async (check, label) => {
  for (let n = 0; n < 100; n++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 20)); }
  throw new Error(`Timed out waiting for ${label}`);
};
const bootWithWorkspaceController = async (t, controller, extra = {}) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'corilo-workspace-'));
  const ctx = new Context();
  t.after(async () => { await ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }); });
  await ctx.plugin(SessionDataService);
  await ctx.plugin(SessionProjections);
  await ctx.plugin(SystemPrompt); await ctx.plugin(Tools);
  ctx.tools.setRoot(new NativeToolRegistry());
  if (controller) ctx.provide('workspaceController', controller);
  await ctx.plugin(notes, { root, ...extra });
  return { ctx, root };
};

test('registers the notes root as a DSH workspace through the optional workspaceController', async t => {
  const calls = [];
  const { ctx, root } = await bootWithWorkspaceController(t, { create: async request => { calls.push(request); return { workspace: { id: 'w' }, created: true }; } });
  await waitFor(() => calls.length > 0, 'workspace create');
  assert.deepEqual(calls, [{ path: root }]);
  assert.equal(ctx.tools.getAll().length, 7);
});

test('the configuration rejects removed and unknown interfaces', () => {
  for (const name of ['classic', 'unknown']) assert.throws(() => notes.Config({ root: '/notes', interface: name }));
  assert.equal(notes.Config({ root: '/notes', interface: 'filesmd' }).interface, 'filesmd');
});

test('works unchanged when workspaceController is absent', async t => {
  const { ctx } = await bootWithWorkspaceController(t, null);
  assert.equal(ctx.tools.getAll().length, 7);
});

test('a failing workspace registration only warns and keeps the tools', async t => {
  let attempted = 0;
  const { ctx } = await bootWithWorkspaceController(t, { create: async () => { attempted++; throw new Error('boom'); } });
  await waitFor(() => attempted > 0, 'workspace create attempt');
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(ctx.tools.getAll().length, 7);
  const sync = await bootWithWorkspaceController(t, { create() { throw new Error('sync boom'); } });
  assert.equal(sync.ctx.tools.getAll().length, 7);
});

test('a default installation serves only Files.md', async t => {
  const messages = [];
  const root = await mkdtemp(path.join(os.tmpdir(), 'corilo-filesmd-'));
  const ctx = new Context();
  ctx.logger.exporters.set('test', { export: message => messages.push(message) });
  t.after(async () => { await ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }); });
  await ctx.plugin(SessionDataService);
  await ctx.plugin(SessionProjections);
  await ctx.plugin(SystemPrompt); await ctx.plugin(Tools);
  ctx.tools.setRoot(new NativeToolRegistry());
  const routes = new Map();
  ctx.provide('connection', { fetch: { register: route => { routes.set(route.path, route); return () => routes.delete(route.path); } } });
  await ctx.plugin(notes, { root });
  assert.equal(ctx.tools.getAll().length, 7);
  await waitFor(() => routes.has('/api/corilo-notes/identity'), 'identity route');
  const identity = await (await routes.get('/api/corilo-notes/identity').fetch(new Request('http://host/api/corilo-notes/identity', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }))).json();
  assert.equal(identity.value.interface, 'filesmd');
  assert.ok(routes.has('/api/corilo-notes/workspace/index.html'));
  assert.equal(messages.filter(message => message.type === 'warn').length, 0, 'no warning');
  for (const gone of ['list', 'browse', 'search', 'read', 'create', 'save', 'rename']) assert.ok(!routes.has('/api/corilo-notes/' + gone), `${gone} endpoint is retired`);
});

test('/note host command creates and appends timestamped entries to Later.md without touching tool count', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'corilo-cmd-'));
  const ctx = new Context();
  t.after(async () => { await ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }); });
  await ctx.plugin(SessionDataService);
  await ctx.plugin(SessionProjections);
  await ctx.plugin(SystemPrompt);
  await ctx.plugin(Tools);
  ctx.tools.setRoot(new NativeToolRegistry());
  const registered = new Map();
  ctx.provide('commands', {
    register(definition) {
      registered.set(definition.name, definition);
      return () => registered.delete(definition.name);
    },
  });
  const fiber = await ctx.plugin(notes, { root });
  assert.equal(ctx.tools.getAll().length, 7);
  await waitFor(() => registered.has('note'), '/note command registration');
  const command = registered.get('note');
  assert.equal(command.name, 'note');
  assert.ok(command.input?.hint);

  // Empty input is rejected without creating Later.md.
  const empty = await command.handler({ rawInput: '   ', signal: new AbortController().signal });
  assert.equal(empty.kind, 'error');
  await assert.rejects(readFile(path.join(root, 'Later.md'), 'utf8'), { code: 'ENOENT' });

  // First call creates Later.md.
  const first = await command.handler({ rawInput: ' 买牛奶 ', signal: new AbortController().signal });
  assert.deepEqual(first, { kind: 'success', text: 'Saved to Later.md' });
  const content1 = await readFile(path.join(root, 'Later.md'), 'utf8');
  assert.match(content1, /^- \[\d{4}-\d{2}-\d{2} \d{2}:\d{2}\] 买牛奶\n$/);

  // Second call appends while preserving the first entry.
  const second = await command.handler({ rawInput: 'Review PR #42', signal: new AbortController().signal });
  assert.deepEqual(second, { kind: 'success', text: 'Saved to Later.md' });
  const content2 = await readFile(path.join(root, 'Later.md'), 'utf8');
  const lines2 = content2.trim().split('\n');
  assert.equal(lines2.length, 2);
  assert.ok(lines2[0].endsWith('买牛奶'));
  assert.ok(lines2[1].endsWith('Review PR #42'));

  // Concurrent /note invocations retry OCC cleanly without losing entries.
  const [c1, c2] = await Promise.all([
    command.handler({ rawInput: '并发条目 A', signal: new AbortController().signal }),
    command.handler({ rawInput: '并发条目 B', signal: new AbortController().signal }),
  ]);
  assert.equal(c1.kind, 'success');
  assert.equal(c2.kind, 'success');
  const content3 = await readFile(path.join(root, 'Later.md'), 'utf8');
  assert.ok(content3.includes('并发条目 A'));
  assert.ok(content3.includes('并发条目 B'));

  await fiber.dispose();
  assert.equal(registered.has('note'), false, 'unloading unregisters /note command');
});
