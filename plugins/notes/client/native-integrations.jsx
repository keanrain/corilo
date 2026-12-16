import React, { useEffect, useRef, useState } from 'react';
import { t, useLocale } from './i18n.mjs';
import { openNoteInWorkspace } from './workspace.jsx';

const NOTE_PREVIEW_ID = 'corilo-note-preview';
const MAX_NOTE_BYTES = 1024 * 1024;
const MAX_SERIALIZE_BYTES = 32 * 1024;
const MARKDOWN_RE = /\.(md|markdown)$/i;
const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;
const WORKSPACE_SWITCHED_MSG = '工作区已切换，请重新加载页面';

function utf8ToBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(binary);
}

function base64ToUtf8(encoded) {
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
}

function formatTimestamp(date = new Date()) {
  const pad = value => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function sanitizeMarkdownName(rawPath) {
  const rawBase = String(rawPath || '').split(/[\\/]/).pop() || '';
  const stripped = rawBase
    .replace(/[\x00-\x1f<>:"|?*/\\]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '');
  let stem = stripped.replace(/\.(md|markdown|txt)$/i, '').replace(/[. ]+$/, '');
  if (!stem || stem.startsWith('.') || WINDOWS_RESERVED_RE.test(stem)) {
    stem = stem && !stem.startsWith('.') ? `note-${stem}` : 'Note';
  }
  while (new TextEncoder().encode(`${stem}.md`).byteLength > 200 && stem.length > 1) {
    stem = stem.slice(0, -1);
  }
  return `${stem}.md`;
}

function createWorkspaceClient() {
  let cachedWorkspaceId = null;
  let pendingIdentity = null;

  async function fetchIdentity() {
    if (pendingIdentity) return pendingIdentity;
    pendingIdentity = (async () => {
      const url = new URL('api/corilo-notes/identity', document.baseURI);
      const response = await fetch(url, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      if (!response.ok) throw Object.assign(new Error('Identity request failed'), { status: response.status });
      const result = await response.json();
      if (!result?.ok || !result.value?.workspaceId) {
        throw Object.assign(new Error('Workspace identity unavailable'), { status: 503 });
      }
      cachedWorkspaceId = result.value.workspaceId;
      return cachedWorkspaceId;
    })();
    try {
      return await pendingIdentity;
    } finally {
      pendingIdentity = null;
    }
  }

  async function getWorkspaceId(signal, forceRefresh = false) {
    if (!forceRefresh && cachedWorkspaceId) return cachedWorkspaceId;
    const id = await fetchIdentity();
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    return id;
  }

  async function fsCall(payload, signal, allowRefresh = true) {
    const workspaceId = await getWorkspaceId(signal);
    const url = new URL('api/corilo-notes/workspace/fs', document.baseURI);
    const response = await fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'content-type': 'application/json',
        'x-corilo-workspace-id': workspaceId,
      },
      body: JSON.stringify(payload),
      signal,
    });
    if (!response.ok) throw Object.assign(new Error('Workspace request failed'), { status: response.status });
    const result = await response.json();
    if (!result || typeof result.ok !== 'boolean') {
      throw Object.assign(new Error('Invalid workspace response'), { status: 503 });
    }
    if (!result.ok) {
      const err = result.error || {};
      if (allowRefresh && err.status === 409 && err.message === WORKSPACE_SWITCHED_MSG) {
        await getWorkspaceId(signal, true);
        return fsCall(payload, signal, false);
      }
      throw Object.assign(new Error(err.message || 'Workspace request failed'), {
        status: err.status ?? 503,
        occupied: Boolean(err.occupied),
        committed: Boolean(err.committed),
      });
    }
    return result.value;
  }

  async function browse(dirPath = '', signal) {
    return fsCall({ method: 'browse', path: dirPath }, signal);
  }

  async function readNote(notePath, signal) {
    const file = await fsCall({ method: 'read', path: notePath }, signal);
    return {
      text: base64ToUtf8(file.data),
      etag: file.etag,
      lastModified: file.lastModified,
    };
  }

  async function listRecentNotes(signal, limit = 30) {
    const rootEntries = await browse('', signal);
    const notes = [];
    const dirs = [];
    for (const entry of rootEntries) {
      if (entry.kind === 'directory') {
        dirs.push(entry.name);
      } else if (entry.kind === 'file' && MARKDOWN_RE.test(entry.name) && entry.name !== 'Chat.md') {
        notes.push({ path: entry.name, name: entry.name, parent: '', lastModified: entry.lastModified || 0 });
      }
    }
    const boundedDirs = dirs.slice(0, 12);
    const childListings = await Promise.all(
      boundedDirs.map(dir => browse(dir, signal).then(list => ({ dir, list })).catch(() => ({ dir, list: [] }))),
    );
    for (const { dir, list } of childListings) {
      for (const entry of list) {
        if (entry.kind === 'file' && MARKDOWN_RE.test(entry.name)) {
          notes.push({
            path: `${dir}/${entry.name}`,
            name: entry.name,
            parent: dir,
            lastModified: entry.lastModified || 0,
          });
        }
      }
    }
    notes.sort((a, b) => (b.lastModified - a.lastModified) || a.path.localeCompare(b.path));
    return notes.slice(0, limit);
  }

  async function appendToLater(entryLine, signal) {
    const target = 'Later.md';
    for (let attempt = 0; attempt < 5; attempt++) {
      let existing = null;
      try {
        existing = await readNote(target, signal);
      } catch (error) {
        if (error?.status !== 404) throw error;
      }
      if (!existing) {
        try {
          await fsCall({ method: 'namedCopy', name: target, text: `${entryLine}\n` }, signal);
          return target;
        } catch (error) {
          if (error?.status === 409 && attempt < 4) continue;
          throw error;
        }
      }
      const nextText = existing.text.length === 0
        ? `${entryLine}\n`
        : existing.text.endsWith('\n')
          ? `${existing.text}${entryLine}\n`
          : `${existing.text}\n${entryLine}\n`;
      try {
        await fsCall({
          method: 'write',
          path: target,
          data: utf8ToBase64(nextText),
          expected: existing.etag,
        }, signal);
        return target;
      } catch (error) {
        if (error?.status === 409 && attempt < 4) continue;
        throw error;
      }
    }
    throw Object.assign(new Error(t('selection.saveFailed')), { status: 409 });
  }

  async function saveNamedCopy(filePath, text, signal) {
    const base = sanitizeMarkdownName(filePath);
    const stem = base.slice(0, -3);
    for (let index = 1; index <= 20; index++) {
      const candidate = index === 1 ? base : `${stem} (${index}).md`;
      try {
        const result = await fsCall({ method: 'namedCopy', name: candidate, text }, signal);
        return result.path || candidate;
      } catch (error) {
        if (error?.status === 409 && index < 20) continue;
        throw error;
      }
    }
    throw Object.assign(new Error(t('menu.saveToNotesFailed')), { status: 409 });
  }

  return { browse, readNote, listRecentNotes, appendToLater, saveNamedCopy };
}

function optionalInject(ctx, services, callback) {
  try {
    ctx.inject(services, scope => {
      try { callback(scope); } catch {}
    })?.catch?.(() => {});
  } catch {}
}

function NoteSmallIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true" style={{ flexShrink: 0, marginRight: 4, verticalAlign: 'middle' }}>
      <rect x="5" y="3" width="15" height="18" rx="2" />
      <path d="M9 8h7M9 12h7M9 16h4" />
    </svg>
  );
}

