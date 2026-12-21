import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Temporal } from '@js-temporal/polyfill';
import { monthGrid, zone } from '../../packages/domain/calendar.js';
import type { PublicSchedule, ScheduleDay } from '../../packages/domain/schedule.js';
import { api, ApiError, description } from './api.js';
import { Brand, cap, monthLabel, MoscowClock } from './calendar-header.js';
import { weekdays } from './editor.js';

const dayLabel = (date: Temporal.PlainDate) =>
  cap(date.toLocaleString('ru-RU', { weekday: 'long', month: 'long', day: 'numeric' }));

function busyLabel(day: ScheduleDay) {
  if (day.allDay) return 'Недоступно';
  return day.intervals.map(({ start, end }) => `${start}–${end}`).join(', ') || 'Свободно';
}

export function Schedule() {
  const [requestedMonth, setRequestedMonth] = useState<string>();
  const [result, setResult] = useState<PublicSchedule>();
  const [today, setToday] = useState('');
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  const grid = useRef<HTMLDivElement>(null);
  const header = useRef<HTMLElement>(null);
  const pendingFocus = useRef(false);
  const currentMonth = result?.months[0];
  const refresh = useCallback(() => setRevision(previous => previous + 1), []);
  const checkMonth = useCallback((date: Temporal.PlainDate) => {
    setToday(date.toString());
    if (date.toPlainYearMonth().toString() !== currentMonth) refresh();
  }, [currentMonth, refresh]);

  useEffect(() => {
    document.title = 'Schedule';
  }, []);

  useEffect(() => {
    let pending: AbortController | undefined;
    async function read() {
      pending?.abort();
      const { signal } = (pending = new AbortController());
      const start = Date.now();
      try {
        const path = '/public/schedule' + (requestedMonth ? '?month=' + requestedMonth : '');
        const response = await api<PublicSchedule>(path, 'GET', undefined, signal);
        if (signal.aborted) return;
        const serverTime = Temporal.Instant.from(response.serverTime);
        const serverDate = serverTime.toZonedDateTimeISO(zone).toPlainDate().toString();
        setOffset(serverTime.epochMilliseconds - Math.round((start + Date.now()) / 2));
        setResult(response);
        setError('');
        setToday(serverDate);
      } catch (failure) {
        if (signal.aborted) return;
        if (requestedMonth && failure instanceof ApiError && failure.status === 404) setRequestedMonth(undefined);
        else setError(description(failure));
      }
    }

    void read();
    const whenVisible = () => { if (!document.hidden) void read(); };
    const timer = window.setInterval(whenVisible, 30_000);
    document.addEventListener('visibilitychange', whenVisible);
    window.addEventListener('online', whenVisible);
    return () => {
      pending?.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', whenVisible);
      window.removeEventListener('online', whenVisible);
    };
  }, [requestedMonth, revision]);

  function focusToday() {
    const cell = grid.current?.querySelector<HTMLButtonElement>('[aria-current="date"]');
    pendingFocus.current = !cell;
    cell?.focus({ preventScroll: true });
  }

  const shownMonth = result?.month;
  useLayoutEffect(() => {
    if (pendingFocus.current && today.slice(0, 7) === shownMonth) focusToday();
  }, [shownMonth, today]);

  useLayoutEffect(() => {
    const node = grid.current;
    const heading = header.current;
    if (!node || !heading) return;
    function measure() {
      if (!node || !heading) return;
      const monthHeight = heading.querySelector('h1')?.getBoundingClientRect().height ?? 0;
      const navHeight = heading.querySelector('nav')?.getBoundingClientRect().height ?? 0;
      const extra = Math.max(0, heading.getBoundingClientRect().height - Math.max(monthHeight, navHeight));
      node.style.setProperty('--calendar-top', `${Math.ceil(node.getBoundingClientRect().top + window.scrollY - extra)}px`);
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(heading);
    window.addEventListener('resize', measure);
    return () => { observer.disconnect(); window.removeEventListener('resize', measure); };
  }, [shownMonth]);

  const days = new Map(result?.days.map(day => [day.date, day]));
  const date = result ? Temporal.PlainDate.from(result.month + '-01') : null;
  const dates = result ? monthGrid(result.month) : [];
  const weeks = Array.from({ length: dates.length / 7 }, (_, index) => dates.slice(index * 7, index * 7 + 7));

  return <>
    <header className="site-bar">
      <Brand label="Schedule" />
    </header>
    <main className="workspace schedule" aria-label="Гостевое расписание">
      {error && <p className="error schedule-message" role="alert">{error} <button className="text-button" onClick={refresh}>Повторить</button></p>}
      {!result && !error && <p role="status">Открываем расписание…</p>}
      {result && date && <>
        <header className="page-header schedule-heading" ref={header}>
          <h1>{monthLabel(date)}</h1>
          <div className="schedule-controls">
            <MoscowClock offset={offset} setCurrent={checkMonth} />
            <nav className="navigation" aria-label="Месяцы">
              <button type="button" className="icon nav" aria-label="Предыдущий месяц" disabled={result.month === result.months[0]}
                onClick={() => setRequestedMonth(undefined)}><ChevronLeft size={18} /></button>
              <button type="button" className="secondary today" onClick={() => {
                setRequestedMonth(undefined);
                focusToday();
              }}>Сегодня</button>
              <button type="button" className="icon nav" aria-label="Следующий месяц" disabled={result.month === result.months[1]}
                onClick={() => setRequestedMonth(result.months[1])}><ChevronRight size={18} /></button>
            </nav>
          </div>
        </header>
        <section className="calendar-card" aria-label="Занятость на месяц">
          <div className="weekday-row">{weekdays.map(name => <span key={name}>{name}</span>)}</div>
          <div className="month-grid schedule-grid" ref={grid} style={{ '--weeks': weeks.length } as CSSProperties}>
            {weeks.map(week => <div className="calendar-week" key={week[0].toString()}>
              {week.map(day => {
                const key = day.toString();
                const availability = days.get(key);
                if (!availability) return <div key={key} className="day outside" aria-hidden="true">
                  <span className="day-number">{day.day}</span>
                </div>;
                const intervals = availability.intervals.slice(0, 3);
                const remaining = availability.intervals.length - intervals.length;
                const label = `${dayLabel(day)}, ${busyLabel(availability)}`;
                return <div key={key} className="day schedule-day">
                  <button type="button" className={`day-number ${key === today ? 'current' : ''}`}
                    aria-label={label} title={label} aria-current={key === today ? 'date' : undefined}>{day.day}</button>
                  <span className="schedule-cell-slots" aria-hidden="true">
                    {availability.allDay ? <span className="schedule-slot schedule-full">Недоступно</span> :
                      intervals.map(({ start, end }) => <span className="schedule-slot" key={start}>
                        <span className="chip-time">{start}</span><span className="chip-time">–{end}</span>
                      </span>)}
                    {remaining > 0 && <span className="overflow-count">+{remaining}</span>}
                  </span>
                </div>;
              })}
            </div>)}
          </div>
        </section>
      </>}
    </main>
  </>;
}
