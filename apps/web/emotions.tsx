import { useEffect, useRef, useState } from 'react';
import type { Temporal } from '@js-temporal/polyfill';
import { goalYear } from '../../packages/domain/goals.js';
import { moods, moodsOf } from '../../packages/domain/emotions.js';
import type { EmotionDay } from '../../packages/domain/emotions.js';
import { api, ApiError, description } from './api.js';
import { EmotionEditor } from './emotion-editor.js';
import { TrackerYearGrid, TrackerYearNav } from './year-grid.js';

// A background paints in every engine; child stripes get zero height in the older WebKit used by Telegram on a Mac.
const stripes = (colors: string[]) => colors.length ? `linear-gradient(to right, ${colors.map((color, index) =>
  `${color} ${index / colors.length * 100}% ${(index + 1) / colors.length * 100}%`).join(', ')})` : undefined;

export function EmotionsBlock({ initialYear, current, unauthorized, openDate, onSaved }: {
  initialYear: number; current: Temporal.PlainDate; unauthorized: () => void;
  openDate?: string; onSaved?: () => void;
}) {
  const [year, setYear] = useState(initialYear);
  const [days, setDays] = useState<Record<string, EmotionDay>>();
  const [editor, setEditor] = useState<EmotionDay>();
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const currentKey = current.toString();
  const pendingDate = useRef(openDate);

  useEffect(() => {
    const controller = new AbortController();
    void api<{ days: EmotionDay[] }>('/emotions?year=' + year, 'GET', undefined, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      const loaded = Object.fromEntries(result.days.map(day => [day.date, day]));
      setDays(loaded);
      if (pendingDate.current) {
        const date = pendingDate.current;
        pendingDate.current = undefined;
        setEditor(loaded[date] ?? { date, emotions: [], note: '', version: 0 });
      }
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
    if (days) setEditor(days[date] ?? { date, emotions: [], note: '', version: 0 });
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
      <TrackerYearNav year={year} label="Эмоции" move={move} />
    </header>
    {error && <p className="error" role="alert">{error} <button type="button" className="text-button"
      onClick={() => setReload(value => value + 1)}>Повторить</button></p>}
    <TrackerYearGrid year={year} label={`Таблица эмоций за ${year} год`} cell={date => {
      const key = date.toString();
      const groups = marks[key] ?? [];
      const dateLabel = date.toLocaleString('ru-RU', { day: 'numeric', month: 'long' });
      const noted = Boolean(days?.[key]?.note);
      const label = [dateLabel, groups.map(group => group.label).join(', '), noted && 'есть заметка'].filter(Boolean).join(' · ');
      return <button type="button" className={noted ? 'emotion-cell noted' : 'emotion-cell'} aria-current={key === currentKey ? 'date' : undefined}
        aria-label={label} title={label} disabled={!days} style={{ backgroundImage: stripes(groups.map(group => group.color)) }} onClick={() => open(key)} />;
    }} />
    <ul className="emotion-legend" aria-label="Настроения за год">
      {moods.map(mood => <li key={mood.id}><i style={{ backgroundColor: mood.color }} />{mood.label} <strong>{counts[mood.id]}</strong></li>)}
    </ul>
    {editor && <EmotionEditor key={editor.date} entry={editor} close={() => setEditor(undefined)} unauthorized={unauthorized}
      stale={() => { setEditor(undefined); setReload(value => value + 1); }}
      saved={day => { setDays(items => ({ ...items, [day.date]: day })); setEditor(undefined); onSaved?.(); }} />}
  </section>;
}