function createNotePreviewComponents(ctx, api) {
  function NotePreviewTitle({ useTabInfo }) {
    useLocale();
    const info = useTabInfo();
    const notePath = info?.tab?.navigation?.params?.path;
    const label = typeof notePath === 'string' && notePath ? notePath.split('/').pop() : t('preview.title');
    return (
      <span style={{ display: 'inline-flex', alignItems: 'center' }}>
        <NoteSmallIcon />
        <span>{label}</span>
      </span>
    );
  }

  function NotePreviewBody({ useTabInfo }) {
    useLocale();
    const info = useTabInfo();
    const params = info?.tab?.navigation?.params;
    const revision = info?.tab?.navigation?.revision ?? 0;
    const notePath = typeof params?.path === 'string' ? params.path : '';
    const highlightLine = Number.isInteger(params?.line) && params.line >= 1 ? params.line : null;
    const [state, setState] = useState({ status: 'loading', text: '', error: '' });
    const highlightRef = useRef(null);

    useEffect(() => {
      if (!notePath) {
        setState({ status: 'error', text: '', error: t('preview.loadFailed') });
        return;
      }
      const controller = new AbortController();
      setState({ status: 'loading', text: '', error: '' });
      api.readNote(notePath, controller.signal)
        .then(({ text }) => {
          if (!controller.signal.aborted) setState({ status: 'ready', text, error: '' });
        })
        .catch(error => {
          if (!controller.signal.aborted) {
            setState({ status: 'error', text: '', error: error?.message || t('preview.loadFailed') });
          }
        });
      return () => controller.abort();
    }, [notePath, revision]);

    useEffect(() => {
      if (state.status === 'ready' && highlightLine && highlightRef.current) {
        highlightRef.current.scrollIntoView({ block: 'center' });
      }
    }, [state.status, highlightLine, notePath, revision]);

    const lines = state.status === 'ready' ? state.text.split(/\r?\n/) : [];

    return (
      <section
        aria-label={t('preview.title')}
        data-corilo-note-preview=""
        style={{
          display: 'flex',
          flexDirection: 'column',
          height: '100%',
          minHeight: 0,
          overflow: 'hidden',
          color: 'var(--ds-text-primary, inherit)',
          fontSize: 13,
        }}
      >
        <header
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            padding: '10px 14px',
            borderBottom: '1px solid var(--ds-border-color, rgba(128,128,128,0.2))',
            flexShrink: 0,
          }}
        >
          <span
            title={notePath}
            style={{
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              fontFamily: 'var(--ds-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)',
              fontSize: 12,
              opacity: 0.85,
            }}
          >
            {notePath}
          </span>
          <button
            type="button"
            disabled={!notePath}
            onClick={() => openNoteInWorkspace(ctx, notePath, highlightLine ?? undefined)}
            style={{
              flexShrink: 0,
              padding: '4px 10px',
              borderRadius: 6,
              border: '1px solid var(--ds-border-color, rgba(128,128,128,0.3))',
              background: 'var(--ds-bg-secondary, rgba(128,128,128,0.08))',
              color: 'inherit',
              fontSize: 12,
              cursor: notePath ? 'pointer' : 'default',
            }}
          >
            {t('preview.openInNotes')}
          </button>
        </header>
        <div style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: '14px 16px' }}>
          {state.status === 'loading' && <p role="status" style={{ margin: 0, opacity: 0.7 }}>{t('preview.loading')}</p>}
          {state.status === 'error' && <p role="alert" style={{ margin: 0, color: 'var(--ds-color-danger, #c62828)' }}>{state.error}</p>}
          {state.status === 'ready' && !state.text && <p style={{ margin: 0, opacity: 0.65 }}>{t('preview.empty')}</p>}
          {state.status === 'ready' && state.text && (
            <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', lineHeight: 1.65 }}>
              {lines.map((lineText, index) => {
                const lineNumber = index + 1;
                const isTarget = highlightLine === lineNumber;
                return (
                  <div
                    key={lineNumber}
                    ref={isTarget ? highlightRef : undefined}
                    data-line={lineNumber}
                    style={isTarget ? {
                      background: 'var(--ds-bg-highlight, rgba(250, 204, 21, 0.22))',
                      borderRadius: 4,
                      padding: '1px 4px',
                      margin: '0 -4px',
                    } : undefined}
                  >
                    {lineText || '\u00A0'}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>
    );
  }

  return { NotePreviewTitle, NotePreviewBody };
}

function decodeUtf8TextBytes(rawBytes) {
  const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes || []);
  if (bytes.byteLength > MAX_NOTE_BYTES) {
    throw new Error(t('menu.fileTooLarge'));
  }
  if (bytes.includes(0)) {
    throw new Error(t('menu.binaryNotSupported'));
  }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new Error(t('menu.binaryNotSupported'));
  }
}

function formatMentionPrefix(dirPath) {
  if (!dirPath) return '@';
  return /\s/.test(dirPath) ? `@"${dirPath}/` : `@${dirPath}/`;
}

function buildTriggerCrumbs(query, drilled) {
  if (!drilled) return undefined;
  const slash = query.lastIndexOf('/');
  if (slash < 0) return undefined;
  const segments = query.slice(0, slash).split('/').filter(Boolean);
  if (segments.length === 0) return undefined;
  const crumbs = [
    {
      label: t('trigger.notesRoot'),
      value: JSON.stringify({ kind: 'directory', path: '', name: '' }),
    },
  ];
  for (let i = 0; i < segments.length; i++) {
    const dirPath = segments.slice(0, i + 1).join('/');
    crumbs.push({
      label: segments[i],
      value: JSON.stringify({ kind: 'directory', path: dirPath, name: segments[i] }),
      ...(i === segments.length - 1 ? { current: true } : {}),
    });
  }
  return crumbs;
}

function parseTriggerValue(value) {
  if (typeof value !== 'string') return null;
  try { return JSON.parse(value); } catch { return null; }
}

function SaveDocumentToNotesAction({ absolutePath, saveDocument }) {
  useLocale();
  const [busy, setBusy] = useState(false);
  if (!absolutePath) return null;
  return (
    <button
      type="button"
      disabled={busy}
      onClick={async () => {
        if (busy) return;
        setBusy(true);
        try {
          await saveDocument(absolutePath);
        } catch {
          // Notification is already emitted by saveDocument.
        } finally {
          setBusy(false);
        }
      }}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        height: 28,
        padding: '0 8px',
        borderRadius: 6,
        border: '1px solid var(--ds-border-color, rgba(128,128,128,0.25))',
        background: 'transparent',
        color: 'inherit',
        fontSize: 12,
        cursor: busy ? 'wait' : 'pointer',
        opacity: busy ? 0.6 : 1,
        whiteSpace: 'nowrap',
      }}
    >
      {t('document.saveToNotes')}
    </button>
  );
}

