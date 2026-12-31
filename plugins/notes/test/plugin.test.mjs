import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import React from 'react';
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
  await ctx.use(SessionDataService);
  await ctx.use(SessionProjections);
  await ctx.use(SystemPrompt);await ctx.use(Tools);
  ctx.tools.setRoot(new NativeToolRegistry());
  const fiber=await ctx.use(notes,{root});
  assert.equal(ctx.tools.getAll().length,12);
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
  const moved=await call('corilo_notes_move',{path:renamed.value.path,to:'archive/已归档.md',expected:renamed.value.version});
  assert.equal(moved.isError,false,JSON.stringify(moved));
  assert.equal(moved.value.path,'archive/已归档.md');
  assert.equal(await readFile(path.join(root,'archive/已归档.md'),'utf8'),'更新');
  const inboxNote=await call('corilo_notes_save',{path:'inbox/待清理.md',text:'待移入回收站',expected:null});
  assert.equal(inboxNote.isError,false,JSON.stringify(inboxNote));
  const trashed=await call('corilo_notes_trash',{path:'inbox/待清理.md',expected:inboxNote.value.version});
  assert.equal(trashed.isError,false,JSON.stringify(trashed));
  assert.equal(await readFile(path.join(root,trashed.value.trashPath),'utf8'),'待移入回收站');
  assert.equal((await call('corilo_notes_read',{path:'inbox/待清理.md'})).isError,true);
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
  await ctx.use(SessionDataService);
  await ctx.use(SessionProjections);
  await ctx.use(SystemPrompt); await ctx.use(Tools);
  ctx.tools.setRoot(new NativeToolRegistry());
  if (controller) ctx.provide('workspaceController', controller);
  await ctx.use(notes, { root, ...extra });
  return { ctx, root };
};

test('registers the notes root as a DSH workspace through the optional workspaceController', async t => {
  const calls = [];
  const { ctx, root } = await bootWithWorkspaceController(t, { create: async request => { calls.push(request); return { workspace: { id: 'w' }, created: true }; } });
  await waitFor(() => calls.length > 0, 'workspace create');
  assert.deepEqual(calls, [{ path: root }]);
  assert.equal(ctx.tools.getAll().length, 12);
});

test('the configuration rejects removed and unknown interfaces', () => {
  for (const name of ['classic', 'unknown']) assert.throws(() => notes.Config({ root: '/notes', interface: name }));
  assert.equal(notes.Config({ root: '/notes', interface: 'filesmd' }).interface, 'filesmd');
});

test('works unchanged when workspaceController is absent', async t => {
  const { ctx } = await bootWithWorkspaceController(t, null);
  assert.equal(ctx.tools.getAll().length, 12);
});

test('a failing workspace registration only warns and keeps the tools', async t => {
  let attempted = 0;
  const { ctx } = await bootWithWorkspaceController(t, { create: async () => { attempted++; throw new Error('boom'); } });
  await waitFor(() => attempted > 0, 'workspace create attempt');
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(ctx.tools.getAll().length, 12);
  const sync = await bootWithWorkspaceController(t, { create() { throw new Error('sync boom'); } });
  assert.equal(sync.ctx.tools.getAll().length, 12);
});

test('a default installation serves only Files.md', async t => {
  const messages = [];
  const root = await mkdtemp(path.join(os.tmpdir(), 'corilo-filesmd-'));
  const ctx = new Context();
  ctx.logger.exporters.set('test', { export: message => messages.push(message) });
  t.after(async () => { await ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }); });
  await ctx.use(SessionDataService);
  await ctx.use(SessionProjections);
  await ctx.use(SystemPrompt); await ctx.use(Tools);
  ctx.tools.setRoot(new NativeToolRegistry());
  const routes = new Map();
  ctx.provide('connection', { fetch: { register: route => { routes.set(route.path, route); return () => routes.delete(route.path); } } });
  await ctx.use(notes, { root });
  assert.equal(ctx.tools.getAll().length, 12);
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
  await ctx.use(SessionDataService);
  await ctx.use(SessionProjections);
  await ctx.use(SystemPrompt);
  await ctx.use(Tools);
  ctx.tools.setRoot(new NativeToolRegistry());
  const registered = new Map();
  ctx.provide('commands', {
    register(definition) {
      registered.set(definition.name, definition);
      return () => registered.delete(definition.name);
    },
  });
  const fiber = await ctx.use(notes, { root });
  assert.equal(ctx.tools.getAll().length, 12);
  await waitFor(() => registered.has('note'), '/note command registration');
  const command = registered.get('note');
  assert.equal(command.name, 'note');
  assert.match(command.description, /Browse recent notes.*Later\.md/i);
  assert.match(command.description, /浏览最近笔记/);
  assert.match(command.input.hint, /留空浏览.*leave blank to browse/);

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

