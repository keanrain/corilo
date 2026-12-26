import { uiText, connectLocale, useTodosLocale } from './i18n.mjs';
import { Planner } from './planner.jsx';
import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { createIdentityProbe, loadIdentity, pendingDelay } from './identity-probe.mjs';
import { createTodosRootController, registerNativeIntegrations } from './native-integrations.jsx';
import nativeStyles from './native-integrations.css';
import tokens from '../../../design/forest.css';
import shadcnDsh from '../../../design/shadcn-dsh.css';

function Pending({ text }) {
  const [show, setShow] = useState(false);
  useEffect(() => { const timer = setTimeout(() => setShow(true), pendingDelay); return () => clearTimeout(timer); }, []);
  return <div className="corilo-planner"><p className="corilo-todos-pending" role="status">{show ? text : ''}</p></div>;
}
function PlannerPanel({ probe, controller, openSettings }) {
  useTodosLocale();
  const { value: identity, error } = useSyncExternalStore(probe.subscribe, probe.snapshot);
  useEffect(() => { probe.refresh(); }, [probe]);
  if (error) return <p role="alert">{uiText(error)}</p>;
  if (!identity) return <Pending text={uiText("正在连接任务服务…")}/>;
  return <Planner identity={identity} controller={controller} openSettings={openSettings}/>;
}
function TodoIcon() { return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="m8 12 3 3 5-6"/></svg>; }
export const inject = ['slots', 'connection', 'locale'];
export function apply(ctx) {
  ctx.effect(() => connectLocale(ctx.locale));
  // Ask early so the first visit usually renders without a loading line.
  const probe = createIdentityProbe(loadIdentity);
  probe.refresh();
  const controller = createTodosRootController(ctx, probe);
  ctx.effect(() => () => controller.dispose());
  ctx.effect(() => {
    const sheet = document.createElement('style');
    sheet.textContent = `${tokens}\n${shadcnDsh}\n${nativeStyles}`;
    document.head.append(sheet);
    return () => sheet.remove();
  });
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: 'corilo-todos',
    inject() {
      const navigation = ctx.get('settingsNavigation');
      return { probe, controller, openSettings: navigation && (() => navigation.open({ section: 'corilo-todos' })) };
    },
  }, PlannerPanel));
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: 'corilo-todos', order: 6, label: () => uiText('待办') }, TodoIcon));
  registerNativeIntegrations(ctx, controller);
}
