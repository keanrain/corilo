import React, { useState } from 'react'
import { ArrowRight, Columns2, Play, RotateCcw, SlidersHorizontal } from 'lucide-react'
import { demoDefaults, demoStep, validateVisual } from '../host/visual.js'

export function VisualCard({ t, visual }) {
  let config
  try {
    config = validateVisual(visual)
  } catch {
    return <p className="la-row">{t('visual.invalidFallback')}</p>
  }
  return config.kind === 'simulate' ? <SimulateCard config={config} t={t} /> : <CompareCard config={config} t={t} />
}

export function SimulateCard({ config, t }) {
  const [values, setValues] = useState(() => demoDefaults(config))
  const [result, setResult] = useState({ state: config.initial })
  const current = config.states.find(state => state.id === result.state)
  const changed = config.highlightDiff && result.previous && result.previous.id !== current.id
  function reset() {
    setValues(demoDefaults(config))
    setResult({ state: config.initial })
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
      <div className="la-result" aria-live="polite" aria-atomic="true">
        <div className="la-flex">
          {changed && <><span>{result.previous.label}</span><ArrowRight aria-label={t('visual.diffChanged')} size={14} /></>}
          <strong>{current.label}</strong>
        </div>
        <p>{changed && current.output !== result.previous.output ? <mark>{current.output}</mark> : current.output}</p>
        {result.status && <small>{result.transition || t(result.status === 'ambiguous' ? 'visual.ambiguous' : 'visual.unchanged')}</small>}
      </div>
      <div className="la-flex">
        <button className="la-primary" data-action="step" onClick={() => setResult({
          previous: current, ...demoStep(config, current.id, values),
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

export function CompareCard({ config, t }) {
  const concepts = config.mode === 'concepts'
  const columns = concepts ? [{ id: 'left', label: config.left }, { id: 'right', label: config.right }] : config.columns
  const rows = concepts ? config.features.map(f => ({ label: f.feature, cells: [f.left, f.right] })) : [...config.dimensions]
  if (columns.some(c => c.excerpt)) rows.unshift({
    label: t('visual.columnExcerpt'), cells: columns.map(c => c.excerpt ?? '—'), excerpt: true,
  })
  return (
    <article className="la-card la-compare" aria-label={config.title}>
      <span className="la-eyebrow"><Columns2 size={14} />{t('visual.compareTag')}</span>
      <h3>{config.title}</h3>
      {concepts && <Relation config={config} t={t} />}
      <div className="la-table" tabIndex={0} role="region" aria-label={config.title}>
        <table data-columns={columns.length}>
          <thead><tr>
            <th scope="col">{t('visual.featureCol')}</th>
            {columns.map(c => <th scope="col" key={c.id}>{c.label}</th>)}
          </tr></thead>
          <tbody>{rows.map(({ label, cells, excerpt }, i) => (
            <tr key={i}>
              <th scope="row">{label}</th>
              {cells.map((cell, j) => <td key={j}>{excerpt ? <code>{cell}</code> : cell}</td>)}
            </tr>
          ))}</tbody>
        </table>
      </div>
      {concepts && <details>
        <summary>{t('visual.contrastExamples')}</summary>
        {config.examples.map((ex, i) => <div key={i} className="la-example">
          <strong>{ex.input}</strong>
          <span>{[ex.left && config.left, ex.right && config.right].filter(Boolean).join(' · ') || t('visual.neither')}</span>
          <p>{ex.reason}</p>
        </div>)}
      </details>}
      {config.takeaway && <details><summary>{t('visual.takeawayLabel')}</summary><p>{config.takeaway}</p></details>}
    </article>
  )
}
