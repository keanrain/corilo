import React, { useState } from 'react'
import { Archive, ArrowLeft, BookOpen, Copy, Download, FileText, GraduationCap, BookOpenCheck } from 'lucide-react'
import { CopyNote } from './handoff.jsx'
import { BatchExport } from './batch-export.jsx'
import { conceptNames, download, request } from './api.js'

const kinds = { aha: 'notes.kindAha', pitfall: 'notes.kindPitfall', work: 'notes.kindWork' }
const literal = value => typeof value === 'string' ? value : JSON.stringify(value)

function LegacyArchive({ archive, sourceLabels, t }) {
  if (!archive) return null
  const cite = (ref) => sourceLabels?.[ref] ?? ref
  return (
    <details className="la-sheet la-archive">
      <summary><Archive size={14} />{t('notes.legacyTitle')}</summary>
      {archive.models.length > 0 && <strong>{t('notes.legacyModels')}</strong>}
      {archive.models.map((model, i) => (
        <section key={i}>
          <h3>{literal(model.heading)}</h3>
          <p>{model.statement}</p>
          {model.annotation && <blockquote>{model.annotation}</blockquote>}
          {model.history.map((entry, n) => <p key={n}>
            {entry?.at && <small>{literal(entry.at)} · </small>}{literal(entry?.text ?? entry)}
          </p>)}
          {model.examples.map((example, n) => <div className="la-example" key={n}>
            {example?.input != null && example?.output != null ? <>
              <p>{literal(example.input)} → {literal(example.output)}</p>
              <small>{[example.polarity, example.checked && t('notes.checked'), example.source && cite(example.source),
                ...(Array.isArray(example.sources) ? example.sources.map(cite) : [])].filter(Boolean).map(literal).join(' · ')}</small>
            </> : literal(example)}
          </div>)}
        </section>
      ))}
      {archive.facts.length > 0 && <strong>{t('notes.legacyFacts')}</strong>}
      {archive.facts.map((fact, i) => <section key={i}><p>{fact.prompt}</p><p>{fact.answer}</p></section>)}
    </details>
  )
}

function Export({ sessionId, kpId, t, locale, detached }) {
  const [result, setResult] = useState({})
  async function run(action) {
    setResult({ busy: true })
    try {
      const { filename, markdown } = await request('note/export', sessionId, action === 'course' ? { locale } : { kpId, locale })
      if (action === 'copy') {
        try { await navigator.clipboard.writeText(markdown) }
        catch { setResult({ markdown }); return }
        setResult({ copied: true })
      } else {
        download(filename, markdown)
        setResult({})
      }
    } catch {
      setResult({ error: true })
    }
  }
  return (
    <>
      <div className="la-flex la-export">
        <button data-action="copy" disabled={result.busy} onClick={() => run('copy')}>
          <Copy size={14} />{t('notes.copyMd')}
        </button>
        <button data-action="export" disabled={result.busy} onClick={() => run('export')}>
          <Download size={14} />{t('notes.exportMd')}
        </button>
        {!detached && <button data-action="export-course" disabled={result.busy} title={t('notes.exportCourse')}
          aria-label={t('notes.exportCourse')} onClick={() => run('course')}><FileText size={15} /></button>}
      </div>
      {result.copied && <small role="status">{t('notes.copiedMd')}</small>}
      {result.error && <small role="alert">{t('error.unavailable')}</small>}
      {result.markdown && <textarea aria-label={t('notes.copyMd')} value={result.markdown} rows={6}
        onFocus={e => e.target.select()} readOnly />}
    </>
  )
}

function TeachApprentice({ t, prompt, title, empty, error }) {
  const reason = empty ? 'apprentice.teachEmpty' : error ? 'error.unavailable' : !prompt ? 'chip.busy' : null
  return (
    <button type="button" data-action="teach-apprentice" disabled={Boolean(reason)}
      title={t(reason ?? 'apprentice.teachHint')} aria-description={reason ? t(reason) : undefined}
      onClick={() => prompt?.(t('prompt.teachApprentice', { title }))}>
      <GraduationCap size={14} aria-hidden="true" />{t('apprentice.teachBtn')}
    </button>
  )
}

function EvidenceSection({ view, t }) {
  const cap = view.capability
  const list = view.evidence ?? []
  if (!cap || (!cap.activeDifficulty && !list.length && !view.verified)) return null
  const status = view.verified ? t(view.needsRefresh ? 'map.verifiedStale' : 'map.verified') : t('notes.unverified')
  return (
    <details className="la-sheet la-evidence">
      <summary>{status} · {t('notes.evidenceSummary', { count: list.length })}</summary>
      {cap.activeDifficulty && <p className="la-evidence-diff"><strong>{t('notes.difficulty')}</strong>{cap.activeDifficulty}</p>}
      {!view.verified && <p className="la-muted">{t('notes.verifyHint')}</p>}
      {list.length > 0 && <ul>{list.slice(-8).reverse().map((e, i) => (
        <li key={e.id ?? i}>{e.at && <small>{e.at.slice(0, 10)} · </small>}{e.summary}</li>
      ))}</ul>}
    </details>
  )
}

