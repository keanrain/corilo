import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const directory = fileURLToPath(new URL('./', import.meta.url));
const prefix = '/api/corilo-notes/workspace/';
const mime = { '.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.svg':'image/svg+xml', '.ico':'image/x-icon', '.json':'application/json', '.woff':'font/woff', '.woff2':'font/woff2', '.ttf':'font/ttf', '.png':'image/png', '.jpg':'image/jpeg', '.gif':'image/gif', '.webp':'image/webp' };
const mediaMime = new Map(Object.entries({
  '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.gif':'image/gif', '.webp':'image/webp',
  '.mp4':'video/mp4', '.webm':'video/webm', '.mov':'video/quicktime', '.mp3':'audio/mpeg',
  '.ogg':'audio/ogg', '.oga':'audio/ogg', '.weba':'audio/webm', '.wav':'audio/wav',
}));
const csp = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
const immutable = 'public, max-age=31536000, immutable';
// Vendor files the Files.md page can never request once transform() has removed
// the capture page, Agent button, offline mode and welcome screen. They are also
// excluded from the published package (package.json "files"); the server simply
// has no route for them.
export const unusedVendorFiles = [
  'offline.js',
  'manifest.json',
  'welcome.js',
  'img/bot.gif',
  'img/base.png',
  'img/appdark.png',
  'img/applight.png',
  'img/bot.png',
  'img/appsplit.png',
  'img/server.png',
  'img/app.png',
  'img/notes.jpg',
  'img/note1.png',
  'img/journal.png',
  'img/note2.png',
  'img/task.png',
  'img/actions.png',
  'img/install.png',
  'img/tomas_sanchez.jpg',
  'img/slipbox.webp',
  'lib/theme-dark.css',
  'lib/theme-light.css',
  'lib/theme-flexoki.css',
  'lib/hypermd-image-error.png',
  'img/icon_small.png',
  'robots.txt',
  'AGENTS.md',
];
const sha = (...parts) => { const hash = createHash('sha256'); for (const part of parts) hash.update(part); return hash.digest('hex'); };
const readIf = async file => fs.readFile(file).catch(() => Buffer.alloc(0));
// A version stamp that changes whenever the package or any file we serve changes.
export async function assetVersion() {
  const pkg = JSON.parse(await fs.readFile(path.join(directory, 'package.json'), 'utf8'));
  const parts = [await readIf(path.join(directory, 'workspace-api.mjs')), await readIf(path.join(directory, 'vendor/filesmd/SOURCE.json')), await readIf(path.join(directory, 'lib/forest.css'))];
  for (const name of (await fs.readdir(path.join(directory, 'workspace'))).sort()) parts.push(name, await readIf(path.join(directory, 'workspace', name)));
  return `${pkg.version}-${sha(...parts).slice(0, 10)}`;
}
// Serve a static asset. A request carrying the matching ?v= may be cached forever;
// anything else must revalidate through its ETag.
export function staticResponse(request, version, body, headers) {
  const etag = `"${sha(body).slice(0, 32)}"`;
  const versioned = new URL(request.url).searchParams.get('v') === version;
  const all = { ...headers, etag, 'cache-control': versioned ? immutable : 'no-cache' };
  const match = request.headers.get('if-none-match');
  if (match && match.split(',').some(tag => tag.trim().replace(/^W\//, '') === etag)) return new Response(null, { status: 304, headers: all });
  return new Response(request.method === 'HEAD' ? null : body, { headers: all });
}
const json = value => Response.json(value, { headers: { 'cache-control':'no-store' } });
const requirePatch = (source, before, after) => {
  if (!source.includes(before)) throw new Error('Pinned Files.md integration no longer matches its source');
  return source.replace(before, after);
};
// Only text assets carry integration patches; images and fonts must reach the
// browser byte for byte, so they never pass through a string conversion.
const textAssets = new Set(['.html', '.js', '.css', '.svg', '.json']);
export function transform(name, data, version = '') {
  if (!textAssets.has(path.extname(name))) return data;
  let source = data.toString();
  if (name.endsWith('.css') && version) {
    // Fonts and images named by url() would otherwise revalidate on every load.
    source = source.replace(/url\((['"]?)(?!data:|https?:|\/|#)([^)'"?#]+)\1\)/g, (_all, quote, file) => `url(${quote}${file}?v=${version}${quote})`);
  }
  if (name === 'lib/sidebar.js') {
    for (const [node, target] of [['laterNode', 'LATER_PATH'], ['node', 'path'], ['fileNode', 'path']]) {
      const click = `${node}.on('click', async function (n, node) {`;
      source = requirePatch(source, `${click}
            await openFile(${target});`, `${click}
            await coriloOpenFromTree(${target});`);
    }
    source = requirePatch(source, 'span_desc.innerHTML = ret + name + "</span>";', 'span_desc.innerHTML = ret; span_desc.appendChild(document.createTextNode(name));');
    source = requirePatch(source, "span_desc.innerHTML = ret + node.toString() + '</span>';", 'span_desc.innerHTML = ret; span_desc.appendChild(document.createTextNode(node.toString()));');
  }
  if (name === 'files.js') {
    // The host stores exact Linux filenames; do not silently address a
    // different file when an existing name uses decomposed Unicode.
    source = requirePatch(source, "const filename = entry.name.normalize('NFC');", 'const filename = entry.name;');
    source = requirePatch(source, "    path = path.normalize('NFC');", '    // Preserve the exact host filename.');
    source = requirePatch(source, `                    entry.getFile().then(file => {
                        currentDir[filename].lastModified = file.lastModified;
                    });`, '');
    source = requirePatch(source, `                if (!isMediaPath(filename)) {`, `                currentDir[filename].lastModified = entry.lastModified;
                if (!isMediaPath(filename)) {`);
    source = requirePatch(source, `                if (!currentDir[filename].imageUrl) {
                    getImageUrl(entry).then(imageUrl => {
                        currentDir[filename].imageUrl = imageUrl;
                    });
                }`, '                currentDir[filename].imageUrl = coriloMediaUrl(entry);');
  }
  if (name === 'lib/fold-image.js') {
    source = source.replaceAll('url = cm.hmdResolveURL(rawurl);', 'url = cm.hmdResolveURL(rawurl); if (!window.coriloMediaAllowed(url)) return null;');
  }
  if (name === 'lib/md.js') {
    for (const variable of ['md', 'existingContent']) {
      source = requirePatch(source, `    } catch (err) {\n        ${variable} = '';\n    }`, `    } catch (err) {\n        if (err.name !== 'NotFoundError') throw err;\n        ${variable} = '';\n    }`);
    }
  }
  if (name === 'app.js') {
    // New notes are named in the interface language (「未命名」 / 「Untitled」).
    source = requirePatch(source, "let filename = 'New file.md';", "const coriloUntitled = coriloNotesUI.t('未命名');\n    let filename = `${coriloUntitled}.md`;");
    source = requirePatch(source, "filename = `New file (${num}).md`;", "filename = `${coriloUntitled} (${num}).md`;");
    const start = source.indexOf('// Reload files once the app gains focus.'), end = source.indexOf("document.addEventListener('keydown'", start);
    if (start < 0 || end < 0) throw new Error('Pinned Files.md lifecycle patch mismatch');
    source = source.slice(0, start) + source.slice(end);
  }
  if (name === 'index.html') {
    source = requirePatch(source, '<html>', '<html class="corilo-notes-workspace">');
    source = requirePatch(source, '<body>', '<body class="corilo-shell-grain">');
    source = requirePatch(source, '<div id="open-sidebar" onclick="toggleSidebar()" style="display: none"></div>',
      '<button type="button" id="open-sidebar" aria-label="打开文件列表" aria-controls="sidebar" onclick="toggleSidebar()" style="display: none"></button>');
    source = requirePatch(source, '<div id="content">', '<div id="content" class="corilo-forest-card">');
    source = source.replace('<title>Files.md</title>', '<title>Corilo · Files.md</title>')
      .replace(/    <link rel="canonical"[^\n]+\n/, '').replace(/    <link rel="manifest"[^\n]+\n/, '')
      .replace(/    <script src="welcome.js[^\n]+\n/, '')
      .replace(/    \/\/ Allow offline mode\.[\s\S]*?\.catch\([^\n]+\n/, '')
      .replace('    init();', '    init().catch(coriloError);');
    source = requirePatch(source, '<script>\n    window.COMMIT_HASH', '<link rel="stylesheet" href="forest.css?v=">\n<link rel="stylesheet" href="host.css?v=">\n<script src="i18n.js?v="></script>\n<script src="vendor-locale.js?v="></script>\n<script src="adapter.js?v="></script>\n<script src="host.js?v="></script>\n<script>\n    window.COMMIT_HASH');
    if (version) source = source.replaceAll('?v=', `?v=${version}`);
  }
  return Buffer.from(source);
}
export async function registerWorkspaceApi(ctx, store) {
  const register = route => ctx.effect(() => ctx.connection.fetch.register(route));
  const version = await assetVersion();
  const walk = async (dir, relative = '') => {
    for (const entry of await fs.readdir(dir, { withFileTypes:true })) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
      const name = relative + entry.name;
      if (entry.isDirectory()) { await walk(path.join(dir, entry.name), name + '/'); continue; }
      if (!mime[path.extname(name)] || unusedVendorFiles.includes(name)) continue;
      register({ path: prefix + name, methods:['GET','HEAD'], requestBody:'buffered', async fetch(request) {
        const bytes = await fs.readFile(path.join(dir, entry.name));
        const headers = { 'content-type':mime[path.extname(name)], 'content-security-policy':csp, 'x-content-type-options':'nosniff', 'referrer-policy':'no-referrer' };
        const body = transform(name, bytes, version);
        // The page itself names the version; it must never be cached.
        if (name === 'index.html') return new Response(request.method === 'HEAD' ? null : body, { headers:{ ...headers, 'cache-control':'no-store' } });
        return staticResponse(request, version, body, headers);
      } });
    }
  };
  await walk(path.join(directory, 'vendor/filesmd/web'));
  for (const name of ['i18n.js','vendor-locale.js','adapter.js','host.js','host.css','forest.css']) {
    const assetDirectory = name === 'forest.css' ? 'lib' : 'workspace';
    register({ path:prefix+name, methods:['GET','HEAD'], requestBody:'buffered', async fetch(request) {
      return staticResponse(request, version, await fs.readFile(path.join(directory,assetDirectory,name)), { 'content-type':mime[path.extname(name)], 'x-content-type-options':'nosniff' });
    } });
  }
  register({ path:prefix+'media', methods:['GET'], requestBody:'buffered', async fetch(request) {
    const query = new URL(request.url).searchParams;
    if (query.get('workspace') !== store.identity) return new Response(null, { status:409 });
    const filename = query.get('path') ?? '';
    const type = mediaMime.get(path.extname(filename).toLowerCase());
    if (!type) return new Response(null, { status:404 });
    try {
      request.signal.throwIfAborted();
      const { data } = await store.read(filename);
      return new Response(data, { headers:{ 'content-type':type, 'cache-control':'no-store', 'x-content-type-options':'nosniff', 'content-security-policy':"default-src 'none'; sandbox" } });
    } catch (error) {
      return new Response(null, { status:[400,404,409,413].includes(error.status) ? error.status : 503 });
    }
  } });
  // The streaming carrier is bounded here before parsing or allocating a file.
  register({ path:prefix+'fs', methods:['POST'], requestBody:'streaming', async fetch(request) {
    try {
      const reader = request.body?.getReader(); let size = 0; const chunks = [];
      if (!reader) throw Object.assign(new Error('请求正文缺失'),{status:400});
      while (true) { const part = await reader.read(); if (part.done) break; size += part.value.length; if (size > 23 * 1024 * 1024) { await reader.cancel(); throw Object.assign(new Error('文件超过 16 MiB 限制'),{status:413}); } chunks.push(Buffer.from(part.value)); }
      if (request.headers.get('x-corilo-workspace-id') !== store.identity) return json({ ok:false, error:{status:409,message:'工作区已切换，请重新加载页面'} });
      if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') return new Response('JSON required',{status:415});
      let args; try { args=JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw Object.assign(new Error('无效 JSON'),{status:400}); }
      const fields = {copy:['text'],namedCopy:['name','text'],list:['path'],browse:['path'],stat:['path'],version:['path'],read:['path'],create:['path','kind'],write:['path','data','expected'],rename:['from','to','expected'],remove:['path','recursive','expected']};
      if (!args || typeof args !== 'object' || Array.isArray(args) || !Object.hasOwn(fields,args.method) || Object.keys(args).some(key=>key!=='method'&&!fields[args.method].includes(key)) || fields[args.method].some(key=> !Object.hasOwn(args,key) || (key==='recursive'? typeof args[key]!=='boolean':typeof args[key]!=='string'))) throw Object.assign(new Error('工作区请求格式无效'),{status:400});
      request.signal.throwIfAborted();
      let value;
      if(args.method==='copy')value=await store.copy(args.text,request.signal);
      else if(args.method==='namedCopy')value=await store.namedCopy(args.name,args.text,request.signal);
      else if(args.method==='list')value=await store.list(args.path);
      else if(args.method==='browse')value=await store.list(args.path, { metadataOnly:true });
      else if(args.method==='stat')value=await store.stat(args.path);
      else if(args.method==='version')value={version:await store.versionOf(args.path)};
      else if(args.method==='read'){const file=await store.read(args.path);value={...file,data:file.data.toString('base64')};}
      else if(args.method==='create')value=await store.create(args.path,args.kind,request.signal);
      else if(args.method==='write'){
        const bytes=Buffer.from(args.data,'base64');if(bytes.toString('base64')!==args.data)throw Object.assign(new Error('无效文件内容'),{status:400});
        value=await store.write(args.path,bytes,args.expected,request.signal);
      }else if(args.method==='rename')value=await store.rename(args.from,args.to,args.expected,request.signal);
      else value=await store.remove(args.path,args.recursive,args.expected,request.signal);
      return json({ok:true,value});
    } catch(error) {
      const status = error.code==='ENOENT'?404:[400,404,409,413].includes(error.status)?error.status:503;
      return json({ok:false,error:{status,message:status===503?'工作区暂不可用，结果可能未知，请核对文件后再操作':status===404?'文件不存在':error.message,...(error.occupied ? {occupied:true} : {}),committed:error.committed===true}});
    }
  } });
}
