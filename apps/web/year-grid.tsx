import { useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Temporal } from '@js-temporal/polyfill';
import { today } from '../../packages/domain/calendar.js';
import { cap } from './calendar-header.js';
import './emotions.css';

const numbers = Array.from({ length: 31 }, (_, index) => index + 1);
const monthFormat = new Intl.DateTimeFormat('ru-RU', { month: 'short', timeZone: 'UTC' });

export function TrackerYearNav({ year, label, move }: { year: number; label: string; move: (direction: number) => void }) {
  return <nav className="emotion-year-nav" aria-label={'Год · ' + label}>
    <button type="button" className="icon nav" aria-label={'Предыдущий год · ' + label} disabled={year === 1900}
      onClick={() => move(-1)}><ChevronLeft size={18} /></button>
    <span aria-live="polite">{year}</span>
    <button type="button" className="icon nav" aria-label={'Следующий год · ' + label} disabled={year === 9999}
      onClick={() => move(1)}><ChevronRight size={18} /></button>
  </nav>;
}

export function TrackerYearGrid({ year, label, cell }: {
  year: number; label: string; cell: (date: Temporal.PlainDate) => ReactNode;
}) {
  const scroller = useRef<HTMLDivElement>(null);

  // On a phone the table is wider than the screen, so it opens on the column of the current day.
  useLayoutEffect(() => {
    const node = scroller.current;
    const [corner, ...columns] = node?.querySelectorAll<HTMLElement>('thead tr > *') ?? [];
    const column = columns[today().day - 1];
    if (!node || !corner || !column) return;
    const room = node.clientWidth - corner.offsetWidth;
    node.scrollLeft = column.offsetLeft - corner.offsetWidth - (room - column.offsetWidth) / 2;
  }, []);

  return <div ref={scroller} className="emotion-table-scroll" tabIndex={0} role="region" aria-label={label}>
    <table className="emotion-table">
      <thead><tr><td />{numbers.map(day => <th scope="col" key={day}>{day}</th>)}</tr></thead>
      <tbody>
        {Array.from({ length: 12 }, (_, index) => {
          const month = Temporal.PlainDate.from({ year, month: index + 1, day: 1 });
          const label = cap(monthFormat.format(new Date(month.toString() + 'T00:00:00Z')).replace('.', ''));
          return <tr key={index}><th scope="row">{label}</th>
            {numbers.map(day => <td key={day}>{day <= month.daysInMonth && cell(month.with({ day }))}</td>)}
          </tr>;
        })}
      </tbody>
    </table>
  </div>;
}
