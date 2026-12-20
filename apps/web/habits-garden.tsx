import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type { Temporal } from '@js-temporal/polyfill';
import { ChevronLeft, ChevronRight, CornerUpLeft } from 'lucide-react';
import { colors, mondayOf, today } from '../../packages/domain/calendar.js';
import type { Color } from '../../packages/domain/calendar.js';
import { activeGoalOn } from '../../packages/domain/goals.js';
import type { HabitMark, WeeklyHabit } from '../../packages/domain/goals.js';
import { api, ApiError, description } from './api.js';
import { cap } from './calendar-header.js';
import { weekdays } from './editor.js';
import './habits-garden.css';

const petals = [0, 72, 144, 216, 288] as const;
const dayLabel = (date: Temporal.PlainDate) => date.toLocaleString('ru-RU', { day: 'numeric', month: 'long' });

function gardenColors(habits: WeeklyHabit[]) {
  const reserved = new Set(habits.map(habit => habit.color));
  const used = new Set<Color>();
  return habits.map((habit, index) => {
    const color = used.has(habit.color) ? colors.find(value => !reserved.has(value) && !used.has(value)) : habit.color;
    if (color) used.add(color);
    return {
      habit, className: color ?? '',
      style: color ? undefined : { '--garden-color': `hsl(${index * 137.5 % 360} 62% 62%)` } as CSSProperties,
    };
  });
}

function Flower({ grown, color, style, height }: { grown: boolean; color: string; style?: CSSProperties; height: number }) {
  return <span className={'garden-flower ' + color} data-grown={grown} style={{ ...style, '--stem-height': height } as CSSProperties}
    aria-hidden="true">
    <i className="garden-stalk"><i /></i>
    <span className="garden-bloom">
      {petals.map(angle => <i key={angle} style={{ '--petal-angle': angle + 'deg' } as CSSProperties} />)}
      <b />
    </span>
  </span>;
}

