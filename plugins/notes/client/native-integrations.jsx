import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { t, useLocale, ui } from './i18n.mjs';
import { openNoteInWorkspace } from './workspace.jsx';
import designTokens from '../../../design/shadcn-dsh.css';
import nativeStyles from './native-integrations.css';

const NOTE_PREVIEW_ID = 'corilo-note-preview';
const MAX_NOTE_BYTES = 1024 * 1024;
const MAX_SERIALIZE_BYTES = 32 * 1024;
const NOTE_INDEX_TTL_MS = 8000;
const PREVIEW_WINDOW_LINES = 400;
const BARE_TRIGGER_LIMIT = 10;
const BARE_TRIGGER_MAX_FOLDERS = 3;
const TRIGGER_MAX_RESULTS = 40;
const INDEX_MAX_LEVEL1_DIRS = 20;
const INDEX_MAX_LEVEL2_DIRS = 10;
const MARKDOWN_RE = /\.(md|markdown)$/i;
const WINDOWS_RESERVED_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;
const WORKSPACE_SWITCHED_MSG = '工作区已切换，请重新加载页面';
const TASK_TRIGGER_RE = /^(?:task|todo|todos|待办)(?:[:：]|$)/i;
const NOTE_PREFIX_RE = /^(?:notes?|笔记)[:：](.*)$/i;
const NOTE_EXACT_RE = /^(?:notes?|笔记)$/i;

function friendlyError(error, fallback) {
  const text = error?.message;
  for (const key of ['menu.fileTooLarge', 'menu.binaryNotSupported', 'menu.readFileFailed']) {
    if (text === t(key)) return text;
  }
  return text && Object.hasOwn(ui.en, text) ? t(text) : t(fallback);
}

export function parseNoteTriggerQuery(rawQuery, drilled = false) {
  const text = typeof rawQuery === 'string' ? rawQuery : '';
  if (drilled) {
    return { excluded: false, explicitNoteScope: false, query: text };
  }
  const trimmed = text.trim();
  if (TASK_TRIGGER_RE.test(trimmed)) {
    return { excluded: true, explicitNoteScope: false, query: '' };
  }
  const prefixMatch = NOTE_PREFIX_RE.exec(trimmed);
  if (prefixMatch) {
    return { excluded: false, explicitNoteScope: true, query: prefixMatch[1].trimStart() };
  }
  if (NOTE_EXACT_RE.test(trimmed)) {
    return { excluded: false, explicitNoteScope: true, query: '' };
  }
  return { excluded: false, explicitNoteScope: false, query: trimmed ? text : '' };
}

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

