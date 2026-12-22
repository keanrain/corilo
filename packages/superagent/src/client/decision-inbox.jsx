import { decisionLabel, isCancelDecision } from '../decision.js';
import { useCancellation } from './dialogs.jsx';
import React, { useState } from 'react';
import { BellRing, ExternalLink, RotateCcw, Send, X } from 'lucide-react';
import { apiCall, emitMutated, formatRelativeTime, userError } from './api.js';

export function DecisionInbox({ inbox = [], t, openSession, onSelectTask, onNotify, onError }) {
  const [confirmCancel, cancelDialog] = useCancellation(t);
  const [replyDrafts, setReplyDrafts] = useState({});
  const [busyIds, setBusyIds] = useState(() => new Set());

  if (!inbox.length) return null;

  const setTaskBusy = (taskId, busy) => {
    setBusyIds((prev) => {
      const next = new Set(prev);
      if (busy) next.add(taskId);
      else next.delete(taskId);
      return next;
    });
  };

  async function decide(taskId, choice) {
    if (busyIds.has(taskId)) return;
    setTaskBusy(taskId, true);
    try {
      const note = (replyDrafts[taskId] || '').trim();
      await apiCall('tasks/decide', { id: taskId, choice, note });
      setReplyDrafts((prev) => ({ ...prev, [taskId]: '' }));
      emitMutated({ kind: 'decide', id: taskId });
      onNotify?.(t('decisionSent'));
    } catch (err) {
      onError?.(err.message);
    } finally {
      setTaskBusy(taskId, false);
    }
  }

  async function sendReply(e, taskId) {
    e.preventDefault();
    const msg = (replyDrafts[taskId] || '').trim();
    if (!msg || busyIds.has(taskId)) return;
    setTaskBusy(taskId, true);
    try {
      await apiCall('tasks/message', { id: taskId, message: msg });
      setReplyDrafts((prev) => ({ ...prev, [taskId]: '' }));
      emitMutated({ kind: 'message', id: taskId });
      onNotify?.(t('decisionSent'));
    } catch (err) {
      onError?.(err.message);
    } finally {
      setTaskBusy(taskId, false);
    }
  }

  async function doRetry(taskId) {
    if (busyIds.has(taskId)) return;
    setTaskBusy(taskId, true);
    try {
      await apiCall('tasks/retry', { id: taskId });
      emitMutated({ kind: 'retry', id: taskId });
    } catch (err) {
      onError?.(err.message);
    } finally {
      setTaskBusy(taskId, false);
    }
  }

  async function doDismiss(taskId) {
    if (busyIds.has(taskId)) return;
    setTaskBusy(taskId, true);
    try {
      await apiCall('tasks/cancel', { id: taskId, reason: t('dismissedReason') });
      emitMutated({ kind: 'cancel', id: taskId });
    } catch (err) {
      onError?.(err.message);
    } finally {
      setTaskBusy(taskId, false);
    }
  }

  return (
    <section className="corilo-sa-inbox" aria-label={t('inboxTitle')}>
      <div className="corilo-sa-section-head">
        <h2>
          <BellRing size={13} aria-hidden="true" />
          <span>{t('inboxTitle')}</span>
          <span className="corilo-sa-tab-count" data-warn="true">{inbox.length}</span>
        </h2>
      </div>

      {cancelDialog}
      {inbox.map((task) => {
        const isWaiting = task.status === 'waiting_human';
        const isFailed = task.status === 'failed';
        const kind = isWaiting ? 'waiting_human' : 'failed';
        const kindLabel = isWaiting ? t('inboxKindWaiting') : t('inboxKindFailed');
        const kindTone = isWaiting ? 'warn' : 'danger';
        const busy = busyIds.has(task.id);

        return (
          <article key={task.id} className="corilo-sa-inbox-card" data-kind={kind} data-task-id={task.id} tabIndex={-1}>
            <div className="corilo-sa-inbox-top">
              <div style={{ minWidth: 0, flex: 1 }}>
                <h3 className="corilo-sa-inbox-title">
                  <button
                    type="button"
                    className="sa-task-link"
                    aria-haspopup="dialog"
                    title={task.title}
                    onClick={() => onSelectTask(task.id)}
                  >
                    {task.title}
                  </button>
                </h3>
                <div className="corilo-sa-meta" style={{ marginTop: 2 }}>
                  <span className="corilo-sa-pill" data-tone={kindTone}>{kindLabel}</span>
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
                        className={`sa-sm corilo-sa-choice-btn${isCancelDecision(choice) ? ' sa-danger' : ''}`}
                        disabled={busy}
                        onClick={() => isCancelDecision(choice)
                          ? confirmCancel(task.title, () => decide(task.id, choice))
                          : void decide(task.id, choice)}
                      >
                        {decisionLabel(choice, t)}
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

            {isFailed && (
              <>
                {(task.error || task.lastSummary) && (
                  <p className="corilo-sa-inbox-error">{task.error ? userError({ message: task.error }) : task.lastSummary}</p>
                )}
                <div className="corilo-sa-actions">
                  <button type="button" className="sa-sm sa-primary" disabled={busy} onClick={() => void doRetry(task.id)}>
                    <RotateCcw size={12} />{t('retry')}
                  </button>
                  <button type="button" className="sa-sm" onClick={() => onSelectTask(task.id)}>
                    {t('viewDetails')}
                  </button>
                  <button type="button" className="sa-sm sa-danger" disabled={busy} onClick={() => confirmCancel(task.title, () => doDismiss(task.id))}>
                    <X size={12} />{t('dismissFailed')}
                  </button>
                </div>
              </>
            )}
          </article>
        );
      })}
    </section>
  );
}
