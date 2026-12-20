import { useEffect, useState } from 'react';
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { Temporal } from '@js-temporal/polyfill';
import { day, today } from '../../packages/domain/calendar.js';
import { Brand, LogoutButton } from './calendar-header.js';
import { DayPicker } from './day-picker.js';
import { GoalForm } from './goal-form.js';
import { MoneyBlock } from './money.js';

const firstDay = '1900-01-01';
const lastDay = '9999-12-31';
const allowed = (date: string) => date >= firstDay && date <= lastDay;

function readDate() {
  const value = day.safeParse(new URLSearchParams(window.location.search).get('date'));
  return value.success && allowed(value.data) ? Temporal.PlainDate.from(value.data) : today();
}

export function Tracker({ signedOut }: { signedOut: () => void }) {
  const [date, setDate] = useState(readDate);
  const [picker, setPicker] = useState(false);
  const [editor, setEditor] = useState(false);
  const [saved, setSaved] = useState(false);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  const key = date.toString();
  const firstMonth = date.year === 1900 && date.month === 1;
  const lastMonth = date.year === 9999 && date.month === 12;
  const title = date.toLocaleString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' }).replace(/\s*г\.$/, '');

  useEffect(() => {
    function restoreDate() {
      setDate(readDate());
      setPicker(false);
      setEditor(false);
      setSaved(false);
    }
    window.addEventListener('popstate', restoreDate);
    return () => window.removeEventListener('popstate', restoreDate);
  }, []);

  function select(value: Temporal.PlainDate) {
    const next = value.toString();
    if (!allowed(next) || value.equals(date)) return;
    const url = new URL(window.location.href);
    url.searchParams.set('date', next);
    window.history.pushState(null, '', url);
    setSaved(false);
    setDate(value);
  }

  return <>
    <header className="site-bar">
      <Brand label="Tracker" />
      <div className="profile">
        <button type="button" className="primary new-event" onClick={() => { setSaved(false); setEditor(true); }}>
          <Plus size={17} /> Новая цель
        </button>
        <a className="icon section-link" href="/calendar/" aria-label="Календарь" title="Календарь"><CalendarDays size={17} /></a>
        <LogoutButton signedOut={signedOut} onError={setError} />
      </div>
    </header>
    <main className="tracker-workspace" aria-label="Трекер">
      <div className="workspace tracker-heading">
        <header className="page-header">
          <h1><button type="button" className="month-title" aria-label={title} aria-haspopup="dialog"
            title="Выбрать дату" onClick={() => setPicker(true)}>{title}<ChevronDown size={16} /></button></h1>
          <nav className="navigation" aria-label="Дни">
            <button type="button" className="icon nav" aria-label="Предыдущий день" disabled={key === firstDay}
              onClick={() => select(date.subtract({ days: 1 }))}><ChevronLeft size={18} /></button>
            <button type="button" className="secondary today" onClick={() => select(today())}>Сегодня</button>
            <button type="button" className="icon nav" aria-label="Следующий день" disabled={key === lastDay}
              onClick={() => select(date.add({ days: 1 }))}><ChevronRight size={18} /></button>
          </nav>
        </header>
        {error && <p className="error" role="alert">{error}</p>}
        {saved && <p role="status">Цель создана</p>}
      </div>
      <div className="tracker-day-stage">
        <nav className="tracker-month-nav" aria-label="Месяцы">
          <button type="button" className="icon nav" aria-label="Предыдущий месяц" disabled={firstMonth}
            onClick={() => select(date.subtract({ months: 1 }))}><ChevronLeft size={20} /></button>
          <button type="button" className="icon nav" aria-label="Следующий месяц" disabled={lastMonth}
            onClick={() => select(date.add({ months: 1 }))}><ChevronRight size={20} /></button>
        </nav>
        <MoneyBlock date={key} revision={revision} unauthorized={signedOut} />
      </div>
      {picker && <DayPicker date={date} first={firstDay} last={lastDay} close={() => setPicker(false)}
        choose={value => { select(value); setPicker(false); }} />}
      {editor && <GoalForm initialDate={key} close={() => setEditor(false)} unauthorized={signedOut}
        saved={() => { setSaved(true); setEditor(false); setRevision(value => value + 1); }} />}
    </main>
  </>;
}