function awaitWithSignal(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      value => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      error => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

function createWorkspaceClient() {
  let cachedIdentity = null;
  let pendingIdentity = null;
  let noteIndexCache = null;
  let pendingNoteIndex = null;
  let noteIndexGeneration = 0;

  function invalidateNoteIndex() {
    noteIndexGeneration++;
    noteIndexCache = null;
    pendingNoteIndex = null;
  }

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
      cachedIdentity = result.value;
      return cachedIdentity;
    })();
    try {
      return await pendingIdentity;
    } finally {
      pendingIdentity = null;
    }
  }

  async function getIdentity(signal, forceRefresh = false) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (!forceRefresh && cachedIdentity) return cachedIdentity;
    const identity = await fetchIdentity();
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    return identity;
  }

  async function getWorkspaceId(signal, forceRefresh = false) {
    const identity = await getIdentity(signal, forceRefresh);
    return identity.workspaceId;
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
        invalidateNoteIndex();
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

  async function getNoteIndex(signal) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (noteIndexCache && Date.now() < noteIndexCache.expiresAt) {
      return noteIndexCache;
    }
    if (!pendingNoteIndex) {
      const generation = noteIndexGeneration;
      const loadPromise = (async () => {
        const rootEntries = await browse('');
        const notes = [];
        const level1Dirs = [];
        for (const entry of rootEntries) {
          if (entry.kind === 'directory') {
            level1Dirs.push({ path: entry.name, name: entry.name, parent: '', lastModified: entry.lastModified || 0 });
          } else if (entry.kind === 'file' && MARKDOWN_RE.test(entry.name) && entry.name !== 'Chat.md') {
            notes.push({ path: entry.name, name: entry.name, parent: '', lastModified: entry.lastModified || 0 });
          }
        }
        level1Dirs.sort((a, b) => (b.lastModified - a.lastModified) || a.path.localeCompare(b.path));
        const boundedLevel1 = level1Dirs.slice(0, INDEX_MAX_LEVEL1_DIRS);
        const level1Listings = await Promise.all(
          boundedLevel1.map(dir => browse(dir.path).then(list => ({ dir: dir.path, list })).catch(() => ({ dir: dir.path, list: [] }))),
        );
        const level2Dirs = [];
        for (const { dir, list } of level1Listings) {
          for (const entry of list) {
            if (entry.kind === 'directory') {
              level2Dirs.push({
                path: `${dir}/${entry.name}`,
                name: entry.name,
                parent: dir,
                lastModified: entry.lastModified || 0,
              });
            } else if (entry.kind === 'file' && MARKDOWN_RE.test(entry.name)) {
              notes.push({
                path: `${dir}/${entry.name}`,
                name: entry.name,
                parent: dir,
                lastModified: entry.lastModified || 0,
              });
            }
          }
        }
        level2Dirs.sort((a, b) => (b.lastModified - a.lastModified) || a.path.localeCompare(b.path));
        const boundedLevel2 = level2Dirs.slice(0, INDEX_MAX_LEVEL2_DIRS);
        const level2Listings = boundedLevel2.length > 0
          ? await Promise.all(
            boundedLevel2.map(dir => browse(dir.path).then(list => ({ dir: dir.path, list })).catch(() => ({ dir: dir.path, list: [] }))),
          )
          : [];
        for (const { dir, list } of level2Listings) {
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
        const snapshot = {
          expiresAt: Date.now() + NOTE_INDEX_TTL_MS,
          rootEntries,
          notes,
          dirs: [...level1Dirs, ...level2Dirs],
        };
        if (generation === noteIndexGeneration) {
          noteIndexCache = snapshot;
        }
        return snapshot;
      })();
      pendingNoteIndex = loadPromise;
      loadPromise.finally(() => {
        if (pendingNoteIndex === loadPromise) pendingNoteIndex = null;
      }).catch(() => {});
    }
    return awaitWithSignal(pendingNoteIndex, signal);
  }

  async function listRecentNotes(signal, limit = 30) {
    const { notes } = await getNoteIndex(signal);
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
          invalidateNoteIndex();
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
        invalidateNoteIndex();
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
        invalidateNoteIndex();
        return result.path || candidate;
      } catch (error) {
        if (error?.status === 409 && index < 20) continue;
        throw error;
      }
    }
    throw Object.assign(new Error(t('menu.saveToNotesFailed')), { status: 409 });
  }

  return { getIdentity, browse, readNote, getNoteIndex, invalidateNoteIndex, listRecentNotes, appendToLater, saveNamedCopy };
}

function optionalInject(ctx, services, callback) {
  const warn = err => globalThis.console?.warn?.('[corilo-notes] optional integration failed:', services, err);
  try {
    ctx.inject(services, scope => {
      try {
        callback(scope);
      } catch (err) {
        warn(err);
      }
    })?.catch?.(warn);
  } catch (err) {
    warn(err);
  }
}

function NoteSmallIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true" className="corilo-notes-preview-icon">
      <rect x="5" y="3" width="15" height="18" rx="2" />
      <path d="M9 8h7M9 12h7M9 16h4" />
    </svg>
  );
}

function openNotesSettings(ctx) {
  ctx.get('settingsNavigation')?.open({ section: 'corilo-notes' });
}

