/* Files.md lifecycle adapter for the Harness-owned filesystem. The workspace is
 * for reading and editing notes: the capture page and the Agent hand-off are not offered. */
clearInterval(window.saver);
window.coriloMediaAllowed=url=>{try{const parsed=new URL(url,location.href);return ['blob:','data:'].includes(parsed.protocol)||parsed.origin===location.origin&&['http:','https:'].includes(parsed.protocol);}catch{return false;}};
const coriloOpenWindow=window.open.bind(window);
window.open=(url,target)=>{const parsed=new URL(url,location.href);if(!['http:','https:','mailto:'].includes(parsed.protocol))return null;return coriloOpenWindow(parsed.href,target||'_blank','noopener,noreferrer');};

let coriloReady = false, coriloSaving = null, coriloNavigation = Promise.resolve(), coriloReloading = null;
let coriloNavigating = false, coriloPaused = false, coriloChatAttempt = null, coriloCopying = false;
let coriloPendingOpen = null, coriloHandlingOpen = false;
const coriloBlocked = new Map();
const coriloControls = document.createElement('div');
coriloControls.innerHTML = '<div id="corilo-empty" hidden><p>还没有笔记</p><small id="corilo-empty-example"></small><button id="corilo-empty-new">新建笔记</button></div>';
document.body.append(...coriloControls.children);
const coriloPanel = document.createElement('aside');
coriloPanel.id = 'corilo-workspace-alert';
coriloPanel.innerHTML = '<div id="corilo-error" role="alert"></div><div id="corilo-resolution" hidden><button id="corilo-verify">核对文件</button><button id="corilo-copy">保存副本</button><button id="corilo-retry">重试保存</button></div><div id="corilo-latest" hidden><textarea aria-label="文件最新内容" readonly></textarea><button id="corilo-adopt">采用文件内容</button></div>';
const $c = id => document.getElementById(id);
$c('editor-container').append(coriloPanel);
const coriloLabels = {
  'corilo-empty-example': '例如，新建一篇「阅读摘录」，把想回看的段落记在一起。',
  'corilo-empty-new': '新建笔记', 'corilo-verify': '核对文件', 'corilo-copy': '保存副本',
  'corilo-retry': '重试保存', 'corilo-adopt': '采用文件内容',
};
function coriloTranslate() {
  for (const [id, label] of Object.entries(coriloLabels)) $c(id).textContent=coriloNotesUI.t(label);
  $c('open-sidebar').setAttribute('aria-label',coriloNotesUI.t('打开文件列表'));
  $c('corilo-empty').querySelector('p').textContent=coriloNotesUI.t('还没有笔记');
  $c('corilo-latest').querySelector('textarea').setAttribute('aria-label',coriloNotesUI.t('文件最新内容'));
  $c('corilo-error').textContent=coriloNotesUI.t($c('corilo-error').textContent);
}
coriloTranslate();
coriloNotesUI.subscribe(coriloTranslate);
function coriloApplyTheme(dark) {
  const isDark = Boolean(dark);
  document.documentElement.toggleAttribute('data-ds-dark-theme', isDark);
  document.body.toggleAttribute('data-ds-dark-theme', isDark);
  document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';
}
try {
  if (parent !== window && parent.document?.body) {
    coriloApplyTheme(parent.document.body.hasAttribute('data-ds-dark-theme'));
  }
} catch {}
function coriloNormalizeOpenPath(rawPath) {
  if (typeof rawPath !== 'string') return '';
  const trimmed = rawPath.trim().replace(/^\/+/, '');
  return trimmed ? '/' + trimmed : '';
}
async function coriloOpenTarget(rawPath, line) {
  const targetPath = coriloNormalizeOpenPath(rawPath);
  if (!targetPath) return;
  if (!coriloReady) {
    coriloPendingOpen = { path: targetPath, line };
    return;
  }
  coriloPendingOpen = null;
  coriloHandlingOpen = true;
  try {
    await coriloNavigation;
    if (coriloReloading) await coriloReloading;
    if (!getMemFile(targetPath)) {
      files = await loadLocalFiles(coriloRoot);
      await renderSidebar();
    }
    if (!getMemFile(targetPath)) return;
    await openFile(targetPath, false, 'editor-textarea');
    if (editor?.path === targetPath && Number.isInteger(line) && line >= 1) {
      const targetLine = Math.min(Math.max(0, line - 1), Math.max(0, editor.lineCount() - 1));
      editor.setCursor({ line: targetLine, ch: 0 });
      editor.scrollIntoView({ line: targetLine, ch: 0 }, 80);
      coriloRememberPosition();
    }
    editor?.focus?.();
  } finally {
    coriloHandlingOpen = false;
  }
}
window.addEventListener('message',event=>{
  if(event.source!==parent||event.origin!==location.origin)return;
  if(event.data?.type==='corilo-workspace-locale'&&typeof event.data.locale==='string')coriloNotesUI.setLocale(event.data.locale);
  if(event.data?.type==='corilo-workspace-theme')coriloApplyTheme(event.data.dark);
  if(event.data?.type==='corilo-workspace-open')void coriloOpenTarget(event.data.path,event.data.line).catch(coriloError);
});