test('package.json injects dsh-client-ui-settings-general and built lib/client.js registers settings.section and settings.section.icon for corilo-notes', async () => {
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.ok(
    Array.isArray(pkg.dsh?.client?.inject) && pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-settings-general'),
    'package.json dsh.client.inject includes @deepseek-ai/dsh-client-ui-settings-general',
  );

  const bundle = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8');
  let loadedModule = null;
  const noop = () => {};
  const createIframeStub = () => ({
    title: '',
    src: '',
    style: {},
    contentWindow: { postMessage: noop },
    contentDocument: null,
    setAttribute: noop,
    hasAttribute: () => false,
    addEventListener: noop,
    removeEventListener: noop,
    remove: noop,
  });
  const sandbox = {
    window: null,
    document: {
      baseURI: 'http://127.0.0.1:8080/',
      createElement: () => createIframeStub(),
      body: {
        append: noop,
        hasAttribute: () => false,
      },
    },
    location: { origin: 'http://127.0.0.1:8080' },
    ResizeObserver: class { observe() {} disconnect() {} },
    TextEncoder,
    TextDecoder,
    URL,
    AbortController,
    DOMException,
    atob,
    btoa,
    setTimeout,
    clearTimeout,
  };
  sandbox.window = {
    __ModuleLoader__: {
      load(def) { loadedModule = def; },
    },
    addEventListener: noop,
    removeEventListener: noop,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(bundle, sandbox, { filename: 'lib/client.js' });

  assert.ok(loadedModule, 'lib/client.js invokes window.__ModuleLoader__.load');
  assert.equal(loadedModule.id, '@corilo/dsh-notes');
  const clientPlugin = loadedModule.factory(name => {
    if (name === 'react') return React;
    throw new Error(`Unexpected external require: ${name}`);
  });
  assert.equal(typeof clientPlugin.apply, 'function');

  let activeLocale = 'zh';
  const localeListeners = new Set();
  const registeredSlots = new Map();
  const disposers = [];
  const ctx = {
    effect(fn) {
      const dispose = fn();
      if (typeof dispose === 'function') disposers.push(dispose);
      return dispose;
    },
    inject() {},
    on: noop,
    get() { return null; },
    locale: {
      register: () => noop,
      getSnapshot: () => ({ active: activeLocale }),
      subscribe(fn) {
        localeListeners.add(fn);
        return () => localeListeners.delete(fn);
      },
    },
    slots: {
      inject(_name, registerFn) {
        return registerFn();
      },
      register(options, component) {
        const key = `${options.name}:${options.id ?? options.key ?? ''}`;
        registeredSlots.set(key, { options, component });
        return () => registeredSlots.delete(key);
      },
    },
  };

  clientPlugin.apply(ctx);

  const section = registeredSlots.get('settings.section:corilo-notes');
  assert.ok(section, 'registers settings.section for corilo-notes');
  assert.equal(section.options.name, 'settings.section');
  assert.equal(section.options.id, 'corilo-notes');
  assert.equal(section.options.order, 62);
  assert.equal(typeof section.options.label, 'function');
  assert.equal(section.options.label(), '笔记');
  assert.equal(typeof section.component, 'function');

  activeLocale = 'en';
  for (const listener of localeListeners) listener();
  assert.equal(section.options.label(), 'Notes');

  const icon = registeredSlots.get('settings.section.icon:corilo-notes');
  assert.ok(icon, 'registers settings.section.icon for corilo-notes');
  assert.equal(icon.options.name, 'settings.section.icon');
  assert.equal(icon.options.id, 'corilo-notes');
  assert.equal(typeof icon.component, 'function');
  const svg = icon.component({ size: 16, active: true });
  assert.equal(svg?.type, 'svg');
  assert.equal(svg?.props?.width, 16);
  assert.equal(svg?.props?.height, 16);

  const referenceIcon = registeredSlots.get('conversation.input.reference.icon:corilo-note');
  assert.equal(referenceIcon.options.key, 'corilo-note');
  const chip = referenceIcon.component({ reference: 'Later.md', size: 14, className: 'chip' });
  assert.equal(chip.props.width, 14);
  assert.equal(chip.props.className, 'chip');

  for (const dispose of disposers) dispose();
  assert.equal(registeredSlots.has('conversation.input.reference.icon:corilo-note'), false);
  assert.equal(registeredSlots.has('settings.section:corilo-notes'), false, 'disposing unregisters settings.section');
  assert.equal(registeredSlots.has('settings.section.icon:corilo-notes'), false, 'disposing unregisters settings.section.icon');
});

async function loadClientHarness({ fetchImpl, reactImpl = React } = {}) {
  const bundle = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8');
  let loadedModule = null;
  const noop = () => {};
  const postedMessages = [];
  const createIframeStub = () => ({
    title: '',
    src: '',
    style: {},
    contentWindow: { postMessage: (msg, origin) => postedMessages.push({ msg, origin }) },
    contentDocument: null,
    setAttribute: noop,
    hasAttribute: () => false,
    addEventListener: noop,
    removeEventListener: noop,
    remove: noop,
  });
  const sandbox = {
    window: null,
    document: {
      baseURI: 'http://127.0.0.1:8080/',
      createElement: () => createIframeStub(),
      getElementById: () => null,
      addEventListener: noop,
      removeEventListener: noop,
      head: { append: noop },
      body: {
        append: noop,
        hasAttribute: () => false,
      },
    },
    location: { origin: 'http://127.0.0.1:8080' },
    ResizeObserver: class { observe() {} disconnect() {} },
    fetch: fetchImpl || (async () => { throw new Error('unexpected fetch'); }),
    TextEncoder,
    TextDecoder,
    URL,
    AbortController,
    DOMException,
    atob,
    btoa,
    setTimeout,
    clearTimeout,
    console,
  };
  sandbox.window = {
    __ModuleLoader__: {
      load(def) { loadedModule = def; },
    },
    addEventListener: noop,
    removeEventListener: noop,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(bundle, sandbox, { filename: 'lib/client.js' });
  const clientPlugin = loadedModule.factory(name => {
    if (name === 'react') return reactImpl;
    throw new Error(`Unexpected external require: ${name}`);
  });

  let activeLocale = 'zh';
  const localeListeners = new Set();
  const eventListeners = new Map();
  const registeredSlots = new Map();
  const disposers = [];
  const notifications = [];
  const selectedPanels = [];
  const registeredTriggers = [];
  const decoratedCommands = [];
  const registeredMenus = [];
  const registeredRightTabs = [];
  const fileReads = [];
  const openedSettings = [];

  const layoutService = {
    selectPanel(id) { selectedPanels.push(id); },
  };
  const contextMenusService = {
    register(def) {
      registeredMenus.push(def);
      return () => {};
    },
    notify(message, ok, action) {
      notifications.push({ message, ok, action });
    },
  };
  const services = {
    layout: layoutService,
    contextMenus: contextMenusService,
    settingsNavigation: {
      open({ section }) { openedSettings.push(section); },
    },
    inputTriggers: {
      registerSource(source) {
        registeredTriggers.push(source);
        return () => {};
      },
    },
    commandUi: {
      decorate(def) {
        decoratedCommands.push(def);
        return () => {};
      },
    },
    sidebarRightTabs: {
      register(def) {
        registeredRightTabs.push(def);
        return () => {};
      },
    },
    sidebarRight: {
      mounted: { getSnapshot: () => true },
      openContent() {},
    },
    remote: {
      workspaceFiles: {
        async readBytes(sessionId, location, _options, signal) {
          fileReads.push({ sessionId, location: { ...location }, signal });
          return { ok: true, value: { data: new Blob([new TextEncoder().encode('# Hello\nBody\n')]) } };
        },
      },
    },
  };

  const effect = fn => {
    const dispose = fn();
    if (typeof dispose === 'function') disposers.push(dispose);
    return dispose;
  };
  const ctx = {
    effect,
    inject(names, callback) {
      const scope = { effect };
      for (const name of names) {
        const root = name.split('.')[0];
        if (services[root]) scope[root] = services[root];
      }
      callback(scope);
    },
    get(name) {
      return services[name] ?? null;
    },
    on(event, listener) {
      if (!eventListeners.has(event)) eventListeners.set(event, new Set());
      eventListeners.get(event).add(listener);
      return () => eventListeners.get(event)?.delete(listener);
    },
    emit(event, ...args) {
      for (const fn of eventListeners.get(event) || []) fn(...args);
    },
    locale: {
      register: () => noop,
      getSnapshot: () => ({ active: activeLocale }),
      subscribe(fn) {
        localeListeners.add(fn);
        return () => localeListeners.delete(fn);
      },
    },
    slots: {
      inject(_name, registerFn) {
        return registerFn();
      },
      register(options, component) {
        const key = `${options.name}:${options.id ?? options.key ?? ''}`;
        registeredSlots.set(key, { options, component });
        return () => registeredSlots.delete(key);
      },
    },
  };

  clientPlugin.apply(ctx);

  return {
    ctx,
    disposers,
    notifications,
    selectedPanels,
    postedMessages,
    registeredSlots,
    registeredTriggers,
    decoratedCommands,
    registeredMenus,
    fileReads,
    openedSettings,
    setLocale(next) {
      activeLocale = next;
      for (const listener of localeListeners) listener();
    },
    dispose() {
      for (const dispose of disposers) dispose();
    },
  };
}

test('Notes follows the active DSH color scheme for custom themes', async t => {
  const client = await loadClientHarness();
  t.after(() => client.dispose());
  for (const colorScheme of ['dark', 'light']) {
    client.ctx.emit('theme/change', { preference: 'system', active: { id: 'custom', colorScheme } });
    const { msg } = client.postedMessages.at(-1);
    assert.equal(msg.type, 'corilo-workspace-theme');
    assert.equal(msg.dark, colorScheme === 'dark');
  }
});

test('@note trigger supports prefix filtering, cross-source task exclusion, bare-@ cap of 10, and depth-2 indexing', async () => {
  const browsedPaths = [];
  const tree = {
    '': [
      { kind: 'file', name: 'Chat.md', lastModified: 999999 },
      { kind: 'file', name: 'Later.md', lastModified: 9000 },
      ...Array.from({ length: 12 }, (_, i) => ({
        kind: 'file',
        name: `root-${String(i + 1).padStart(2, '0')}.md`,
        lastModified: 1000 + i * 10,
      })),
      ...Array.from({ length: 22 }, (_, i) => ({
        kind: 'directory',
        name: `dir-${String(i + 1).padStart(2, '0')}`,
        lastModified: 5000 - i * 10,
      })),
    ],
    'dir-01': [
      { kind: 'file', name: 'level1.md', lastModified: 9500 },
      ...Array.from({ length: 12 }, (_, i) => ({
        kind: 'directory',
        name: `sub-${String(i + 1).padStart(2, '0')}`,
        lastModified: 4000 - i * 10,
      })),
    ],
    'dir-01/sub-01': [
      { kind: 'file', name: 'deep-target.md', lastModified: 10000 },
      { kind: 'directory', name: 'level3-dir', lastModified: 9999 },
    ],
    'dir-01/sub-01/level3-dir': [
      { kind: 'file', name: 'hidden-depth3.md', lastModified: 12000 },
    ],
    'dir-01/sub-12': [
      { kind: 'file', name: 'beyond-l2-cap.md', lastModified: 11000 },
    ],
    'dir-22': [
      { kind: 'file', name: 'beyond-l1-cap.md', lastModified: 11000 },
    ],
  };

  const harness = await loadClientHarness({
    fetchImpl: async (url, init) => {
      const href = String(url);
      if (href.endsWith('/api/corilo-notes/identity')) {
        return { ok: true, status: 200, async json() { return { ok: true, value: { workspaceId: 'ws-test-123456' } }; } };
      }
      const body = JSON.parse(init.body);
      if (body.method === 'browse') {
        browsedPaths.push(body.path);
        return { ok: true, status: 200, async json() { return { ok: true, value: tree[body.path] || [] }; } };
      }
      throw new Error(`Unexpected fs method: ${body.method}`);
    },
  });

  const trigger = harness.registeredTriggers.find(s => s.name === 'corilo-note');
  assert.ok(trigger, 'corilo-note trigger registered');
  const signal = new AbortController().signal;

  // Cross-source task exclusion must return [] without querying workspace.
  for (const query of ['task', 'TASK', 'todo', 'todos', '待办', 'task:milk', 'todo:', 'todos:1', '待办:汇报', '待办：买菜']) {
    const excluded = await trigger.candidates(null, { query, drilled: false, signal });
    assert.equal(excluded.length, 0, `query "${query}" must be excluded`);
  }
  assert.equal(browsedPaths.length, 0, 'excluded task queries must not fetch note index');

  // Bare `@`: capped at 10 items, sorted by recency (newest deep note + recent notes + top folders), excludes Chat.md.
  const bare = await trigger.candidates(null, { query: '', drilled: false, signal });
  assert.equal(bare.length, 10, 'bare @ must return at most 10 items');
  const bareFiles = bare.filter(item => item.icon === 'file');
  const bareDirs = bare.filter(item => item.icon === 'folder');
  assert.ok(bareFiles.length >= 7, 'bare @ prioritizes recent notes');
  assert.ok(bareDirs.length >= 1 && bareDirs.length <= 3, 'bare @ includes bounded top folders');
  assert.equal(bareFiles[0].name, 'deep-target.md', 'most recently modified depth-2 note ranks first');
  assert.equal(bareFiles[0].description, 'dir-01/sub-01');
  assert.equal(bareFiles[1].name, 'level1.md');
  assert.equal(bareFiles[2].name, 'Later.md');
  assert.ok(bare.every(item => item.name !== 'Chat.md'), 'Chat.md is excluded');

  // Verify depth <= 2 traversal bounds: root + 20 level-1 + 10 level-2, never depth 3 or >cap folders.
  assert.ok(browsedPaths.includes(''));
  assert.ok(browsedPaths.includes('dir-01'));
  assert.ok(browsedPaths.includes('dir-20'));
  assert.ok(!browsedPaths.includes('dir-21'), 'level-1 cap is 20');
  assert.ok(!browsedPaths.includes('dir-22'), 'level-1 cap is 20');
  assert.ok(browsedPaths.includes('dir-01/sub-01'));
  assert.ok(browsedPaths.includes('dir-01/sub-10'));
  assert.ok(!browsedPaths.includes('dir-01/sub-11'), 'level-2 cap is 10');
  assert.ok(!browsedPaths.includes('dir-01/sub-12'), 'level-2 cap is 10');
  assert.ok(!browsedPaths.includes('dir-01/sub-01/level3-dir'), 'depth-3 folders are not traversed');

  // Explicit `@note` / `@notes` / `@笔记` / `@note:` / `@笔记:` lists up to 40 recent notes + folders instead of 0.
  for (const query of ['note', 'NOTES', '笔记', 'note:', 'notes:', '笔记:', '笔记：']) {
    const scoped = await trigger.candidates(null, { query, drilled: false, signal });
    assert.ok(scoped.length > 10 && scoped.length <= 40, `explicit scope "${query}" returns expanded recent results (${scoped.length})`);
    assert.equal(scoped[0].name, 'deep-target.md');
  }

  // Prefix stripping `@note:Later` and `@笔记:deep-target`.
  const byNotePrefix = await trigger.candidates(null, { query: 'note:Later', drilled: false, signal });
  assert.deepEqual(Array.from(byNotePrefix, x => x.name), ['Later.md']);

  const byZhPrefix = await trigger.candidates(null, { query: '笔记:deep-target', drilled: false, signal });
  assert.equal(byZhPrefix.length, 1);
  assert.equal(byZhPrefix[0].name, 'deep-target.md');
  assert.equal(byZhPrefix[0].description, 'dir-01/sub-01');

  // Depth-3 note is not indexed.
  const depth3 = await trigger.candidates(null, { query: 'hidden-depth3', drilled: false, signal });
  assert.equal(depth3.length, 0);

  // Drilled browse into a directory still works and ignores prefix parsing.
  const drilledDir = await trigger.candidates(null, { query: 'dir-01/sub-01/', drilled: true, signal });
  assert.ok(drilledDir.some(item => item.name === 'deep-target.md'));
  assert.ok(drilledDir.some(item => item.name === 'level3-dir/'));

  harness.dispose();
});

test('file menu and document action preserve the execution host and save only a local basename', async t => {
  const copies = [];
  const harness = await loadClientHarness({
    reactImpl: {
      ...React,
      useSyncExternalStore: (_, snapshot) => snapshot(),
      useState: initial => [initial, () => {}],
      useRef: current => ({ current }),
      useEffect() {},
    },
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      if (body.method === 'namedCopy') copies.push(body);
      const value = body.method === 'namedCopy' ? { path: body.name } : { workspaceId: 'test' };
      return { ok: true, async json() { return { ok: true, value }; } };
    },
  });
  t.after(() => harness.dispose());
  const menu = harness.registeredMenus.find(m => m.id === 'corilo-notes.save-file');
  const target = { sessionId: 's1', path: '/work/a.txt', hostId: 'ssh-alpha' };
  assert.equal((await menu.resolve({ ...target, path: '' })).length, 0);
  const [item] = await menu.resolve(target);
  await item.run();
  const slot = harness.registeredSlots.get('sidebar.right.tab.document.actions:corilo-notes.save-document');
  const button = slot.component({ ...slot.options.inject('s2'), absolutePath: 'C:\\files\\b.md', hostId: 'ssh-beta' });
  await button.props.onClick();
  assert.deepEqual(harness.fileReads[0], {
    sessionId: 's1', location: { path: '/work/a.txt', hostId: 'ssh-alpha' }, signal: undefined,
  });
  assert.deepEqual(harness.fileReads[1].location, { path: 'C:\\files\\b.md', hostId: 'ssh-beta' });
  assert.equal(harness.fileReads[1].sessionId, 's2');
  assert.ok(harness.fileReads[1].signal instanceof AbortSignal);
  assert.deepEqual(copies.map(copy => copy.name), ['a.md', 'b.md']);
  for (const copy of copies) {
    assert.equal(copy.text, '# Hello\nBody\n');
  }
});

test('saveWorkspaceFileToNotes reads Blob payloads, fast-rejects oversized Blobs, rejects binary Blobs, and honors AbortSignal', async t => {
  let activeResponse = null;
  let bufferedOversized = false;
  const saved = [];
  const harness = await loadClientHarness({
    fetchImpl: async (_url, init) => {
      const body = init?.body ? JSON.parse(init.body) : {};
      if (body.method === 'namedCopy') {
        saved.push({ name: body.name, text: body.text });
        return { ok: true, async json() { return { ok: true, value: { path: body.name } }; } };
      }
      return { ok: true, async json() { return { ok: true, value: { workspaceId: 'test' } }; } };
    },
  });
  t.after(() => harness.dispose());
  harness.ctx.get('remote').workspaceFiles.readBytes = async () => activeResponse;
  const docSlot = harness.registeredSlots.get('sidebar.right.tab.document.actions:corilo-notes.save-document');
  const runSave = (location, signal) => docSlot.options.inject('s-blob').saveDocument(location, signal);

  // 1. UTF-8 Blob decodes exact content.
  activeResponse = { ok: true, value: { data: new Blob([new TextEncoder().encode('# Blob Note\n中文内容\n')]) } };
  await runSave({ path: '/work/blob.md' });
  assert.deepEqual(saved, [{ name: 'blob.md', text: '# Blob Note\n中文内容\n' }]);

  // 2. Oversized Blob-like object rejects before calling arrayBuffer().
  activeResponse = {
    ok: true,
    value: {
      data: {
        size: 1024 * 1024 + 1,
        arrayBuffer() {
          bufferedOversized = true;
          throw new Error('must not buffer oversized blob');
        },
      },
    },
  };
  await assert.rejects(() => runSave({ path: '/work/huge.txt' }), { message: '文件超过 1 MiB，无法保存为笔记' });
  assert.equal(bufferedOversized, false);

  // 3. Binary Blob containing NUL rejects.
  activeResponse = { ok: true, value: { data: new Blob([new Uint8Array([0x61, 0x00, 0x62])]) } };
  await assert.rejects(() => runSave({ path: '/work/bin.txt' }), { message: '仅支持将 UTF-8 文本文件保存到笔记库' });

  // 4. Aborted signal while Blob.arrayBuffer() is pending rejects with AbortError.
  const pending = Promise.withResolvers();
  const controller = new AbortController();
  activeResponse = { ok: true, value: { data: { size: 12, arrayBuffer: () => pending.promise } } };
  const savePromise = runSave({ path: '/work/slow.txt' }, controller.signal);
  controller.abort();
  await assert.rejects(() => savePromise, { name: 'AbortError' });
  pending.resolve(new Uint8Array([0x61]).buffer);
});

test('client integrations handle /note executed toast, Open Later.md picker option, preview Refresh/Retry, standardized 存入笔记 copy, savedPath toast, and Settings row title', async () => {
  const { renderToStaticMarkup } = await import('react-dom/server');
  let browseCalls = 0;
  const harness = await loadClientHarness({
    fetchImpl: async (url, init) => {
      const href = String(url);
      if (href.endsWith('/api/corilo-notes/identity')) {
        return { ok: true, status: 200, async json() { return { ok: true, value: { workspaceId: 'ws-abcdef123456' } }; } };
      }
      const body = JSON.parse(init.body);
      if (body.method === 'browse') {
        browseCalls++;
        const entries = body.path === ''
          ? [{ kind: 'file', name: 'Later.md', lastModified: 2000 }]
          : [];
        return { ok: true, status: 200, async json() { return { ok: true, value: entries }; } };
      }
      if (body.method === 'namedCopy') {
        return { ok: true, status: 200, async json() { return { ok: true, value: { path: body.name } }; } };
      }
      throw new Error(`Unexpected fs method: ${body.method}`);
    },
  });

  // 1. Bare /note command popupSelect includes "打开 Later.md" / "Open Later.md".
  const noteCmdUi = harness.decoratedCommands.find(d => d.name === 'note');
  assert.ok(noteCmdUi, 'commandUi decorates /note');
  const signal = new AbortController().signal;
  const zhOptions = await noteCmdUi.ui.options(null, signal);
  const openLaterZh = zhOptions.find(opt => opt.id === '__open_later__');
  assert.equal(openLaterZh?.label, '打开 Later.md');
  assert.equal(openLaterZh?.group?.name, 'actions');
  assert.ok(zhOptions.some(opt => opt.id === '__open_notes__' && opt.group?.name === 'actions'));
  const settingsOption = zhOptions.find(opt => opt.id === '__open_settings__');
  assert.equal(settingsOption.label, '笔记设置');
  noteCmdUi.ui.onSelect(settingsOption);
  assert.deepEqual(harness.openedSettings, ['corilo-notes']);
  const initialBrowseCalls = browseCalls;

  // Selecting Open Later.md selects the corilo-notes panel.
  noteCmdUi.ui.onSelect(openLaterZh);
  assert.equal(harness.selectedPanels.at(-1), 'corilo-notes');

  // 2. command/executed invalidates note index and emits localized toast with Open action.
  harness.ctx.emit('command/executed', 'sess-1', 'other', { kind: 'success' });
  harness.ctx.emit('command/executed', 'sess-1', 'note', { kind: 'error' });
  assert.equal(harness.notifications.length, 0, 'unrelated or failed commands do not emit toast');

  harness.ctx.emit('command/executed', 'sess-1', 'note', { kind: 'success' });
  assert.equal(harness.notifications.length, 1);
  assert.equal(harness.notifications[0].message, '已存入 Later.md');
  assert.equal(harness.notifications[0].ok, true);
  assert.equal(harness.notifications[0].action?.label, '打开');
  assert.equal(typeof harness.notifications[0].action?.run, 'function');

  // Because note index was invalidated, next options() call re-fetches workspace root.
  await noteCmdUi.ui.options(null, signal);
  assert.ok(browseCalls > initialBrowseCalls, 'command/executed invalidated cached note index');

  // 3. Standardized Chinese action label "存入笔记" across file context menu, document toolbar, and chat selection bar,
  //    plus savedPath in file-save toast.
  const saveMenu = harness.registeredMenus.find(m => m.id === 'corilo-notes.save-file');
  assert.ok(saveMenu, 'file context menu registered');
  const menuItemsZh = await saveMenu.resolve({ sessionId: 's1', path: '/work/report.txt' }, signal);
  assert.equal(menuItemsZh[0].label, '存入笔记');
  await menuItemsZh[0].run();
  assert.equal(harness.fileReads[0].location.path, '/work/report.txt');
  assert.equal(harness.fileReads[0].location.hostId, undefined);
  assert.equal(harness.notifications.at(-1).message, '已存入笔记：report.md');
  assert.equal(harness.notifications.at(-1).ok, true);

  const docSlot = harness.registeredSlots.get('sidebar.right.tab.document.actions:corilo-notes.save-document');
  assert.ok(docSlot);
  const docHtmlZh = renderToStaticMarkup(React.createElement(docSlot.component, { absolutePath: '/work/a.md', saveDocument: async () => {} }));
  assert.ok(docHtmlZh.includes('>存入笔记<'), `document toolbar uses 存入笔记: ${docHtmlZh}`);

  const selSlot = harness.registeredSlots.get('conversation.chat.selection-actions:corilo-notes.save-selection');
  assert.ok(selSlot);
  const selHtmlZh = renderToStaticMarkup(React.createElement(selSlot.component, {
    readText: () => 'hi',
    clearSelection: () => {},
    dismiss: () => {},
    saveSelection: async () => {},
  }));
  assert.ok(selHtmlZh.includes('>存入笔记<'), `selection bar uses 存入笔记: ${selHtmlZh}`);

  // 4. Settings section keeps <h3>快捷操作</h3> and uses specific row title "笔记库入口".
  const settingsSlot = harness.registeredSlots.get('settings.section:corilo-notes');
  const settingsHtmlZh = renderToStaticMarkup(React.createElement(settingsSlot.component, { close: () => {} }));
  assert.ok(settingsHtmlZh.includes('>快捷操作</h3>'), 'keeps 快捷操作 section heading');
  assert.ok(settingsHtmlZh.includes('<div class="corilo-notes-settings-row-title">笔记库入口</div>'), 'uses 笔记库入口 row title');
  assert.ok(!settingsHtmlZh.includes('<div class="corilo-notes-settings-row-title">快捷操作</div>'), 'does not duplicate 快捷操作 in row title');

  // 5. NotePreviewBody renders header Refresh button (zh & en).
  const previewSlot = harness.registeredSlots.get('sidebar.right.pane.tab:corilo-note-preview');
  assert.ok(previewSlot);
  const previewHtmlZh = renderToStaticMarkup(React.createElement(previewSlot.component, {
    useTabInfo: () => ({ tab: { navigation: { params: { path: 'Later.md' }, revision: 1 } } }),
  }));
  assert.ok(previewHtmlZh.includes('corilo-notes-preview-refresh') && previewHtmlZh.includes('>刷新<'), `preview header has 刷新: ${previewHtmlZh}`);

  // Switch to English and verify localized copy.
  harness.setLocale('en');
  const enOptions = await noteCmdUi.ui.options(null, signal);
  assert.equal(enOptions.find(opt => opt.id === '__open_later__')?.label, 'Open Later.md');
  assert.equal(enOptions.find(opt => opt.id === '__open_settings__')?.label, 'Notes settings');
  const getService = harness.ctx.get;
  harness.ctx.get = name => name === 'settingsNavigation' ? undefined : getService(name);
  assert.ok(!(await noteCmdUi.ui.options(null, signal)).some(opt => opt.id === '__open_settings__'));
  noteCmdUi.ui.onSelect(settingsOption);
  assert.deepEqual(harness.openedSettings, ['corilo-notes'], 'a stale menu cannot open inaccessible settings');
  harness.ctx.get = getService;
  harness.ctx.emit('command/executed', 'sess-1', 'note', { kind: 'success' });
  assert.equal(harness.notifications.at(-1).message, 'Saved to Later.md');
  const menuItemsEn = await saveMenu.resolve({ sessionId: 's1', path: '/work/summary.md' }, signal);
  assert.equal(menuItemsEn[0].label, 'Save to Notes');
  await menuItemsEn[0].run();
  assert.equal(harness.notifications.at(-1).message, 'Saved to Notes: summary.md');
  const settingsHtmlEn = renderToStaticMarkup(React.createElement(settingsSlot.component, { close: () => {} }));
  assert.ok(settingsHtmlEn.includes('>Quick actions</h3>') && settingsHtmlEn.includes('<div class="corilo-notes-settings-row-title">Library shortcuts</div>'));
  const previewHtmlEn = renderToStaticMarkup(React.createElement(previewSlot.component, {
    useTabInfo: () => ({ tab: { navigation: { params: { path: 'Later.md' }, revision: 1 } } }),
  }));
  assert.ok(previewHtmlEn.includes('corilo-notes-preview-refresh') && previewHtmlEn.includes('>Refresh<'));

  // Disposing unsubscribes command/executed listener.
  const countBeforeDispose = harness.notifications.length;
  harness.dispose();
  harness.ctx.emit('command/executed', 'sess-1', 'note', { kind: 'success' });
  assert.equal(harness.notifications.length, countBeforeDispose, 'command/executed listener cleaned up on dispose');

  // 6. Verify NotePreviewBody error state renders Retry button ("重试" / "Retry").
  const errorReact = {
    ...React,
    useState(initial) {
      if (initial && typeof initial === 'object' && initial.status === 'loading') {
        return [{ status: 'error', text: '', error: 'Network error' }, () => {}];
      }
      return React.useState(initial);
    },
  };
  const errHarness = await loadClientHarness({ reactImpl: errorReact });
  const errPreviewSlot = errHarness.registeredSlots.get('sidebar.right.pane.tab:corilo-note-preview');
  const errHtmlZh = renderToStaticMarkup(React.createElement(errPreviewSlot.component, {
    useTabInfo: () => ({ tab: { navigation: { params: { path: 'Later.md' }, revision: 1 } } }),
  }));
  assert.ok(errHtmlZh.includes('corilo-notes-preview-retry') && errHtmlZh.includes('>重试<'), `error state renders 重试 button: ${errHtmlZh}`);
  assert.ok(errHtmlZh.includes('>笔记设置<'));
  errHarness.setLocale('en');
  const errHtmlEn = renderToStaticMarkup(React.createElement(errPreviewSlot.component, {
    useTabInfo: () => ({ tab: { navigation: { params: { path: 'Later.md' }, revision: 1 } } }),
  }));
  assert.ok(errHtmlEn.includes('corilo-notes-preview-retry') && errHtmlEn.includes('>Retry<'), `error state renders Retry button: ${errHtmlEn}`);
  errHarness.dispose();
});

test('corilo_notes_search reranks via optional geminiDecisions only when useDecisions is true', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'corilo-decisions-'));
  const ctx = new Context();
  t.after(async () => { await ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }); });
  await ctx.use(SessionDataService);
  await ctx.use(SessionProjections);
  await ctx.use(SystemPrompt);
  await ctx.use(Tools);
  ctx.tools.setRoot(new NativeToolRegistry());

  let decideCalls = 0;
  const service = {
    async decide(request) {
      decideCalls++;
      const parsed = JSON.parse(request.input);
      const answers = {};
      parsed.hits.forEach((hit, i) => {
        answers[`h_${i}`] = { score: hit.path === 'z-answer.md' ? 3 : 1, confidence: 0.9 };
      });
      return { answers };
    },
  };
  ctx.provide('geminiDecisions', service);

  const pipeline = new ToolExecutionPipeline(ctx, ctx.tools);
  let callId = 0;
  const call = async (name, args) => {
    const prepared = await pipeline.prepare({ callId: String(++callId), name, arguments: args, signal: new AbortController().signal });
    const dispatched = prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared;
    return pipeline.complete(prepared.exec, dispatched);
  };

  // Default opt-in disabled: never invokes geminiDecisions.
  const disabledFiber = await ctx.use(notes, { root });
  await call('corilo_notes_save', { path: 'a-keyword.md', text: 'budget keyword only', expected: null });
  await call('corilo_notes_save', { path: 'z-answer.md', text: 'budget final decision summary', expected: null });
  const baseline = await call('corilo_notes_search', { query: 'budget' });
  assert.equal(baseline.isError, false, JSON.stringify(baseline));
  assert.equal(decideCalls, 0);
  const firstPathBefore = baseline.value.items[0].path;
  assert.equal(firstPathBefore, 'a-keyword.md');
  await disabledFiber.dispose();

  // Opt-in enabled: reranks hits after store.search() completes.
  const enabledFiber = await ctx.use(notes, { root, useDecisions: true, decisionTimeoutMs: 3000 });
  await waitFor(() => true, 'plugin ready');
  // Allow async inject callback to attach geminiDecisions.
  await new Promise(resolve => setTimeout(resolve, 20));
  const reranked = await call('corilo_notes_search', { query: 'budget' });
  assert.equal(reranked.isError, false, JSON.stringify(reranked));
  assert.equal(decideCalls, 1);
  assert.equal(reranked.value.items[0].path, 'z-answer.md');
  await enabledFiber.dispose();
});

