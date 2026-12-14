import React, { useState } from 'react'
import {
  ArrowDown, ArrowRight, ArrowUp, Bookmark, Check, Circle, FileText, Flag, Leaf,
  Map as MapIcon, Pencil, Plus, RotateCcw, Trash2,
} from 'lucide-react'
import { PlanStep } from './handoff.jsx'
import { mapDraft, mapPatch } from './api.js'

const statuses = {
  unread: 'map.statusUnread', exploring: 'map.statusExploring', fluent: 'map.statusFluent', skipped: 'map.statusSkipped',
}

function lastStudied(iso, locale, t) {
  const minutes = Math.max(0, (Date.now() - Date.parse(iso)) / 60000)
  if (!Number.isFinite(minutes)) return ''
  if (minutes < 1) return t('resume.justNow')
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  const time = minutes < 60 ? relative.format(-Math.floor(minutes), 'minute')
    : minutes < 1440 ? relative.format(-Math.floor(minutes / 60), 'hour')
      : relative.format(-Math.floor(minutes / 1440), 'day')
  return t('resume.lastStudied', { time })
}

function Resume({ todos, course, resume, t, locale, prompt, clueSeen, setClueSeen }) {
  const [open, setOpen] = useState(false)
  const time = lastStudied(resume.updatedAt, locale, t)
  const clue = JSON.stringify([resume.kpId, resume.updatedAt, resume.openQuestion])
  function toggle(event) {
    setOpen(event.currentTarget.open)
    if (event.currentTarget.open) setClueSeen(clue)
  }
  return (
    <section className="la-sheet la-resume" aria-label={t('resume.heading')}>
      <div className="la-flex">
        <span className="la-eyebrow"><Bookmark size={14} />{t('resume.heading')}</span>
        {time && <time dateTime={resume.updatedAt}>{time}</time>}
      </div>
      <h2>{resume.headline}</h2>
      {resume.lastAccomplished && <p>{resume.lastAccomplished}</p>}
      {resume.nextStep && <p><strong>{t('resume.nextStep')}</strong> {resume.nextStep}</p>}
      {resume.artifacts.length > 0 && <div className="la-flex" role="group" aria-label={t('resume.artifactsLabel')}>
        {resume.artifacts.map((path, i) => <code key={i}><FileText size={13} />{path}</code>)}
      </div>}
      {resume.openQuestion && <details onToggle={toggle}>
        <summary>{t('resume.openQuestion')}</summary>
        {open && <p>{resume.openQuestion}</p>}
      </details>}
      <div className="la-flex la-resume-actions">
        <button className="la-primary" data-action="resume" disabled={!prompt}
          title={t(prompt ? 'chip.resumeTooltip' : 'chip.busy')}
          onClick={() => prompt?.(t('prompt.resumeContinue', { kpId: resume.kpId }) + (clueSeen === clue ? t('prompt.clueSeen') : ''))}>
          {t('resume.continueBtn')}<ArrowRight size={15} />
        </button>
        {todos && <PlanStep key={todos.id} destination={todos} course={course} resume={resume} t={t} />}
      </div>
    </section>
  )
}

function Goal({ view, t, prompt }) {
  const capstone = view.capstone
  return (
    <section className="la-sheet">
      <span className="la-eyebrow"><Flag size={14} />{t('map.goalLabel')}</span>
      <h3>{view.goal}</h3>
      {capstone && <details>
        <summary>{t('map.capstoneLabel')} · {capstone.criteria.filter(c => c.status === 'met').length}/{capstone.criteria.length}</summary>
        <p>{capstone.task}</p>
        {capstone.criteria.map(c => (
          <div key={c.id} className="la-criterion">
            {c.status === 'met' ? <Check size={15} aria-label={t('map.criterionMet')} />
              : <Circle size={13} aria-label={t('map.criterionOpen')} />}
            <div>{c.text}{c.note && <p className="la-muted">{c.note}</p>}</div>
          </div>
        ))}
        <button data-action="capstone" disabled={!prompt} title={!prompt ? t('chip.busy') : undefined}
          onClick={() => prompt?.(t('prompt.tryCapstone'))}>{t('map.tryCapstone')}<ArrowRight size={14} /></button>
      </details>}
      {view.resources.length > 0 && <details>
        <summary>{t('map.resources')} · {view.resources.length}</summary>
        {view.resources.map((r, i) => <div key={i}>
          <strong>{r.title}</strong><p>{r.url}</p>{r.note && <p>{r.note}</p>}
        </div>)}
      </details>}
    </section>
  )
}

