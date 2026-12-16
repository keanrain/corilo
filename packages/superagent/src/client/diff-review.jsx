import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { DiffBlock } from '@deepseek-ai/dsh-client-ui-primitives/client';
import { FileCode, GitBranch, GitMerge, RefreshCw, Trash2 } from 'lucide-react';
import { apiCall, emitMutated, formatCleanupConfirmMessage } from './api.js';
import { statusStore } from './status-store.js';

export const DIFF_TAB_ID = '@corilo/superagent-diff';
export const DIFF_TAB_KIND = 'corilo-superagent-diff';
export const DIFF_RESOURCE_PREFIX = 'dsh-resource://corilo-superagent-diff/task/';

let cancelPendingDiffOpen = () => {};

const taskTitleCache = new Map();
const taskTitleListeners = new Set();

function rememberTaskTitle(taskId, title) {
  if (!taskId || typeof title !== 'string' || !title.trim()) return;
  const clean = title.trim();
  if (taskTitleCache.get(taskId) === clean) return;
  taskTitleCache.set(taskId, clean);
  for (const fn of [...taskTitleListeners]) {
    try { fn(); } catch {}
  }
}

function resolveCachedTaskTitle(taskId) {
  if (!taskId) return '';
  const direct = taskTitleCache.get(taskId);
  if (direct) return direct;
  const snap = statusStore.getSnapshot?.();
  const matched = Array.isArray(snap?.tasks) ? snap.tasks.find((item) => item.id === taskId) : null;
  return matched?.title || '';
}

function subscribeTaskTitles(listener) {
  taskTitleListeners.add(listener);
  return () => taskTitleListeners.delete(listener);
}

export function diffResourceAddress(taskId) {
  return `${DIFF_RESOURCE_PREFIX}${encodeURIComponent(taskId)}`;
}

export function parseDiffResourceAddress(address) {
  if (typeof address !== 'string' || !address.startsWith(DIFF_RESOURCE_PREFIX)) return null;
  const raw = address.slice(DIFF_RESOURCE_PREFIX.length).split(/[?#]/)[0];
  if (!raw) return null;
  try {
    const decoded = decodeURIComponent(raw).trim();
    return decoded || null;
  } catch {
    return null;
  }
}

function resolveUiWorkspace(ctx) {
  return ctx?.uiWorkspace ?? ctx?.get?.('uiWorkspace') ?? null;
}

export function canOpenDiffInRightSidebar(ctx, { parentSessionId, masterSessionId } = {}) {
  const sidebarRight = ctx?.get?.('sidebarRight') ?? null;
  if (!sidebarRight || typeof sidebarRight.openResource !== 'function') return false;
  if (typeof sidebarRight.mounted?.getSnapshot === 'function') {
    if (sidebarRight.mounted.getSnapshot()) return true;
    const targetSession = parentSessionId || masterSessionId;
    const uiWorkspace = resolveUiWorkspace(ctx);
    return Boolean(targetSession && typeof uiWorkspace?.openSession === 'function');
  }
  return true;
}

function waitAndOpenDiffResource(sidebarRight, targetSessionId, address) {
  const options = { kind: DIFF_TAB_KIND };
  let attempts = 0;
  let unsub = null;
  let timer = null;
  let rafId = 0;
  let done = false;

  const finish = () => {
    if (done) return;
    done = true;
    unsub?.();
    if (timer) clearTimeout(timer);
    if (rafId) cancelAnimationFrame(rafId);
  };

  const tryOpen = () => {
    if (done) return true;
    const mounted = sidebarRight.mounted?.getSnapshot?.();
    if (mounted && (!targetSessionId || mounted === targetSessionId)) {
      try {
        sidebarRight.openResource(address, options);
        finish();
        return true;
      } catch {
        // Wait for arriving session's right sidebar store to finish mounting.
      }
    }
    return false;
  };

  unsub = sidebarRight.mounted?.subscribe?.(() => {
    if (!done && !rafId) {
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        tryOpen();
      });
    }
  }) ?? null;

  const tick = () => {
    if (tryOpen()) return;
    attempts += 1;
    if (attempts >= 25) {
      // Final fallback if any session mounted the right sidebar.
      const mounted = sidebarRight.mounted?.getSnapshot?.();
      if (mounted) {
        try { sidebarRight.openResource(address, options); } catch {}
      }
      finish();
      return;
    }
    timer = setTimeout(tick, 40);
  };

  timer = setTimeout(tick, 0);
  return finish;
}