export function NotesView({ notes, locale, doc, t, sessionId, course, openNote, goBack, onOpenSource, prompt, correct, refresh, preview }) {
  const { view } = doc
  if (!view) return (
    <div className="la-empty la-notes">
      <BookOpenCheck size={30} /><h3>{t('notes.emptyTitle')}</h3><p>{t('notes.emptyHint')}</p>
      <button onClick={goBack}>{t('notes.backToMap')}</button>
    </div>
  )

  const batch = notes?.editor?.snapshot().handoffs.get(JSON.stringify(['batch', notes.id]))
  const names = conceptNames(course, t)
  const detached = doc.base?.detached || !names.has(view.kpId)
  const title = detached ? view.title : names.get(view.kpId)
  const criteria = detached ? [] : course?.capstone?.criteria.filter(c => view.servesCriteria.includes(c.id)) ?? []
  const sourceLabels = view.sourceLabels ?? {}
  const sourceTargets = view.sourceTargets ?? {}
  return (
    <div className="la-notes">
      <div className="la-flex la-toolbar">
        <button data-action="back-map" onClick={goBack} title={t('notes.backToMap')} aria-label={t('notes.backToMap')}><ArrowLeft size={15} /></button>
        {detached ? <span role="status" data-record="detached">{t('notes.offMap')}</span> :
          <select aria-label={t('notes.topic')} value={view.kpId} onChange={e => openNote(e.target.value)}>
            {course.chapters.map(ch => <optgroup label={ch.title} key={ch.id}>
              {ch.kps.map(kp => <option key={kp.id} value={kp.id}>{names.get(kp.id)}</option>)}
            </optgroup>)}
          </select>}
      </div>
      <section className="la-sheet">
        <h2>{title}</h2>
        {view.sources.length > 0 && <div className="la-flex" role="group" aria-label={t('notes.sourceLabel')}>
          {view.sources.map((source, i) => {
            const label = sourceLabels[source]
            const target = sourceTargets[source]
            if (label && onOpenSource && target) {
              return <button key={i} type="button" className="la-source-chip la-source-btn" data-source-ref={source}
                title={t('source.open', { title: label })} onClick={() => onOpenSource(source, target)}>
                <BookOpen size={12} aria-hidden="true" />{label}
              </button>
            }
            return label
              ? <span key={i} className="la-source-chip" title={source}>{label}</span>
              : <code key={i}>{source}</code>
          })}
        </div>}
        {criteria.map(c => <p className="la-muted" key={c.id}>{c.text}</p>)}
        {view.intuition && <p className="la-record-text" data-record="intuition">{view.intuition}</p>}
        {!view.intuition && !view.entries.length && <p className="la-muted">{t('notes.recordHint')}</p>}
        {view.entries.map(entry => <div key={entry.id} className="la-entry" data-kind={entry.kind}>
          <strong>{t(kinds[entry.kind])}</strong>
          <p className="la-record-text">{entry.text}</p>
          {entry.source && (onOpenSource && sourceTargets[entry.source]
            ? <button type="button" className="la-source-chip la-source-btn" data-source-ref={entry.source}
                onClick={() => onOpenSource(entry.source, sourceTargets[entry.source])}>
                <BookOpen size={12} aria-hidden="true" />{sourceLabels[entry.source] ?? entry.source}
              </button>
            : <small className="la-muted la-source-hint">{sourceLabels[entry.source] ?? entry.source}</small>)}
        </div>)}
        {!detached && notes && <CopyNote locale={locale} key={JSON.stringify([notes.id, view.kpId])} destination={notes}
          sessionId={sessionId} kpId={view.kpId} revision={doc.base.revision} link={doc.base.link}
          disabled={!!doc.error || batch?.busy} t={t} refresh={refresh} previewKey={preview} />}
        {!detached && <div className="la-note-actions">
          <TeachApprentice t={t} prompt={prompt} title={title}
            empty={!view.intuition?.trim() && !view.entries.some(e => e.text?.trim())} error={doc.error} />
          {correct && <button type="button" data-action="correct-record" onClick={() => correct(title)}>{t('notes.correct')}</button>}
        </div>}
        <Export detached={detached} locale={locale} key={doc.base.revision} t={t} sessionId={sessionId} kpId={view.kpId} />
      </section>
      {!detached && notes?.editor && course && <BatchExport locale={locale} key={notes.id} destination={notes} sessionId={sessionId}
        course={course} disabled={!!doc.error} refresh={refresh} t={t} />}
      <EvidenceSection view={view} t={t} />
      <LegacyArchive archive={view.legacyArchive} sourceLabels={sourceLabels} t={t} />
    </div>
  )
}