function Status({ kp, onChange, t, disabled }) {
  const self = kp.status === 'fluent' && kp.statusSource === 'learner' && !kp.verified
  return (
    <label className="la-state" data-value={kp.status}>
      {t(statuses[kp.status])}{self && t('map.selfMarkedSuffix')}
      <select aria-label={t('map.status', { title: kp.title })} data-status={kp.id} disabled={disabled}
        value={kp.status} onChange={e => onChange(e.target.value)}>
        {Object.entries(statuses).map(([value, key]) => <option key={value} value={value}>{t(key)}</option>)}
      </select>
    </label>
  )
}

export function MapView({ todos, doc, t, locale, prompt, openNote, clueSeen, setClueSeen }) {
  const { view, edit } = doc
  if (!view) return <div className="la-empty la-map">
    <MapIcon size={30} /><h3>{t('map.emptyTitle')}</h3><p>{t('map.emptyHint')}</p>
  </div>
  if (doc.draft) return <MapEditor doc={doc} t={t} />

  function setStatus(id, status) {
    const draft = mapDraft(view)
    draft.chapters.flatMap(c => c.kps).find(kp => kp.id === id).status = status
    doc.save({ patch: { kpStatus: { id, status } } }, draft)
  }

  return (
    <div className="la-map">
      {view.resume && <Resume todos={todos} course={view} key={view.resume.updatedAt} resume={view.resume} t={t} locale={locale}
        prompt={prompt} clueSeen={clueSeen} setClueSeen={setClueSeen} />}
      <Goal view={view} t={t} prompt={prompt} />
      <div className="la-flex la-map-head">
        <span className="la-eyebrow"><MapIcon size={14} />{t('map.path')}</span>
        <button data-action="edit-map" disabled={doc.busy} onClick={() => edit(mapDraft(view))}>
          <Pencil size={13} />{t('map.editBtn')}
        </button>
      </div>
      {view.chapters.map((chapter, i) => (
        <details className="la-sheet la-chapter" key={chapter.id} open>
          <summary><b>{String(i + 1).padStart(2, '0')}</b>{chapter.title}</summary>
          {chapter.kps.map(kp => (
            <div key={kp.id} className="la-node" data-current={view.stats.current?.id === kp.id}>
              <button className="la-title" data-kp={kp.id} onClick={() => openNote(kp.id)}>{kp.title}</button>
              <Status kp={kp} t={t} disabled={doc.busy} onChange={status => setStatus(kp.id, status)} />
              {(kp.freshness === 'due' || kp.freshness === 'fading') && kp.status !== 'skipped' &&
                <div className="la-flex la-review">
                  <Leaf size={13} />{t(kp.freshness === 'due' ? 'map.freshDue' : 'map.freshFading')}
                  <button disabled={!prompt} data-action="review" title={!prompt ? t('chip.busy') : undefined}
                    onClick={() => prompt?.(t('prompt.reviewSingleKp', { kpId: kp.id }))}>
                    <RotateCcw size={13} />{t('map.reviewNowBtn')}
                  </button>
                </div>}
            </div>
          ))}
        </details>
      ))}
    </div>
  )
}

function uniqueId(prefix) {
  return prefix + '-' + crypto.getRandomValues(new Uint32Array(2)).join('-')
}

const newKp = () => ({ id: uniqueId('kp'), title: '', status: 'unread', prerequisites: [], servesCriteria: [], sources: [] })

function Actions({ t, index, length, change, remove }) {
  return <div className="la-flex la-updown">
    <button type="button" disabled={!index} aria-label={t('map.moveUp')} title={t('map.moveUp')} onClick={() => change(-1)}><ArrowUp size={15} /></button>
    <button type="button" disabled={index === length - 1} aria-label={t('map.moveDown')} title={t('map.moveDown')} onClick={() => change(1)}><ArrowDown size={15} /></button>
    <button type="button" disabled={!remove} aria-label={t('map.removeBtn')} title={t('map.removeBtn')} onClick={remove}><Trash2 size={14} /></button>
  </div>
}