export function openDiffInRightSidebar(ctx, taskId, { parentSessionId, masterSessionId, title } = {}) {
  if (!taskId) return false;
  if (title) rememberTaskTitle(taskId, title);
  const sidebarRight = ctx?.get?.('sidebarRight') ?? null;
  if (!sidebarRight || typeof sidebarRight.openResource !== 'function') return false;
  const address = diffResourceAddress(taskId);
  const options = { kind: DIFF_TAB_KIND };

  const hasMountedCheck = typeof sidebarRight.mounted?.getSnapshot === 'function';
  if (!hasMountedCheck || sidebarRight.mounted.getSnapshot()) {
    try {
      sidebarRight.openResource(address, options);
      return true;
    } catch {
      return false;
    }
  }

  const targetSession = parentSessionId || masterSessionId;
  const uiWorkspace = resolveUiWorkspace(ctx);
  if (!targetSession || typeof uiWorkspace?.openSession !== 'function') {
    return false;
  }

  cancelPendingDiffOpen();
  cancelPendingDiffOpen = () => {};
  try {
    uiWorkspace.openSession(targetSession);
  } catch {
    return false;
  }
  cancelPendingDiffOpen = waitAndOpenDiffResource(sidebarRight, targetSession, address);
  return true;
}

export function buildDiffBlockLabels(t) {
  return {
    codeLabel: t('diffCodeLabel'),
    wrapLabel: t('diffWrap'),
    unwrapLabel: t('diffUnwrap'),
    copy: t('diffCopy'),
    copied: t('diffCopied'),
    collapseAria: t('diffCollapse'),
    expandAria: (hidden) => t('diffExpand').replace('{n}', String(hidden)),
    collapse: t('diffCollapse'),
    expand: (hidden) => t('diffExpand').replace('{n}', String(hidden)),
  };
}

function fileStatusBadge(status) {
  switch (status) {
    case 'added': return { code: 'A', tone: 'accent' };
    case 'deleted': return { code: 'D', tone: 'danger' };
    case 'renamed': return { code: 'R', tone: 'warn' };
    case 'untracked': return { code: 'U', tone: 'warn' };
    default: return { code: 'M', tone: 'neutral' };
  }
}

function RawUnifiedDiff({ diff, t }) {
  const lines = (diff || '').split('\n');
  return (
    <div className="corilo-sa-diff-box" role="region" aria-label={t('inspectDiff')}>
      {lines.map((line, i) => {
        const kind = line.startsWith('+') && !line.startsWith('+++')
          ? 'add'
          : line.startsWith('-') && !line.startsWith('---')
            ? 'del'
            : line.startsWith('@@')
              ? 'hunk'
              : 'ctx';
        return (
          <span key={i} className="corilo-sa-diff-line" data-kind={kind}>
            {line || ' '}
          </span>
        );
      })}
    </div>
  );
}

function UntrackedFilesBox({ untrackedFiles, t }) {
  if (!Array.isArray(untrackedFiles) || !untrackedFiles.length) return null;
  return (
    <div className="corilo-sa-untracked-box">
      <div className="corilo-sa-untracked-head">
        {t('untrackedFilesLabel')} ({untrackedFiles.length})
      </div>
      <ul className="corilo-sa-untracked-list">
        {untrackedFiles.map((filePath) => (
          <li key={filePath}><code>{filePath}</code></li>
        ))}
      </ul>
    </div>
  );
}

