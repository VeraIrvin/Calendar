import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, RefObject } from 'react';
import { Temporal } from '@js-temporal/polyfill';
import { durationMinutes, eventLabel, monthGrid, visibleEnd } from '../../packages/domain/calendar.js';
import type { Entry } from '../../packages/domain/calendar.js';
import { cycleEmoji, cycleLabels } from '../../packages/domain/cycle.js';
import type { CycleBand } from '../../packages/domain/cycle.js';
import { placePeriods } from './calendar-periods.js';
import { EventMarker } from './editor.js';
import { calendarDayAt, useEventDrag } from './event-drag.js';

const visibleEventsPerDay = 5;
const initialSpace = { content: 110, period: 25, chip: 20, gap: 2, overflow: 14, columns: 1 };

function eventTooltip(item: Entry) {
  if (item.kind !== 'timed' || !item.startTime || !item.endTime) return eventLabel(item);
  const total = Math.max(0, Math.round(durationMinutes(item)));
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  const length = [hours ? `${hours} ч` : '', minutes || !hours ? `${minutes} мин` : ''].filter(Boolean).join(' ');
  const daysUntilEnd = Temporal.PlainDate.from(item.date).until(item.endDate).days;
  return `${eventLabel(item)}, ${length} · ${item.startTime}–${item.endTime}${daysUntilEnd ? ` (+${daysUntilEnd} дн.)` : ''}`;
}

export const entriesForDay = (entries: Entry[], day: string) =>
  entries.filter(item => item.date <= day && visibleEnd(item) >= day);

export const unavailableOn = (entries: Entry[], day: string) =>
  entries.some(({ unavailability }) => unavailability && unavailability.from <= day && day <= unavailability.through);