function move(list, i, delta) {
  list.splice(i + delta, 0, ...list.splice(i, 1))
}

function Links({ label, selected, choices, update }) {
  const [open, setOpen] = useState(false)
  if (!choices.length) return null
  return <details onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>{label} · {selected.length}</summary>
    {open && <div className="la-links">{choices.map(({ id, title, text }) => (
      <label key={id}><input type="checkbox" checked={selected.includes(id)}
        onChange={e => update(e.target.checked ? [...selected, id] : selected.filter(key => key !== id))} />
        {title || text || id}</label>
    ))}</div>}
  </details>
}

function MapEditor({ doc, t }) {
  const { draft, view } = doc
  const all = draft.chapters.flatMap(ch => ch.kps)
  // Evidence describes the saved task and wording. Keep it available if
  // the learner undoes an edit, but never submit it for a new standard.
  const prior = view.capstone
  const changed = new Set()
  const cap = draft.capstone && {
    ...draft.capstone,
    criteria: draft.capstone.criteria.map(row => {
      const old = prior?.criteria.find(item => item.id === row.id)
      if (!old || (prior.task.trim() === draft.capstone.task.trim() && old.text.trim() === row.text.trim())) return row
      changed.add(row.id)
      return { ...row, status: 'open', note: '' }
    }),
  }
  const patch = mapPatch(view, { ...draft, capstone: cap })
  const change = mutate => {
    const next = structuredClone(draft)
    mutate(next)
    doc.edit(next)
  }
  const removeLinks = (d, key, ids) => {
    for (const kp of d.chapters.flatMap(c => c.kps)) kp[key] = kp[key].filter(id => !ids.includes(id))
  }
  const addCriterion = () => change(d => {
    d.capstone ??= { task: '', criteria: [] }
    d.capstone.criteria.push({ id: uniqueId('c'), text: '', status: 'open', note: '' })
  })
  const removeCriterion = i => change(d => {
    removeLinks(d, 'servesCriteria', [cap.criteria[i].id])
    d.capstone.criteria.splice(i, 1)
    if (!d.capstone.criteria.length) d.capstone = null
  })
  return (
    <form className="la-map la-map-edit" onSubmit={e => { e.preventDefault(); doc.save({ patch }) }}>
      <div className="la-flex la-toolbar">
        <button type="button" disabled={doc.busy} onClick={doc.discard}>{t('map.cancelBtn')}</button>
        <button className="la-primary" data-action="save-map"
          disabled={doc.busy || doc.error?.latest !== undefined || !Object.keys(patch).length}>{t(doc.busy ? 'notes.saving' : 'map.saveBtn')}</button>
      </div>
      <fieldset disabled={doc.busy}>
        <section className="la-sheet">
          <label>{t('map.goalLabel')}<textarea name="goal" required maxLength={300} rows={2} value={draft.goal}
            onChange={e => change(d => { d.goal = e.target.value })} /></label>
          <label>{t('map.domain')}<select value={draft.domain} onChange={e => change(d => { d.domain = e.target.value })}>
            {['conceptual', 'procedural', 'interpretive', 'craft', 'mixed'].map(domain =>
              <option key={domain} value={domain}>{t('map.' + domain)}</option>)}
          </select></label>
          {cap && <>
            <label>{t('map.capstoneLabel')}<textarea required rows={2} maxLength={300} value={cap.task}
              onChange={e => change(d => { d.capstone.task = e.target.value })} /></label>
            {cap.criteria.map((criterion, i) => <div key={criterion.id}>
              <div className="la-flex">
                <input aria-label={t('map.criterion')} value={criterion.text} required maxLength={200}
                  onChange={e => change(d => { d.capstone.criteria[i].text = e.target.value })} />
                <button type="button" aria-label={t('map.removeBtn')} onClick={() => removeCriterion(i)}><Trash2 size={14} /></button>
              </div>
              <label className="la-checkbox"><input type="checkbox" checked={criterion.status === 'met'} disabled={changed.has(criterion.id)}
                onChange={e => change(d => { d.capstone.criteria[i].status = e.target.checked ? 'met' : 'open' })} />
                {t(criterion.status === 'met' ? 'map.criterionMet' : 'map.criterionOpen')}</label>
              <input disabled={changed.has(criterion.id)} aria-label={t('map.criterionNote')} placeholder={t('map.criterionNote')} maxLength={400} value={criterion.note}
                onChange={e => change(d => { d.capstone.criteria[i].note = e.target.value })} />
            </div>)}
            {changed.size > 0 && <small className="la-muted">{t('map.criterionReset')}</small>}
          </>}
          <button type="button" disabled={cap?.criteria.length >= 8} onClick={addCriterion}>
            <Plus size={14} />{t(cap ? 'map.addCriterion' : 'map.addCapstone')}
          </button>
        </section>
        {draft.chapters.map((chapter, i) => {
          const update = mutate => change(d => mutate(d.chapters[i]))
          return <section key={chapter.id} className="la-sheet">
            <div className="la-flex">
              <input name="chapter" required maxLength={120} aria-label={t('map.chapter')} placeholder={t('map.chapter')}
                value={chapter.title} onChange={e => update(c => { c.title = e.target.value })} />
              <Actions t={t} index={i} length={draft.chapters.length} change={delta => change(d => move(d.chapters, i, delta))}
                remove={draft.chapters.length > 1 ? () => change(d => {
                  d.chapters.splice(i, 1)
                  removeLinks(d, 'prerequisites', chapter.kps.map(kp => kp.id))
                }) : undefined} />
            </div>
            {chapter.kps.map((kp, j) => {
              const patchKp = values => update(c => Object.assign(c.kps[j], values))
              return <div key={kp.id} className="la-edit-kp">
                <input name="topic" aria-label={t('map.kp')} placeholder={t('map.kp')} value={kp.title} required maxLength={120}
                  onChange={e => patchKp({ title: e.target.value })} />
                <div className="la-flex">
                  <Status kp={kp} t={t} onChange={status => patchKp({ status })} />
                  <Actions t={t} index={j} length={chapter.kps.length} change={delta => update(c => move(c.kps, j, delta))}
                    remove={chapter.kps.length > 1 ? () => change(d => {
                      d.chapters[i].kps.splice(j, 1)
                      removeLinks(d, 'prerequisites', [kp.id])
                    }) : undefined} />
                </div>
                <Links label={t('map.prerequisites')} selected={kp.prerequisites} choices={all.filter(k => k.id !== kp.id)}
                  update={prerequisites => patchKp({ prerequisites })} />
                <Links label={t('map.criteria')} selected={kp.servesCriteria} choices={cap?.criteria ?? []}
                  update={servesCriteria => patchKp({ servesCriteria })} />
              </div>
            })}
            <button type="button" disabled={all.length >= 200} onClick={() => update(c => c.kps.push(newKp()))}>
              <Plus size={14} />{t('map.addKp')}
            </button>
          </section>
        })}
        <button type="button" disabled={draft.chapters.length >= 50 || all.length >= 200}
          onClick={() => change(d => d.chapters.push({ id: uniqueId('ch'), title: '', kps: [newKp()] }))}>
          <Plus size={14} />{t('map.addChapter')}
        </button>
        <section className="la-sheet">
          <strong>{t('map.resources')}</strong>
          {draft.resources.map((resource, i) => <div key={i} className="la-edit-kp">
            {['title', 'url', 'note'].map(field => <input key={field} required={field !== 'note'}
              maxLength={field === 'title' ? 120 : field === 'url' ? 2000 : undefined}
              aria-label={t('map.resource.' + field)} placeholder={t('map.resource.' + field)} value={resource[field]}
              onChange={e => change(d => { d.resources[i][field] = e.target.value })} />)}
            <button type="button" onClick={() => change(d => d.resources.splice(i, 1))}>{t('map.removeBtn')}</button>
          </div>)}
          <button type="button" disabled={draft.resources.length >= 50}
            onClick={() => change(d => d.resources.push({ title: '', url: '', note: '' }))}>
            <Plus size={14} />{t('map.addResource')}
          </button>
        </section>
      </fieldset>
    </form>
  )
}
