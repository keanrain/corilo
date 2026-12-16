import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Check,
  ExternalLink,
  GitBranch,
  GitMerge,
  PanelRightOpen,
  Plus,
  RotateCcw,
  Send,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import {
  apiCall,
  emitMutated,
  formatCleanupConfirmMessage,
  formatDateTime,
  formatTokens,
  reviewMeta,
  roleMeta,
  shortenPath,
  statusMeta,
} from './api.js';
import {
  StructuredDiffViewer,
  canOpenDiffInRightSidebar,
  openDiffInRightSidebar,
} from './diff-review.jsx';

// Native modal stacking keeps Tab and Escape inside the topmost dialog.
// Closing in layout cleanup lets the browser restore the opener before unmount.
function Modal({ children, label, role = 'dialog', busy, onDismiss }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    const opener = document.activeElement;
    const panel = dialog.closest('.corilo-sa');
    const anchor = opener?.getBoundingClientRect();
    if (anchor) dialog.style.setProperty('--sa-origin', `${anchor.x + anchor.width / 2}px ${anchor.y + anchor.height / 2}px`);
    dialog.showModal();
    dialog.querySelector('[data-initial-focus]')?.focus();
    return () => {
      dialog.close();
      if (opener && !opener.isConnected) panel?.querySelector('[role="tab"][aria-selected="true"]')?.focus();
    };
  }, []);
  return (
    <dialog className="corilo-sa-backdrop" ref={ref} role={role} aria-modal="true" aria-label={label}
      onCancel={event => { event.preventDefault(); if (!busy) onDismiss(); }}
      onClick={event => { if (event.target === event.currentTarget && !busy) onDismiss(); }}>
      {children}
    </dialog>
  );
}

export function ConfirmDialog({ open, title, message, confirmLabel, danger = false, busy = false, t, onConfirm, onCancel }) {
  if (!open) return null;

  return (
    <Modal label={title} busy={busy} onDismiss={onCancel} role="alertdialog">
      <div className="corilo-sa-modal corilo-sa-modal-sm">
        <div className="corilo-sa-modal-head">
          <h2>{title}</h2>
          <button type="button" className="sa-icon-btn sa-ghost" onClick={onCancel} disabled={busy} aria-label={t('close')}>
            <X size={15} />
          </button>
        </div>
        <p style={{ margin: 0, color: 'var(--forest-muted)' }}>{message}</p>
        <div className="corilo-sa-modal-footer">
          <button type="button" onClick={onCancel} disabled={busy}>{t('cancelAction')}</button>
          <button type="button" className={danger ? 'sa-danger' : 'sa-primary'} disabled={busy} onClick={onConfirm}>
            {confirmLabel || t('confirmAction')}
          </button>
        </div>
      </div>
    </Modal>
  );
}

