import { useEffect, useRef, useState } from 'react';
import type { Temporal } from '@js-temporal/polyfill';
import { cycleLabels } from '../../packages/domain/cycle.js';
import type { CycleBand, CycleKind } from '../../packages/domain/cycle.js';
import { goalYear } from '../../packages/domain/goals.js';
import { api, ApiError, description } from './api.js';
import { TrackerYearGrid, TrackerYearNav } from './year-grid.js';
import './cycle.css';

type CycleResult = { bands: CycleBand[] };

export function CycleBlock({ initialYear, current, unauthorized }: {
  initialYear: number; current: Temporal.PlainDate; unauthorized: () => void;
}) {
  const [year, setYear] = useState(initialYear);
  const [result, setResult] = useState<CycleResult>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const pending = useRef(new Set<string>());
  const [local, setLocal] = useState<Record<string, boolean>>({});
  const currentKey = current.toString();

  useEffect(() => {
    const controller = new AbortController();
    void api<CycleResult>('/cycle?year=' + year, 'GET', undefined, controller.signal).then(data => {
      if (controller.signal.aborted) return;
      setResult(data);
      setLocal(changes => Object.fromEntries(Object.entries(changes).filter(([date]) => pending.current.has(date))));
    }).catch(failure => {
      if (controller.signal.aborted) return;
      if (failure instanceof ApiError && failure.status === 401) unauthorized();
      else setError(description(failure));
    });
    return () => controller.abort();
  }, [year, currentKey, revision, unauthorized]);

  function move(direction: number) {
    const next = year + direction;
    if (!goalYear.safeParse(next).success) return;
    setError('');
    setResult(undefined);
    setYear(next);
  }

  async function toggle(date: string, marked: boolean) {
    if (pending.current.has(date)) return;
    pending.current.add(date);
    setLocal(items => ({ ...items, [date]: marked }));
    setError('');
    try {
      await api('/cycle/' + date, 'PUT', { marked });
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) unauthorized();
      else setError(description(failure));
      setLocal(items => Object.fromEntries(Object.entries(items).filter(([key]) => key !== date)));
    } finally {
      pending.current.delete(date);
      setRevision(value => value + 1);
    }
  }

  return <section className="emotions-block cycle-block" id="tracker-cycle" aria-labelledby="cycle-heading">
    <header className="emotions-heading">
      <h2 id="cycle-heading">Менструация</h2>
      <TrackerYearNav year={year} label="Менструация" move={move} />
    </header>
    {error && <p className="error" role="alert">{error} <button type="button" className="text-button"
      onClick={() => { setError(''); setRevision(value => value + 1); }}>Повторить</button></p>}
    <TrackerYearGrid year={year} label={`Менструальный цикл за ${year} год`} cell={date => {
      const key = date.toString();
      const band = result?.bands.find(item => item.date <= key && item.endDate >= key);
      const marked = local[key] ?? (band?.kind === 'recorded');
      const kind = marked ? 'recorded' : band?.kind === 'recorded' ? undefined : band?.kind;
      const label = date.toLocaleString('ru-RU', { day: 'numeric', month: 'long' });
      const name = kind ? label + ' · ' + cycleLabels[kind] : label;
      const classes = 'emotion-cell' + (kind ? ' cycle-' + kind : '');
      return key > currentKey ? <span className={classes} role={kind ? 'img' : undefined} title={kind ? name : undefined} aria-label={kind ? name : undefined} /> :
        <button type="button" className={classes} aria-label={name} title={name} aria-pressed={marked}
          aria-current={key === currentKey ? 'date' : undefined} disabled={!result}
          onClick={() => void toggle(key, !marked)} />;
    }} />
    <ul className="emotion-legend" aria-label="Обозначения цикла">
      {(Object.keys(cycleLabels) as CycleKind[]).map(kind => <li key={kind}><i className={'cycle-' + kind} />{cycleLabels[kind]}</li>)}
    </ul>
  </section>;
}