test('corilo_notes_search falls back to native auxiliaryModel + llm when geminiDecisions is absent', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'corilo-aux-fallback-'));
  const ctx = new Context();
  t.after(async () => { await ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }); });
  await ctx.use(SessionDataService);
  await ctx.use(SessionProjections);
  await ctx.use(SystemPrompt);
  await ctx.use(Tools);
  ctx.tools.setRoot(new NativeToolRegistry());

  let llmCalls = 0;
  ctx.provide('llm', {
    async prepareCall(cfg, _signal, configure) {
      llmCalls++;
      const resolved = configure ? configure(cfg, { id: 'deepseek-flash', supportedReasoningEfforts: ['off'] }) : cfg;
      return {
        config: resolved,
        async *stream() {
          yield {
            type: 'text-delta',
            text: JSON.stringify({ answers: { h_0: { score: 1 }, h_1: { score: 3 } } }),
          };
          yield { type: 'finish', reason: { kind: 'stop' } };
        },
      };
    },
  });
  ctx.provide('agentDefaultModel', {
    currentSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-flash' }),
  });

  const pipeline = new ToolExecutionPipeline(ctx, ctx.tools);
  let callId = 0;
  const call = async (name, args) => {
    const prepared = await pipeline.prepare({ callId: String(++callId), name, arguments: args, signal: new AbortController().signal });
    const dispatched = prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared;
    return pipeline.complete(prepared.exec, dispatched);
  };

  const disabledFiber = await ctx.use(notes, { root });
  await call('corilo_notes_save', { path: 'a-first.md', text: 'topic keyword', expected: null });
  await call('corilo_notes_save', { path: 'z-best.md', text: 'topic complete answer', expected: null });
  const baseline = await call('corilo_notes_search', { query: 'topic' });
  assert.equal(baseline.isError, false);
  assert.equal(llmCalls, 0);
  await disabledFiber.dispose();

  const enabledFiber = await ctx.use(notes, { root, useDecisions: true, decisionTimeoutMs: 3000 });
  await new Promise(resolve => setTimeout(resolve, 20));
  const reranked = await call('corilo_notes_search', { query: 'topic' });
  assert.equal(reranked.isError, false, JSON.stringify(reranked));
  assert.equal(llmCalls, 1);
  assert.equal(reranked.value.items[0].path, 'z-best.md');
  await enabledFiber.dispose();
});

