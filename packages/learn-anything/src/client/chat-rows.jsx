import React from 'react'
import { BookOpen, Check, Clock3 } from 'lucide-react'
import { request, usePrompt, useTutorSession } from './api.js'
import { hasPanel } from './handoff.jsx'
import { openLearnTab } from './learning-island.jsx'
import { canOpenSourcePreview, openMaterialSource } from './source-reader.js'
import { VisualCard } from './visual.jsx'
import { ApprenticeCard, apprenticeCardDefinition } from './apprentice.jsx'

import { createQuestionDrafts, PracticeHistory, PracticeTool } from './question.jsx'

const tools = {
  ingest_material: 'tool.ingestMaterial', material_list: 'tool.materialList',
  material_read: 'tool.materialRead', material_search: 'tool.materialSearch',
  material_preread: 'tool.materialPreread',
  learn_terminal_list: 'tool.terminalList', learn_terminal_read: 'tool.terminalRead',
  learn_map: 'tool.learnMap', learn_note: 'tool.learnNote',
  learn_review: 'tool.learnReview', learn_visual: 'tool.learnVisual',
  learn_apprentice: 'tool.learnApprentice',
}

const visualCardDefinition = {
  kind: 'corilo-learn-visual',
  target: 'chat',
  match(event) {
    return event.type === 'tool/result' && event.surfaceOp === 'append' && !event.data?.message?.isError && (event.data?.meta?.learnVisual?.kind || event.data?.meta?.learnInteraction?.kind)
      ? { id: String(event.seq), role: 'start' } : null
  },
  start: (_, { event }) => ({ anchorSeq: event.seq, visual: event.data.meta.learnVisual, interaction: event.data.meta.learnInteraction }),
  buildViewNode(context) {
    return {
      key: context.key, id: context.id, kind: 'corilo-learn-visual', target: 'chat',
      anchorSeq: context.state.anchorSeq, location: context.start?.location ?? { kind: 'unresolved' },
      groupTree: 'turn', visibility: 'visible', data: context.state,
    }
  },
}

const sourceChipsDefinition = {
  kind: 'corilo-learn-sources',
  target: 'chat',
  match(event) {
    return event.type === 'tool/result' && event.surfaceOp === 'append' && !event.data?.message?.isError &&
      Array.isArray(event.data?.meta?.learnSources) && event.data.meta.learnSources.length > 0
      ? { id: String(event.seq), role: 'start' } : null
  },
  start: (_, { event }) => ({ anchorSeq: event.seq, sources: event.data.meta.learnSources }),
  buildViewNode(context) {
    return {
      key: context.key, id: context.id, kind: 'corilo-learn-sources', target: 'chat',
      anchorSeq: context.state.anchorSeq, location: context.start?.location ?? { kind: 'unresolved' },
      groupTree: 'turn', visibility: 'visible', data: context.state,
    }
  },
}

function ChatSourceChips({ sources, ctx, useSession, useSessions, t }) {
  const sessionId = useSession?.(s => s.sessionId)
  const cwd = useSessions?.(s => s.byId?.[sessionId]?.cwd)
  if (!Array.isArray(sources) || !sources.length) return null
  const previewReady = Boolean(sessionId && canOpenSourcePreview(ctx))
  const open = (item) => {
    void openMaterialSource({
      ctx, sessionId, cwd, ref: item.ref, target: item, request,
      onError: () => ctx?.get?.('contextMenus')?.notify?.(t('source.openFailed'), false),
    })
  }
  return (
    <div className="la-chat-sources" role="group" aria-label={t('notes.sourceLabel')}>
      {sources.map((item, i) => previewReady
        ? <button key={item.ref ?? i} type="button" className="la-source-chip la-source-btn" data-source-ref={item.ref}
            title={t('source.open', { title: item.label ?? item.ref })} onClick={() => open(item)}>
            <BookOpen size={12} aria-hidden="true" />{item.label ?? item.ref}
          </button>
        : <span key={item.ref ?? i} className="la-source-chip">{item.label ?? item.ref}</span>)}
    </div>
  )
}