function SaveSelectionToNotesAction({ readText, clearSelection, dismiss, saveSelection }) {
  useLocale();
  return (
    <button
      type="button"
      onPointerDown={event => { event.preventDefault(); }}
      onClick={() => {
        const selected = readText();
        if (!selected || !selected.trim()) {
          dismiss();
          return;
        }
        clearSelection();
        dismiss();
        void saveSelection(selected.trim());
      }}
      style={{
        padding: '4px 8px',
        border: 0,
        borderRadius: 4,
        background: 'transparent',
        color: 'inherit',
        fontSize: 12,
        cursor: 'pointer',
        whiteSpace: 'nowrap',
      }}
    >
      {t('selection.saveToNotes')}
    </button>
  );
}

export function registerNativeIntegrations(ctx) {
  const api = createWorkspaceClient();
  let previewOpener = null;

  const openNoteInPreviewOrWorkspace = (notePath, line) => {
    if (previewOpener && previewOpener(notePath, line)) return true;
    openNoteInWorkspace(ctx, notePath, line);
    return true;
  };

  // 1. Right-Sidebar Notes Preview (sidebarRightTabs + sidebarRight)
  optionalInject(ctx, ['sidebarRightTabs', 'sidebarRight'], scope => {
    const { NotePreviewTitle, NotePreviewBody } = createNotePreviewComponents(ctx, api);
    scope.effect(() => scope.sidebarRightTabs.register({
      id: NOTE_PREVIEW_ID,
      kind: NOTE_PREVIEW_ID,
      title: () => t('preview.title'),
      keepMounted: false,
    }));
    scope.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
      name: 'sidebar.right.pane.tab',
      key: NOTE_PREVIEW_ID,
    }, NotePreviewBody)));
    scope.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
      name: 'sidebar.right.pane.tab.title',
      key: NOTE_PREVIEW_ID,
    }, NotePreviewTitle)));
    const opener = (notePath, line) => {
      if (scope.sidebarRight.mounted?.getSnapshot?.() === undefined) return false;
      const params = { path: notePath, ...(Number.isInteger(line) && line >= 1 ? { line } : {}) };
      try {
        if (typeof scope.sidebarRight.openContent === 'function') {
          scope.sidebarRight.openContent(NOTE_PREVIEW_ID, params, { key: notePath, destination: 'sidebar' });
          return true;
        }
        if (typeof scope.sidebarRight.openTab === 'function') {
          scope.sidebarRight.openTab(NOTE_PREVIEW_ID, { params });
          return true;
        }
      } catch {
        return false;
      }
      return false;
    };
    previewOpener = opener;
    scope.effect(() => () => { if (previewOpener === opener) previewOpener = null; });
  });

  // 2. Bare /note command popupSelect decoration
  optionalInject(ctx, ['commandUi'], scope => {
    scope.effect(() => scope.commandUi.decorate({
      name: 'note',
      available: () => true,
      ui: {
        kind: 'popupSelect',
        searchLabels: () => ({
          placeholder: t('command.note.searchPlaceholder'),
          empty: t('command.note.empty'),
          noResults: t('command.note.noResults'),
        }),
        async options(_session, signal) {
          const notes = await api.listRecentNotes(signal, 30);
          const rows = notes.map(note => ({
            id: `note:${note.path}`,
            label: note.name,
            ...(note.parent ? { detail: note.parent } : {}),
            group: { name: 'recent', label: t('command.note.recentGroup') },
          }));
          rows.push({
            id: '__open_notes__',
            label: t('command.note.openWorkspace'),
            group: { name: 'actions', label: t('command.note.actionsGroup') },
          });
          return rows;
        },
        onSelect(option) {
          if (option.id === '__open_notes__') {
            ctx.get('layout')?.selectPanel?.('corilo-notes');
            return;
          }
          if (option.id.startsWith('note:')) {
            openNoteInPreviewOrWorkspace(option.id.slice('note:'.length));
          }
        },
      },
    }));
  });

  // 3. @ trigger source for Notes (corilo-note)
  optionalInject(ctx, ['inputTriggers'], scope => {
    scope.effect(() => scope.inputTriggers.registerSource({
      trigger: '@',
      name: 'corilo-note',
      order: 20,
      showGroupTitle: false,
      async candidates(_session, { query, drilled, signal }) {
        const rawQuery = typeof query === 'string' ? query : '';
        const slash = rawQuery.lastIndexOf('/');
        const dirPath = slash >= 0 ? rawQuery.slice(0, slash).replace(/^\/+|\/+$/g, '') : '';
        const filter = (slash >= 0 ? rawQuery.slice(slash + 1) : rawQuery).normalize('NFC').toLowerCase();
        const section = t('trigger.notesSection');
        try {
          if (dirPath || !filter) {
            const entries = await api.browse(dirPath, signal);
            if (signal.aborted) return [];
            const dirs = [];
            const notes = [];
            for (const entry of entries) {
              if (filter && !entry.name.normalize('NFC').toLowerCase().includes(filter)) continue;
              const fullPath = dirPath ? `${dirPath}/${entry.name}` : entry.name;
              if (entry.kind === 'directory') {
                dirs.push({
                  name: `${entry.name}/`,
                  icon: 'folder',
                  drill: true,
                  section,
                  value: JSON.stringify({ kind: 'directory', path: fullPath, name: entry.name }),
                });
              } else if (entry.kind === 'file' && MARKDOWN_RE.test(entry.name) && fullPath !== 'Chat.md') {
                notes.push({
                  name: entry.name,
                  ...(!drilled && dirPath ? { description: dirPath } : {}),
                  icon: 'file',
                  section,
                  value: JSON.stringify({ kind: 'file', path: fullPath, name: entry.name }),
                });
              }
            }
            dirs.sort((a, b) => a.name.localeCompare(b.name));
            notes.sort((a, b) => a.name.localeCompare(b.name));
            return [...dirs, ...notes].slice(0, 40);
          }
          const [rootEntries, recent] = await Promise.all([
            api.browse('', signal).catch(() => []),
            api.listRecentNotes(signal, 60).catch(() => []),
          ]);
          if (signal.aborted) return [];
          const results = [];
          const seen = new Set();
          for (const entry of rootEntries) {
            if (entry.kind === 'directory' && entry.name.normalize('NFC').toLowerCase().includes(filter)) {
              results.push({
                name: `${entry.name}/`,
                icon: 'folder',
                drill: true,
                section,
                value: JSON.stringify({ kind: 'directory', path: entry.name, name: entry.name }),
              });
            }
          }
          for (const note of recent) {
            if (seen.has(note.path)) continue;
            if (!note.path.normalize('NFC').toLowerCase().includes(filter)) continue;
            seen.add(note.path);
            results.push({
              name: note.name,
              ...(note.parent ? { description: note.parent } : {}),
              icon: 'file',
              section,
              value: JSON.stringify({ kind: 'file', path: note.path, name: note.name }),
            });
          }
          return results.slice(0, 40);
        } catch {
          return [];
        }
      },
      header(_session, req) {
        return buildTriggerCrumbs(req.query, req.drilled);
      },
      onPick({ candidate, action }) {
        const parsed = parseTriggerValue(candidate.value);
        if (!parsed) return undefined;
        if (action === 'drill' || parsed.kind === 'directory') {
          return { text: formatMentionPrefix(parsed.path), continue: true };
        }
        return {
          insert: {
            source: 'corilo-note',
            ref: parsed.path,
            label: parsed.name || parsed.path.split('/').pop() || parsed.path,
            appearance: 'file',
            clipboardText: `@note:${parsed.path}`,
          },
        };
      },
      codec: {
        clipboardText: ref => `@note:${ref}`,
        async serialize(ref, signal) {
          const { text } = await api.readNote(ref, signal);
          const encoded = new TextEncoder().encode(text);
          let body = text;
          if (encoded.byteLength > MAX_SERIALIZE_BYTES) {
            const truncated = new TextDecoder('utf-8', { fatal: false })
              .decode(encoded.subarray(0, MAX_SERIALIZE_BYTES))
              .replace(/\uFFFD$/, '');
            body = `${truncated}\n...(truncated)`;
          }
          return `[Note: ${ref}]\n${body}`;
        },
      },
      openReference(_session, { ref }) {
        return openNoteInPreviewOrWorkspace(ref);
      },
    }));
  });

  // Helper to read a session workspace file via DSH remote and save via namedCopy
  const saveWorkspaceFileToNotes = async (remoteScope, sessionId, filePath, { signal, notifyError = false } = {}) => {
    const menus = ctx.get('contextMenus');
    try {
      const response = await remoteScope.remote.workspaceFiles.readBytes(sessionId, filePath, {}, signal);
      if (!response?.ok) throw new Error(t('menu.readFileFailed'));
      const text = decodeUtf8TextBytes(response.value?.data);
      const savedPath = await api.saveNamedCopy(filePath, text, signal);
      menus?.notify?.(t('menu.savedToNotes'), true, {
        label: t('open'),
        failureLabel: t('openFailed'),
        run: () => { openNoteInWorkspace(ctx, savedPath); },
      });
      return savedPath;
    } catch (error) {
      if (notifyError) menus?.notify?.(error?.message || t('menu.saveToNotesFailed'), false);
      throw error;
    }
  };

  // 4A. File context menu: Save to Notes (Deliverables, Document Preview, @ refs, file trees)
  optionalInject(ctx, ['contextMenus', 'remote', 'remote.workspaceFiles'], scope => {
    scope.effect(() => scope.contextMenus.register({
      id: 'corilo-notes.save-file',
      target: 'file',
      order: 210,
      resolve: async ({ sessionId, path }, signal) => {
        if (!sessionId || !path || signal?.aborted) return [];
        return [{
          id: 'saveToNotes',
          label: t('menu.saveToNotes'),
          failureLabel: t('menu.saveToNotesFailed'),
          run: async () => {
            await saveWorkspaceFileToNotes(scope, sessionId, path);
          },
        }];
      },
    }));
  });

  // 4B. Document Preview toolbar action: Save to Notes
  optionalInject(ctx, ['remote', 'remote.workspaceFiles'], scope => {
    scope.effect(() => ctx.slots.inject('sidebar.right.tab.document.actions', () => ctx.slots.register({
      name: 'sidebar.right.tab.document.actions',
      id: 'corilo-notes.save-document',
      order: 80,
      inject: sessionId => ({
        saveDocument: absolutePath => saveWorkspaceFileToNotes(scope, sessionId, absolutePath, { notifyError: true }),
      }),
    }, SaveDocumentToNotesAction)));
  });

  // 5. Chat text selection action: Save selection to Later.md with session provenance
  ctx.effect(() => ctx.slots.inject('conversation.chat.selection-actions', () => ctx.slots.register({
    name: 'conversation.chat.selection-actions',
    id: 'corilo-notes.save-selection',
    order: 20,
    inject: sessionId => ({
      saveSelection: async text => {
        const menus = ctx.get('contextMenus');
        const stamp = formatTimestamp();
        const provenance = sessionId ? ` <!-- dsh-session:${sessionId} -->` : '';
        const lines = text.split(/\r?\n/);
        const entry = lines.length === 1
          ? `- [${stamp}] ${text}${provenance}`
          : `- [${stamp}]${provenance}\n${lines.map(line => `  > ${line}`).join('\n')}`;
        try {
          await api.appendToLater(entry);
          menus?.notify?.(t('selection.savedToLater'), true, {
            label: t('open'),
            failureLabel: t('openFailed'),
            run: () => { openNoteInWorkspace(ctx, 'Later.md'); },
          });
        } catch (error) {
          menus?.notify?.(error?.message || t('selection.saveFailed'), false);
        }
      },
    }),
  }, SaveSelectionToNotesAction)));
}