const dirty = () => [editor, editor2].some(cm => cm?.path && !cm.isClean()) || Boolean(coriloSaving) || Boolean(chatInput?.value);
function report() { parent.postMessage({type:'corilo-workspace-state',dirty:dirty()||coriloBlocked.size>0||Boolean(coriloUnknownWrite)},location.origin); }
// A second pane can still have focus while the first one's save fails.
// Keep the warning and the recovery actions attached to the affected note.
let coriloErrorEditor = null;
function coriloError(error, cm = currentEditor) {
    if (coriloBlocked.size) [cm, error] = coriloBlocked.entries().next().value;
    if (cm !== coriloErrorEditor) $c('corilo-latest').hidden = true;
    coriloErrorEditor = cm;
    const pane = $c(cm === editor2 && cm?.path ? 'editor2-container' : 'editor-container');
    if (coriloPanel.parentElement !== pane) pane.append(coriloPanel);
    $c('corilo-error').textContent = coriloNotesUI.t(error?.message || String(error));
    $c('corilo-resolution').hidden = !cm?.path;
    $c('corilo-copy').hidden = isChat;
    $c('corilo-verify').hidden = isChat && !coriloUnknownWrite;
    $c('corilo-retry').hidden = isChat || Boolean(error?.unknown) || error?.status === 409;
    report();
}
function coriloSaved() {
    if (!coriloBlocked.size && !coriloUnknownWrite) { coriloErrorEditor = null; $c('corilo-error').textContent = ''; $c('corilo-resolution').hidden = true; $c('corilo-latest').hidden = true; }
    report();
}
const coriloBody = text => { const line = text.split('\n')[0];return line.startsWith('# ')?text.slice(line.length+(text.includes('\n')?1:0)):text; };
const plainText = cm => coriloBody(cm.getValue());
function coriloCheckSaved() {
    if ([editor, editor2].some(cm => cm?.path && !cm.isClean())) throw new Error(coriloNotesUI.t("保存期间有新输入，请保存后再操作"));
}
syncCurrentFile = async (explicit = false) => {
    if (!coriloReady || coriloPaused) return;
    if (coriloSaving) { await coriloSaving; coriloCheckSaved(); return; }
    coriloSaving = (async () => {
        for (const cm of [editor, editor2]) {
            if (!cm?.path) continue;
            if (cm.state.coriloComposing) throw new Error(coriloNotesUI.t("请等待输入法组字结束后再操作"));
            if (cm.isClean()) continue;
            const blocked = coriloBlocked.get(cm);
            if (blocked && (!explicit || blocked.unknown || blocked.status === 409)) throw blocked;
            const snapshot = cm.getValue(), generation = cm.changeGeneration(), oldPath = cm.path, handle = cm.coriloFileHandle;
            if (!handle) throw new Error(coriloNotesUI.t("文件句柄不存在，当前输入仍保留"));
            const header = snapshot.split('\n')[0], newPath = joinPath(toDirPath(oldPath), fromHeaderToFilename(header));
            try {
                const writer = await handle.createWritable(); await writer.write(coriloBody(snapshot)); await writer.close();
                if (header.startsWith('# ') && newPath !== oldPath) {
                    cm.coriloRename={from:oldPath,to:newPath};
                    await coriloJSON('/api/fs/rename', {from:oldPath,to:newPath,expected:handle.etag});
                    cm.coriloRename=null;
                    const old = getMemFile(oldPath);removeMemFile(oldPath);addMemFile(newPath,{...old,path:newPath,handle:await getFileHandle(newPath)});
                    cm.path=newPath;handle.path=newPath;handle.name=toFilename(newPath);if (cm === editor) coriloRememberPosition();await renderSidebar();
                }
                coriloBlocked.delete(cm);
                if(cm.isClean(generation))cm.markClean();
            } catch(error) {coriloBlocked.set(cm,error);coriloError(error,cm);throw error;}
        }
    })();
    try { await coriloSaving; coriloCheckSaved(); } finally { coriloSaving=null; coriloSaved(); }
};
// Every upstream path that would open the capture page (start-up, the idle
// timer, keyboard shortcuts, deleting the open note) keeps or opens a note.
// Only the main pane owns the library's reading position.
const coriloPositionKey = () => 'corilo-notes-position:' + coriloWorkspaceId;
let coriloPositionTimer;
function coriloRememberPosition() {
    clearTimeout(coriloPositionTimer);
    if (!coriloWorkspaceId || !editor?.coriloFileHandle || coriloNavigating || !editor.path) return;
    const position = { path: editor.path, cursor: editor.getCursor(), top: editor.getScrollInfo().top };
    try { localStorage.setItem(coriloPositionKey(), JSON.stringify(position)); } catch {}
}
function coriloQueuePosition() {
    clearTimeout(coriloPositionTimer);
    coriloPositionTimer = setTimeout(coriloRememberPosition, 120);
}
window.addEventListener('pagehide', coriloRememberPosition);
document.addEventListener('visibilitychange', () => {
    if (document.hidden) coriloRememberPosition();
});
function coriloNotes(){
    const out=[];const walk=tree=>{for(const entry of Object.values(tree||{})){
        if(entry?.isFile){if(entry.path.endsWith('.md')&&entry.path!==CHAT_PATH)out.push(entry);}
        else if(entry&&typeof entry==='object')walk(entry);
    }};walk(files);return out;
}
async function coriloOpenDefault(){
    const notes=coriloNotes();
    let position, last;
    try {
        position = JSON.parse(localStorage.getItem(coriloPositionKey()));
        last = position?.path ?? localStorage.getItem('corilo-notes-last');
    } catch {}
    const target=notes.find(note=>note.path===last)||notes.sort((a,b)=>(b.lastModified||0)-(a.lastModified||0))[0];
    $c('corilo-empty').hidden=Boolean(target);
    if (!target) return;
    await openFile(target.path);
    if (position?.path === editor.path && Number.isInteger(position.cursor?.line) && Number.isInteger(position.cursor.ch)) {
        editor.setCursor(position.cursor);
        if (Number.isFinite(position.top)) editor.scrollTo(null, position.top);
        coriloRememberPosition();
    }
}
openChat = async () => {
    await syncCurrentFile();
    if(editor.path&&editor.path!==CHAT_PATH&&getMemFile(editor.path))return;
    await coriloOpenDefault();report();
};
openChatModal = async () => {};
toggleChatModal = () => {};
const upstreamNewFile = newFile;
newFile = async (parentDir = '/inbox') => {
    await upstreamNewFile(parentDir);
    if (coriloPhone.matches && document.body.classList.contains('sidebar-open')) toggleSidebar();
    // Select the placeholder title so typing names the note right away.
    const line=editor.getLine(0)||'';
    if(line.startsWith('# '))editor.setSelection({line:0,ch:line.length},{line:0,ch:2});
    editor.focus();
};
// Files.md creates a fresh editor when switching files. Attach the same
// draft and IME guards to each instance, including the split pane.
function coriloBindEditor(cm) {
    if (cm.state.coriloBound) return;
    cm.state.coriloBound = true;
    cm.on('change', report);
    cm.getInputField().addEventListener('compositionstart', () => { cm.state.coriloComposing = true; });
    cm.getInputField().addEventListener('compositionend', () => {
        cm.state.coriloComposing = false;
        if (cm.state.coriloPendingLayout) coriloLayout(cm);
    });
    const save = () => syncCurrentFile(true).catch(coriloError);
    cm.addKeyMap({'Ctrl-S': save, 'Cmd-S': save});
}
function coriloLayout(cm) {
    if (!cm || cm.state.coriloPendingLayout === 'queued') return;
    cm.state.coriloPendingLayout = 'queued';
    requestAnimationFrame(() => {
        cm.state.coriloPendingLayout = cm.state.coriloComposing;
        if (!cm.state.coriloComposing && cm.getWrapperElement().offsetWidth) cm.refresh();
    });
}
const coriloPaneObserver = new ResizeObserver(entries => {
    for (const {target, contentRect} of entries) {
        if (contentRect.width && contentRect.height) coriloLayout(target.id === 'editor-container' ? editor : editor2);
    }
});
// A split can be closed with Esc before its next autosave. Keep it open
// through the write and leave it editable on conflict or a newer keystroke.
const coriloCloseSplit = hideEditor2;
hideEditor2 = () => {
    const cm = editor2;
    if (!cm?.path || (cm.isClean() && !cm.state.coriloComposing)) return coriloCloseSplit();
    syncCurrentFile().then(() => {
        if (cm === editor2 && cm.isClean()) coriloCloseSplit();
    }).catch(coriloError);
};
const upstreamOpenFile = openFile;
openFile = (...args) => {
    const task = coriloNavigation.then(async()=>{
        await syncCurrentFile();coriloNavigating=true;
        for(const cm of [editor,editor2])cm?.setOption('readOnly',true);
        try {
            await upstreamOpenFile(...args);
            const cm=args[2]==='editor2-textarea'?editor2:editor;
            const loaded=getMemFile(cm.path)?.handle;
            if (!loaded || cm.path !== args[0]) return;
            coriloBindEditor(cm);
            cm.coriloFileHandle=new CoriloFile(cm.path);
            cm.coriloFileHandle.etag=loaded.etag;
            $c('corilo-empty').hidden=true;
            if (cm === editor) {
                if (!editor.coriloTracksPosition) {
                    editor.on('cursorActivity', coriloQueuePosition);
                    editor.on('scroll', coriloQueuePosition);
                    editor.coriloTracksPosition = true;
                }
                coriloQueuePosition();
            }
        }finally{coriloNavigating=false;for(const cm of [editor,editor2])cm?.setOption('readOnly',Boolean(coriloReloading));report();}
    });
    coriloNavigation=task.catch(()=>{});return task;
};
async function coriloReload() {
    if(!coriloReady || coriloReloading || coriloNavigating || coriloSaving || dirty() || coriloBlocked.size)return;
    coriloReloading=(async()=>{
        await coriloNavigation;
        for(const cm of [editor,editor2])cm?.setOption('readOnly',true);
        files=await loadLocalFiles(coriloRoot);await renderSidebar();
        for(const [cm,element] of [[editor,'editor-textarea'],[editor2,'editor2-textarea']]){
            if(cm.path&&getMemFile(cm.path))await openFile(cm.path,false,element);
            else if(cm.path){cm.path=undefined;cm.setValue('');cm.markClean();}
        }
    })();
    try{await coriloReloading;}finally{coriloReloading=null;for(const cm of [editor,editor2])cm?.setOption('readOnly',coriloNavigating);report();}
}
// Track the pointer within the existing Files.md resize target.
const coriloDivider = document.querySelector('#sidebar .resize');
document.addEventListener('pointermove', event => {
    if (!coriloDivider || (!coriloDivider.contains(event.target) && !document.body.classList.contains('dragging'))) return;
    const top = coriloDivider.getBoundingClientRect().top;
    coriloDivider.style.setProperty('--corilo-divider-y', (event.clientY - top) + 'px');
});
// Files.md's search and move palettes each have one input. Keep Tab in
// that input. Arrow keys, Enter and Escape belong to Files.md.
for (const id of ['search', 'move']) {
    const palette = $c(id);
    const field = $c(id + '-input');
    palette.setAttribute('role', 'dialog');
    palette.setAttribute('aria-modal', 'true');
    const label = () => palette.setAttribute('aria-label', field.placeholder);
    label();
    new MutationObserver(label).observe(field, { attributes: true, attributeFilter: ['placeholder'] });
    palette.addEventListener('keydown', event => {
        if (event.isComposing || event.keyCode === 229) {
            event.stopImmediatePropagation();
            return;
        }
        if (event.key !== 'Tab') return;
        event.preventDefault();
        field.focus();
    }, true);
}