// DSH folds completed tool calls. Give a saved record its own visible
// chat action without copying the learner's text into presentation metadata.
const recordDefinition = {
  kind: 'corilo-learn-record',
  target: 'chat',
  match(event) {
    return event.type === 'tool/result' && event.surfaceOp === 'append' && !event.data?.message?.isError &&
      typeof event.data?.meta?.learnRecord?.kpId === 'string'
      ? { id: String(event.seq), role: 'start' } : null
  },
  start: (_, { event }) => ({ anchorSeq: event.seq, kpId: event.data.meta.learnRecord.kpId }),
  buildViewNode(context) {
    return {
      key: context.key, id: context.id, kind: 'corilo-learn-record', target: 'chat',
      anchorSeq: context.state.anchorSeq, location: context.start?.location ?? { kind: 'unresolved' },
      groupTree: 'turn', visibility: 'visible', data: context.state,
    }
  },
}

function RecordAction(props) {
  const { ctx, node, t } = props
  const sessionId = useTutorSession(props)
  if (!sessionId) return null
  const showRecord = () => openLearnTab(ctx, sessionId, 'corilo-learn', {
    view: 'notes', kpId: node.data.kpId, preview: true,
  })
  return <div className="la-row"><Check size={13} /><span>{t('notes.recorded')}</span>
    <button type="button" data-action="preview-record" onClick={showRecord}>
      {t(hasPanel(ctx, 'notes') ? 'notes.previewRecord' : 'notes.viewRecord')}
    </button>
  </div>
}

function ApprenticeNode(props) {
  const { ctx, node, t } = props
  const sessionId = useTutorSession(props)
  const prompt = usePrompt(props)
  const onOpenRecord = sessionId ? (kpId) => openLearnTab(ctx, sessionId, 'corilo-learn', { view: 'notes', kpId }) : null
  return <ApprenticeCard key={node.key} data={node.data.apprentice} t={t} prompt={prompt} onOpenRecord={onOpenRecord} />
}

function CompactRow({ tool, t, phase, block }) {
  const label = t(tools[tool])
  const running = phase !== 'result'
  // The model's tool result can include private evidence, file IDs and unlocalized instructions.
  const text = running ? label + '…' : block?.isError ? label + ' · ' + t('tool.failed') : label
  const Icon = running ? Clock3 : block?.isError ? BookOpen : Check
  return <div className="la-row"><Icon size={13} /><span>{text}</span></div>
}

export function registerChat(ctx, slot) {
  ctx.effect(() => ctx.uiConversation.events.register(visualCardDefinition))
  ctx.effect(() => ctx.uiConversation.events.register(sourceChipsDefinition))
  ctx.effect(() => ctx.uiConversation.events.register(apprenticeCardDefinition))
  ctx.effect(() => ctx.uiConversation.events.register(recordDefinition))
  slot('conversation.chat.node', { key: recordDefinition.kind }, props => <RecordAction {...props} ctx={ctx} />)
  const drafts = createQuestionDrafts()
  for (const key of ['learn_question', 'learn_feedback']) {
    slot('tool.call.toolview', { key }, props => <PracticeTool {...props} drafts={drafts} />)
  }
  slot('conversation.chat.node', { key: visualCardDefinition.kind }, props => props.node.data.interaction
    ? <PracticeHistory {...props} key={props.node.key} item={props.node.data.interaction} />
    : <VisualCard key={props.node.key} visual={props.node.data.visual} t={props.t} />)
  slot('conversation.chat.node', { key: sourceChipsDefinition.kind }, props => (
    <ChatSourceChips {...props} key={props.node.key} sources={props.node.data.sources} ctx={ctx} />
  ))
  slot('conversation.chat.node', { key: apprenticeCardDefinition.kind }, props => (
    <ApprenticeNode {...props} key={props.node.key} ctx={ctx} />
  ))
  for (const tool of Object.keys(tools)) {
    slot('tool.call.toolview', { key: tool }, props => <CompactRow {...props} tool={tool} />)
  }
}