export function MonthGrid({ month, selected, current, entries, cycle, selectedCell, choose, shift, move }: {
  month: string; selected: string; current: string; entries: Entry[]; cycle: CycleBand[];
  selectedCell: RefObject<HTMLButtonElement | null>; choose: (date: Temporal.PlainDate) => void;
  shift: (months: number) => void; move: (entry: Entry, source: string, target: string) => void;
}) {
  const days = monthGrid(month);
  const weeks = Array.from({ length: days.length / 7 }, (_, index) => days.slice(index * 7, index * 7 + 7));
  const periods = placePeriods([...entries.filter(entry => entry.kind === 'period'), ...cycle]);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<string | null>(null);
  const drag = useEventDrag((entry, source, target) => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && grid.current?.contains(active)) active.blur();
    move(entry, source, target);
  });
  const [space, setSpace] = useState(initialSpace);

  useEffect(() => {
    function dismissFocus(event: PointerEvent) {
      const node = grid.current;
      if (!node || !(event.target instanceof Node) || node.contains(event.target)) return;
      pendingFocus.current = null;
      const active = document.activeElement;
      if (active instanceof HTMLElement && node.contains(active)) active.blur();
    }
    document.addEventListener('pointerdown', dismissFocus, true);
    return () => document.removeEventListener('pointerdown', dismissFocus, true);
  }, []);

  useLayoutEffect(() => {
    const node = grid.current;
    if (!node) return;
    if (pendingFocus.current) {
      node.querySelector<HTMLButtonElement>(`[data-calendar-day="${pendingFocus.current}"] .day-number`)?.focus({ preventScroll: true });
      pendingFocus.current = null;
    }
    function measure() {
      if (!node) return;
      const top = Math.ceil(node.getBoundingClientRect().top + window.scrollY);
      node.style.setProperty('--calendar-top', `${top}px`);
      const week = node.querySelector<HTMLElement>('.calendar-week');
      if (!week) return;
      const style = getComputedStyle(week);
      const size = (property: string) => Number.parseFloat(style.getPropertyValue(property));
      const content = Math.floor(week.getBoundingClientRect().height) -
        1 - 2 * size('--day-top') - size('--day-number-height') - size('--day-gap');
      const next = {
        content, period: size('--period-height'), chip: size('--compact-chip-height'),
        gap: size('--chip-gap'), overflow: size('--overflow-height'), columns: size('--marker-columns'),
      };
      setSpace(previous => previous.content === next.content && previous.period === next.period &&
        previous.chip === next.chip && previous.gap === next.gap && previous.overflow === next.overflow &&
        previous.columns === next.columns ? previous : next);
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [month]);

  const periodCapacity = Math.max(1, Math.floor((space.content - space.chip - space.overflow - space.gap) / space.period));
  const markersOnly = space.columns > 1;

  function chooseDay(date: Temporal.PlainDate) {
    const key = date.toString();
    if (key.slice(0, 7) !== month) pendingFocus.current = key;
    grid.current?.querySelector<HTMLButtonElement>(`[data-calendar-day="${key}"] .day-number`)?.focus({ preventScroll: true });
    choose(date);
  }

  function eventButton(item: Entry, key: string, placement?: CSSProperties, header = false) {
    const dateAt = (x: number, y: number) => placement ? calendarDayAt(x, y) ?? key : key;
    const Chip = markersOnly ? 'span' : 'button';
    const attributes = markersOnly ? { 'aria-hidden': true } : {
      type: 'button' as const, title: eventTooltip(item), 'aria-label': header || !item.title ? eventLabel(item) : undefined,
    };
    return <Chip key={item.id} className={placement ? `event-chip period-strip ${item.color} intensity-${item.intensity ?? 'normal'}`
      : header ? 'event-chip cell-marker' : 'event-chip'}
      {...attributes} style={placement}
      onPointerDown={event => { if (!item.calendarMarker) drag.start(event, item, dateAt(event.clientX, event.clientY)); }}
      onPointerMove={drag.track} onPointerUp={event => drag.finish(event, true)}
      onPointerCancel={drag.finish} onLostPointerCapture={drag.finish} onContextMenu={event => event.preventDefault()}
      onClick={event => {
        if (event.detail && drag.suppressedClick.current) return;
        chooseDay(Temporal.PlainDate.from(event.detail ? dateAt(event.clientX, event.clientY) : key));
      }}>
      <EventMarker color={item.color} emoji={item.series?.emoji ?? item.emoji} intensity={item.intensity} />
      {!markersOnly && !header && <span className="chip-label">{item.kind === 'timed' && item.date === key &&
        <span className="chip-time">{item.startTime} </span>}{item.title}</span>}
    </Chip>;
  }

  return <>
    <div ref={grid} className={drag.preview ? 'month-grid is-dragging' : 'month-grid'}
      style={{ '--weeks': weeks.length } as CSSProperties}
      onTouchStart={event => {
        const point = event.touches[0];
        touch.current = event.target instanceof Element && event.target.closest('.event-chip') ? null
          : { x: point.clientX, y: point.clientY };
      }}
      onTouchEnd={event => {
        const point = event.changedTouches[0];
        if (touch.current && Math.abs(point.clientX - touch.current.x) > 65
          && Math.abs(point.clientY - touch.current.y) < 40) shift(point.clientX < touch.current.x ? 1 : -1);
        touch.current = null;
      }}
      onTouchCancel={() => { touch.current = null; }}>
      {weeks.map(week => {
        const keys = week.map(date => date.toString());
        const weekPeriods = periods.filter(({ entry }) => entry.date <= keys[6] && entry.endDate >= keys[0]);
        const visiblePeriods = weekPeriods.filter(({ lane }) => lane < periodCapacity);
        const weekLanes = visiblePeriods.reduce((count, { lane }) => Math.max(count, lane + 1), 0);
        const eventSlot = space.chip + space.gap + (markersOnly ? 0 : 3);
        return <div key={keys[0]} className="calendar-week">
          {week.map((date, index) => {
            const key = keys[index];
            const items = entriesForDay(entries, key);
            const money = items.find(item => item.kind === 'note' && !item.title && (item.series?.emoji ?? item.emoji) === '💰');
            const birthdays = items.filter(item => item.calendarMarker === 'birthday');
            const single = items.filter(item => item.kind !== 'period' && item !== money && item.calendarMarker !== 'birthday');
            const dayPeriods = weekPeriods.filter(({ entry }) => entry.date <= key && entry.endDate >= key);
            const visibleLanes = dayPeriods.reduce((count, { lane }) =>
              lane < periodCapacity ? Math.max(count, lane + 1) : count, 0);
            const hiddenPeriods = dayPeriods.filter(({ lane }) => lane >= periodCapacity).length;
            const available = space.content - visibleLanes * space.period;
            const capacity = Math.floor((available + space.gap) / eventSlot) * space.columns;
            const slots = Math.min(visibleEventsPerDay, capacity);
            const reserveOverflow = hiddenPeriods > 0 || single.length > slots;
            const maxWithOverflow = markersOnly ? capacity - 1 : Math.floor((available - space.overflow) / eventSlot);
            const visible = Math.max(0, reserveOverflow ? Math.min(slots, maxWithOverflow) : slots);
            const overflow = Math.max(0, single.length - visible) + hiddenPeriods;
            const unavailable = unavailableOn(items, key);
            const dayCycle = dayPeriods.flatMap(({ entry, lane }) => 'title' in entry ? [] : [{ entry, lane }]);
            const cycleNote = dayCycle.map(({ entry }) => cycleLabels[entry.kind]).join(', ');
            const compactCycle = dayCycle.find(({ lane }) => lane >= periodCapacity)?.entry;
            const label = date.toLocaleString('ru-RU', { day: 'numeric', month: 'long' });
            return <div key={key} data-calendar-day={key} style={{ '--period-lanes': visibleLanes } as CSSProperties}
              className={`day ${key.slice(0, 7) === month ? '' : ' outside'}${drag.preview?.target === key ? ' drop-target' : ''}${unavailable ? ' unavailable' : ''}`}>
              <div className="cell-heading">
                <button className={`day-number ${key === current ? 'current' : ''}`}
                  ref={key === selected ? selectedCell : undefined}
                  aria-label={`${label}, событий: ${items.length}${unavailable ? ', недоступна' : ''}${cycleNote ? ', ' + cycleNote : ''}`}
                  aria-pressed={key === selected} aria-current={key === current ? 'date' : undefined} onClick={() => chooseDay(date)}>{date.day}</button>
                {(money || birthdays.length > 0 || compactCycle) && <div className="calendar-day-markers">
                  {compactCycle && <span className="cycle-calendar-indicator" aria-hidden="true">{cycleEmoji(compactCycle.kind)}</span>}
                  {birthdays[0] && eventButton(birthdays[0], key, undefined, true)}
                  {money && eventButton(money, key, undefined, true)}
                </div>}
              </div>
              <div className="cell-entries">
                {single.slice(0, visible).map(item => eventButton(item, key))}
                {overflow > 0 && <span className="overflow-count" aria-hidden={markersOnly || undefined}>{!markersOnly && `+${overflow}`}</span>}
              </div>
            </div>;
          })}
          {!!weekLanes && <div className="week-periods" style={{ '--week-lanes': weekLanes } as CSSProperties}>
            {visiblePeriods.map(({ entry, lane }) => {
              const from = keys.findIndex(key => key >= entry.date);
              const through = keys.findLastIndex(key => key <= entry.endDate);
              const position = { gridColumn: `${from + 1} / ${through + 2}`, gridRow: weekLanes - lane };
              if ('title' in entry) return eventButton(entry, keys[from], position);
              return <span key={entry.id} className={'cycle-calendar-strip cycle-' + entry.kind} style={position}
                data-cycle-kind={entry.kind} aria-hidden="true"><span className="cycle-calendar-emoji">{cycleEmoji(entry.kind)}</span></span>;
            })}
          </div>}
        </div>;
      })}
    </div>
    {drag.preview && <div className="drag-preview" aria-hidden="true"
      style={{ left: Math.max(6, Math.min(drag.preview.x + 12, window.innerWidth - 180)), top: drag.preview.y + 12 }}>
      <EventMarker color={drag.preview.entry.color} emoji={drag.preview.entry.series?.emoji ?? drag.preview.entry.emoji}
        intensity={drag.preview.entry.intensity} />
      <span className="chip-label">{drag.preview.entry.title}</span>
    </div>}
  </>;
}
