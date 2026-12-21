import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Temporal } from '@js-temporal/polyfill';
import { goalYear } from '../../packages/domain/goals.js';
import { moods, moodsOf } from '../../packages/domain/emotions.js';
import type { EmotionDay } from '../../packages/domain/emotions.js';
import { api, ApiError, description } from './api.js';
import { cap } from './calendar-header.js';
import { EmotionEditor } from './emotion-editor.js';
import './emotions.css';

const numbers = Array.from({ length: 31 }, (_, index) => index + 1);
const monthFormat = new Intl.DateTimeFormat('ru-RU', { month: 'short', timeZone: 'UTC' });

export function EmotionsBlock({ initialYear, current, unauthorized }: {
  initialYear: number; current: Temporal.PlainDate; unauthorized: () => void;
}) {
  const [year, setYear] = useState(initialYear);
  const [days, setDays] = useState<Record<string, EmotionDay>>();
  const [editor, setEditor] = useState<EmotionDay>();
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const currentKey = current.toString();

  useEffect(() => {
    const controller = new AbortController();
    void api<{ days: EmotionDay[] }>('/emotions?year=' + year, 'GET', undefined, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setDays(Object.fromEntries(result.days.map(day => [day.date, day])));
      setError('');
    }).catch(failure => {
      if (controller.signal.aborted) return;
      if (failure instanceof ApiError && failure.status === 401) unauthorized();
      else setError(description(failure));
    });
    return () => controller.abort();
  }, [year, reload, unauthorized]);

  function move(direction: number) {
    const next = year + direction;
    if (!goalYear.safeParse(next).success) return;
    setDays(undefined);
    setError('');
    setYear(next);
  }

  function open(date: string) {
    if (days) setEditor(days[date] ?? { date, emotions: [], version: 0 });
  }

  const counts = Object.fromEntries(moods.map(mood => [mood.id, 0]));
  const marks = Object.fromEntries(Object.values(days ?? {}).map(({ date, emotions }) => {
    const groups = moodsOf(emotions);
    for (const group of groups) counts[group.id]++;
    return [date, groups];
  }));

  return <section className="emotions-block" aria-labelledby="emotions-heading">
    <header className="emotions-heading">
      <h2 id="emotions-heading">Эмоции</h2>
      <nav className="emotion-year-nav" aria-label="Год эмоций">
        <button type="button" className="icon nav" aria-label="Предыдущий год эмоций" disabled={year === 1900}
          onClick={() => move(-1)}><ChevronLeft size={18} /></button>
        <span aria-live="polite">{year}</span>
        <button type="button" className="icon nav" aria-label="Следующий год эмоций" disabled={year === 9999}
          onClick={() => move(1)}><ChevronRight size={18} /></button>
      </nav>
    </header>
    {error && <p className="error" role="alert">{error} <button type="button" className="text-button"
      onClick={() => setReload(value => value + 1)}>Повторить</button></p>}
    <div className="emotion-table-scroll" tabIndex={0} role="region" aria-label={`Таблица эмоций за ${year} год`}>
      <table className="emotion-table">
        <thead><tr><td />{numbers.map(day => <th scope="col" key={day}>{day}</th>)}</tr></thead>
        <tbody>
          {Array.from({ length: 12 }, (_, index) => {
            const month = Temporal.PlainDate.from({ year, month: index + 1, day: 1 });
            const label = cap(monthFormat.format(new Date(month.toString() + 'T00:00:00Z')).replace('.', ''));
            return <tr key={index}><th scope="row">{label}</th>
              {numbers.map(day => {
                if (day > month.daysInMonth) return <td key={day} />;
                const date = month.with({ day });
                const key = date.toString();
                const groups = marks[key] ?? [];
                const dateLabel = date.toLocaleString('ru-RU', { day: 'numeric', month: 'long' });
                const label = groups.length ? dateLabel + ' · ' + groups.map(group => group.label).join(', ') : dateLabel;
                return <td key={day}>
                  <button type="button" className="emotion-cell" aria-current={key === currentKey ? 'date' : undefined}
                    aria-label={label} title={label} disabled={!days} onClick={() => open(key)}>
                    {groups.map(group => <span key={group.id} style={{ backgroundColor: group.color }} />)}
                  </button>
                </td>;
              })}
            </tr>;
          })}
        </tbody>
      </table>
    </div>
    <ul className="emotion-legend" aria-label="Настроения за год">
      {moods.map(mood => <li key={mood.id}><i style={{ backgroundColor: mood.color }} />{mood.label} <strong>{counts[mood.id]}</strong></li>)}
    </ul>
    {editor && <EmotionEditor key={editor.date} entry={editor} close={() => setEditor(undefined)} unauthorized={unauthorized}
      stale={() => { setEditor(undefined); setReload(value => value + 1); }}
      saved={day => { setDays(items => ({ ...items, [day.date]: day })); setEditor(undefined); }} />}
  </section>;
}