export function HabitsGarden({ start, current, revision, unauthorized, goToCurrentYear }: {
  start: Temporal.PlainDate; current: Temporal.PlainDate; revision: number; unauthorized: () => void; goToCurrentYear: () => void;
}) {
  const [date, setDate] = useState(start);
  const monday = mondayOf(date);
  const sunday = monday.add({ days: 6 });
  const week = monday.toString();
  const selected = date.toString();
  const firstWeek = mondayOf(start.with({ month: 1, day: 1 }));
  const lastWeek = mondayOf(start.with({ month: 12, day: 31 }));
  const openWeek = monday.equals(mondayOf(current));
  const period = monday.month === sunday.month ? monday.day + '–' + dayLabel(sunday) : dayLabel(monday) + ' — ' + dayLabel(sunday);
  const [result, setResult] = useState<{ week: string; habits: WeeklyHabit[] }>();
  const [reload, setReload] = useState(0);
  const [error, setError] = useState<{ week: string; message: string }>();
  const pending = useRef(new Set<string>());
  const [busy, setBusy] = useState(new Set<string>());
  const habits = result?.week === week ? result.habits : [];
  const palette = gardenColors(habits);

  useEffect(() => {
    const controller = new AbortController();
    void api<{ habits: WeeklyHabit[] }>('/goals/habits?week=' + week, 'GET', undefined, controller.signal).then(data => {
      if (!controller.signal.aborted) setResult({ week, habits: data.habits });
    }).catch(failure => {
      if (controller.signal.aborted) return;
      if (failure instanceof ApiError && failure.status === 401) unauthorized();
      else setError({ week, message: description(failure) });
    });
    return () => controller.abort();
  }, [week, revision, reload, unauthorized]);

  async function toggle(habit: WeeklyHabit) {
    if (!monday.equals(mondayOf(today())) || !activeGoalOn(habit, selected)) return;
    const key = habit.id + ':' + selected;
    if (pending.current.has(key)) return;
    pending.current.add(key);
    setBusy(new Set(pending.current));
    setError(undefined);
    try {
      const done = !habit.marks.some(mark => mark.date === selected && mark.status === 'done');
      const { mark } = await api<{ mark: HabitMark | null }>('/goals/' + habit.id + '/habits/' + selected, 'PUT', { done });
      setResult(data => data?.week === week ? { ...data, habits: data.habits.map(item => {
        if (item.id !== habit.id) return item;
        const marks = item.marks.filter(entry => entry.date !== selected);
        if (mark) marks.push(mark);
        return { ...item, marks };
      }) } : data);
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) unauthorized();
      else {
        setError({ week, message: description(failure) });
        setReload(value => value + 1);
      }
    } finally {
      pending.current.delete(key);
      setBusy(new Set(pending.current));
    }
  }

  const message = error?.week === week ? error.message : '';
  function changeWeek(direction: number) {
    const next = monday.add({ weeks: direction });
    setDate(next.equals(mondayOf(current)) ? current : next.year < start.year ? start.with({ month: 1, day: 1 }) : next);
  }

  return <section className="habits-garden" aria-label="Привычки">
    <div className="garden-stage">
      <button type="button" className="icon nav" aria-label="Предыдущая неделя" disabled={monday.equals(firstWeek)}
        onClick={() => changeWeek(-1)}><ChevronLeft size={20} /></button>
      <div className="garden-plot" role="group" aria-label="Дни недели">
        <header className="garden-heading">
          <h2>{start.year}</h2>
          <p>{period}</p>
          {!openWeek && <button type="button" className="icon garden-back-current"
            aria-label="Вернуться к текущей неделе" title="Вернуться к текущей неделе" onClick={() => {
              if (start.year === current.year) setDate(current);
              else goToCurrentYear();
            }}><CornerUpLeft size={17} aria-hidden="true" /></button>}
        </header>
        <span className="garden-sun" aria-hidden="true" />
        {weekdays.map((name, index) => {
          const value = monday.add({ days: index });
          const key = value.toString();
          const done = habits.filter(habit => habit.marks.some(mark => mark.date === key && mark.status === 'done'));
          const label = cap(value.toLocaleString('ru-RU', { weekday: 'long', month: 'long', day: 'numeric' }));
          const active = palette.filter(({ habit }) => activeGoalOn(habit, key));
          return <button key={key} type="button" className="garden-day" aria-pressed={key === selected}
            aria-current={value.equals(current) ? 'date' : undefined}
            aria-label={done.length ? label + ' — ' + done.map(habit => habit.title).join(', ') : label}
            disabled={value.year < 1900 || value.year > 9999} onClick={() => setDate(value)}>
            <span className="garden-flowers">
              {active.map(({ habit, className, style }, position) => <Flower key={habit.id}
                grown={done.some(item => item.id === habit.id)} color={className} style={style}
                height={[.86, 1, .73][position % 3]} />)}
            </span>
            <span className="garden-weekday">
              <span>{name}</span><time dateTime={key}>{value.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit' })}</time>
            </span>
          </button>;
        })}
      </div>
      <button type="button" className="icon nav" aria-label="Следующая неделя" disabled={monday.equals(lastWeek)}
        onClick={() => changeWeek(1)}><ChevronRight size={20} /></button>
    </div>
    {habits.length > 0 && <div className="garden-actions" role="group" aria-label="Отметки привычек">
        {palette.filter(({ habit }) => activeGoalOn(habit, selected)).map(({ habit, className, style }) =>
          <button key={habit.id} type="button" className={'garden-habit ' + className} style={style}
            aria-pressed={habit.marks.some(mark => mark.date === selected && mark.status === 'done')}
            disabled={!openWeek || busy.has(habit.id + ':' + selected)} onClick={() => void toggle(habit)}>
            <span aria-hidden="true" />{habit.title}
          </button>)}
    </div>}
    {message && <p className="error" role="alert">{message} <button type="button" className="text-button" onClick={() => {
      setError(undefined);
      setReload(value => value + 1);
    }}>Повторить</button></p>}
  </section>;
}