test('corilo_notes_search applies per-file diversity before reranking and edge-weighted ordering unless raw=true', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'corilo-diversity-'));
  const ctx = new Context();
  t.after(async () => { await ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }); });
  await ctx.use(SessionDataService);
  await ctx.use(SessionProjections);
  await ctx.use(SystemPrompt);
  await ctx.use(Tools);
  ctx.tools.setRoot(new NativeToolRegistry());

  let decideCalls = 0;
  let seenPaths = [];
  ctx.provide('geminiDecisions', {
    async decide(request) {
      decideCalls++;
      const parsed = JSON.parse(request.input);
      seenPaths = parsed.hits.map(hit => hit.path);
      const answers = {};
      parsed.hits.forEach((hit, i) => {
        // Put z-target.md first (score 3) and b-second.md second (score 2)
        answers[`h_${i}`] = { score: hit.path === 'z-target.md' ? 3 : hit.path === 'b-second.md' ? 2 : 0, confidence: 0.9 };
      });
      return { answers };
    },
  });

  const fiber = await ctx.use(notes, { root, useDecisions: true, decisionTimeoutMs: 3000 });
  await new Promise(resolve => setTimeout(resolve, 20));

  const pipeline = new ToolExecutionPipeline(ctx, ctx.tools);
  let callId = 0;
  const call = async (name, args) => {
    const prepared = await pipeline.prepare({ callId: String(++callId), name, arguments: args, signal: new AbortController().signal });
    const dispatched = prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared;
    return pipeline.complete(prepared.exec, dispatched);
  };

  // Noisy first file with 25 matches must not starve later files out of top-20 rerank window.
  await call('corilo_notes_save', { path: 'a-noisy.md', text: Array.from({ length: 25 }, (_, i) => `needle line ${i + 1}`).join('\n'), expected: null });
  await call('corilo_notes_save', { path: 'b-second.md', text: 'needle key context', expected: null });
  await call('corilo_notes_save', { path: 'c-third.md', text: 'needle extra', expected: null });
  await call('corilo_notes_save', { path: 'z-target.md', text: 'needle best answer', expected: null });

  const ordered = await call('corilo_notes_search', { query: 'needle' });
  assert.equal(ordered.isError, false, JSON.stringify(ordered));
  assert.equal(ordered.value.ordering, 'edge_weighted');
  assert.equal(decideCalls, 1);
  assert.ok(seenPaths.includes('z-target.md'), 'diversity cap keeps z-target.md inside top-20 rerank window');
  assert.ok(seenPaths.includes('b-second.md'), 'diversity cap keeps b-second.md inside top-20 rerank window');
  assert.equal(ordered.value.items[0].path, 'z-target.md', 'rank 0 stays at start');
  assert.equal(ordered.value.items[0].rank, 1);
  assert.equal(ordered.value.items[11].path, 'b-second.md', 'rank 1 placed at end of edge-weighted window');
  assert.equal(ordered.value.items[11].rank, 2);

  // raw: true returns exact file order without calling geminiDecisions.
  const rawRes = await call('corilo_notes_search', { query: 'needle', raw: true });
  assert.equal(rawRes.isError, false, JSON.stringify(rawRes));
  assert.equal(rawRes.value.ordering, 'raw');
  assert.equal(decideCalls, 1, 'raw=true skips semantic reranking');
  assert.equal(rawRes.value.items[0].path, 'a-noisy.md');
  assert.equal(rawRes.value.items[24].path, 'a-noisy.md');

  await fiber.dispose();

  // Without semantic reranking (useDecisions: false), default returns ordering='diversified' without U-shape scrambling or rank.
  const offlineFiber = await ctx.use(notes, { root, useDecisions: false });
  const divRes = await call('corilo_notes_search', { query: 'needle' });
  assert.equal(divRes.isError, false, JSON.stringify(divRes));
  assert.equal(divRes.value.ordering, 'diversified');
  assert.equal(divRes.value.items[0].path, 'a-noisy.md');
  assert.equal(divRes.value.items[2].path, 'b-second.md');
  assert.equal(divRes.value.items[3].path, 'c-third.md');
  assert.equal(divRes.value.items[4].path, 'z-target.md');
  assert.equal(divRes.value.items[0].rank, undefined);
  await offlineFiber.dispose();
});

