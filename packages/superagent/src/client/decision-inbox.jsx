import React, { useState } from 'react';
import { BellRing, ExternalLink, GitBranch, GitMerge, RotateCcw, Send, Trash2 } from 'lucide-react';
import { apiCall, emitMutated, formatCleanupConfirmMessage, formatRelativeTime, reviewMeta, shortenPath } from './api.js';
import { ConfirmDialog } from './dialogs.jsx';

export function DecisionInbox({ inbox = [], workspaces = {}, t, openSession, onSelectTask, onOpenDiff, onNotify, onError }) {
  const [replyDrafts, setReplyDrafts] = useState({});
  const [busyId, setBusyId] = useState('');
  const [confirmState, setConfirmState] = useState(null); // { kind: 'merge' | 'cleanup', task }

  if (!inbox.length) return null;

  async function decide(taskId, choice) {
    setBusyId(taskId);
    try {
      const note = (replyDrafts[taskId] || '').trim();
      await apiCall('tasks/decide', { id: taskId, choice, note });
      setReplyDrafts((prev) => ({ ...prev, [taskId]: '' }));
      emitMutated({ kind: 'decide', id: taskId });
      onNotify?.(t('decisionSent'));
    } catch (err) {
      onError?.(err.message);
    } finally {
      setBusyId('');
    }
  }

  async function sendReply(e, taskId) {
    e.preventDefault();
    const msg = (replyDrafts[taskId] || '').trim();
    if (!msg) return;
    setBusyId(taskId);
    try {
      await apiCall('tasks/message', { id: taskId, message: msg });
      setReplyDrafts((prev) => ({ ...prev, [taskId]: '' }));
      emitMutated({ kind: 'message', id: taskId });
      onNotify?.(t('decisionSent'));
    } catch (err) {
      onError?.(err.message);
    } finally {
      setBusyId('');
    }
  }

  async function doRetry(taskId) {
    setBusyId(taskId);
    try {
      await apiCall('tasks/retry', { id: taskId });
      emitMutated({ kind: 'retry', id: taskId });
    } catch (err) {
      onError?.(err.message);
    } finally {
      setBusyId('');
    }
  }

  async function runConfirmed() {
    if (!confirmState) return;
    const { kind, task } = confirmState;
    setBusyId(task.id);
    try {
      if (kind === 'merge') {
        await apiCall('worktree/merge', { id: task.id });
        onNotify?.(t('worktreeMergedOk'));
      } else {
        await apiCall('worktree/cleanup', {
          id: task.id,
          deleteBranch: true,
          forceDeleteBranch: !task.worktreeMerged,
        });
        onNotify?.(t('worktreeCleanedOk'));
      }
      setConfirmState(null);
      emitMutated({ kind, id: task.id });
    } catch (err) {
      onError?.(err.message);
      setConfirmState(null);
    } finally {
      setBusyId('');
    }
  }

  return (
    <section className="corilo-sa-inbox" aria-label={t('inboxTitle')}>
      <div className="corilo-sa-section-head">
        <h2>
          <BellRing size={13} />
          <span>{t('inboxTitle')}</span>
          <span className="corilo-sa-tab-count" data-warn="true">{inbox.length}</span>
        </h2>
      </div>

      {inbox.map((task) => {
        const isWaiting = task.status === 'waiting_human';
        const isFailed = task.status === 'failed';
        const isWorktreeClosure = task.status === 'done' && task.isolateWorktree && !task.worktreeMerged && !task.worktreeCleaned;
        const kind = isWaiting ? 'waiting_human' : isWorktreeClosure ? 'worktree' : 'failed';
        const rev = reviewMeta(task.reviewStatus, t);
        const busy = busyId === task.id;

        const kindLabel = isWaiting
          ? t('inboxKindWaiting')
          : isWorktreeClosure
            ? t('inboxKindWorktree')
            : t('inboxKindFailed');
        const kindTone = isWaiting ? 'warn' : isWorktreeClosure ? 'accent' : 'danger';

        return (
          <article key={task.id} className="corilo-sa-inbox-card" data-kind={kind} data-task-id={task.id} tabIndex={-1}>
            <div className="corilo-sa-inbox-top">
              <div style={{ minWidth: 0 }}>
                <h3 className="corilo-sa-inbox-title">
                  <button
                    type="button"
                    className="sa-task-link"
                    aria-haspopup="dialog"
                    title={`${task.title} (${task.id})`}
                    onClick={() => onSelectTask(task.id)}
                  >
                    {task.title}
                  </button>
                </h3>
                <div className="corilo-sa-meta" style={{ marginTop: 4 }}>
                  <span className="corilo-sa-pill" data-tone={kindTone}>{kindLabel}</span>
                  {task.worktreeBranch && <span className="corilo-sa-pill">{task.worktreeBranch}</span>}
                  {rev && <span className="corilo-sa-pill" data-tone={rev.tone}>{rev.label}</span>}
                  {(task.worktreePath || task.cwd) && (
                    <code title={task.worktreePath || task.cwd}>{shortenPath(task.worktreePath || task.cwd, workspaces)}</code>
                  )}
                  <span>{formatRelativeTime(task.updatedAt, t)}</span>
                </div>
              </div>
              <div className="corilo-sa-actions">
                {task.workerSessionId && (
                  <button type="button" className="sa-sm" onClick={() => openSession(task.workerSessionId, task.workerParentSessionId)}>
                    <ExternalLink size={12} />{t('openWorker')}
                  </button>
                )}
              </div>
            </div>

            {isWaiting && (
              <>
                {(task.humanAction || task.lastSummary) && (
                  <div className="corilo-sa-question">
                    {task.lastSummary && task.lastSummary !== task.humanAction && (
                      <p className="corilo-sa-question-context">{task.lastSummary}</p>
                    )}
                    <div className="corilo-sa-question-label">{t('needsDecision')}</div>
                    {task.humanAction && (
                      <p className="corilo-sa-question-text">{task.humanAction}</p>
                    )}
                  </div>
                )}
                {task.decisionOptions?.length > 0 && (
                  <div className="corilo-sa-choice-row">
                    {task.decisionOptions.map((choice) => (
                      <button
                        key={choice}
                        type="button"
                        className={`sa-sm corilo-sa-choice-btn${choice === '取消任务' ? ' sa-danger' : ''}`}
                        disabled={busy}
                        onClick={() => void decide(task.id, choice)}
                      >
                        {choice}
                      </button>
                    ))}
                  </div>
                )}
                <form className="corilo-sa-inline-reply" onSubmit={(e) => void sendReply(e, task.id)}>
                  <input
                    aria-label={t('inlineReplyPlaceholder')}
                    placeholder={t('inlineReplyPlaceholder')}
                    value={replyDrafts[task.id] || ''}
                    disabled={busy}
                    onChange={(e) => setReplyDrafts((prev) => ({ ...prev, [task.id]: e.target.value }))}
                  />
                  <button type="submit" className="sa-primary sa-sm" disabled={busy || !(replyDrafts[task.id] || '').trim()}>
                    <Send size={12} />{t('send')}
                  </button>
                </form>
              </>
            )}

            {isWorktreeClosure && (
              <>
                {task.lastSummary && (
                  <p style={{ margin: 0, fontSize: 12.5, color: 'var(--forest-muted)' }}>{task.lastSummary}</p>
                )}
                <div className="corilo-sa-actions">
                  <button type="button" className="sa-sm" disabled={busy} onClick={() => onOpenDiff(task)}>
                    <GitBranch size={12} />{t('inspectDiff')}
                  </button>
                  <button type="button" className="sa-sm sa-primary" disabled={busy} onClick={() => setConfirmState({ kind: 'merge', task })}>
                    <GitMerge size={12} />{t('mergeWorktree')}
                  </button>
                  <button type="button" className="sa-sm sa-danger" disabled={busy} onClick={() => setConfirmState({ kind: 'cleanup', task })}>
                    <Trash2 size={12} />{t('cleanupWorktree')}
                  </button>
                </div>
              </>
            )}

            {isFailed && (
              <>
                {(task.error || task.lastSummary) && (
                  <p style={{ margin: 0, fontSize: 12.5, color: 'var(--forest-danger)' }}>{task.error || task.lastSummary}</p>
                )}
                <div className="corilo-sa-actions">
                  <button type="button" className="sa-sm" disabled={busy} onClick={() => void doRetry(task.id)}>
                    <RotateCcw size={12} />{t('retry')}
                  </button>
                  <button type="button" className="sa-sm" onClick={() => onSelectTask(task.id)}>
                    {t('viewDetails')}
                  </button>
                </div>
              </>
            )}
          </article>
        );
      })}

      <ConfirmDialog
        open={Boolean(confirmState)}
        title={confirmState?.kind === 'merge' ? t('confirmMergeTitle') : t('confirmCleanupTitle')}
        message={
          confirmState?.kind === 'merge'
            ? t('confirmMergeDesc').replace('{branch}', confirmState?.task?.worktreeBranch || '')
            : formatCleanupConfirmMessage(confirmState?.task, null, t)
        }
        confirmLabel={confirmState?.kind === 'merge' ? t('mergeWorktree') : t('cleanupWorktree')}
        danger={confirmState?.kind === 'cleanup'}
        busy={Boolean(busyId)}
        t={t}
        onConfirm={() => void runConfirmed()}
        onCancel={() => setConfirmState(null)}
      />
    </section>
  );
}