function createNotePreviewComponents(ctx, api) {
  function NotePreviewTitle({ useTabInfo }) {
    useLocale();
    const info = useTabInfo();
    const notePath = info?.tab?.navigation?.params?.path;
    const label = typeof notePath === 'string' && notePath ? notePath.split('/').pop() : t('preview.title');
    return (
      <span className="corilo-notes-preview-title">
        <NoteSmallIcon />
        <span>{label}</span>
      </span>
    );
  }

  // Only the active tutor chat owns the composer. Use a revision-checked
  // insertion, never an automatic send, file-path grant or second Agent.
  function StudyNote({ scope, text }) {
    const id = scope.useSession(s => s.subagent || s.removed ? null : s.sessionId);
    const tutor = scope.useProjection('agentPreset') === 'learn-tutor';
    const canSend = scope.useAccess('session/prompt') !== false;
    const draft = scope.useInput(state => state);
    if (!id || !tutor || !canSend) return null;
    const study = () => {
      if (new TextEncoder().encode(text).length > MAX_SERIALIZE_BYTES) {
        ctx.get('contextMenus')?.notify?.(t('preview.tooLong'), false);
        return;
      }
      const end = draft.draft.length;
      const body = (end ? '\n\n' : '') + t('preview.studyPrompt') + '\n\n' + text;
      const ok = draft.phase === 'plain' && draft.draftRev != null &&
        scope.inputActions.insertText(body, { start: end, end, draftRev: draft.draftRev });
      ctx.get('contextMenus')?.notify?.(t(ok ? 'preview.inserted' : 'preview.busy'), Boolean(ok));
    };
    return <button className="corilo-notes-preview-study" type="button" title={t('preview.studyHint')}
      onClick={study}>{t('preview.study')}</button>;
  }

  function NotePreviewBody(scope) {
    const { useTabInfo } = scope;
    useLocale();
    const info = useTabInfo();
    const params = info?.tab?.navigation?.params;
    const revision = info?.tab?.navigation?.revision ?? 0;
    const notePath = typeof params?.path === 'string' ? params.path : '';
    const highlightLine = Number.isInteger(params?.line) && params.line >= 1 ? params.line : null;
    const [state, setState] = useState({ status: 'loading', text: '', error: '' });
    const [extraWindow, setExtraWindow] = useState({ above: 0, below: 0 });
    const [reloadSeq, setReloadSeq] = useState(0);
    const highlightRef = useRef(null);

    const handleReload = () => {
      api.invalidateNoteIndex();
      setReloadSeq(n => n + 1);
    };

    useEffect(() => {
      setExtraWindow({ above: 0, below: 0 });
    }, [notePath, revision, highlightLine]);

    useEffect(() => {
      if (!notePath) {
        setState({ status: 'error', text: '', error: t('preview.loadFailed') });
        return;
      }
      const controller = new AbortController();
      setState({ status: 'loading', text: '', error: '' });
      api.readNote(notePath, controller.signal)
        .then(({ text }) => {
          if (!controller.signal.aborted) setState({ status: 'ready', text, notePath, error: '' });
        })
        .catch(error => {
          if (!controller.signal.aborted) {
            setState({ status: 'error', text: '', error: friendlyError(error, 'preview.loadFailed') });
          }
        });
      return () => controller.abort();
    }, [notePath, revision, reloadSeq]);

    useEffect(() => {
      if (state.status === 'ready' && highlightLine && highlightRef.current) {
        highlightRef.current.scrollIntoView({ block: 'center' });
      }
    }, [state.status, highlightLine, notePath, revision, reloadSeq]);

    const lines = useMemo(
      () => (state.status === 'ready' && state.text ? state.text.split(/\r?\n/) : []),
      [state.status, state.text],
    );

    const { windowStart, windowEnd, visibleLines } = useMemo(() => {
      const total = lines.length;
      if (total <= PREVIEW_WINDOW_LINES) {
        return { windowStart: 0, windowEnd: total, visibleLines: lines };
      }
      let baseStart = 0;
      let baseEnd = PREVIEW_WINDOW_LINES;
      if (highlightLine && highlightLine <= total) {
        const half = Math.floor(PREVIEW_WINDOW_LINES / 2);
        baseStart = Math.max(0, (highlightLine - 1) - half);
        baseEnd = Math.min(total, baseStart + PREVIEW_WINDOW_LINES);
        baseStart = Math.max(0, baseEnd - PREVIEW_WINDOW_LINES);
      }
      const start = Math.max(0, baseStart - extraWindow.above);
      const end = Math.min(total, baseEnd + extraWindow.below);
      return { windowStart: start, windowEnd: end, visibleLines: lines.slice(start, end) };
    }, [lines, highlightLine, extraWindow.above, extraWindow.below]);

    return (
      <section
        aria-label={t('preview.title')}
        data-corilo-note-preview=""
        className="corilo-notes-preview"
      >
        <header className="corilo-notes-preview-header">
          <span title={notePath} className="corilo-notes-preview-path">
            {notePath}
          </span>
          <div className="corilo-notes-preview-actions">
            {state.status === 'ready' && state.notePath === notePath && state.text?.trim() &&
              scope.useSession && scope.useProjection && scope.useAccess && scope.useInput && scope.inputActions?.insertText &&
              <StudyNote scope={scope} text={state.text} />}
            <button
              type="button"
              disabled={!notePath || state.status === 'loading'}
              onClick={handleReload}
              className="corilo-notes-preview-refresh"
            >
              {t('preview.refresh')}
            </button>
            <button
              type="button"
              disabled={!notePath}
              onClick={() => openNoteInWorkspace(ctx, notePath, highlightLine ?? undefined)}
              className="corilo-notes-preview-open"
            >
              {t('preview.openInNotes')}
            </button>
          </div>
        </header>
        <div className="corilo-notes-preview-body">
          {state.status === 'loading' && <p role="status" className="corilo-notes-preview-status">{t('preview.loading')}</p>}
          {state.status === 'error' && (
            <div className="corilo-notes-preview-error-wrap">
              <p role="alert" className="corilo-notes-preview-error">{state.error}</p>
              {notePath && (
                <button
                  type="button"
                  onClick={handleReload}
                  className="corilo-notes-preview-retry"
                >
                  {t('preview.retry')}
                </button>
              )}
              {ctx.get('settingsNavigation') && (
                <button type="button" className="corilo-notes-preview-open" onClick={() => openNotesSettings(ctx)}>
                  {t('settings.open')}
                </button>
              )}
            </div>
          )}
          {state.status === 'ready' && !state.text && <p className="corilo-notes-preview-status">{t('preview.empty')}</p>}
          {state.status === 'ready' && state.text && (
            <>
              {windowStart > 0 && (
                <div className="corilo-notes-preview-more-wrap is-top">
                  <button
                    type="button"
                    className="corilo-notes-preview-more-btn"
                    onClick={() => setExtraWindow(prev => ({ ...prev, above: prev.above + PREVIEW_WINDOW_LINES }))}
                  >
                    {`${t('preview.showEarlierLines')} (${windowStart})`}
                  </button>
                </div>
              )}
              <div className="corilo-notes-preview-lines">
                {visibleLines.map((lineText, index) => {
                  const lineNumber = windowStart + index + 1;
                  const isTarget = highlightLine === lineNumber;
                  return (
                    <div
                      key={lineNumber}
                      ref={isTarget ? highlightRef : undefined}
                      data-line={lineNumber}
                      className={isTarget ? 'corilo-notes-preview-line-highlight' : undefined}
                    >
                      {lineText || '\u00A0'}
                    </div>
                  );
                })}
              </div>
              {windowEnd < lines.length && (
                <div className="corilo-notes-preview-more-wrap">
                  <button
                    type="button"
                    className="corilo-notes-preview-more-btn"
                    onClick={() => setExtraWindow(prev => ({ ...prev, below: prev.below + PREVIEW_WINDOW_LINES }))}
                  >
                    {`${t('preview.showMoreLines')} (${lines.length - windowEnd})`}
                  </button>
                </div>
              )}
            </>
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

async function readWorkspaceFileText(rawData, signal) {
  if (rawData && ((typeof Blob !== 'undefined' && rawData instanceof Blob) || typeof rawData.arrayBuffer === 'function')) {
    if (typeof rawData.size === 'number' && rawData.size > MAX_NOTE_BYTES) {
      throw new Error(t('menu.fileTooLarge'));
    }
    const buffer = await awaitWithSignal(rawData.arrayBuffer(), signal);
    return decodeUtf8TextBytes(new Uint8Array(buffer));
  }
  if (rawData instanceof ArrayBuffer) {
    return decodeUtf8TextBytes(new Uint8Array(rawData));
  }
  return decodeUtf8TextBytes(rawData);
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

function SaveDocumentToNotesAction({ absolutePath, hostId, saveDocument }) {
  useLocale();
  const [busy, setBusy] = useState(false);
  const abortRef = useRef(null);

  useEffect(() => () => {
    abortRef.current?.abort();
    abortRef.current = null;
  }, []);

  if (!absolutePath) return null;
  return (
    <button
      type="button"
      className="corilo-notes-doc-action"
      disabled={busy}
      onClick={async () => {
        if (busy) return;
        const controller = new AbortController();
        abortRef.current = controller;
        setBusy(true);
        try {
          await saveDocument({ path: absolutePath, hostId }, controller.signal);
        } catch {
          // Notification is already emitted by saveDocument.
        } finally {
          if (abortRef.current === controller) abortRef.current = null;
          if (!controller.signal.aborted) setBusy(false);
        }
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
      className="corilo-notes-selection-action"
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
    >
      {t('selection.saveToNotes')}
    </button>
  );
}

function NotesIcon({ size = 16, className }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <rect x="5" y="3" width="15" height="18" rx="2" />
      <path d="M3 7h4M3 12h4M3 17h4M10 8h6M10 12h6" />
    </svg>
  );
}

function formatRootCounts(locale, noteCount, folderCount) {
  if (locale === 'zh') {
    return `${noteCount} 篇笔记 · ${folderCount} 个文件夹`;
  }
  const notesLabel = noteCount === 1 ? 'note' : 'notes';
  const foldersLabel = folderCount === 1 ? 'folder' : 'folders';
  return `${noteCount} ${notesLabel} · ${folderCount} ${foldersLabel}`;
}

function createNotesNativeSettingsSection(ctx, api) {
  return function NotesNativeSettingsSection({ close }) {
    const locale = useLocale();
    const idPrefix = useId();
    const statusHeadingId = `${idPrefix}-status`;
    const actionsHeadingId = `${idPrefix}-actions`;
    const integrationsHeadingId = `${idPrefix}-integrations`;
    const [status, setStatus] = useState({
      phase: 'loading',
      workspaceId: '',
      noteCount: 0,
      folderCount: 0,
      toolModules: null,
      error: '',
    });

    useEffect(() => {
      const controller = new AbortController();
      let active = true;
      setStatus(prev => ({ ...prev, phase: 'loading', error: '' }));
      (async () => {
        const identity = await api.getIdentity(controller.signal);
        const entries = await api.browse('', controller.signal);
        const latestIdentity = await api.getIdentity(controller.signal);
        let noteCount = 0;
        let folderCount = 0;
        for (const entry of entries || []) {
          if (entry.kind === 'directory') {
            folderCount++;
          } else if (entry.kind === 'file' && MARKDOWN_RE.test(entry.name) && entry.name !== 'Chat.md') {
            noteCount++;
          }
        }
        if (active && !controller.signal.aborted) {
          setStatus({
            phase: 'ready',
            workspaceId: latestIdentity.workspaceId || identity.workspaceId || '',
            noteCount,
            folderCount,
            toolModules: latestIdentity.toolModules || identity.toolModules || null,
            error: '',
          });
        }
      })().catch(error => {
        if (active && !controller.signal.aborted && error?.name !== 'AbortError') {
          setStatus(prev => ({
            ...prev,
            phase: 'error',
            error: friendlyError(error, 'settings.statusError'),
          }));
        }
      });
      return () => {
        active = false;
        controller.abort();
      };
    }, []);

    const workspaceIdPrefix = status.workspaceId ? status.workspaceId.slice(0, 12) : '';
    const integrations = [
      {
        id: 'command',
        title: t('settings.integrationCommandTitle'),
        desc: t('settings.integrationCommandDesc'),
      },
      {
        id: 'mention',
        title: t('settings.integrationMentionTitle'),
        desc: t('settings.integrationMentionDesc'),
      },
      {
        id: 'save-file',
        title: t('settings.integrationSaveFileTitle'),
        desc: t('settings.integrationSaveFileDesc'),
      },
      {
        id: 'selection',
        title: t('settings.integrationSelectionTitle'),
        desc: t('settings.integrationSelectionDesc'),
      },
    ];

    return (
      <div className="corilo-notes-settings" data-corilo-notes-settings="">
        <h2 className="corilo-notes-settings-title">{t('settings.title')}</h2>

        <section className="corilo-notes-settings-group" aria-labelledby={statusHeadingId}>
          <h3 id={statusHeadingId} className="corilo-notes-settings-group-title">{t('settings.statusGroup')}</h3>
          <div className="corilo-notes-settings-card">
            <div className="corilo-notes-settings-row">
              <div className="corilo-notes-settings-row-meta">
                <div className="corilo-notes-settings-row-title">{t('settings.interfaceLabel')}</div>
                <div className="corilo-notes-settings-row-desc">{t('settings.interfaceDescription')}</div>
              </div>
              <span className="corilo-notes-settings-badge">{t('settings.local')}</span>
            </div>

            <details>
              <summary>{t('settings.details')}</summary>
              <div className="corilo-notes-settings-row">
                <div className="corilo-notes-settings-row-meta">
                  <div className="corilo-notes-settings-row-title">{t('settings.workspaceIdLabel')}</div>
                  <div className="corilo-notes-settings-row-desc">{t('settings.workspaceIdDescription')}</div>
                </div>
                {status.phase === 'ready' && workspaceIdPrefix ? (
                  <code className="corilo-notes-settings-mono" title={status.workspaceId}>{workspaceIdPrefix}</code>
                ) : (
                  <span className="corilo-notes-settings-value">
                    {status.phase === 'loading' ? t('settings.loading') : t('settings.unavailable')}
                  </span>
                )}
              </div>
            </details>

            <div className="corilo-notes-settings-row">
              <div className="corilo-notes-settings-row-meta">
                <div className="corilo-notes-settings-row-title">{t('settings.rootCountLabel')}</div>
                <div className="corilo-notes-settings-row-desc">{t('settings.rootCountDescription')}</div>
              </div>
              <span className="corilo-notes-settings-value">
                {status.phase === 'loading'
                  ? t('settings.loading')
                  : status.phase === 'ready'
                    ? formatRootCounts(locale, status.noteCount, status.folderCount)
                    : t('settings.unavailable')}
              </span>
            </div>

            {status.toolModules && (
              <div className="corilo-notes-settings-row">
                <div className="corilo-notes-settings-row-meta">
                  <div className="corilo-notes-settings-row-title">{t('settings.toolModulesLabel')}</div>
                  <div className="corilo-notes-settings-row-desc">{t('settings.toolModulesDescription')}</div>
                </div>
                <div className="corilo-notes-settings-actions" style={{ flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                  <span className="corilo-notes-settings-badge">{t('settings.moduleCore')}</span>
                  {status.toolModules.ingestion !== false && (
                    <span className="corilo-notes-settings-badge">{t('settings.moduleIngestion')}</span>
                  )}
                  {status.toolModules.audit === true && (
                    <span className="corilo-notes-settings-badge">{t('settings.moduleAudit')}</span>
                  )}
                </div>
              </div>
            )}

            {status.phase === 'error' && (
              <p role="alert" className="corilo-notes-settings-error">{status.error || t('settings.statusError')}</p>
            )}
          </div>
        </section>

        <section className="corilo-notes-settings-group" aria-labelledby={actionsHeadingId}>
          <h3 id={actionsHeadingId} className="corilo-notes-settings-group-title">{t('settings.actionsGroup')}</h3>
          <div className="corilo-notes-settings-card">
            <div className="corilo-notes-settings-row">
              <div className="corilo-notes-settings-row-meta">
                <div className="corilo-notes-settings-row-title">{t('settings.actionsRowTitle')}</div>
                <div className="corilo-notes-settings-row-desc">{t('settings.actionsDescription')}</div>
              </div>
              <div className="corilo-notes-settings-actions">
                <button
                  type="button"
                  className="corilo-notes-settings-btn corilo-notes-settings-btn-primary"
                  onClick={() => {
                    close?.();
                    ctx.get?.('layout')?.selectPanel?.('corilo-notes');
                  }}
                >
                  {t('settings.openWorkspace')}
                </button>
                <button
                  type="button"
                  className="corilo-notes-settings-btn corilo-notes-settings-btn-outline"
                  onClick={() => {
                    close?.();
                    openNoteInWorkspace(ctx, 'Later.md');
                  }}
                >
                  {t('settings.openLater')}
                </button>
              </div>
            </div>
          </div>
        </section>

        <section className="corilo-notes-settings-group" aria-labelledby={integrationsHeadingId}>
          <h3 id={integrationsHeadingId} className="corilo-notes-settings-group-title">{t('settings.integrationsGroup')}</h3>
          <div className="corilo-notes-settings-card">
            {integrations.map(item => (
              <div key={item.id} className="corilo-notes-settings-row">
                <div className="corilo-notes-settings-row-meta">
                  <div className="corilo-notes-settings-row-title">{item.title}</div>
                  <div className="corilo-notes-settings-row-desc">{item.desc}</div>
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    );
  };
}

export function registerNativeIntegrations(ctx) {
  const api = createWorkspaceClient();
  let previewOpener = null;

  ctx.effect(() => {
    if (typeof document === 'undefined') return undefined;
    const styleId = 'corilo-notes-native-styles';
    if (document.getElementById?.(styleId)) return undefined;
    const style = document.createElement('style');
    style.id = styleId;
    style.textContent = designTokens + '\n' + nativeStyles;
    const container = document.head || document.body;
    container?.append?.(style);
    return () => { style.remove?.(); };
  });

  ctx.effect(() => {
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return undefined;
    const onVisibility = () => {
      if (document.visibilityState === 'visible') api.invalidateNoteIndex();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => { document.removeEventListener?.('visibilitychange', onVisibility); };
  });

  ctx.effect(() => {
    if (typeof ctx.on !== 'function') return undefined;
    return ctx.on('command/executed', (_sessionId, name, result) => {
      if (name !== 'note' || result?.kind !== 'success') return;
      api.invalidateNoteIndex();
      ctx.get('contextMenus')?.notify?.(t('command.note.savedToast'), true, {
        label: t('open'),
        failureLabel: t('openFailed'),
        run: () => openNoteInWorkspace(ctx, 'Later.md'),
      });
    });
  });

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
          rows.push(
            {
              id: '__open_later__',
              label: t('command.note.openLater'),
              group: { name: 'actions', label: t('command.note.actionsGroup') },
            },
            {
              id: '__open_notes__',
              label: t('command.note.openWorkspace'),
              group: { name: 'actions', label: t('command.note.actionsGroup') },
            },
          );
          if (ctx.get('settingsNavigation')) {
            rows.push({
              id: '__open_settings__',
              label: t('settings.open'),
              group: { name: 'actions', label: t('command.note.actionsGroup') },
            });
          }
          return rows;
        },
        onSelect(option) {
          if (option.id === '__open_settings__') {
            openNotesSettings(ctx);
            return;
          }
          if (option.id === '__open_later__') {
            openNoteInWorkspace(ctx, 'Later.md');
            return;
          }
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
  ctx.effect(() => ctx.slots.inject('conversation.input.reference.icon', () => ctx.slots.register({
    name: 'conversation.input.reference.icon',
    key: 'corilo-note',
  }, NotesIcon)));

  optionalInject(ctx, ['inputTriggers'], scope => {
    scope.effect(() => scope.inputTriggers.registerSource({
      trigger: '@',
      name: 'corilo-note',
      order: 20,
      showGroupTitle: false,
      async candidates(_session, { query, drilled, signal }) {
        const rawQuery = typeof query === 'string' ? query : '';
        const parsed = parseNoteTriggerQuery(rawQuery, Boolean(drilled));
        if (parsed.excluded) return [];
        const effectiveQuery = parsed.query;
        const slash = effectiveQuery.lastIndexOf('/');
        const dirPath = slash >= 0 ? effectiveQuery.slice(0, slash).replace(/^\/+|\/+$/g, '') : '';
        const filter = (slash >= 0 ? effectiveQuery.slice(slash + 1) : effectiveQuery).normalize('NFC').toLowerCase();
        const section = t('trigger.notesSection');
        try {
          if (dirPath) {
            const entries = await api.browse(dirPath, signal);
            if (signal.aborted) return [];
            const dirs = [];
            const notes = [];
            for (const entry of entries) {
              if (filter && !entry.name.normalize('NFC').toLowerCase().includes(filter)) continue;
              const fullPath = `${dirPath}/${entry.name}`;
              if (entry.kind === 'directory') {
                dirs.push({
                  lastModified: entry.lastModified || 0,
                  candidate: {
                    name: `${entry.name}/`,
                    icon: 'folder',
                    drill: true,
                    section,
                    value: JSON.stringify({ kind: 'directory', path: fullPath, name: entry.name }),
                  },
                });
              } else if (entry.kind === 'file' && MARKDOWN_RE.test(entry.name) && fullPath !== 'Chat.md') {
                notes.push({
                  lastModified: entry.lastModified || 0,
                  candidate: {
                    name: entry.name,
                    ...(!drilled ? { description: dirPath } : {}),
                    icon: 'file',
                    section,
                    value: JSON.stringify({ kind: 'file', path: fullPath, name: entry.name }),
                  },
                });
              }
            }
            dirs.sort((a, b) => a.candidate.name.localeCompare(b.candidate.name));
            notes.sort((a, b) => (b.lastModified - a.lastModified) || a.candidate.name.localeCompare(b.candidate.name));
            return [...dirs, ...notes].slice(0, TRIGGER_MAX_RESULTS).map(item => item.candidate);
          }

          const { rootEntries, notes, dirs } = await api.getNoteIndex(signal);
          if (signal.aborted) return [];

          if (!filter) {
            const topDirs = rootEntries
              .filter(entry => entry.kind === 'directory')
              .sort((a, b) => ((b.lastModified || 0) - (a.lastModified || 0)) || a.name.localeCompare(b.name))
              .map(entry => ({
                name: `${entry.name}/`,
                icon: 'folder',
                drill: true,
                section,
                value: JSON.stringify({ kind: 'directory', path: entry.name, name: entry.name }),
              }));

            if (drilled) {
              const rootNotes = rootEntries
                .filter(entry => entry.kind === 'file' && MARKDOWN_RE.test(entry.name) && entry.name !== 'Chat.md')
                .sort((a, b) => ((b.lastModified || 0) - (a.lastModified || 0)) || a.name.localeCompare(b.name))
                .map(entry => ({
                  name: entry.name,
                  icon: 'file',
                  section,
                  value: JSON.stringify({ kind: 'file', path: entry.name, name: entry.name }),
                }));
              return [...topDirs, ...rootNotes].slice(0, TRIGGER_MAX_RESULTS);
            }

            const recentNoteCandidates = notes.map(note => ({
              name: note.name,
              ...(note.parent ? { description: note.parent } : {}),
              icon: 'file',
              section,
              value: JSON.stringify({ kind: 'file', path: note.path, name: note.name }),
            }));

            if (!parsed.explicitNoteScope) {
              const folderSlots = Math.min(
                topDirs.length,
                Math.max(BARE_TRIGGER_MAX_FOLDERS, BARE_TRIGGER_LIMIT - recentNoteCandidates.length),
              );
              const noteSlots = Math.max(0, BARE_TRIGGER_LIMIT - folderSlots);
              return [
                ...recentNoteCandidates.slice(0, noteSlots),
                ...topDirs.slice(0, folderSlots),
              ].slice(0, BARE_TRIGGER_LIMIT);
            }

            const folderSlots = Math.min(
              topDirs.length,
              Math.max(10, TRIGGER_MAX_RESULTS - recentNoteCandidates.length),
            );
            const noteSlots = Math.max(0, TRIGGER_MAX_RESULTS - folderSlots);
            return [
              ...recentNoteCandidates.slice(0, noteSlots),
              ...topDirs.slice(0, folderSlots),
            ].slice(0, TRIGGER_MAX_RESULTS);
          }

          const results = [];
          const seen = new Set();
          for (const dir of dirs) {
            if (!dir.path.normalize('NFC').toLowerCase().includes(filter)) continue;
            results.push({
              name: `${dir.name}/`,
              ...(dir.parent ? { description: dir.parent } : {}),
              icon: 'folder',
              drill: true,
              section,
              value: JSON.stringify({ kind: 'directory', path: dir.path, name: dir.name }),
            });
          }
          for (const note of notes) {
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
          return results.slice(0, TRIGGER_MAX_RESULTS);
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
  const saveWorkspaceFileToNotes = async (remoteScope, sessionId, location, { signal, notifyError = false } = {}) => {
    const menus = ctx.get('contextMenus');
    try {
      const response = await remoteScope.remote.workspaceFiles.readBytes(sessionId, location, {}, signal);
      if (!response?.ok) {
        if (response?.error?.code === 'workspace-file/too-large') {
          throw new Error(t('menu.fileTooLarge'));
        }
        throw new Error(t('menu.readFileFailed'));
      }
      const text = await readWorkspaceFileText(response.value?.data, signal);
      const savedPath = await api.saveNamedCopy(location.path, text, signal);
      menus?.notify?.(t('menu.savedToNotes').replace('{path}', savedPath), true, {
        label: t('open'),
        failureLabel: t('openFailed'),
        run: () => { openNoteInWorkspace(ctx, savedPath); },
      });
      return savedPath;
    } catch (error) {
      if (notifyError && !signal?.aborted && error?.name !== 'AbortError') {
        menus?.notify?.(friendlyError(error, 'menu.saveToNotesFailed'), false);
      }
      throw error;
    }
  };

  // 4A. File context menu: Save to Notes (Deliverables, Document Preview, @ refs, file trees)
  optionalInject(ctx, ['contextMenus', 'remote', 'remote:workspaceFiles'], scope => {
    scope.effect(() => scope.contextMenus.register({
      id: 'corilo-notes.save-file',
      target: 'file',
      order: 210,
      resolve: async ({ sessionId, path, hostId }, signal) => {
        if (!sessionId || !path || signal?.aborted) return [];
        return [{
          id: 'saveToNotes',
          label: t('menu.saveToNotes'),
          failureLabel: t('menu.saveToNotesFailed'),
          run: async () => {
            await saveWorkspaceFileToNotes(scope, sessionId, { path, hostId });
          },
        }];
      },
    }));
  });

  // 4B. Document Preview toolbar action: Save to Notes
  optionalInject(ctx, ['remote', 'remote:workspaceFiles'], scope => {
    scope.effect(() => ctx.slots.inject('sidebar.right.tab.document.actions', () => ctx.slots.register({
      name: 'sidebar.right.tab.document.actions',
      id: 'corilo-notes.save-document',
      order: 80,
      inject: sessionId => ({
        saveDocument: (location, signal) => saveWorkspaceFileToNotes(scope, sessionId, location, { signal, notifyError: true }),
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
          menus?.notify?.(friendlyError(error, 'selection.saveFailed'), false);
        }
      },
    }),
  }, SaveSelectionToNotesAction)));

  // 6. Native DSH Settings section (settings.section + settings.section.icon)
  const NotesNativeSettingsSection = createNotesNativeSettingsSection(ctx, api);
  ctx.effect(() => ctx.slots?.inject?.('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'corilo-notes',
    order: 62,
    label: () => t('settings.navTitle'),
  }, NotesNativeSettingsSection)));
  ctx.effect(() => ctx.slots?.inject?.('settings.section.icon', () => ctx.slots.register({
    name: 'settings.section.icon',
    id: 'corilo-notes',
  }, NotesIcon)));
}
