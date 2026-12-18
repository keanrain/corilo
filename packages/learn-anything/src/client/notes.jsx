import React, { useState } from 'react'
import { Archive, ArrowLeft, BookOpen, Copy, Download, FileText, GraduationCap, NotebookPen, Plus, Trash2 } from 'lucide-react'
import { CopyNote } from './handoff.jsx'
import { download, notePatch, request } from './api.js'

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

function Export({ sessionId, kpId, t, dirty, anyDraft }) {
  const [result, setResult] = useState({})
  async function run(action) {
    setResult({ busy: true })
    try {
      const { filename, markdown } = await request('note/export', sessionId, action === 'course' ? {} : { kpId })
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
        <button data-action="copy" disabled={result.busy || dirty} onClick={() => run('copy')}>
          <Copy size={14} />{t('notes.copyMd')}
        </button>
        <button data-action="export" disabled={result.busy || dirty} onClick={() => run('export')}>
          <Download size={14} />{t('notes.exportMd')}
        </button>
        <button data-action="export-course" disabled={result.busy || anyDraft} title={t('notes.exportCourse')}
          aria-label={t('notes.exportCourse')} onClick={() => run('course')}><FileText size={15} /></button>
      </div>
      {dirty ? <small>{t('notes.saveFirst')}</small> : <>
        {result.copied && <small role="status">{t('notes.copiedMd')}</small>}
        {result.error && <small role="alert">{t('error.unavailable')}</small>}
        {result.markdown && <textarea aria-label={t('notes.copyMd')} value={result.markdown} rows={6}
          onFocus={e => e.target.select()} readOnly />}
      </>}
    </>
  )
}

function TeachApprentice({ t, prompt, kpId, title, empty, dirty, busy }) {
  const reason = empty ? 'apprentice.teachEmpty' : dirty ? 'apprentice.teachUnsaved' : !prompt ? 'chip.busy' : null
  return (
    <button type="button" data-action="teach-apprentice" disabled={Boolean(reason) || busy}
      title={t(reason ?? 'apprentice.teachHint')} aria-description={reason ? t(reason) : undefined}
      onClick={() => prompt?.(t('prompt.teachApprentice', { kpId, title }))}>
      <GraduationCap size={14} aria-hidden="true" />{t('apprentice.teachBtn')}
    </button>
  )
}

export function NotesView({ notes, doc, t, sessionId, course, openNote, goBack, anyDraft, onOpenSource, prompt }) {
  const [newEntry, setNewEntry] = useState(null)
  const { view } = doc
  if (!view) return (
    <div className="la-empty la-notes">
      <NotebookPen size={30} /><h3>{t('notes.emptyTitle')}</h3><p>{t('notes.emptyHint')}</p>
      <button onClick={goBack}>{t('notes.backToMap')}</button>
    </div>
  )

  const draft = doc.draft ?? { intuition: view.intuition, entries: view.entries }
  const patch = notePatch(view, draft)
  const dirty = Object.keys(patch).length > 0
  const criteria = course?.capstone?.criteria.filter(c => view.servesCriteria.includes(c.id)) ?? []
  const sourceLabels = view.sourceLabels ?? {}
  const sourceTargets = view.sourceTargets ?? {}
  function edit(next) {
    doc.edit(Object.keys(notePatch(view, next)).length ? next : null)
  }
  function update(i, fields) {
    edit({ ...draft, entries: draft.entries.map((entry, n) => i === n ? { ...entry, ...fields } : entry) })
  }
  function append() {
    const key = crypto.getRandomValues(new Uint32Array(2)).join('-')
    setNewEntry(key)
    edit({ ...draft, entries: [...draft.entries, { key, kind: 'aha', text: '' }] })
  }
  return (
    <div className="la-notes">
      <div className="la-flex la-toolbar">
        <button data-action="back-map" onClick={goBack} title={t('notes.backToMap')} aria-label={t('notes.backToMap')}><ArrowLeft size={15} /></button>
        <select aria-label={t('notes.topic')} value={view.kpId} onChange={e => openNote(e.target.value)}>
          {course?.chapters.map(ch => <optgroup label={ch.title} key={ch.id}>
            {ch.kps.map(kp => <option key={kp.id} value={kp.id}>{doc.pages.get(kp.id)?.draft && '• '}{kp.title}</option>)}
          </optgroup>)}
        </select>
        <button className="la-primary" data-action="save-note" disabled={!dirty || doc.busy || doc.error?.latest !== undefined}
          onClick={() => doc.save(patch)}>{t(doc.busy ? 'notes.saving' : 'notes.saveBtn')}</button>
      </div>
      <section className="la-sheet">
        <h2>{view.title}</h2>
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
        <label>{t('notes.intuitionLabel')}
          <textarea name="intuition" rows={5} maxLength={4000} disabled={doc.busy} value={draft.intuition}
            placeholder={t('notes.intuitionPlaceholder')} onChange={e => edit({ ...draft, intuition: e.target.value })} />
        </label>
        <div className="la-note-actions">
          <Export key={doc.base.revision} t={t} sessionId={sessionId} kpId={view.kpId} dirty={dirty} anyDraft={anyDraft} />
          <TeachApprentice t={t} prompt={prompt} kpId={view.kpId} title={view.title}
            empty={!view.intuition?.trim() && !view.entries.some(e => e.text?.trim())} dirty={dirty} busy={doc.busy} />
          {notes && <CopyNote key={JSON.stringify([notes.id, view.kpId, doc.base.revision])} destination={notes}
            sessionId={sessionId} kpId={view.kpId} revision={doc.base.revision} disabled={dirty || doc.busy || !!doc.error} t={t} />}
        </div>
      </section>
      <fieldset disabled={doc.busy}>
        <div className="la-flex la-map-head">
          <span className="la-eyebrow"><NotebookPen size={14} />{t('notes.entriesLabel')} · {draft.entries.length}</span>
          <button data-action="add-entry" disabled={draft.entries.length >= 100} onClick={append}>
            <Plus size={15} />{t('notes.addEntry')}
          </button>
        </div>
        {draft.entries.map((entry, i) => <div key={entry.id ?? entry.key} className="la-sheet la-entry" data-kind={entry.kind}>
          <div className="la-flex">
            <select name="kind" aria-label={t('notes.kind')} value={entry.kind} onChange={e => update(i, { kind: e.target.value })}>
              {Object.entries(kinds).map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
            </select>
            <button title={t('map.removeBtn')} aria-label={t('map.removeBtn')} data-action="remove-entry"
              onClick={() => edit({ ...draft, entries: draft.entries.filter((_, n) => n !== i) })}><Trash2 size={14} /></button>
          </div>
          <textarea name="entry" autoFocus={!!entry.key && entry.key === newEntry}
            rows={3} maxLength={1500} value={entry.text} aria-label={t(kinds[entry.kind])}
            placeholder={t('notes.entryPlaceholder')} onChange={e => update(i, { text: e.target.value })} />
          {entry.source && sourceLabels[entry.source] && (
            onOpenSource && sourceTargets[entry.source]
              ? <button type="button" className="la-source-chip la-source-btn la-source-hint" data-source-ref={entry.source}
                  title={t('source.open', { title: sourceLabels[entry.source] })}
                  onClick={() => onOpenSource(entry.source, sourceTargets[entry.source])}>
                  <BookOpen size={12} aria-hidden="true" />{sourceLabels[entry.source]}
                </button>
              : <small className="la-muted la-source-hint">{sourceLabels[entry.source]}</small>
          )}
          <input name="source" maxLength={2000} value={entry.source ?? ''} aria-label={t('notes.sourceLabel')}
            placeholder={t('notes.sourcePlaceholder')} onChange={e => update(i, { source: e.target.value })} />
        </div>)}
      </fieldset>
      <LegacyArchive archive={view.legacyArchive} sourceLabels={sourceLabels} t={t} />
    </div>
  )
}
