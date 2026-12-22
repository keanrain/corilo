import React, { useState } from 'react'
import {
  ArrowDown, ArrowRight, ArrowUp, BookOpen, Bookmark, Check, ChevronRight, Circle, FileText, Flag,
  Map as MapIcon, Pencil, Plus, RotateCcw, Trash2,
} from 'lucide-react'
import { OtherPlanDrafts, PlanStep } from './handoff.jsx'
import { conceptNames, mapDraft, mapPatch } from './api.js'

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
  const topic = course.chapters.flatMap(ch => ch.kps).find(kp => kp.id === resume.kpId)
  const next = resume.nextStep || resume.headline || topic?.title || course.goal
  const context = [resume.headline, resume.lastAccomplished].filter((line, i, all) =>
    line && line !== next && all.indexOf(line) === i).join(' · ')
  const work = resume.artifacts.map((path, i) =>
    <code key={i}><FileText size={13} /><span>{path}</span></code>)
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
      <h2 aria-label={resume.nextStep ? t('resume.nextStep') + ' · ' + next : undefined}>{next}</h2>
      {context && (context.length > 90
        ? <details className="la-last-work"><summary>{t('resume.lastResult')}</summary><p>{context}</p></details>
        : <p className="la-last-work">{context}</p>)}
      {work.length === 1 && <div className="la-flex" role="group" aria-label={t('resume.artifactsLabel')}>{work}</div>}
      {work.length > 1 && <details>
        <summary>{t('resume.artifactsLabel')} · {work.length}</summary>
        <div className="la-flex" role="group" aria-label={t('resume.artifactsLabel')}>{work}</div>
      </details>}
      {resume.openQuestion && <details className="la-clue" onToggle={toggle}>
        <summary>{t('resume.openQuestion')}</summary>
        {open && <p>{resume.openQuestion}</p>}
      </details>}
      <div className="la-flex la-resume-actions">
        <button className="la-primary" data-action="resume" disabled={!prompt}
          title={t(prompt?.append ? 'chip.append' : prompt ? 'chip.resumeTooltip' : 'chip.busy')}
          onClick={() => prompt?.(t('prompt.resumeContinue') + (clueSeen === clue ? t('prompt.clueSeen') : ''))}>
          {t('resume.continueBtn')}<ArrowRight size={15} />
        </button>
        {todos && <PlanStep key={JSON.stringify([todos.id, resume.kpId, next])} destination={todos}
          kpId={resume.kpId} goal={course.goal} topic={topic?.title} step={next} t={t} />}
      </div>
    </section>
  )
}

function Goal({ view, t, prompt, onOpenSource }) {
  const { capstone, resources, goal } = view
  const label = <><Flag size={14} /><span>{t('map.goalLabel')}</span><strong>{goal}</strong></>
  if (!capstone && !resources.length) return <div className="la-goal">{label}</div>
  return (
    <details className="la-goal">
      <summary>{label}<ChevronRight className="la-disclosure" size={15} /></summary>
      {capstone && <div className="la-project">
        <h3>{t('map.capstoneLabel')} · {capstone.criteria.filter(c => c.status === 'met').length}/{capstone.criteria.length}</h3>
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
      </div>}
      {resources.length > 0 && <details>
        <summary>{t('map.resources')} · {resources.length}</summary>
        {resources.map((r, i) => {
          const sourceLabel = view.sourceLabels?.[r.url] ?? r.url
          const target = view.sourceTargets?.[r.url]
          return <div key={i}>
            <strong>{r.title}</strong>
            {onOpenSource && target
              ? <button type="button" className="la-source-chip la-source-btn" data-source-ref={r.url}
                  title={t('source.open', { title: sourceLabel })} onClick={() => onOpenSource(r.url, target)}>
                  <BookOpen size={12} aria-hidden="true" />{sourceLabel}
                </button>
              : <p>{sourceLabel}</p>}
            {r.note && <p>{r.note}</p>}
          </div>
        })}
      </details>}
    </details>
  )
}

function Status({ kp, onChange, t, disabled }) {
  const self = kp.statusSource === 'learner' && !kp.verified
  return (
    <label className="la-state" data-value={kp.status}>
      <span>{t(statuses[kp.status])}{self && t('map.selfMarkedSuffix')}</span>
      <select aria-label={t('map.status', { title: kp.title })} data-status={kp.id} disabled={disabled}
        value={kp.status} onChange={e => onChange(e.target.value)}>
        {Object.entries(statuses).map(([value, key]) => <option key={value} value={value}>{t(key)}</option>)}
      </select>
    </label>
  )
}

