import { useState } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { Temporal } from '@js-temporal/polyfill';
import { Dialog } from './dialog.js';

const months = Array.from({ length: 12 }, (_, index) => {
  const value = String(index + 1).padStart(2, '0');
  const name = Temporal.PlainDate.from(`2000-${value}-01`).toLocaleString('ru-RU', { month: 'long' });
  return { value, name: name[0].toUpperCase() + name.slice(1) };
});

export function MonthPicker({ month, choose, close, minYear = 1000 }: {
  month: string; choose: (date: Temporal.PlainDate) => void; close: () => void; minYear?: number;
}) {
  const [yearText, setYearText] = useState(month.slice(0, 4));
  const year = Number(yearText);
  const validYear = /^\d{4}$/.test(yearText) && year >= minYear;
  return <Dialog close={close}>
    <div className="dialog-heading">
      <h2 id="dialog-title">Выбрать месяц</h2>
      <button className="icon" aria-label="Закрыть" onClick={close}><X size={20} /></button>
    </div>
    <div className="month-picker">
      <div className="month-picker-year">
        <button className="icon nav" aria-label="Предыдущий год" disabled={!validYear || year <= minYear}
          onClick={() => setYearText(String(year - 1))}><ChevronLeft size={18} /></button>
        <input aria-label="Год" inputMode="numeric" maxLength={4} value={yearText}
          onChange={event => setYearText(event.target.value.replace(/\D/g, ''))} />
        <button className="icon nav" aria-label="Следующий год" disabled={!validYear || year >= 9999}
          onClick={() => setYearText(String(year + 1))}><ChevronRight size={18} /></button>
      </div>
      <div className="month-options" role="group" aria-label="Месяцы">
        {months.map(({ value, name }) => {
          const option = `${yearText}-${value}`;
          return <button key={value} className="option" disabled={!validYear} aria-pressed={option === month}
            autoFocus={value === month.slice(5)} onClick={() => choose(Temporal.PlainDate.from(option + '-01'))}>{name}</button>;
        })}
      </div>
    </div>
  </Dialog>;
}
