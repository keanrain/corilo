import React, { useEffect, useState } from 'react';
import { Bot, Check, ExternalLink, GitBranch, Send, X } from 'lucide-react';
import { apiCall, notifyMutated } from './api.js';
import { useStatusStore } from './status-store.js';
import { openDiffInRightSidebar } from './diff-review.jsx';

const ACTION_NAME = 'superagent_decision';

function parseDecisionDetails(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const taskId = typeof raw.taskId === 'string' ? raw.taskId.trim() : '';
  if (!taskId) return null;
  if (raw.prompt !== undefined && typeof raw.prompt !== 'string') return null;
  if (!Array.isArray(raw.options) || raw.options.length < 1 || raw.options.length > 8) return null;
  const options = [];
  for (const item of raw.options) {
    if (typeof item !== 'string' || !item.trim()) return null;
    options.push(item.trim());
  }
  if (raw.allowCustom !== undefined && typeof raw.allowCustom !== 'boolean') return null;
  return {
    taskId,
    prompt: typeof raw.prompt === 'string' ? raw.prompt.trim() : '',
    options,
    allowCustom: raw.allowCustom !== false,
  };
}

export function registerSuperagentActionCardClient(ctx, { NS = 'coriloSuperagent', openPanel, openSession, notifyToast } = {}) {
  if (typeof ctx?.inject !== 'function') return;

  function SuperagentDecisionCardInner({ proposal, decision, summary, fallback, act, t }) {
    const details = parseDecisionDetails(proposal?.details);
    const [customText, setCustomText] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [taskMeta, setTaskMeta] = useState(null);
    const statusSnap = useStatusStore();

    const phase = decision?.phase || '';
    const isDecided = phase === 'decided';
    const isDismissed = phase === 'dismissed';
    const isOpen = !phase || phase === 'failed';
    const taskId = details?.taskId || '';

    useEffect(() => {
      if (!isOpen || !taskId) return undefined;
      const controller = new AbortController();
      apiCall('tasks/read', { id: taskId }, controller.signal)
        .then((res) => {
          if (!controller.signal.aborted && res) setTaskMeta(res);
        })
        .catch(() => {});
      return () => controller.abort();
    }, [isOpen, taskId]);

    if (!details) return fallback;

    const failedError = phase === 'failed' && decision?.data?.error ? String(decision.data.error) : '';
    const displayError = error || failedError;
    const statusTask = Array.isArray(statusSnap?.tasks)
      ? statusSnap.tasks.find((item) => item.id === details.taskId)
      : null;
    const workerSessionId = taskMeta?.workerSessionId || statusTask?.workerSessionId || null;
    const workerParentSessionId = taskMeta?.workerParentSessionId || statusTask?.workerParentSessionId || statusSnap?.masterSessionId || null;
    const hasWorktree = Boolean((taskMeta?.worktreePath || taskMeta?.worktreeBranch) && !taskMeta?.worktreeCleaned);

    function formatRefusal(reason) {
      if (reason === 'not_found') return t('actionCardRefusedNotFound');
      if (reason === 'not_waiting') return t('actionCardRefusedNotWaiting');
      if (reason === 'unauthorized') return t('actionCardRefusedUnauthorized');
      if (reason === 'invalid_choice') return t('actionCardRefusedInvalidChoice');
      return t('actionCardRefusedGeneric');
    }

    async function handleDecide(choice, { attachNote = true } = {}) {
      const cleanChoice = typeof choice === 'string' ? choice.trim() : '';
      if (busy || !cleanChoice) return;
      setBusy(true);
      setError('');
      try {
        const trimmedNote = attachNote ? customText.trim() : '';
        const res = await act('decide', {
          choice: cleanChoice,
          ...(trimmedNote ? { note: trimmedNote } : {}),
        });
        if (!res || res.status === 'unconfirmed') {
          setError(t('actionCardNoReply'));
          return;
        }
        if (res.status === 'refused') {
          setError(formatRefusal(res.reason));
          return;
        }
        if (res.status === 'settled' && res.decision?.phase === 'decided') {
          setCustomText('');
          notifyMutated({ kind: 'decide', id: details.taskId });
          const toastMsg = t('actionCardDecidedToast').replace('{choice}', cleanChoice);
          if (typeof notifyToast === 'function') {
            notifyToast(toastMsg, { success: true, onOpen: openPanel });
          } else {
            ctx.get?.('contextMenus')?.notify?.(toastMsg, true);
          }
          return;
        }
        if (res.decision?.phase === 'failed') {
          setError(res.decision?.data?.error ? String(res.decision.data.error) : t('actionCardRefusedGeneric'));
          return;
        }
        setError(t('actionCardRefusedGeneric'));
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    }

    function handleCustomSubmit(e) {
      e.preventDefault();
      const text = customText.trim();
      if (!text || busy) return;
      void handleDecide(text, { attachNote: false });
    }

    async function handleDismiss() {
      if (busy) return;
      setBusy(true);
      setError('');
      try {
        const res = await act('dismiss');
        if (!res || res.status === 'unconfirmed') {
          setError(t('actionCardNoReply'));
        } else if (res.status === 'refused') {
          setError(formatRefusal(res.reason));
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    }

    function handleInspectDiff() {
      const opened = openDiffInRightSidebar(ctx, details.taskId, {
        parentSessionId: workerParentSessionId,
        masterSessionId: statusSnap?.masterSessionId,
        title: taskMeta?.title || statusTask?.title,
      });
      if (!opened) openPanel?.();
    }

    return (
      <div className="corilo-sa-action-card" data-phase={phase || 'open'}>
        <div className="corilo-sa-action-card-head">
          <span className="corilo-sa-action-card-badge">
            <Bot size={13} aria-hidden="true" />
            <span>{t('actionCardBadge')}</span>
          </span>
          <span className="corilo-sa-action-card-taskid">{details.taskId}</span>
        </div>

        <div className="corilo-sa-action-card-summary">{summary}</div>

        {details.prompt && (
          <p className="corilo-sa-action-card-prompt">{details.prompt}</p>
        )}

        {isOpen && (
          <>
            <div className="corilo-sa-choice-row">
              {details.options.map((choice) => (
                <button
                  key={choice}
                  type="button"
                  className="sa-sm corilo-sa-choice-btn"
                  disabled={busy}
                  onClick={() => void handleDecide(choice, { attachNote: true })}
                >
                  {choice}
                </button>
              ))}
            </div>

            {details.allowCustom && (
              <form className="corilo-sa-inline-reply" onSubmit={handleCustomSubmit}>
                <input
                  type="text"
                  maxLength={2000}
                  value={customText}
                  disabled={busy}
                  aria-label={t('actionCardCustomPlaceholder')}
                  placeholder={t('actionCardCustomPlaceholder')}
                  onChange={(e) => setCustomText(e.target.value)}
                />
                <button
                  type="submit"
                  className="sa-sm sa-primary"
                  disabled={busy || !customText.trim()}
                >
                  <Send size={12} aria-hidden="true" />
                  <span>{t('actionCardSubmitCustom')}</span>
                </button>
              </form>
            )}

            {displayError && <p className="corilo-sa-alert" role="alert">{displayError}</p>}

            <div className="corilo-sa-action-card-footer">
              <div className="corilo-sa-action-card-links">
                <button type="button" className="sa-sm sa-ghost" disabled={busy} onClick={() => openPanel?.()}>
                  <ExternalLink size={12} aria-hidden="true" />
                  <span>{t('actionCardOpenSuperagent')}</span>
                </button>
                {workerSessionId && typeof openSession === 'function' && (
                  <button
                    type="button"
                    className="sa-sm sa-ghost"
                    disabled={busy}
                    onClick={() => openSession(workerSessionId, workerParentSessionId)}
                  >
                    <ExternalLink size={12} aria-hidden="true" />
                    <span>{t('openWorker')}</span>
                  </button>
                )}
                {hasWorktree && (
                  <button type="button" className="sa-sm sa-ghost" disabled={busy} onClick={handleInspectDiff}>
                    <GitBranch size={12} aria-hidden="true" />
                    <span>{t('reviewDiffBtn')}</span>
                  </button>
                )}
              </div>
              <button type="button" className="sa-sm sa-ghost" disabled={busy} onClick={() => void handleDismiss()}>
                <X size={12} aria-hidden="true" />
                <span>{t('actionCardDismiss')}</span>
              </button>
            </div>
          </>
        )}

        {isDecided && (
          <div className="corilo-sa-action-card-settled">
            <div className="corilo-sa-action-card-chosen">
              <Check size={13} aria-hidden="true" />
              <span>{t('actionCardChosen').replace('{choice}', String(decision?.data?.choice || ''))}</span>
            </div>
            {decision?.data?.note && (
              <p className="corilo-sa-action-card-note">{String(decision.data.note)}</p>
            )}
            <div className="corilo-sa-action-card-footer">
              <button type="button" className="sa-sm" onClick={() => openPanel?.()}>
                <ExternalLink size={12} aria-hidden="true" />
                <span>{t('actionCardOpenSuperagent')}</span>
              </button>
            </div>
          </div>
        )}

        {isDismissed && (
          <div className="corilo-sa-action-card-footer" role="status">
            <span className="corilo-sa-pill">{t('actionCardDismissed')}</span>
          </div>
        )}
      </div>
    );
  }

  function SuperagentDecisionCard(props) {
    return <SuperagentDecisionCardInner key={props.proposal?.cardId} {...props} />;
  }

  ctx.inject(['actionCards'], (scope) => {
    if (!scope?.actionCards || typeof scope.actionCards.register !== 'function') return;
    scope.effect(
      () => scope.actionCards.register({
        action: ACTION_NAME,
        locale: NS,
        Body: SuperagentDecisionCard,
      }),
      'corilo-superagent: superagent_decision action card',
    );
  });
}
