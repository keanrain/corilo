import React, { useState } from 'react'
import { Flag, X } from 'lucide-react'
import { STATS_KEY, useTutorSession } from './api.js'
import { useLiveStats } from './chip.jsx'

export function StageGoalBar({ stage, currentTitle, onOpenMap, t, sessionId, dismissals }) {
  const [dismissedStageKey, setDismissedStageKey] = useState(() => dismissals?.get(sessionId))
  if (!stage || !(stage.total > 0)) return null
  const stageKey = `${stage.id ?? ''}:${stage.index ?? ''}:${stage.title ?? ''}`
  if (dismissedStageKey === stageKey) return null
  const mastered = stage.mastered ?? 0
  const explored = stage.explored ?? 0
  const exploring = mastered === 0 && explored > 0
  const progress = mastered === 0 && explored === 0
    ? t('stage.progressNew', { total: stage.total })
    : exploring ? t('stage.progressExplored', { explored, total: stage.total })
      : mastered > 0 && explored > mastered ? t('stage.progressDual', { explored, mastered, total: stage.total })
        : t('stage.progress', { mastered, total: stage.total })
  return (
    <div className="la-stage-dock" data-stage-goal={stage.id}>
      <div className="la-stage-bar">
        <button
          type="button"
          className="la-stage-main"
          data-action="open-stage-map"
          onClick={onOpenMap}
          title={t('stage.openMap')}
        >
          <Flag size={13} aria-hidden="true" />
          <span className="la-stage-badge">
            {t('stage.badge', { index: stage.index ?? 1, total: stage.totalChapters ?? 1 })}
          </span>
          <strong className="la-stage-title">{stage.title}</strong>
          <span className="la-stage-progress" data-progress={exploring ? 'exploring' : undefined}>
            {progress}
          </span>
          {currentTitle && <span className="la-stage-focus">· {currentTitle}</span>}
        </button>
        <button
          type="button"
          className="la-stage-hide"
          data-action="hide-stage-goal"
          aria-label={t('stage.hide')}
          title={t('stage.hide')}
          onClick={() => { dismissals?.set(sessionId, stageKey); setDismissedStageKey(stageKey) }}
        >
          <X size={13} aria-hidden="true" />
        </button>
      </div>
    </div>
  )
}

export function StageGoalDock(props) {
  const sessionId = useTutorSession(props)
  const stats = useLiveStats(sessionId, props.useProjection?.(STATS_KEY))
  if (!sessionId || !stats?.stage) return null
  const onOpenMap = () => {
    try {
      const sr = props.ctx?.get?.('sidebarRight') ?? props.ctx?.sidebarRight
      sr?.openTab?.(props.tabId, { params: { view: 'map' } })
    } catch {}
  }
  return <StageGoalBar key={sessionId} sessionId={sessionId} dismissals={props.dismissals} stage={stats.stage} currentTitle={stats.current?.title} onOpenMap={onOpenMap} t={props.t} />
}

export function registerStageGoalDock(ctx, slot, tabId) {
  const dismissals = new Map()
  slot('conversation.input.dock', { id: 'corilo-learn-stage-goal', order: 12 }, props => (
    <StageGoalDock {...props} dismissals={dismissals} ctx={ctx} tabId={tabId} />
  ))
}
