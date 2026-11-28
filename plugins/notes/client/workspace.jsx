import { t, useLocale, ui } from './i18n.mjs';
import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { pendingDelay } from './mode-probe.mjs';

// Keep one iframe mounted for the plugin lifetime. Switching to a Harness
// conversation hides it without destroying drafts, split panes, or undo history.
export function createWorkspace(ctx) {
  const frame=document.createElement('iframe');frame.title=t("Corilo Files.md 工作区");
  frame.setAttribute('sandbox','allow-scripts allow-same-origin allow-downloads allow-modals allow-popups allow-popups-to-escape-sandbox');
  frame.style.cssText='position:fixed;border:0;display:none;visibility:hidden;z-index:2;background:transparent';
  let dirty=false, settled=false, observer, target;
  const listeners=new Set();
  const settle=()=>{
    if(settled)return;
    settled=true;
    frame.style.visibility='visible';
    for(const listener of listeners)listener();
  };
  const resize=()=>{if(!target)return;const rect=target.getBoundingClientRect();Object.assign(frame.style,{left:rect.left+'px',top:rect.top+'px',width:rect.width+'px',height:rect.height+'px'});};
  const message=event=>{
    if(event.source!==frame.contentWindow||event.origin!==location.origin)return;
    if(event.data?.type==='corilo-workspace-state')dirty=Boolean(event.data.dirty);
    if(event.data?.type==='corilo-workspace-opened')settle();
  };
  const guard=event=>{if(dirty){event.preventDefault();event.returnValue='';}};
  const syncLocale = () => { frame.title=t('Corilo Files.md 工作区');frame.contentWindow?.postMessage({type:'corilo-workspace-locale',locale:ui.getSnapshot()},location.origin); };
  const loaded=()=>{
    syncLocale();
    // An HTTP error page or a failed adapter load cannot send the workspace message.
    if(frame.hasAttribute('src') && frame.contentDocument?.URL!=='about:blank'
      && !frame.contentDocument?.getElementById('corilo-workspace-alert'))settle();
  };
  ctx.effect(()=>{
    const unsubscribe=ui.subscribe(syncLocale);frame.addEventListener('load',loaded);
    document.body.append(frame);window.addEventListener('message',message);window.addEventListener('beforeunload',guard);window.addEventListener('resize',resize);
    return()=>{unsubscribe();frame.removeEventListener('load',loaded);observer?.disconnect();frame.remove();window.removeEventListener('message',message);window.removeEventListener('beforeunload',guard);window.removeEventListener('resize',resize);};
  });
  return {
    snapshot:()=>settled,
    subscribe(listener){listeners.add(listener);return()=>{listeners.delete(listener);};},
    attach(element){target=element;if(!frame.src)frame.src='api/corilo-notes/workspace/index.html';frame.style.display='block';resize();observer=new ResizeObserver(resize);observer.observe(element);frame.contentWindow?.postMessage({type:'corilo-workspace-visible'},location.origin);return()=>{observer.disconnect();target=null;frame.style.display='none';};},
  };
}
function Pending() {
  const [show,setShow]=useState(false);
  useEffect(()=>{const timer=setTimeout(()=>setShow(true),pendingDelay);return()=>clearTimeout(timer);},[]);
  return show ? <div className="corilo-notes corilo-notes-pending"><p role="status">{t("正在打开工作区…")}</p></div> : null;
}
export function WorkspaceEntry({classic:Classic,workspace,probe,...props}) {
  useLocale();
  const {value:mode,error}=useSyncExternalStore(probe.subscribe,probe.snapshot);
  useEffect(()=>{probe.refresh();},[probe]);
  if(error)return <section role="alert">{error}<button onClick={()=>probe.refresh()}>{t("重新连接")}</button></section>;
  if(mode==='classic')return <Classic {...props}/>;
  return <WorkspacePage workspace={workspace} enabled={mode==='filesmd'}/>;
}
function WorkspacePage({workspace,enabled}) {
  useLocale();
  const root=useRef(null);
  const settled=useSyncExternalStore(workspace.subscribe,workspace.snapshot);
  useEffect(()=>{if(enabled)return workspace.attach(root.current);},[workspace,enabled]);
  return <section ref={root} aria-label={t("Corilo 工作区")} style={{width:'100%',height:'100%',minHeight:240,paddingTop:'var(--dsh-frame-top-clearance,0px)'}}>
    {!settled && <Pending/>}
  </section>;
}
