import { t, bindLocale } from './i18n.mjs';
import React from 'react';
import { createWorkspace, WorkspaceEntry } from './workspace.jsx';
import { registerNativeIntegrations } from './native-integrations.jsx';

function NotesIcon() { return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="5" y="3" width="15" height="18" rx="2"/><path d="M3 7h4M3 12h4M3 17h4M10 8h6M10 12h6"/></svg>; }
export const inject = ['slots', 'connection', 'layout', 'locale', 'theme'];
export function apply(ctx) {
  bindLocale(ctx);
  const workspace = createWorkspace(ctx);
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'corilo-notes', inject: () => ({ workspace }) }, WorkspaceEntry));
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: 'corilo-notes', order: 5, label: () => t("笔记") }, NotesIcon));
  registerNativeIntegrations(ctx);
}
