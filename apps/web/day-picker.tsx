import { useState } from 'react';
import type { Temporal } from '@js-temporal/polyfill';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { monthGrid, today } from '../../packages/domain/calendar.js';
import { monthLabel } from './calendar-header.js';
import { Dialog } from './dialog.js';
import { weekdays } from './editor.js';

export function DayPicker({ date, first, last, close, choose }: {
  date: Temporal.PlainDate; first: string; last: string; close: () => void; choose: (value: Temporal.PlainDate) => void;
}) {
  const [month, setMonth] = useState(() => date.toPlainYearMonth());
  const key = month.toString();
  const selected = date.toString();
  const current = today().toString();
  return <Dialog close={close}>
    <div className="dialog-heading">
      <h2 id="dialog-title">Выбрать дату</h2>
      <button type="button" className="icon" aria-label="Закрыть" onClick={close}><X size={19} /></button>
    </div>
    <div className="day-picker">
      <nav className="day-picker-navigation" aria-label="Месяцы календаря">
        <button type="button" className="icon nav" aria-label="Предыдущий месяц календаря" disabled={key === first.slice(0, 7)}
          onClick={() => setMonth(month.subtract({ months: 1 }))}><ChevronLeft size={18} /></button>
        <strong aria-live="polite">{monthLabel(month.toPlainDate({ day: 1 }))}</strong>
        <button type="button" className="icon nav" aria-label="Следующий месяц календаря" disabled={key === last.slice(0, 7)}
          onClick={() => setMonth(month.add({ months: 1 }))}><ChevronRight size={18} /></button>
      </nav>
      <div className="day-picker-grid">
        {weekdays.map(name => <span key={name}>{name}</span>)}
        {monthGrid(key).map(value => {
          const day = value.toString();
          return <button key={day} type="button" className={`option ${value.month === month.month ? '' : 'outside'}`}
            aria-label={value.toLocaleString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })}
            aria-current={day === current ? 'date' : undefined} aria-pressed={day === selected}
            autoFocus={day === selected} disabled={day < first || day > last} onClick={() => choose(value)}>{value.day}</button>;
        })}
      </div>
    </div>
  </Dialog>;
}