test('corilo_notes_read supports full (default), outline, and window modes and rejects conflicting selectors', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'corilo-read-modes-'));
  const ctx = new Context();
  t.after(async () => { await ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }); });
  await ctx.use(SessionDataService);
  await ctx.use(SessionProjections);
  await ctx.use(SystemPrompt);
  await ctx.use(Tools);
  ctx.tools.setRoot(new NativeToolRegistry());
  const fiber = await ctx.use(notes, { root });
  t.after(() => fiber.dispose());

  const pipeline = new ToolExecutionPipeline(ctx, ctx.tools);
  let callId = 0;
  const call = async (name, args) => {
    const prepared = await pipeline.prepare({ callId: String(++callId), name, arguments: args, signal: new AbortController().signal });
    const dispatched = prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared;
    return pipeline.complete(prepared.exec, dispatched);
  };

  const doc = [
    '---',
    'title: Long Spec',
    'trust_tier: user',
    '---',
    '# Overview',
    'Intro line.',
    '## Details',
    'Detail line 1.',
    'Detail line 2.',
    '<!-- timeline -->',
    '## Timeline',
    '- **2026-12-26** | Note — Created',
    '',
  ].join('\n');
  const saved = await call('corilo_notes_save', { path: 'docs/long.md', text: doc, expected: null });
  assert.equal(saved.isError, false);

  const full = await call('corilo_notes_read', { path: 'docs/long.md' });
  assert.equal(full.isError, false);
  assert.equal(full.value.text, doc);
  assert.equal(full.value.version, saved.value.version);

  const outline = await call('corilo_notes_read', { path: 'docs/long.md', mode: 'outline' });
  assert.equal(outline.isError, false, JSON.stringify(outline));
  assert.equal(outline.value.version, saved.value.version);
  assert.equal(outline.value.trustTier, 'user');
  assert.equal(outline.value.hasTimeline, true);
  assert.equal(outline.value.timelineLine, 10);
  assert.equal(outline.value.headings.length, 3);

  const win = await call('corilo_notes_read', { path: 'docs/long.md', mode: 'window', start_line: 7, line_count: 3 });
  assert.equal(win.isError, false, JSON.stringify(win));
  assert.equal(win.value.version, saved.value.version);
  assert.equal(win.value.text, '## Details\nDetail line 1.\nDetail line 2.');
  assert.equal(win.value.nextStartLine, 10);
  assert.equal(win.value.truncated, true);

  const bad1 = await call('corilo_notes_read', { path: 'docs/long.md', mode: 'outline', start_line: 1 });
  assert.equal(bad1.isError, true);
  const bad2 = await call('corilo_notes_read', { path: 'docs/long.md', mode: 'full', line_count: 10 });
  assert.equal(bad2.isError, true);
});

