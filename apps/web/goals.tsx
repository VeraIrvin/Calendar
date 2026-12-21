import { useEffect, useRef, useState } from 'react';
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Droplet } from 'lucide-react';
import { Temporal } from '@js-temporal/polyfill';
import { day, today } from '../../packages/domain/calendar.js';
import { goalYear } from '../../packages/domain/goals.js';
import { Brand, LogoutButton } from './calendar-header.js';
import { SettingsButton } from './settings.js';
import { GoalManager } from './goal-manager.js';
import { MoneyBlock } from './money.js';
import { HabitsGarden } from './habits-garden.js';
import { StepsBlock } from './steps.js';
import { EmotionsBlock } from './emotions.js';
import { CycleBlock } from './cycle.js';

function YearPicker({ year, choose }: { year: number; choose: (value: number) => void }) {
  const [open, setOpen] = useState(false);
  const [first, setFirst] = useState(year);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const active = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    active.current?.focus();
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !container.current?.contains(event.target)) setOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      setOpen(false);
      trigger.current?.focus();
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  const last = first + 9;
  return <div className="tracker-year-picker" ref={container}>
    <h1><button ref={trigger} type="button" className="month-title" aria-expanded={open}
      aria-controls={open ? 'tracker-years' : undefined} title="Выбрать год" onClick={() => {
        if (!open) setFirst(Math.max(1900, Math.min(9990, year - 4)));
        setOpen(value => !value);
      }}>{year}<ChevronDown size={16} /></button></h1>
    {open && <div className="tracker-year-list" id="tracker-years" role="group" aria-label="Годы">
      <div className="tracker-year-range">
        <button type="button" className="icon nav" aria-label="Более ранние годы" disabled={first === 1900}
          onClick={() => setFirst(value => Math.max(1900, value - 10))}><ChevronLeft size={16} /></button>
        <span aria-live="polite">{first}–{last}</span>
        <button type="button" className="icon nav" aria-label="Более поздние годы" disabled={last === 9999}
          onClick={() => setFirst(value => Math.min(9990, value + 10))}><ChevronRight size={16} /></button>
      </div>
      <div className="tracker-year-options">
        {Array.from({ length: 10 }, (_, index) => {
          const value = first + index;
          return <button key={value} ref={value === year ? active : undefined} type="button" className="option"
            aria-current={value === year || undefined} onClick={() => {
              choose(value);
              setOpen(false);
              trigger.current?.focus();
            }}>{value}</button>;
        })}
      </div>
    </div>}
  </div>;
}

function readStart(current: Temporal.PlainDate) {
  const params = new URLSearchParams(window.location.search);
  const year = goalYear.safeParse(Number(params.get('year')));
  if (year.success) return year.data === current.year ? current : Temporal.PlainDate.from({ year: year.data, month: 1, day: 1 });
  const date = day.safeParse(params.get('date'));
  return date.success && goalYear.safeParse(Number(date.data.slice(0, 4))).success ? Temporal.PlainDate.from(date.data) : current;
}

export function Tracker({ signedOut }: { signedOut: () => void }) {
  const [current, setCurrent] = useState(today);
  const [start, setStart] = useState(() => readStart(current));
  const [manager, setManager] = useState(false);
  const [cycleOpen, setCycleOpen] = useState(false);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');

  useEffect(() => {
    function syncDate() {
      const actual = today();
      setCurrent(previous => previous.equals(actual) ? previous : actual);
      const params = new URLSearchParams(window.location.search);
      if (!params.has('year') && !params.has('date')) {
        setStart(previous => previous.year === actual.year ? previous : actual);
      }
    }
    function restoreYear() {
      setStart(readStart(today()));
    }
    const timer = window.setInterval(syncDate, 30_000);
    document.addEventListener('visibilitychange', syncDate);
    window.addEventListener('popstate', restoreYear);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', syncDate);
      window.removeEventListener('popstate', restoreYear);
    };
  }, []);

  function selectYear(year: number) {
    if (!goalYear.safeParse(year).success) return;
    if (year !== start.year) {
      const url = new URL(window.location.href);
      url.searchParams.delete('date');
      url.searchParams.set('year', String(year));
      window.history.pushState(null, '', url);
      setStart(readStart(today()));
    }
  }

  return <>
    <header className="site-bar">
      <Brand label="Tracker" />
      <div className="profile">
        <button type="button" className="primary" aria-haspopup="dialog" onClick={() => setManager(true)}>Цели</button>
        <a className="icon section-link" href="/calendar/" aria-label="Календарь" title="Календарь"><CalendarDays size={17} /></a>
        <SettingsButton unauthorized={signedOut} />
        <LogoutButton signedOut={signedOut} onError={setError} />
      </div>
    </header>
    <main className="tracker-workspace" aria-label="Трекер">
      <div className="workspace tracker-heading">
        <header className="page-header">
          <YearPicker year={start.year} choose={selectYear} />
        </header>
        {error && <p className="error" role="alert">{error}</p>}
      </div>
      <MoneyBlock key={'money-' + start.toString()} start={start} current={current} revision={revision} unauthorized={signedOut}
        goToCurrentYear={() => selectYear(current.year)} />
      <HabitsGarden key={'habits-' + start.toString()} start={start} current={current} revision={revision} unauthorized={signedOut}
        goToCurrentYear={() => selectYear(current.year)} />
      <StepsBlock key={'steps-' + start.toString()} start={start} current={current} revision={revision} unauthorized={signedOut}
        goToCurrentYear={() => selectYear(current.year)} />
      <EmotionsBlock key={start.year} initialYear={start.year} current={current} unauthorized={signedOut} />
      <div className="cycle-controls">
        <button type="button" className="icon cycle-toggle" aria-label="Менструация" title="Менструация"
          aria-expanded={cycleOpen} aria-controls={cycleOpen ? 'tracker-cycle' : undefined} onClick={() => setCycleOpen(value => !value)}>
          <Droplet size={18} aria-hidden="true" />
        </button>
      </div>
      {cycleOpen && <CycleBlock key={'cycle-' + start.year} initialYear={start.year} current={current} unauthorized={signedOut} />}
      {manager && <GoalManager initialDate={(start.year === current.year ? current : start).toString()}
        close={() => setManager(false)} unauthorized={signedOut} changed={() => setRevision(value => value + 1)} />}
    </main>
  </>;
}