export function DispatchDialog({ open, workspaces = {}, existingTasks = [], defaultAutoReview = false, t, onClose, onNotify }) {
  const [title, setTitle] = useState('');
  const [brief, setBrief] = useState('');
  const [role, setRole] = useState('worker');
  const [cwdSelect, setCwdSelect] = useState('__default__');
  const [customCwd, setCustomCwd] = useState('');
  const [dependsOn, setDependsOn] = useState([]);
  const [isolateWorktree, setIsolateWorktree] = useState(false);
  const [autoReview, setAutoReview] = useState(defaultAutoReview);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setTitle('');
    setBrief('');
    setRole('worker');
    setCwdSelect('__default__');
    setCustomCwd('');
    setDependsOn([]);
    setIsolateWorktree(false);
    setAutoReview(Boolean(defaultAutoReview));
    setBusy(false);
    setError('');
  }, [open, defaultAutoReview]);

  if (!open) return null;

  const aliasEntries = Object.entries(workspaces || {});
  const depCandidates = (existingTasks || []).filter((item) => item.status !== 'cancelled').slice(0, 12);

  function toggleDep(depId) {
    setDependsOn((prev) => (prev.includes(depId) ? prev.filter((x) => x !== depId) : [...prev, depId]));
  }

  async function submit(e) {
    e.preventDefault();
    if (busy || !title.trim() || !brief.trim()) return;
    setBusy(true);
    setError('');
    try {
      const resolvedCwd = cwdSelect === '__custom__'
        ? customCwd.trim()
        : (cwdSelect === '__default__' ? '' : cwdSelect);

      const cleanTitle = title.trim();
      await apiCall('tasks/dispatch', {
        title: cleanTitle,
        brief: brief.trim(),
        role,
        ...(resolvedCwd ? { cwd: resolvedCwd } : {}),
        ...(dependsOn.length ? { dependsOn } : {}),
        ...(role === 'worker' && isolateWorktree ? { isolateWorktree: true } : {}),
        ...(role === 'worker' ? { autoReview } : {}),
      });
      emitMutated({ kind: 'dispatch' });
      onNotify?.(t('taskDispatchedToast').replace('{title}', cleanTitle));
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal label={t('newTask')} busy={busy} onDismiss={onClose}>
      <div className="corilo-sa-modal">
        <div className="corilo-sa-modal-head">
          <h2>{t('newTask')}</h2>
          <button type="button" className="sa-icon-btn sa-ghost" onClick={onClose} disabled={busy} aria-label={t('close')}>
            <X size={15} />
          </button>
        </div>
        <form className="corilo-sa-form" onSubmit={submit}>
          <div>
            <div style={{ fontSize: 12, fontWeight: 500, color: 'var(--forest-muted)', marginBottom: 6 }}>{t('taskRole')}</div>
            <div className="corilo-sa-segmented" role="group">
              <button type="button" aria-pressed={role === 'worker'} disabled={busy} onClick={() => setRole('worker')}>
                {t('roleWorker')}
              </button>
              <button
                type="button"
                aria-pressed={role === 'researcher'}
                disabled={busy}
                onClick={() => { setRole('researcher'); setIsolateWorktree(false); }}
              >
                {t('roleResearcher')}
              </button>
            </div>
          </div>

          <label>
            {t('taskTitle')}
            <input
              data-initial-focus
              required
              maxLength={160}
              placeholder={t('taskTitlePlaceholder')}
              value={title}
              disabled={busy}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <label>
            {t('taskBrief')}
            <textarea
              required
              rows={5}
              placeholder={t('taskBriefPlaceholder')}
              value={brief}
              disabled={busy}
              onChange={(e) => setBrief(e.target.value)}
            />
          </label>
          <label>
            {t('taskCwd')}
            <select value={cwdSelect} disabled={busy} onChange={(e) => setCwdSelect(e.target.value)}>
              <option value="__default__">{t('cwdDefaultOption')}</option>
              {aliasEntries.map(([alias, path]) => (
                <option key={alias} value={alias}>{alias} ({path})</option>
              ))}
              <option value="__custom__">{t('cwdCustomOption')}</option>
            </select>
          </label>
          {cwdSelect === '__custom__' && (
            <label>
              {t('taskCwdCustom')}
              <input
                placeholder={t('taskCwdPlaceholder')}
                value={customCwd}
                disabled={busy}
                onChange={(e) => setCustomCwd(e.target.value)}
              />
            </label>
          )}

          {depCandidates.length > 0 && (
            <div>
              <div style={{ fontSize: 12, fontWeight: 500, color: 'var(--forest-muted)', marginBottom: 6 }}>{t('dependsOnSelect')}</div>
              <div className="corilo-sa-choice-row">
                {depCandidates.map((item) => {
                  const selected = dependsOn.includes(item.id);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className="sa-sm"
                      aria-pressed={selected}
                      style={selected ? { background: 'var(--forest-fill)', color: 'var(--forest-fill-text)', borderColor: 'var(--forest-fill)' } : undefined}
                      onClick={() => toggleDep(item.id)}
                    >
                      {selected && <Check size={11} />}
                      {item.title}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {role === 'worker' && (
            <>
              <label className="corilo-sa-checkbox">
                <input
                  type="checkbox"
                  checked={isolateWorktree}
                  disabled={busy}
                  onChange={(e) => setIsolateWorktree(e.target.checked)}
                />
                <span>{t('isolateWorktree')}</span>
              </label>
              <label className="corilo-sa-checkbox">
                <input
                  type="checkbox"
                  checked={autoReview}
                  disabled={busy}
                  onChange={(e) => setAutoReview(e.target.checked)}
                />
                <span>{t('autoReviewTask')}</span>
              </label>
            </>
          )}

          {error && <p className="corilo-sa-alert" role="alert">{error}</p>}
          <div className="corilo-sa-modal-footer">
            <button type="button" disabled={busy} onClick={onClose}>{t('close')}</button>
            <button type="submit" className="sa-primary" disabled={busy || !title.trim() || !brief.trim()}>
              <Plus size={14} />{t('submit')}
            </button>
          </div>
        </form>
      </div>
    </Modal>
  );
}

export function DiffModal({ ctx, task, masterSessionId, t, onClose, onNotify }) {
  const [diffData, setDiffData] = useState(null);
  const [selectedPath, setSelectedPath] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmKind, setConfirmKind] = useState('');

  const load = useCallback(async () => {
    if (!task?.id) return;
    setLoading(true);
    setError('');
    try {
      const res = await apiCall('worktree/diff', { id: task.id });
      setDiffData(res);
      setSelectedPath((prev) => {
        const files = Array.isArray(res?.files) ? res.files : [];
        if (prev && files.some((f) => f.path === prev)) return prev;
        return files[0]?.path || '';
      });
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [task?.id]);

  useEffect(() => {
    setDiffData(null);
    setSelectedPath('');
    if (task?.id) void load();
  }, [task?.id, load]);

  if (!task?.id) return null;

  async function doMerge() {
    setBusy(true);
    setError('');
    try {
      await apiCall('worktree/merge', { id: task.id });
      setConfirmKind('');
      emitMutated({ kind: 'worktree_merge', id: task.id });
      onNotify?.(t('worktreeMergedOk'));
      onClose();
    } catch (err) {
      setError(err.message);
      setConfirmKind('');
    } finally {
      setBusy(false);
    }
  }

  async function doCleanup() {
    setBusy(true);
    setError('');
    try {
      await apiCall('worktree/cleanup', {
        id: task.id,
        deleteBranch: true,
        forceDeleteBranch: !task.worktreeMerged,
      });
      setConfirmKind('');
      emitMutated({ kind: 'worktree_cleanup', id: task.id });
      onNotify?.(t('worktreeCleanedOk'));
      onClose();
    } catch (err) {
      setError(err.message);
      setConfirmKind('');
    } finally {
      setBusy(false);
    }
  }

  const sidebarTarget = {
    parentSessionId: task.workerParentSessionId,
    masterSessionId,
    title: task.title,
  };
  const canOpenRight = canOpenDiffInRightSidebar(ctx, sidebarTarget);
  const files = Array.isArray(diffData?.files) ? diffData.files : [];
  const lines = (diffData?.diff || '').split('\n');
  const untrackedFiles = Array.isArray(diffData?.untrackedFiles) ? diffData.untrackedFiles : [];
  const hasAnyDiff = files.length > 0 || Boolean(diffData?.diff) || untrackedFiles.length > 0;

  function handleOpenRightSidebar() {
    if (openDiffInRightSidebar(ctx, task.id, sidebarTarget)) {
      onClose();
    }
  }

  return (
    <>
      <Modal label={t('inspectDiff')} busy={busy} onDismiss={onClose}>
        <div className="corilo-sa-modal corilo-sa-modal-wide">
          <div className="corilo-sa-modal-head">
            <h2 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <GitBranch size={16} />
              <span>{task.title}</span>
            </h2>
            <div className="corilo-sa-actions">
              {canOpenRight && (
                <button type="button" className="sa-sm" disabled={busy} onClick={handleOpenRightSidebar}>
                  <PanelRightOpen size={13} />{t('openDiffRightSidebar')}
                </button>
              )}
              <button type="button" className="sa-icon-btn sa-ghost" onClick={onClose} disabled={busy} aria-label={t('close')}>
                <X size={15} />
              </button>
            </div>
          </div>

          {error && <p className="corilo-sa-alert" role="alert">{error}</p>}
          {loading && <p style={{ margin: 0, color: 'var(--forest-muted)' }}>{t('loadingDiff')}</p>}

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

              {diffData.dirty && !task.worktreeMerged && !task.worktreeCleaned && (
                <p className="corilo-sa-diff-hint" role="note">{t('mergeDisabledDirtyHint')}</p>
              )}

              {files.length > 0 ? (
                <StructuredDiffViewer
                  diffData={diffData}
                  selectedPath={selectedPath}
                  onSelectPath={setSelectedPath}
                  t={t}
                />
              ) : (
                <>
                  {untrackedFiles.length > 0 && (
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
                  )}

                  {diffData.stat && (
                    <pre className="corilo-sa-diff-box" style={{ padding: '8px 12px', maxHeight: 140 }}>
                      {diffData.stat}
                    </pre>
                  )}

                  {diffData.diff ? (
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
                  ) : !hasAnyDiff ? (
                    <p style={{ margin: 0, color: 'var(--forest-muted)' }}>{t('noDiffChanges')}</p>
                  ) : null}
                </>
              )}
            </>
          )}

          <div className="corilo-sa-modal-footer">
            {!task.worktreeCleaned && (
              <button type="button" className="sa-danger" disabled={busy} onClick={() => setConfirmKind('cleanup')}>
                <Trash2 size={13} />{t('cleanupWorktree')}
              </button>
            )}
            {!task.worktreeMerged && !task.worktreeCleaned && (
              <button
                type="button"
                className="sa-primary"
                disabled={busy || diffData?.dirty}
                title={diffData?.dirty ? t('mergeDisabledDirtyHint') : undefined}
                onClick={() => setConfirmKind('merge')}
              >
                <GitMerge size={13} />{t('mergeWorktree')}
              </button>
            )}
            <button type="button" disabled={busy} onClick={onClose}>{t('close')}</button>
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        open={confirmKind === 'merge'}
        title={t('confirmMergeTitle')}
        message={t('confirmMergeDesc').replace('{branch}', task.worktreeBranch || '')}
        confirmLabel={t('mergeWorktree')}
        busy={busy}
        t={t}
        onConfirm={() => void doMerge()}
        onCancel={() => setConfirmKind('')}
      />
      <ConfirmDialog
        open={confirmKind === 'cleanup'}
        title={t('confirmCleanupTitle')}
        message={formatCleanupConfirmMessage(task, diffData, t)}
        confirmLabel={t('cleanupWorktree')}
        danger
        busy={busy}
        t={t}
        onConfirm={() => void doCleanup()}
        onCancel={() => setConfirmKind('')}
      />
    </>
  );
}

export function TaskDetailDialog({ taskId, workspaces = {}, t, openSession, onOpenDiff, onClose, onNotify }) {
  const [task, setTask] = useState(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    if (!taskId) return;
    try {
      const detail = await apiCall('tasks/read', { id: taskId });
      setTask(detail);
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }, [taskId]);

  useEffect(() => {
    setTask(null);
    setMessage('');
    setError('');
    if (taskId) void load();
  }, [taskId, load]);

  if (!taskId) return null;

  async function sendFollowup(e) {
    e.preventDefault();
    if (busy || !message.trim()) return;
    setBusy(true);
    setError('');
    try {
      await apiCall('tasks/message', { id: taskId, message: message.trim() });
      setMessage('');
      await load();
      emitMutated({ kind: 'message', id: taskId });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function pickChoice(choice) {
    setBusy(true);
    setError('');
    try {
      await apiCall('tasks/decide', { id: taskId, choice, note: message.trim() });
      setMessage('');
      await load();
      emitMutated({ kind: 'decide', id: taskId });
      onNotify?.(t('decisionSent'));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function doRetry() {
    setBusy(true);
    try {
      await apiCall('tasks/retry', { id: taskId });
      await load();
      emitMutated({ kind: 'retry', id: taskId });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function doCancel() {
    setBusy(true);
    try {
      await apiCall('tasks/cancel', { id: taskId });
      await load();
      emitMutated({ kind: 'cancel', id: taskId });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const badge = task ? statusMeta(task.status, t) : null;
  const rMeta = task ? roleMeta(task.role, t) : null;
  const rev = task ? reviewMeta(task.reviewStatus, t) : null;
  const canRetry = task && ['failed', 'waiting_human', 'cancelled', 'done'].includes(task.status);
  const canCancel = task && ['queued', 'running', 'waiting_human'].includes(task.status);

  return (
    <Modal label={task?.title || taskId} busy={busy} onDismiss={onClose}>
      <div className="corilo-sa-modal">
        <div className="corilo-sa-modal-head">
          <h2>{task?.title || taskId}</h2>
          <button type="button" className="sa-icon-btn sa-ghost" onClick={onClose} disabled={busy} aria-label={t('close')}>
            <X size={15} />
          </button>
        </div>

        {error && <p className="corilo-sa-alert" role="alert">{error}</p>}

        {task && (
          <>
            <div className="corilo-sa-meta">
              <span className="corilo-sa-pill" data-tone={badge.tone}>
                <span className="corilo-sa-dot" data-tone={badge.tone} />
                {badge.label}
              </span>
              {task.role !== 'worker' && <span className="corilo-sa-pill">{rMeta.label}</span>}
              {rev && <span className="corilo-sa-pill" data-tone={rev.tone}>{rev.label}</span>}
              <span>{task.id}</span>
              {task.worktreeBranch && <span className="corilo-sa-pill">{task.worktreeBranch}</span>}
              {task.worktreeMerged && <span className="corilo-sa-pill" data-tone="accent">{t('mergedBadge')}</span>}
              {(task.worktreePath || task.cwd) && (
                <code title={task.worktreePath || task.cwd}>{shortenPath(task.worktreePath || task.cwd, workspaces)}</code>
              )}
            </div>

            <div className="corilo-sa-meta" style={{ fontVariantNumeric: 'tabular-nums' }}>
              <span>{t('usageTokens')}: {formatTokens(task.totalTokens)} ({t('usageInOut').replace('{in}', formatTokens(task.inputTokens)).replace('{out}', formatTokens(task.outputTokens))})</span>
              <span>{t('usageTurns').replace('{turns}', String(task.turns || 0)).replace('{steps}', String(task.steps || 0))}</span>
              {task.createdAt && <span>{formatDateTime(task.createdAt)}</span>}
            </div>

            <div className="corilo-sa-actions">
              {task.workerSessionId && (
                <button type="button" className="sa-sm" onClick={() => openSession(task.workerSessionId, task.workerParentSessionId)}>
                  <ExternalLink size={12} />{t('openWorker')}
                </button>
              )}
              {task.worktreePath && !task.worktreeCleaned && (
                <button type="button" className="sa-sm" onClick={() => onOpenDiff?.(task)}>
                  <GitBranch size={12} />{t('inspectDiff')}
                </button>
              )}
              {canRetry && (
                <button type="button" className="sa-sm" disabled={busy} onClick={() => void doRetry()}>
                  <RotateCcw size={12} />{t('retry')}
                </button>
              )}
              {canCancel && (
                <button type="button" className="sa-sm sa-danger" disabled={busy} onClick={() => void doCancel()}>
                  <XCircle size={12} />{t('cancel')}
                </button>
              )}
            </div>

            <p style={{ margin: 0, whiteSpace: 'pre-wrap', color: 'var(--forest-muted)' }}>{task.brief}</p>

            {task.dependsOn?.length > 0 && (
              <div className="corilo-sa-meta">
                <span>{t('dependsOnLabel')}: {task.dependsOn.join(', ')}</span>
              </div>
            )}

            {task.artifacts?.length > 0 && (
              <div>
                <h3 style={{ margin: '0 0 6px', fontSize: 12, color: 'var(--forest-muted)' }}>{t('artifactsLabel')}</h3>
                <div className="corilo-sa-artifacts" style={{ paddingLeft: 0 }}>
                  {task.artifacts.map((art, i) => (
                    <span key={`${art.label}-${i}`} className="corilo-sa-artifact">
                      <strong>{art.label}</strong>
                      <code>{art.path}</code>
                    </span>
                  ))}
                </div>
              </div>
            )}

            {task.humanAction && (
              <div className="corilo-sa-question">
                <strong>{t('needsDecision')}:</strong> {task.humanAction}
                {task.decisionOptions?.length > 0 && (
                  <div className="corilo-sa-choice-row" style={{ marginTop: 8 }}>
                    {task.decisionOptions.map((choice) => (
                      <button
                        key={choice}
                        type="button"
                        className="sa-sm corilo-sa-choice-btn"
                        disabled={busy}
                        onClick={() => void pickChoice(choice)}
                      >
                        {choice}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div>
              <h3 style={{ margin: '0 0 8px', fontSize: 12, color: 'var(--forest-muted)' }}>{t('reports')}</h3>
              {!task.reports?.length ? (
                <p style={{ margin: 0, color: 'var(--forest-faint)' }}>{t('noReports')}</p>
              ) : (
                <ul className="corilo-sa-reports">
                  {task.reports.map((rep) => (
                    <li key={rep.id}>
                      <div className="corilo-sa-meta">
                        <strong style={{ color: 'var(--forest-text)' }}>{rep.kind}</strong>
                        <span>{formatDateTime(rep.createdAt)}</span>
                      </div>
                      <span style={{ whiteSpace: 'pre-wrap' }}>{rep.summary}</span>
                      {rep.humanAction && <em style={{ color: 'var(--forest-warning)' }}>{rep.humanAction}</em>}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {task.status !== 'cancelled' && (
              <form className="corilo-sa-form" onSubmit={sendFollowup}>
                <textarea
                  rows={2}
                  placeholder={t('followupPlaceholder')}
                  value={message}
                  disabled={busy}
                  onChange={(e) => setMessage(e.target.value)}
                />
                <div className="corilo-sa-modal-footer">
                  <button type="submit" className="sa-primary" disabled={busy || !message.trim()}>
                    <Send size={13} />{t('send')}
                  </button>
                </div>
              </form>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
