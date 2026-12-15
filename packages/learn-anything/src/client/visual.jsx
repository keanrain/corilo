import React, { useId, useState } from 'react'
import { ArrowRight, BookOpen, Columns2, FlipVertical2, Play, RotateCcw, SlidersHorizontal } from 'lucide-react'
import { demoDefaults, demoStep, validateVisual } from '../host/visual.js'

export function VisualCard({ t, visual }) {
  let config
  try {
    config = validateVisual(visual)
  } catch {
    return <p className="la-row">{t('visual.invalidFallback')}</p>
  }
  if (config.kind === 'recall') return <RecallCard config={config} t={t} />
  return config.kind === 'simulate' ? <SimulateCard config={config} t={t} /> : <CompareCard config={config} t={t} />
}

// Self-ratings and guesses belong to this card only. Never submit them as a
// learner message, a mastery claim or a scheduling event.
function LocalChoice({ label, choices, value, choose }) {
  const name = useId()
  return <fieldset className="la-visual-choices" aria-label={label}>
    {choices.map((choice, index) => <label key={index}>
      <input type="radio" name={name} checked={value === index} onChange={() => choose(index)} />
      <span>{choice}</span>
    </label>)}
  </fieldset>
}

function RecallCard({ config, t }) {
  const [open, setOpen] = useState(false)
  const [rating, setRating] = useState(null)
  const back = useId()
  return <article className="la-card la-recall" aria-label={config.title}>
    <span className="la-eyebrow"><BookOpen size={15} />{t('visual.recallTag')} · {config.title}</span>
    <h3>{config.front}</h3>
    <div className="la-flex">
      <button type="button" className={open ? '' : 'la-primary'} aria-expanded={open}
        aria-controls={back} onClick={() => setOpen(!open)}>
        <FlipVertical2 size={15} />{t(open ? 'visual.hideBack' : 'visual.flip')}
      </button>
    </div>
    <div id={back} aria-live="polite" hidden={!open}>
      {open && <div className="la-recall-back">
        <p>{config.back}</p>
        {config.example && <div className="la-recall-example">
          <strong>{t('visual.example')}</strong>
          <p>{config.example}</p>
        </div>}
        <strong>{t('visual.rating')}</strong>
        <LocalChoice label={t('visual.rating')} value={rating} choose={setRating}
          choices={[t('visual.remembered'), t('visual.fuzzy'), t('visual.forgot')]} />
        <small>{t('visual.localRating')}</small>
      </div>}
    </div>
  </article>
}

function stepMessage(t, result) {
  return result.transition || t(result.status === 'ambiguous' ? 'visual.ambiguous' : 'visual.unchanged')
}

export function SimulateCard({ config, t }) {
  const [values, setValues] = useState(() => demoDefaults(config))
  const [result, setResult] = useState({ state: config.initial, values })
  const current = config.states.find(state => state.id === result.state)
  const changed = config.highlightDiff && result.previous && result.previous.id !== current.id
  // A slider may fire many input events. Preview only one transition from
  // the last committed state and wait for the learner to advance it.
  const pending = config.inputs.some(input => values[input.id] !== result.values[input.id])
  const next = demoStep(config, current.id, values)
  const preview = config.states.find(state => state.id === next.state)
  function reset() {
    const defaults = demoDefaults(config)
    setValues(defaults)
    setResult({ state: config.initial, values: defaults })
  }
  return (
    <article className="la-card la-simulate" aria-label={config.title}>
      <span className="la-eyebrow"><SlidersHorizontal size={14} />{t('visual.simulateTag')}</span>
      <h3>{config.title}</h3>
      <p className="la-muted">{config.scope}</p>
      <div className="la-controls">{config.inputs.map(input => {
        const update = value => setValues({ ...values, [input.id]: value })
        return <label key={input.id}>
          <span>{input.label}</span>
          {input.type === 'toggle'
            ? <input type="checkbox" role="switch" checked={values[input.id]} onChange={e => update(e.target.checked)} />
            : <>
              <input type="range" min={input.min} max={input.max} step={input.step}
                value={values[input.id]} onChange={e => update(e.target.valueAsNumber)} />
              <output>{values[input.id]}</output>
            </>}
        </label>
      })}</div>
      <div className="la-result" aria-live="polite">
        <div className="la-flex">
          <small>{t('visual.current')}</small>
          {changed && <><span>{result.previous.label}</span><ArrowRight aria-label={t('visual.diffChanged')} size={14} /></>}
          <strong>{current.label}</strong>
        </div>
        <p>{changed && current.output !== result.previous.output ? <mark>{current.output}</mark> : current.output}</p>
        {result.status && !pending && <small>{stepMessage(t, result)}</small>}
        {pending && <div className="la-preview">
          <div className="la-flex"><small>{t('visual.preview')}</small><strong>{preview.label}</strong></div>
          {preview.output !== current.output && <p>{preview.output}</p>}
          <small>{stepMessage(t, next)}</small>
        </div>}
      </div>
      <div className="la-flex">
        <button className="la-primary" data-action="step" onClick={() => setResult({
          previous: current, values, ...next,
        })}><Play size={14} />{t('visual.stepBtn')}</button>
        <button data-action="reset" onClick={reset}><RotateCcw size={14} />{t('visual.resetBtn')}</button>
      </div>
    </article>
  )
}