export function MapView({ reviewTarget, todos, doc, t, locale, prompt, openNote, clueSeen, setClueSeen, notePages, collapsed, toggleChapter, onOpenSource }) {
  const { view, edit } = doc
  if (!view) return <div className="la-empty la-map">
    <MapIcon size={30} /><h3>{t('map.emptyTitle')}</h3><p>{t('map.emptyHint')}</p>
  </div>
  if (doc.draft) return <MapEditor doc={doc} t={t} />

  const names = conceptNames(view, t)
  const current = !view.resume && view.stats.current
  function setStatus(id, status) {
    const draft = mapDraft(view)
    draft.chapters.flatMap(c => c.kps).find(kp => kp.id === id).status = status
    doc.save({ patch: { kpStatus: { id, status } } }, draft)
  }

  return (
    <div className="la-map">
      {view.resume && <Resume todos={todos} course={view} key={view.resume.updatedAt} resume={view.resume} t={t} locale={locale}
        prompt={prompt} clueSeen={clueSeen} setClueSeen={setClueSeen} />}
      {prompt?.append && <small className="la-shortcut-hint">{t('chip.append')}</small>}
      {!prompt && (view.resume || view.capstone || view.stats.due > 0 || view.stats.fading > 0) &&
        <small className="la-shortcut-hint">{t('chip.busy')}</small>}
      {todos && current?.title && <PlanStep key={JSON.stringify([todos.id, current.id])} destination={todos}
        kpId={current.id} goal={view.goal} topic={current.title} step={current.title} t={t} />}
      {todos && <OtherPlanDrafts destination={todos} activeId={view.resume?.kpId ?? current?.id} t={t} />}
      <Goal view={view} t={t} prompt={prompt} onOpenSource={onOpenSource} />
      <div className="la-route">
        <div className="la-flex la-map-head">
          <span className="la-eyebrow"><MapIcon size={14} />{t('map.path')}</span>
          <button data-action="edit-map" disabled={doc.busy} onClick={() => edit(mapDraft(view))}>
            <Pencil size={13} />{t('map.editBtn')}
          </button>
        </div>
        {view.chapters.map((chapter, i) => (
          <details className="la-chapter" key={chapter.id} open={!collapsed?.has(chapter.id)}>
            <summary onClick={event => {
              // A queued native toggle can arrive after the map unmounts on note navigation.
              event.preventDefault()
              toggleChapter(chapter.id)
            }}>
              <b>{String(i + 1).padStart(2, '0')}</b><span>{chapter.title}</span><ChevronRight className="la-disclosure" size={15} />
            </summary>
            {chapter.kps.map(kp => {
              const title = names.get(kp.id)
              const current = view.stats.current?.id === kp.id
              const draft = Boolean(notePages?.get(kp.id)?.draft)
              const review = (reviewTarget === kp.id || kp.freshness === 'due' || kp.freshness === 'fading') && kp.status !== 'skipped'
              return (
                <div key={kp.id} className="la-node" data-current={current} data-verified={kp.verified}>
                  <button className="la-title" data-kp={kp.id} data-draft={draft} aria-current={current ? 'step' : undefined}
                    title={t('notes.openNote', { title })} aria-description={draft ? t('tab.unsaved') : undefined}
                    onClick={() => openNote(kp.id)}>
                    <span>{title}</span>
                    {current && <small>{t('map.current')}</small>}
                    {kp.verified && <small><Check size={12} />{t('map.verified')}</small>}
                  </button>
                  <Status kp={kp} t={t} disabled={doc.busy} onChange={status => setStatus(kp.id, status)} />
                  {review && <div className="la-flex la-review">
                    <button disabled={!prompt} data-action="review"
                      title={!prompt ? t('chip.busy') : title}
                      onClick={() => prompt?.(t('prompt.reviewSingleKp', { title }))}>
                      <RotateCcw size={13} />
                      {kp.freshness === 'due' || kp.freshness === 'fading'
                        ? t(kp.freshness === 'due' ? 'map.freshDue' : 'map.freshFading') + ' · ' : ''}
                      {t('map.reviewNowBtn')}
                    </button>
                  </div>}
                </div>
              )
            })}
          </details>
        ))}
      </div>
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
