import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { DiffBlock } from '@deepseek-ai/dsh-client-ui-primitives/client';
import { FileCode, GitBranch, GitMerge, RefreshCw, Trash2 } from 'lucide-react';
import { apiCall, emitMutated } from './api.js';

export const DIFF_TAB_ID = '@corilo/superagent-diff';
export const DIFF_TAB_KIND = 'corilo-superagent-diff';
export const DIFF_RESOURCE_PREFIX = 'dsh-resource://corilo-superagent-diff/task/';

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

export function canOpenDiffInRightSidebar(ctx) {
  const sidebarRight = ctx?.get?.('sidebarRight') ?? null;
  if (!sidebarRight || typeof sidebarRight.openResource !== 'function') return false;
  if (typeof sidebarRight.mounted?.getSnapshot === 'function') {
    return Boolean(sidebarRight.mounted.getSnapshot());
  }
  return true;
}

export function openDiffInRightSidebar(ctx, taskId) {
  if (!taskId) return false;
  const sidebarRight = ctx?.get?.('sidebarRight') ?? null;
  if (!sidebarRight || typeof sidebarRight.openResource !== 'function') return false;
  if (typeof sidebarRight.mounted?.getSnapshot === 'function' && !sidebarRight.mounted.getSnapshot()) {
    return false;
  }
  try {
    sidebarRight.openResource(diffResourceAddress(taskId), { kind: DIFF_TAB_KIND });
    return true;
  } catch {
    return false;
  }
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

export function StructuredDiffViewer({ diffData, selectedPath, onSelectPath, t }) {
  const files = Array.isArray(diffData?.files) ? diffData.files : [];
  const labels = useMemo(() => buildDiffBlockLabels(t), [t]);
  const activeFile = files.find((f) => f.path === selectedPath) || files[0] || null;
  const hasNativeDiffBlock = typeof DiffBlock === 'function';

  if (!files.length) {
    if (diffData?.diff) {
      return <RawUnifiedDiff diff={diffData.diff} t={t} />;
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
    return (
      <span className="corilo-sa-sidebar-tab-title">
        <GitBranch size={13} aria-hidden="true" />
        <span>{tab.title}</span>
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

    const load = useCallback(async () => {
      if (!taskId) return;
      setLoading(true);
      setError('');
      try {
        const [taskDetail, diffRes] = await Promise.all([
          apiCall('tasks/read', { id: taskId }).catch(() => null),
          apiCall('worktree/diff', { id: taskId }),
        ]);
        if (taskDetail) setTask(taskDetail);
        setDiffData(diffRes);
        setSelectedPath((prev) => {
          const files = Array.isArray(diffRes?.files) ? diffRes.files : [];
          if (prev && files.some((f) => f.path === prev)) return prev;
          return files[0]?.path || '';
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    }, [taskId]);

    useEffect(() => {
      void load();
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
        <div className="corilo-sa-diff-pane">
          <p className="corilo-sa-alert">{t('diffInvalidTask')}</p>
        </div>
      );
    }

    const untrackedFiles = Array.isArray(diffData?.untrackedFiles) ? diffData.untrackedFiles : [];

    return (
      <div className="corilo-sa corilo-sa-diff-pane">
        <div className="corilo-sa-diff-pane-head">
          <div className="corilo-sa-diff-pane-title">
            <GitBranch size={15} aria-hidden="true" />
            <strong>{task?.title || taskId}</strong>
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
          <div className="corilo-sa-diff-confirm">
            <span>
              {confirmAction === 'merge'
                ? t('confirmMergeDesc').replace('{branch}', diffData?.worktreeBranch || task?.worktreeBranch || '')
                : t('confirmCleanupDesc').replace('{path}', diffData?.worktreePath || task?.worktreePath || '')}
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
      () => scope.sidebarRightTabs.register({
        id: DIFF_TAB_ID,
        kind: DIFF_TAB_KIND,
        patterns: ['dsh-resource://corilo-superagent-diff/**'],
        priority: 'extension',
        canOpen: (address) => parseDiffResourceAddress(address) !== null,
        title: (address) => {
          const taskId = parseDiffResourceAddress(address);
          return taskId ? `${t('diffReviewTabTitle')} · ${taskId}` : t('diffReviewTabTitle');
        },
      }),
      'corilo-superagent: right sidebar diff review tab type',
    );

    scope.slots.inject('sidebar.right.pane.tab', () =>
      scope.slots.register(
        { name: 'sidebar.right.pane.tab', key: DIFF_TAB_ID, locale: NS },
        SidebarDiffBody,
      ),
    );

    scope.slots.inject('sidebar.right.pane.tab.title', () =>
      scope.slots.register(
        { name: 'sidebar.right.pane.tab.title', key: DIFF_TAB_ID, locale: NS },
        SidebarDiffTitle,
      ),
    );
  });
}