export function StructuredDiffViewer({ diffData, selectedPath, onSelectPath, t }) {
  const files = Array.isArray(diffData?.files) ? diffData.files : [];
  const untrackedFiles = Array.isArray(diffData?.untrackedFiles) ? diffData.untrackedFiles : [];
  const labels = useMemo(() => buildDiffBlockLabels(t), [t]);
  const activeFile = files.find((f) => f.path === selectedPath) || files[0] || null;
  const hasNativeDiffBlock = typeof DiffBlock === 'function';

  if (!files.length) {
    if (diffData?.diff || untrackedFiles.length > 0) {
      return (
        <>
          <UntrackedFilesBox untrackedFiles={untrackedFiles} t={t} />
          {diffData?.diff && <RawUnifiedDiff diff={diffData.diff} t={t} />}
        </>
      );
    }
    return <p style={{ margin: 0, color: 'var(--forest-muted)' }}>{t('noDiffChanges')}</p>;
  }

  return (
    <div className="corilo-sa-diff-split">
      <div className="corilo-sa-diff-files" role="listbox" aria-label={t('diffFilesTitle')}>
        {files.map((file) => {
          const badge = fileStatusBadge(file.status);
          const selected = activeFile?.path === file.path;
          return (
            <button
              key={file.path}
              type="button"
              role="option"
              aria-selected={selected}
              className="corilo-sa-diff-file-btn"
              data-selected={selected}
              onClick={() => onSelectPath(file.path)}
              title={file.path}
            >
              <span className="corilo-sa-diff-status" data-tone={badge.tone}>{badge.code}</span>
              <span className="corilo-sa-diff-file-path">{file.path}</span>
              <span className="corilo-sa-diff-counts">
                {file.binary ? (
                  <span className="corilo-sa-pill">BIN</span>
                ) : (
                  <>
                    {file.additions > 0 && <span className="corilo-sa-diff-add">+{file.additions}</span>}
                    {file.deletions > 0 && <span className="corilo-sa-diff-del">-{file.deletions}</span>}
                  </>
                )}
              </span>
            </button>
          );
        })}
      </div>

      <div className="corilo-sa-diff-viewer">
        {activeFile && (
          activeFile.binary ? (
            <div className="corilo-sa-diff-binary">
              <FileCode size={16} aria-hidden="true" />
              <span>{t('diffBinaryFile').replace('{path}', activeFile.path)}</span>
            </div>
          ) : hasNativeDiffBlock ? (
            <DiffBlock
              key={activeFile.path}
              diffs={[{
                path: activeFile.path,
                oldText: activeFile.oldText ?? null,
                newText: activeFile.newText ?? '',
              }]}
              labels={labels}
              maxLines={240}
            />
          ) : diffData?.diff ? (
            <RawUnifiedDiff diff={diffData.diff} t={t} />
          ) : null
        )}
      </div>
    </div>
  );
}

