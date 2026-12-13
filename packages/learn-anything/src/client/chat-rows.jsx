import React from 'react'
import { BookOpen, Check, Clock3 } from 'lucide-react'
import { VisualCard } from './visual.jsx'

const tools = {
  ingest_material: 'tool.ingestMaterial', material_list: 'tool.materialList',
  material_read: 'tool.materialRead', material_search: 'tool.materialSearch',
  learn_map: 'tool.learnMap', learn_note: 'tool.learnNote',
  learn_review: 'tool.learnReview', learn_visual: 'tool.learnVisual',
}

const visualCardDefinition = {
  kind: 'corilo-learn-visual',
  target: 'chat',
  match(event) {
    return event.type === 'tool/result' && event.surfaceOp === 'append' && !event.data?.message?.isError && event.data?.meta?.learnVisual?.kind
      ? { id: String(event.seq), role: 'start' } : null
  },
  start: (_, { event }) => ({ anchorSeq: event.seq, visual: event.data.meta.learnVisual }),
  buildViewNode(context) {
    return {
      key: context.key, id: context.id, kind: 'corilo-learn-visual', target: 'chat',
      anchorSeq: context.state.anchorSeq, location: context.start?.location ?? { kind: 'unresolved' },
      groupTree: 'turn', visibility: 'visible', data: context.state,
    }
  },
}

function CompactRow({ tool, t, phase, block }) {
  const label = t(tools[tool])
  const running = phase !== 'result'
  const firstLine = block?.content?.find(part => part.type === 'text')?.text?.split(/[\r\n]/, 1)[0]
  const text = running ? label + '…' : block?.isError ? label + ' · ' + t('tool.failed') : firstLine || label
  const Icon = running ? Clock3 : block?.isError ? BookOpen : Check
  return <div className="la-row"><Icon size={13} /><span>{text}</span></div>
}

export function registerChat(ctx, slot) {
  ctx.effect(() => ctx.uiConversation.events.register(visualCardDefinition))
  slot('conversation.chat.node', { key: visualCardDefinition.kind }, ({ t, node }) =>
    <VisualCard key={node.key} visual={node.data.visual} t={t} />)
  for (const tool of Object.keys(tools)) {
    slot('tool.call.toolview', { key: tool }, props => <CompactRow {...props} tool={tool} />)
  }
}