test('decisionSlots independently gates rerank and conflict calls through the real plugin', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'corilo-slots-'));
  const ctx = new Context();
  t.after(async () => { await ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }); });
  await ctx.use(SessionDataService);
  await ctx.use(SessionProjections);
  await ctx.use(SystemPrompt);
  await ctx.use(Tools);
  ctx.tools.setRoot(new NativeToolRegistry());

  let decideCalls = 0;
  ctx.provide('geminiDecisions', {
    async decide(request) {
      decideCalls++;
      const answers = {};
      for (const [k, q] of Object.entries(request.questions)) {
        answers[k] = q.type === 'score' ? { score: 2 } : { noul: 0.9 };
      }
      return { answers };
    },
  });

  const fiber = await ctx.use(notes, {
    root,
    useDecisions: true,
    decisionSlots: { rerank: false, conflict: true },
  });
  await new Promise(resolve => setTimeout(resolve, 20));

  const pipeline = new ToolExecutionPipeline(ctx, ctx.tools);
  let callId = 0;
  const call = async (name, args) => {
    const prepared = await pipeline.prepare({ callId: String(++callId), name, arguments: args, signal: new AbortController().signal });
    const dispatched = prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared;
    return pipeline.complete(prepared.exec, dispatched);
  };

  await call('corilo_notes_save', { path: 'concepts/cache.md', text: '---\ntitle: Cache Policy\ntrust_tier: user\n---\ncache topic body', expected: null });
  await call('corilo_notes_save', { path: 'concepts/other.md', text: 'cache topic second', expected: null });

  const searchRes = await call('corilo_notes_search', { query: 'cache topic' });
  assert.equal(searchRes.isError, false);
  assert.equal(decideCalls, 0, 'rerank slot disabled must skip decide');
  assert.equal(searchRes.value.ordering, 'diversified');

  const radarRes = await call('corilo_notes_check_conflicts', {
    title: 'Cache Policy',
    text: '---\ntrust_tier: external\n---\nNew cache policy body',
  });
  assert.equal(radarRes.isError, false, JSON.stringify(radarRes));
  assert.equal(decideCalls, 1, 'conflict slot enabled must call decide');
  assert.equal(radarRes.value.radarMode, 'decisions');
  assert.ok(radarRes.value.conflicts[0].trustWarning);
  await fiber.dispose();
});
