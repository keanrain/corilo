import { t, useLocale, ui } from './i18n.mjs';
import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
// Loading text appears only when waiting lasts longer than this.
const pendingDelay = 400;

// Keep one iframe mounted for the plugin lifetime. Switching to a Harness
// conversation hides it without destroying drafts, split panes, or undo history.
const workspaces = new WeakMap();
let activeWorkspace = null;

export function openNoteInWorkspace(ctx, path, line) {
  if (typeof path !== 'string' || !path.trim()) return false;
  const instance = (ctx ? workspaces.get(ctx) : null) ?? activeWorkspace;
  const layout = ctx?.get?.('layout');
  const hasSelectPanel = typeof layout?.selectPanel === 'function';
  instance?.open(path.trim(), line, !hasSelectPanel);
  layout?.selectPanel?.('corilo-notes');
  return Boolean(instance);
}

export function createWorkspace(ctx) {
  const frame=document.createElement('iframe');frame.title=t("Corilo 笔记库");
  frame.setAttribute('sandbox','allow-scripts allow-same-origin allow-downloads allow-modals allow-popups allow-popups-to-escape-sandbox');
  frame.style.cssText='position:fixed;border:0;display:none;visibility:hidden;z-index:2;background:transparent';
  let dirty=false, settled=false, frameLoaded=false, observer, target, pendingOpen=null;
  const listeners=new Set();
  const flushPendingOpen=()=>{
    if((!settled&&!frameLoaded)||!pendingOpen)return;
    const next=pendingOpen;
    pendingOpen=null;
    frame.contentWindow?.postMessage({
      type:'corilo-workspace-open',
      path:next.path,
      ...(Number.isInteger(next.line)&&next.line>=1?{line:next.line}:{}),
    },location.origin);
  };
  const settle=()=>{
    if(settled)return;
    settled=true;
    frame.style.visibility='visible';
    flushPendingOpen();
    for(const listener of listeners)listener();
  };
  const resize=()=>{
    if (!target) return;
    // The retained iframe lives on document.body. Follow the section's content
    // box, excluding the desktop window controls reserved by Harness.
    const rect=target.getBoundingClientRect();
    const inset=parseFloat(getComputedStyle(target).paddingTop) || 0;
    Object.assign(frame.style, {
      left:rect.left+'px', top:(rect.top+inset)+'px',
      width:rect.width+'px', height:Math.max(0,rect.height-inset)+'px',
    });
  };
  const message=event=>{
    if(event.source!==frame.contentWindow||event.origin!==location.origin)return;
    if(event.data?.type==='corilo-workspace-state')dirty=Boolean(event.data.dirty);
    if(event.data?.type==='corilo-workspace-opened')settle();
  };
  const guard=event=>{if(dirty){event.preventDefault();event.returnValue='';}};
  const syncLocale = () => { frame.title=t('Corilo 笔记库');frame.contentWindow?.postMessage({type:'corilo-workspace-locale',locale:ui.getSnapshot()},location.origin); };
  const syncTheme = () => { frame.contentWindow?.postMessage({type:'corilo-workspace-theme',dark:document.body.hasAttribute('data-ds-dark-theme')},location.origin); };
  const loaded=()=>{
    syncLocale();
    syncTheme();
    // An HTTP error page or a failed adapter load cannot send the workspace message.
    if(frame.hasAttribute('src') && frame.contentDocument?.URL!=='about:blank'){
      frameLoaded=true;
      if(!frame.contentDocument?.getElementById('corilo-workspace-alert')){
        settle();
      }else if(pendingOpen){
        flushPendingOpen();
      }
    }
  };
  const onExternalOpen=event=>{
    const detail=event?.detail;
    if(!detail||typeof detail.path!=='string'||!detail.path.trim())return;
    openNoteInWorkspace(ctx,detail.path,detail.line);
  };
  const handle={
    snapshot:()=>settled,
    subscribe(listener){listeners.add(listener);return()=>{listeners.delete(listener);};},
    open(path,line,immediateIfSettled=false){
      pendingOpen={path,line};
      if((settled||frameLoaded)&&(target||immediateIfSettled))flushPendingOpen();
    },
    attach(element){
      target=element;
      if(!frame.src)frame.src='api/corilo-notes/workspace/index.html';
      frame.style.display='block';
      resize();
      observer=new ResizeObserver(resize);
      observer.observe(element);
      syncTheme();
      if(pendingOpen){
        if(settled||frameLoaded)flushPendingOpen();
      }else{
        frame.contentWindow?.postMessage({type:'corilo-workspace-visible'},location.origin);
      }
      return()=>{observer.disconnect();target=null;frame.style.display='none';};
    },
  };
  workspaces.set(ctx,handle);
  activeWorkspace=handle;
  ctx.effect(()=>{
    const unsubscribe=ui.subscribe(syncLocale);frame.addEventListener('load',loaded);
    const themeObserver=new MutationObserver(syncTheme);
    themeObserver.observe(document.body,{attributes:true,attributeFilter:['data-ds-dark-theme']});
    document.body.append(frame);window.addEventListener('message',message);window.addEventListener('beforeunload',guard);window.addEventListener('resize',resize);window.addEventListener('corilo-notes:open',onExternalOpen);
    return()=>{unsubscribe();themeObserver.disconnect();frame.removeEventListener('load',loaded);observer?.disconnect();frame.remove();window.removeEventListener('message',message);window.removeEventListener('beforeunload',guard);window.removeEventListener('resize',resize);window.removeEventListener('corilo-notes:open',onExternalOpen);workspaces.delete(ctx);if(activeWorkspace===handle)activeWorkspace=null;};
  });
  return handle;
}
function Pending() {
  const [show,setShow]=useState(false);
  useEffect(()=>{const timer=setTimeout(()=>setShow(true),pendingDelay);return()=>clearTimeout(timer);},[]);
  return show ? <div className="corilo-notes-pending" style={{display:'grid',minHeight:240,placeItems:'center',opacity:.7,fontSize:13}}><p role="status" style={{margin:0}}>{t("正在打开笔记库…")}</p></div> : null;
}
export function WorkspaceEntry({workspace}) {
  useLocale();
  const root=useRef(null);
  const settled=useSyncExternalStore(workspace.subscribe,workspace.snapshot);
  useEffect(()=>workspace.attach(root.current),[workspace]);
  return <section ref={root} aria-label={t("笔记库面板")} style={{width:'100%',height:'100%',boxSizing:'border-box',minHeight:0,paddingTop:'var(--dsh-frame-top-clearance,0px)'}}>
    {!settled && <Pending/>}
  </section>;
}
