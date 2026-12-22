import React from 'react'
import { GraduationCap } from 'lucide-react'

const BASIS_KEY = { note: 'apprentice.basisNote', prerequisite: 'apprentice.basisPrereq', guess: 'apprentice.basisGuess' }

export const apprenticeCardDefinition = {
  kind: 'corilo-learn-apprentice',
  target: 'chat',
  match(event) {
    return event.type === 'tool/result' && event.surfaceOp === 'append' && !event.data?.message?.isError &&
      event.data?.meta?.learnApprentice?.kpId
      ? { id: String(event.seq), role: 'start' } : null
  },
  start: (_, { event }) => ({ anchorSeq: event.seq, apprentice: event.data.meta.learnApprentice }),
  buildViewNode(context) {
    return {
      key: context.key, id: context.id, kind: 'corilo-learn-apprentice', target: 'chat',
      anchorSeq: context.state.anchorSeq, location: context.start?.location ?? { kind: 'unresolved' },
      groupTree: 'turn', visibility: 'visible', data: context.state,
    }
  },
}

function List({ items, className }) {
  if (!Array.isArray(items) || !items.length) return null
  return <ul className={className}>{items.map((item, i) => <li key={i}>{item}</li>)}</ul>
}

/** Learner-facing teach-back result. The payload never carries the expert answer. */
export function ApprenticeCard({ data, t, prompt, onOpenRecord }) {
  if (!data?.kpId) return null
  const title = t('apprentice.title', { title: data.kpTitle })
  const sourceLabel = t(data.source === 'learner' ? 'apprentice.sourceLearner' : 'apprentice.sourceNote')
  if (data.mode !== 'apprentice') {
    return (
      <article className="la-card la-apprentice" data-mode="unavailable" aria-label={title}>
        <span className="la-eyebrow"><GraduationCap size={14} aria-hidden="true" />{title}</span>
        <p className="la-muted">{t('apprentice.unavailable')}</p>
      </article>
    )
  }
  const unsupported = new Set(data.unsupported ?? [])
  const stuck = (data.questions?.length ?? 0) + (data.must?.length ?? 0) > 0
  const canRefine = prompt && stuck
  const canVerify = prompt && !stuck && data.audited
  return (
    <article className="la-card la-apprentice" data-mode="apprentice" aria-label={title}>
      <span className="la-eyebrow"><GraduationCap size={14} aria-hidden="true" />{title} · {sourceLabel}</span>
      <p className="la-apprentice-task"><strong>{t('apprentice.task')}</strong>{data.task}</p>
      <ol className="la-apprentice-steps">
        {(data.steps ?? []).map((step, i) => (
          <li key={i} data-basis={step.basis} data-suspect={unsupported.has(i) || undefined}>
            <span className="la-apprentice-basis">{t(BASIS_KEY[step.basis] ?? 'apprentice.basisGuess')}</span>
            <span>{step.text}</span>
            {step.quote && <q className="la-apprentice-quote">{step.quote}</q>}
            {unsupported.has(i) && <small className="la-apprentice-flag">{t('apprentice.suspect')}</small>}
          </li>
        ))}
      </ol>
      <p className="la-apprentice-answer">
        <strong>{t('apprentice.answer')}</strong>{data.answer}
        <span className="la-muted"> · {t(data.confidence === 'high' ? 'apprentice.confident' : 'apprentice.unsure')}</span>
      </p>
      {data.questions?.length > 0 && <section className="la-apprentice-block" data-kind="questions">
        <span className="la-eyebrow">{t('apprentice.questions')}</span>
        <List items={data.questions} />
      </section>}
      {data.must?.length > 0 && <section className="la-apprentice-block" data-kind="must">
        <span className="la-eyebrow">{t('apprentice.must')}</span>
        <List items={data.must} />
      </section>}
      {data.consider?.length > 0 && <details className="la-apprentice-block" data-kind="consider">
        <summary>{t('apprentice.consider', { count: data.consider.length })}</summary>
        <List items={data.consider} />
      </details>}
      {data.audited
        ? <p className="la-muted la-apprentice-foot">{stuck ? t('apprentice.nextStuck') : t('apprentice.nextClear')}</p>
        : <p className="la-apprentice-warn" role="status">{t('apprentice.unaudited')}</p>}
      {(canRefine || canVerify || onOpenRecord) && (
        <div className="la-apprentice-actions">
          {canRefine && <button type="button" data-action="apprentice-refine" onClick={() => prompt(t('prompt.apprenticeRefine', { title: data.kpTitle }), false)}>{t('apprentice.refineBtn')}</button>}
          {canVerify && <button type="button" className="la-primary" data-action="apprentice-verify" onClick={() => prompt(t('prompt.apprenticeVerify', { title: data.kpTitle }))}>{t('apprentice.verifyBtn')}</button>}
          {onOpenRecord && <button type="button" data-action="apprentice-record" onClick={() => onOpenRecord(data.kpId)}>{t('notes.viewRecord')}</button>}
        </div>
      )}
    </article>
  )
}