// Phones: tapping outside the file drawer, or opening a file, closes it.
const coriloPhone=matchMedia('(max-width:670px)');
const coriloToggleSidebar = toggleSidebar;
toggleSidebar = () => {
    coriloToggleSidebar();
    const open = document.body.classList.contains('sidebar-open');
    $c('open-sidebar').setAttribute('aria-expanded', String(open));
    coriloSyncDrawer();
    if (open && coriloPhone.matches) $c('new-file').focus();
};
function coriloSyncDrawer() {
    const modal = coriloPhone.matches && document.body.classList.contains('sidebar-open');
    const sidebar = $c('sidebar');
    if (modal) {
        sidebar.setAttribute('role', 'dialog');
        sidebar.setAttribute('aria-modal', 'true');
        sidebar.setAttribute('aria-label', coriloNotesUI.t('笔记列表'));
    } else {
        sidebar.removeAttribute('role');
        sidebar.removeAttribute('aria-modal');
        sidebar.removeAttribute('aria-label');
    }
}
coriloPhone.addEventListener('change', coriloSyncDrawer);
coriloNotesUI.subscribe(coriloSyncDrawer);
document.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229 || event.defaultPrevented ||
        !coriloPhone.matches || !document.body.classList.contains('sidebar-open') ||
        document.querySelector('.sidebar-ctx-menu') || $c('search').getClientRects().length ||
        $c('move').getClientRects().length) return;
    const sidebar = $c('sidebar');
    if (event.key === 'Tab') {
        const buttons = [...sidebar.querySelectorAll('button:not(:disabled),a[href],input:not(:disabled),[tabindex]')]
            .filter(el => el.tabIndex >= 0 && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
        const first = buttons[0], last = buttons.at(-1);
        if (first && (!sidebar.contains(event.target) || event.target === (event.shiftKey ? first : last))) {
            event.preventDefault();
            (event.shiftKey ? last : first).focus();
        }
        return;
    }
    if (event.key !== 'Escape' || !sidebar.contains(event.target)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    toggleSidebar();
    $c('open-sidebar').focus();
}, true);
const coriloScrim=document.createElement('div');coriloScrim.id='corilo-scrim';coriloScrim.setAttribute('aria-hidden','true');document.body.append(coriloScrim);
coriloScrim.onclick=()=>{
    if (!document.body.classList.contains('sidebar-open')) return;
    toggleSidebar();
    $c('open-sidebar').focus();
};
$c('close-sidebar').addEventListener('click', () => {
    if (coriloPhone.matches) $c('open-sidebar').focus();
});
async function coriloOpenFromTree(path) {
    await openFile(path);
    if (editor.path === path && coriloPhone.matches && document.body.classList.contains('sidebar-open')) toggleSidebar();
}
$c('corilo-empty-new').onclick=()=>newFile().catch(coriloError);
$c('corilo-retry').onclick=()=>syncCurrentFile(true).catch(coriloError);
$c('corilo-verify').onclick=async()=>{
    const cm=coriloErrorEditor;if(!cm?.path)return;
    try{
        if(coriloChatAttempt!==null&&coriloUnknownWrite){
            const request=coriloUnknownWrite.request;
            const result=await coriloJSON('/api/fs/read?path='+encodeURIComponent(request.path));
            const confirmed=result.data===request.data;
            if(!confirmed&&!confirm(coriloNotesUI.t("文件已有不同内容。放弃尚未确认的这次录入，保留文件现状？")))return;
            coriloUnknownWrite=null;if(chatInput.value===coriloChatAttempt)chatInput.value='';coriloChatAttempt=null;
            await renderMessages();coriloSaved();return;
        }
        let verifiedPath=cm.coriloFileHandle?.path||cm.path, result;
        if(cm.coriloRename){
            try{result=await coriloJSON('/api/fs/read?path='+encodeURIComponent(cm.coriloRename.to));verifiedPath=cm.coriloRename.to;}
            catch(error){if(error.status!==404)throw error;}
        }
        if(!result)result=await coriloJSON('/api/fs/read?path='+encodeURIComponent(verifiedPath));
        const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(coriloDecode(result.data));
        if(text===plainText(cm)){
            if(coriloUnknownWrite?.request.path===verifiedPath)coriloUnknownWrite=null;
            cm.coriloFileHandle.etag=result.etag;
            if(cm.coriloRename&&verifiedPath!==cm.coriloRename.to){
                const error=Object.assign(Error(coriloNotesUI.t("正文已核对，文件名尚未更新；可明确重试保存")),{status:400});coriloBlocked.set(cm,error);coriloError(error,cm);return;
            }
            cm.path=verifiedPath;cm.coriloFileHandle.path=verifiedPath;cm.coriloFileHandle.name=toFilename(verifiedPath);cm.coriloRename=null;
            if (cm === editor) coriloRememberPosition();
            coriloBlocked.delete(cm);cm.markClean();coriloSaved();
        }else{
            $c('corilo-latest').hidden=false;$c('corilo-latest').querySelector('textarea').value=text;
            $c('corilo-adopt').onclick=()=>{
                if(!confirm(coriloNotesUI.t("放弃当前输入，采用刚刚读取的文件内容？")))return;
                cm.path=verifiedPath;cm.coriloFileHandle.path=verifiedPath;cm.coriloFileHandle.name=toFilename(verifiedPath);cm.coriloRename=null;if(coriloUnknownWrite?.request.path===verifiedPath)coriloUnknownWrite=null;cm.setValue(toHeader(toFilename(cm.path))+'\n'+text);cm.coriloFileHandle.etag=result.etag;cm.markClean();coriloBlocked.delete(cm);coriloSaved();
            };
        }
    }catch(error){coriloError(error);}
};
$c('corilo-copy').onclick=async()=>{
    const cm=coriloErrorEditor;if(!cm?.path||coriloCopying)return;
    const generation=cm.changeGeneration(),wasReadOnly=cm.getOption('readOnly'),originalPath=cm.coriloFileHandle?.path||cm.path;coriloCopying=true;cm.setOption('readOnly',true);
    try{
        const copied=await coriloJSON('/api/fs/copy',{text:plainText(cm)});
        const result={value:copied};
        const file=await getFileHandle('/'+result.value.path);
        if(!cm.isClean(generation))throw Error(coriloNotesUI.t("副本已保存，但编辑器又有新输入，请继续核对或再次保存副本"));
        cm.path='/'+result.value.path;cm.coriloFileHandle=file;file.etag=result.value.version;if(coriloUnknownWrite?.request.path===originalPath)coriloUnknownWrite=null;
        cm.setValue(toHeader(toFilename(cm.path))+'\n'+result.value.text);cm.markClean();coriloBlocked.delete(cm);
        await coriloReload();
        await openFile(cm.path, true, cm === editor2 ? 'editor2-textarea' : 'editor-textarea');
        coriloSaved();
    }catch(error){coriloError(error);}
    finally{coriloCopying=false;cm.setOption('readOnly',wasReadOnly||coriloNavigating||Boolean(coriloReloading));}
};
init=async()=>{
    try {
        const response=await fetch('../identity',{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:'{}'});
        const result=await response.json();if(!result.ok||!result.value.workspaceId)throw Error(coriloNotesUI.t("工作区身份未确认"));coriloWorkspaceId=result.value.workspaceId;
        isMemFS=false;files=await loadLocalFiles(coriloRoot);initChat();chatInput.addEventListener('input',report);await renderSidebar();coriloReady=true;
        for (const id of ['editor-container', 'editor2-container']) coriloPaneObserver.observe($c(id));
        // The workspace opens on a queued deep-link target, else the last note read or most recently changed one.
        if (coriloPendingOpen) {
            const pending = coriloPendingOpen;
            coriloPendingOpen = null;
            await coriloOpenTarget(pending.path, pending.line);
            if (!editor?.path) await coriloOpenDefault();
        } else {
            await coriloOpenDefault();
        }
        coriloSaved();
        window.saver=setInterval(()=>{if(!coriloBlocked.size)syncCurrentFile().catch(coriloError);},1000);
    } catch(error) {
        coriloError(error);
    } finally {
        parent.postMessage({type:'corilo-workspace-opened'},location.origin);
    }
};
window.addEventListener('beforeunload',event=>{if(dirty()||coriloBlocked.size){event.preventDefault();event.returnValue='';}});
window.addEventListener('unhandledrejection',event=>{coriloError(event.reason);event.preventDefault();});
window.addEventListener('focus',()=>{if(!coriloPendingOpen&&!coriloHandlingOpen)coriloReload().catch(coriloError);});
window.addEventListener('blur',()=>syncCurrentFile().catch(coriloError));
window.addEventListener('message',event=>{if(event.source===parent&&event.origin===location.origin&&event.data?.type==='corilo-workspace-visible'&&!coriloPendingOpen&&!coriloHandlingOpen)void coriloReload().catch(coriloError);});