const sets = {
  equal: [[56, 27], [56, 27]], subset: [[46, 13], [56, 27]], superset: [[56, 27], [66, 13]],
  overlap: [[41, 25], [71, 25]], disjoint: [[28, 22], [84, 22]],
}

function Relation({ config, t }) {
  const { left, right, relation } = config
  return (
    <div className="la-relation">
      <svg viewBox="0 0 112 64" aria-hidden="true">
        {sets[relation].map(([cx, r], i) => (
          <circle key={i} cx={cx} cy="32" r={r} fill="currentColor" fillOpacity=".16" stroke="currentColor" strokeWidth="1.6" />
        ))}
      </svg>
      <span>{t('visual.' + relation, { left, right })}</span>
    </div>
  )
}

function Prediction({ config, example, t }) {
  const [guess, setGuess] = useState(null)
  const [open, setOpen] = useState(false)
  const reference = useId()
  const choices = [
    t('visual.only', { concept: config.left }), t('visual.only', { concept: config.right }),
    t('visual.both'), t('visual.neither'),
  ]
  const answer = example.left ? (example.right ? 2 : 0) : (example.right ? 1 : 3)
  return <div className="la-example la-prediction">
    <strong>{example.input}</strong>
    {!open && <LocalChoice label={example.input} choices={choices} value={guess} choose={setGuess} />}
    <button type="button" aria-expanded={open} aria-controls={reference} onClick={() => setOpen(!open)}>
      {t(open ? 'visual.hideReason' : 'visual.showReason')}
    </button>
    <div id={reference} hidden={!open} aria-live="polite">
      {open && <>
        {guess !== null && <div>{t('visual.prediction')} · {choices[guess]}</div>}
        <strong>{t('visual.reference')} · {choices[answer]}</strong>
        <p>{example.reason}</p>
      </>}
    </div>
  </div>
}

export function CompareCard({ config, t }) {
  const [differencesOnly, setDifferencesOnly] = useState(false)
  const concepts = config.mode === 'concepts'
  const columns = concepts ? [{ id: 'left', label: config.left }, { id: 'right', label: config.right }] : config.columns
  const rows = concepts ? config.features.map(f => ({ label: f.feature, cells: [f.left, f.right] })) : [...config.dimensions]
  if (columns.some(c => c.excerpt)) rows.unshift({
    label: t('visual.columnExcerpt'), cells: columns.map(c => c.excerpt ?? '—'), excerpt: true,
  })
  // Literal text comparison only. Whitespace in a code excerpt can matter.
  const differences = rows.filter(row => row.cells.some(cell => cell !== row.cells[0]))
  const mixed = differences.length > 0 && differences.length < rows.length
  const shown = differencesOnly && mixed ? differences : rows
  return (
    <article className="la-card la-compare" aria-label={config.title}>
      <span className="la-eyebrow"><Columns2 size={14} />{t('visual.compareTag')}</span>
      <h3>{config.title}</h3>
      {concepts && <Relation config={config} t={t} />}
      {mixed && <label className="la-filter-rows">
        <input type="checkbox" checked={differencesOnly} onChange={e => setDifferencesOnly(e.target.checked)} />
        {t('visual.differencesOnly')} · {differences.length}/{rows.length}
      </label>}
      <div className="la-table" data-count={columns.length} tabIndex={0} role="region" aria-label={config.title}>
        <table data-columns={columns.length}>
          <thead><tr>
            <th scope="col">{t('visual.featureCol')}</th>
            {columns.map(c => <th scope="col" key={c.id}>{c.label}</th>)}
          </tr></thead>
          <tbody>{shown.map((row, i) => (
            <tr key={i} data-different={mixed && differences.includes(row)}>
              <th scope="row">{row.label}</th>
              {row.cells.map((cell, j) => <td key={j}>
                <span className="la-cell-label" aria-hidden="true">{columns[j].label}</span>
                {row.excerpt ? <code>{cell}</code> : cell}
              </td>)}
            </tr>
          ))}</tbody>
        </table>
      </div>
      {concepts && <details>
        <summary>{t(config.predict ? 'visual.predictExamples' : 'visual.contrastExamples')}</summary>
        {config.examples.map((ex, i) => config.predict ? <Prediction key={i} config={config} example={ex} t={t} /> : <div key={i} className="la-example">
          <strong>{ex.input}</strong>
          <span>{[ex.left && config.left, ex.right && config.right].filter(Boolean).join(' · ') || t('visual.neither')}</span>
          <p>{ex.reason}</p>
        </div>)}
      </details>}
      {config.takeaway && <details><summary>{t('visual.takeawayLabel')}</summary><p>{config.takeaway}</p></details>}
    </article>
  )
}
