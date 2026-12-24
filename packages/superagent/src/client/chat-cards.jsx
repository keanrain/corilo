import { decisionLabel, isCancelDecision } from '../decision.js';
import { useCancellation } from './dialogs.jsx';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Bot, ExternalLink } from 'lucide-react';
import {
  apiCall,
  emitMutated,
  onMutated,
  roleMeta,
  statusMeta,
} from './api.js';
import { statusStore } from './status-store.js';

const TERMINAL_STATUSES = new Set(['done', 'failed', 'cancelled']);

function extractJsonResult(block) {
  if (!block || block.kind !== 'tool-result' || block.isError) return null;
  const parts = [];
  for (const item of block.content || []) {
    if (item?.type === 'text' && item.text) parts.push(item.text);
  }
  if (!parts.length) return null;
  try {
    return JSON.parse(parts.join('\n'));
  } catch {
    return null;
  }
}

function extractRawArgs(block) {
  const raw = block?.argsRaw || block?.call?.argsRaw;
  if (!raw || typeof raw !== 'string') return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function LiveTaskToolCard({ ctx, block, phase, t, openSession, openPanel, notifyToast }) {
  const settled = phase === 'result';
  const resultJson = settled ? extractJsonResult(block) : null;
  const args = extractRawArgs(block);
  const [confirmCancel, cancelDialog] = useCancellation(t);
  const taskId = resultJson?.id || args?.task_id || '';
  const initialTerminal = Boolean(resultJson?.status && TERMINAL_STATUSES.has(resultJson.status));

  const [liveTask, setLiveTask] = useState(resultJson?.id ? resultJson : null);
  const [busyChoice, setBusyChoice] = useState('');
  const [error, setError] = useState('');
  const mountedRef = useRef(true);
  const abortRef = useRef(null);
  const reqSeqRef = useRef(0);
  const lastObservedRef = useRef({
    status: resultJson?.status || '',
    updatedAt: resultJson?.updatedAt || '',
    checkedTerminal: initialTerminal,
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      abortRef.current = null;
      reqSeqRef.current += 1;
    };
  }, []);

  const refreshTask = useCallback(async () => {
    if (!taskId) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++reqSeqRef.current;
    try {
      const next = await apiCall('tasks/read', { id: taskId }, controller.signal);
      if (!mountedRef.current || controller.signal.aborted || reqSeqRef.current !== seq) return;
      setLiveTask(next);
      lastObservedRef.current = {
        status: next?.status || '',
        updatedAt: next?.updatedAt || '',
        checkedTerminal: TERMINAL_STATUSES.has(next?.status),
      };
      setError('');
    } catch {}
  }, [taskId]);

  useEffect(() => {
    if (resultJson?.id) {
      setLiveTask((prev) => {
        if (prev && prev.id === resultJson.id && prev.updatedAt && resultJson.updatedAt && prev.updatedAt > resultJson.updatedAt) {
          return prev;
        }
        return resultJson;
      });
    }
  }, [resultJson?.id, resultJson?.status, resultJson?.updatedAt]);

  useEffect(() => {
    if (!taskId) return;
    if (initialTerminal) {
      lastObservedRef.current = {
        status: resultJson?.status || '',
        updatedAt: resultJson?.updatedAt || '',
        checkedTerminal: true,
      };
      return;
    }
    lastObservedRef.current = { status: '', updatedAt: '', checkedTerminal: false };
    void refreshTask();
  }, [taskId, initialTerminal, resultJson?.status, resultJson?.updatedAt, refreshTask]);

  const activeStatus = liveTask?.status;
  const isTerminal = Boolean(activeStatus && TERMINAL_STATUSES.has(activeStatus));

  useEffect(() => {
    if (!taskId) return undefined;
    const unsubMutated = onMutated((detail) => {
      if (detail?.id && detail.id !== taskId && detail.kind !== 'clear_finished') return;
      if (isTerminal && detail?.id !== taskId && detail.kind !== 'clear_finished') return;
      void refreshTask();
    });
    if (isTerminal) return unsubMutated;

    const handleStatusChange = () => {
      const snap = statusStore.getSnapshot();
      if (!snap.loaded) return;
      const match = snap.tasks.find((item) => item.id === taskId);
      const prev = lastObservedRef.current;
      if (match) {
        if (match.status !== prev.status || match.updatedAt !== prev.updatedAt) {
          lastObservedRef.current = {
            status: match.status,
            updatedAt: match.updatedAt,
            checkedTerminal: false,
          };
          void refreshTask();
        }
      } else if (!prev.checkedTerminal) {
        lastObservedRef.current = { ...prev, checkedTerminal: true };
        void refreshTask();
      }
    };

    const unsubStatus = statusStore.subscribe(handleStatusChange);
    handleStatusChange();
    return () => {
      unsubMutated();
      unsubStatus();
    };
  }, [taskId, isTerminal, refreshTask]);

  async function pickChoice(choice) {
    if (!taskId || busyChoice) return;
    setBusyChoice(choice);
    setError('');
    try {
      await apiCall('tasks/decide', { id: taskId, choice, note: '' });
      emitMutated({ kind: 'decide', id: taskId });
      notifyToast?.(t('decisionSent'), { onOpen: openPanel });
    } catch (err) {
      if (mountedRef.current) setError(err.message);
    } finally {
      if (mountedRef.current) setBusyChoice('');
    }
  }

  if (settled && block?.isError) {
    return (
      <div className="corilo-sa-chat-row" style={{ color: 'var(--forest-danger)' }}>
        <Bot size={14} />
        <span>{t('taskDetails')} · {t('statusFailed')}</span>
      </div>
    );
  }

  const task = liveTask || resultJson;
  const title = task?.title || args?.title || (phase === 'preparing' ? t('dispatchingTask') : t('taskDetails'));
  const status = task?.status || 'queued';
  const sMeta = statusMeta(status, t);
  const role = task?.role || args?.role || 'worker';
  const rMeta = roleMeta(role, t);

  return (
    <div className="corilo-sa-chat-card" aria-label={title}>
      {cancelDialog}
      <div className="corilo-sa-chat-card-top">
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
          <span className="corilo-sa-dot" data-tone={sMeta.tone} />
          <strong title={title} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{title}</strong>
          {role !== 'worker' && <span className="corilo-sa-pill">{rMeta.short}</span>}
        </div>
        <span className="corilo-sa-pill" data-tone={sMeta.tone}>{sMeta.label}</span>
      </div>

      {(task?.lastSummary || args?.brief) && (
        <div style={{ fontSize: 12, color: 'var(--forest-muted)', overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }}>
          {task?.lastSummary || args.brief}
        </div>
      )}

      {task?.status === 'waiting_human' && task.humanAction && (
        <div className="corilo-sa-question" style={{ padding: '7px 10px', fontSize: 12 }}>
          <strong>{t('needsDecision')}:</strong> {task.humanAction}
          {task.decisionOptions?.length > 0 && (
            <div className="corilo-sa-choice-row" style={{ marginTop: 6 }}>
              {task.decisionOptions.map((choice) => (
                <button
                  key={choice}
                  type="button"
                  className={isCancelDecision(choice) ? "sa-sm corilo-sa-choice-btn sa-danger" : "sa-sm corilo-sa-choice-btn"}
                  disabled={Boolean(busyChoice)}
                  onClick={() => isCancelDecision(choice)
                    ? confirmCancel(title, () => pickChoice(choice))
                    : void pickChoice(choice)}
                >
                  {decisionLabel(choice, t)}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {error && <div className="corilo-sa-alert" style={{ padding: '6px 10px' }}>{error}</div>}

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <div className="corilo-sa-actions">
          {task?.workerSessionId && (
            <button type="button" className="sa-sm" onClick={() => openSession(task.workerSessionId, task.workerParentSessionId)}>
              <ExternalLink size={11} />{t('openWorker')}
            </button>
          )}
          <button type="button" className="sa-sm" onClick={openPanel}>
            <ArrowUpRight size={11} />{t('openPanelBtn')}
          </button>
        </div>
      </div>
    </div>
  );
}

function makeCompactToolRow(labelKey, summarize) {
  return function CompactSuperagentRow({ block, phase, t }) {
    const label = t(labelKey);
    if (phase !== 'result') {
      return (
        <div className="corilo-sa-chat-row">
          <Bot size={13} />
          <span>{label}…</span>
        </div>
      );
    }
    if (block?.isError) {
      const reason = t('statusFailed');
      return (
        <div className="corilo-sa-chat-row" style={{ color: 'var(--forest-danger)' }}>
          <Bot size={13} />
          <span>{t('toolErrorLine').replace('{label}', label).replace('{reason}', String(reason))}</span>
        </div>
      );
    }
    const data = extractJsonResult(block);
    const detail = summarize(data, t);
    return (
      <div className="corilo-sa-chat-row">
        <Bot size={13} />
        <span>{label}{detail ? ` · ${detail}` : ''}</span>
      </div>
    );
  };
}

const learningCardDefinition = {
  kind: 'corilo-learning-entry',
  target: 'chat',
  match(event) {
    if (event.type === 'tool/result' && event.surfaceOp === 'append' && event.data.meta?.coriloLearning?.value?.topicId) {
      return { id: String(event.seq), role: 'start' };
    }
    return null;
  },
  start: (_context, { event }) => ({ anchorSeq: event.seq, ...event.data.meta.coriloLearning }),
  buildViewNode(context) {
    return {
      key: context.key, id: context.id, kind: 'corilo-learning-entry', target: 'chat', anchorSeq: context.state.anchorSeq,
      location: context.start?.location ?? { kind: 'unresolved' }, groupTree: 'turn', visibility: 'visible', data: context.state,
    };
  },
};

function LearningToolCard({ data, t, openSession, summary, useSession }) {
  const coordinatorSessionId = useSession((session) => session.sessionId);
  const [requestId, setRequestId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!data?.topicId || (!summary && !data.sessionId)) return null;

  async function enterLearning() {
    if (data.sessionId) {
      openSession(data.sessionId);
      return;
    }
    setError('');
    setBusy(true);
    try {
      const id = requestId || globalThis.crypto.randomUUID();
      setRequestId(id);
      const opened = await apiCall('learning/resume', { topicId: data.topicId, requestId: id, coordinatorSessionId });
      openSession(opened.sessionId);
      setRequestId('');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="corilo-sa-chat-row">
      <span>
        {data.courseName || data.name}
        {summary && data.courseName && ` · ${t('learningMastered', { mastered: data.mastered, total: data.total })} · ${t('learningDue', { due: data.due })}`}
      </span>
      <button type="button" className="sa-sm" onClick={enterLearning} disabled={busy}>
        {t('learningEnter')} <ArrowUpRight size={14} aria-hidden="true" />
      </button>
      {error && <span role="alert">{error}</span>}
    </div>
  );
}

export function registerChatSlots(ctx, { NS, fallbackT, openSession, openLearning, openPanel, notifyToast }) {
  const withT = (props) => props.t || fallbackT;

  for (const toolName of ['superagent_dispatch', 'superagent_read']) {
    ctx.slots.inject('tool.call.toolview', () =>
      ctx.slots.register(
        { name: 'tool.call.toolview', key: toolName, locale: NS },
        (props) => (
          <LiveTaskToolCard
            ctx={ctx}
            block={props.block}
            phase={props.phase}
            t={withT(props)}
            openSession={openSession}
            openPanel={openPanel}
            notifyToast={notifyToast}
          />
        ),
      ),
    );
  }

  ctx.effect(() => ctx.uiConversation.events.register(learningCardDefinition), 'corilo-superagent: learning entry');
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register(
    { name: 'conversation.chat.node', key: learningCardDefinition.kind, locale: NS },
    (props) => <LearningToolCard data={props.node.data.value} t={withT(props)}
      openSession={openLearning} summary={props.node.data.card === 'summary'} useSession={props.useSession} />,
  ));

  const compactRows = {
    superagent_list: [
      'toolLabelList',
      (data, tr) => data?.stats ? `${tr('statusRunning')} ${data.stats.running} · ${tr('inboxTitle')} ${data.stats.inbox ?? data.stats.attention ?? 0}` : '',
    ],
    superagent_message: [
      'toolLabelMessage',
      (data) => data?.title || '',
    ],
    superagent_memory_update: [
      'toolLabelMemoryUpdate',
      () => '',
    ],
    superagent_goals: [
      'toolLabelGoals',
      (data) => data?.title || (Array.isArray(data?.goals) ? String(data.goals.length) : ''),
    ],
    superagent_heartbeat_check: [
      'toolLabelHeartbeatCheck',
      (data, tr) => data?.muted ? tr('settingsHeartbeatMuteOn') : (data?.reason || ''),
    ],
  };

  for (const [toolName, [labelKey, summarize]] of Object.entries(compactRows)) {
    const Comp = makeCompactToolRow(labelKey, summarize);
    ctx.slots.inject('tool.call.toolview', () =>
      ctx.slots.register(
        { name: 'tool.call.toolview', key: toolName, locale: NS },
        (props) => <Comp block={props.block} phase={props.phase} t={withT(props)} />,
      ),
    );
  }

  // SuperAgent intentionally adds nothing to the composer dock: ordinary chats stay
  // quiet, and attention items surface in the sidebar badge and session-panel island.
}