export function registerDiffReviewTab(ctx, { NS = 'coriloSuperagent', t, notifyToast } = {}) {
  if (typeof ctx?.inject !== 'function') return;

  function SidebarDiffTitle({ useTabInfo }) {
    const { tab } = useTabInfo();
    const taskId = parseDiffResourceAddress(tab?.contentId);
    const cachedTitle = useSyncExternalStore(
      subscribeTaskTitles,
      () => resolveCachedTaskTitle(taskId),
      () => resolveCachedTaskTitle(taskId),
    );
    const label = cachedTitle ? `${t('diffReviewTabTitle')} · ${cachedTitle}` : tab.title;
    return (
      <span className="corilo-sa-sidebar-tab-title" title={label}>
        <GitBranch size={13} aria-hidden="true" />
        <span>{label}</span>
      </span>
    );
  }

  function SidebarDiffBody({ useTabInfo }) {
    const { tab } = useTabInfo();
    const taskId = parseDiffResourceAddress(tab.contentId);
    const [task, setTask] = useState(null);
    const [diffData, setDiffData] = useState(null);
    const [selectedPath, setSelectedPath] = useState('');
    const [loading, setLoading] = useState(false);
    const [busy, setBusy] = useState(false);
    const [confirmAction, setConfirmAction] = useState('');
    const [error, setError] = useState('');
    const seqRef = useRef(0);
    const abortRef = useRef(null);

    const load = useCallback(async () => {
      if (!taskId) return;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const seq = ++seqRef.current;
      setLoading(true);
      setError('');
      try {
        const [taskDetail, diffRes] = await Promise.all([
          apiCall('tasks/read', { id: taskId }, controller.signal).catch(() => null),
          apiCall('worktree/diff', { id: taskId }, controller.signal),
        ]);
        if (controller.signal.aborted || seqRef.current !== seq) return;
        if (taskDetail) {
          setTask(taskDetail);
          if (taskDetail.title) rememberTaskTitle(taskId, taskDetail.title);
        }
        setDiffData(diffRes);
        setSelectedPath((prev) => {
          const files = Array.isArray(diffRes?.files) ? diffRes.files : [];
          if (prev && files.some((f) => f.path === prev)) return prev;
          return files[0]?.path || '';
        });
      } catch (err) {
        if (controller.signal.aborted || seqRef.current !== seq) return;
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (seqRef.current === seq) {
          setLoading(false);
        }
      }
    }, [taskId]);

    useEffect(() => {
      void load();
      return () => {
        abortRef.current?.abort();
        abortRef.current = null;
        seqRef.current += 1;
      };
    }, [load]);

    useEffect(() => {
      const bindCommands = tab?.actions?.bindCommands;
      if (typeof bindCommands !== 'function') return undefined;
      return bindCommands({ refresh: () => { void load(); } });
    }, [tab?.actions, load]);

    async function doMerge() {
      if (!taskId || busy) return;
      setBusy(true);
      setError('');
      try {
        await apiCall('worktree/merge', { id: taskId });
        setConfirmAction('');
        emitMutated({ kind: 'worktree_merge', id: taskId });
        notifyToast?.(t('worktreeMergedOk'));
        await load();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        setConfirmAction('');
      } finally {
        setBusy(false);
      }
    }

    async function doCleanup() {
      if (!taskId || busy) return;
      setBusy(true);
      setError('');
      try {
        await apiCall('worktree/cleanup', {
          id: taskId,
          deleteBranch: true,
          forceDeleteBranch: !task?.worktreeMerged,
        });
        setConfirmAction('');
        emitMutated({ kind: 'worktree_cleanup', id: taskId });
        notifyToast?.(t('worktreeCleanedOk'));
        tab?.actions?.close?.();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        setConfirmAction('');
      } finally {
        setBusy(false);
      }
    }

    if (!taskId) {
      return (
        <div className="corilo-sa corilo-sa-sidebar-diff corilo-sa-diff-pane">
          <p className="corilo-sa-alert">{t('diffInvalidTask')}</p>
        </div>
      );
    }

    const untrackedFiles = Array.isArray(diffData?.untrackedFiles) ? diffData.untrackedFiles : [];
    const displayTitle = task?.title || resolveCachedTaskTitle(taskId) || taskId;
    const isDestructiveCleanup = confirmAction === 'cleanup' && !task?.worktreeMerged;

    return (
      <div className="corilo-sa corilo-sa-sidebar-diff corilo-sa-diff-pane">
        <div className="corilo-sa-diff-pane-head">
          <div className="corilo-sa-diff-pane-title" title={taskId}>
            <GitBranch size={15} aria-hidden="true" />
            <strong>{displayTitle}</strong>
          </div>
          <div className="corilo-sa-actions">
            <button
              type="button"
              className="sa-icon-btn sa-ghost sa-sm"
              disabled={loading || busy}
              aria-label={t('refresh')}
              title={t('refresh')}
              onClick={() => void load()}
            >
              <RefreshCw size={13} />
            </button>
            {!task?.worktreeMerged && !task?.worktreeCleaned && (
              <button
                type="button"
                className="sa-sm sa-primary"
                disabled={busy || loading || diffData?.dirty}
                title={diffData?.dirty ? t('mergeDisabledDirtyHint') : undefined}
                onClick={() => setConfirmAction('merge')}
              >
                <GitMerge size={12} />{t('mergeWorktree')}
              </button>
            )}
            {!task?.worktreeCleaned && (
              <button
                type="button"
                className="sa-sm sa-danger"
                disabled={busy || loading}
                onClick={() => setConfirmAction('cleanup')}
              >
                <Trash2 size={12} />{t('cleanupWorktree')}
              </button>
            )}
          </div>
        </div>

        {confirmAction && (
          <div className="corilo-sa-diff-confirm" data-danger={isDestructiveCleanup ? 'true' : undefined}>
            <span>
              {confirmAction === 'merge'
                ? t('confirmMergeDesc').replace('{branch}', diffData?.worktreeBranch || task?.worktreeBranch || '')
                : formatCleanupConfirmMessage(task, diffData, t)}
            </span>
            <div className="corilo-sa-actions">
              <button type="button" className="sa-sm" disabled={busy} onClick={() => setConfirmAction('')}>
                {t('cancelAction')}
              </button>
              <button
                type="button"
                className={`sa-sm ${confirmAction === 'cleanup' ? 'sa-danger' : 'sa-primary'}`}
                disabled={busy}
                onClick={() => void (confirmAction === 'merge' ? doMerge() : doCleanup())}
              >
                {t('confirmAction')}
              </button>
            </div>
          </div>
        )}

        {error && <p className="corilo-sa-alert" role="alert">{error}</p>}
        {loading && !diffData && <p style={{ margin: 0, color: 'var(--forest-muted)' }}>{t('loadingDiff')}</p>}

        {diffData && (
          <>
            <div className="corilo-sa-meta">
              <span className="corilo-sa-pill" data-tone="accent">
                {diffData.worktreeBranch} → {diffData.baseBranch}
              </span>
              <span>{t('commitsAhead').replace('{n}', String(diffData.aheadCount))}</span>
              {diffData.dirty && <span className="corilo-sa-pill" data-tone="warn">{t('dirtyWorktree')}</span>}
              {untrackedFiles.length > 0 && (
                <span className="corilo-sa-pill" data-tone="warn">
                  {t('untrackedCount').replace('{n}', String(untrackedFiles.length))}
                </span>
              )}
              {diffData.truncated && <span className="corilo-sa-pill" data-tone="warn">{t('diffTruncated')}</span>}
            </div>

            {diffData.dirty && !task?.worktreeMerged && !task?.worktreeCleaned && (
              <p className="corilo-sa-diff-hint" role="note">{t('mergeDisabledDirtyHint')}</p>
            )}

            <StructuredDiffViewer
              diffData={diffData}
              selectedPath={selectedPath}
              onSelectPath={setSelectedPath}
              t={t}
            />
          </>
        )}
      </div>
    );
  }

  ctx.inject(['sidebarRightTabs', 'sidebarRight'], (scope) => {
    if (typeof scope.sidebarRightTabs?.register !== 'function') return;
    scope.effect(
      () => () => {
        cancelPendingDiffOpen();
        cancelPendingDiffOpen = () => {};
      },
      'corilo-superagent: right sidebar diff pending opener cleanup',
    );

    scope.effect(
      () => scope.sidebarRightTabs.register({
        id: DIFF_TAB_ID,
        kind: DIFF_TAB_KIND,
        patterns: ['dsh-resource://corilo-superagent-diff/**'],
        priority: 'extension',
        canOpen: (address) => parseDiffResourceAddress(address) !== null,
        title: (address) => {
          const taskId = parseDiffResourceAddress(address);
          const resolved = resolveCachedTaskTitle(taskId) || taskId;
          return resolved ? `${t('diffReviewTabTitle')} · ${resolved}` : t('diffReviewTabTitle');
        },
      }),
      'corilo-superagent: right sidebar diff review tab type',
    );

    scope.effect(
      () => scope.slots.inject('sidebar.right.pane.tab', () =>
        scope.slots.register(
          { name: 'sidebar.right.pane.tab', key: DIFF_TAB_ID, locale: NS },
          SidebarDiffBody,
        ),
      ),
      'corilo-superagent: right sidebar diff pane body slot',
    );

    scope.effect(
      () => scope.slots.inject('sidebar.right.pane.tab.title', () =>
        scope.slots.register(
          { name: 'sidebar.right.pane.tab.title', key: DIFF_TAB_ID, locale: NS },
          SidebarDiffTitle,
        ),
      ),
      'corilo-superagent: right sidebar diff pane title slot',
    );
  });
}
