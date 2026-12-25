import { useEffect, useRef, useState } from 'react';
import { Temporal } from '@js-temporal/polyfill';
import { LogOut } from 'lucide-react';
import { localTime, placeAt } from '../../packages/domain/calendar.js';
import { api, description } from './api.js';

export const cap = (text: string) => text[0].toUpperCase() + text.slice(1);
export const monthLabel = (date: Temporal.PlainDate) => cap(date.toLocaleString('ru-RU', { month: 'long', year: 'numeric' }).replace(/\s*г\.$/, ''));
export function Brand({ label = 'Calendar' }: { label?: 'Calendar' | 'Tracker' | 'Schedule' }) {
  return <div className="brand"><span className="brand-icon" aria-hidden="true"><span className="air-symbol" /></span><span>{label}</span></div>;
}

export function LogoutButton({ signedOut, onError }: { signedOut: () => void; onError: (message: string) => void }) {
  return <button className="icon logout" aria-label="Выйти" title="Выйти" onClick={async () => {
    try { await api('/auth/logout', 'POST'); signedOut(); }
    catch (failure) { onError(description(failure)); }
  }}><LogOut size={17} /></button>;
}

export function MoscowClock({ setCurrent, offset = 0 }: { setCurrent: (date: Temporal.PlainDate) => void; offset?: number }) {
  const [now, setNow] = useState(() => localTime(Temporal.Instant.fromEpochMilliseconds(Date.now() + offset)));
  const lastDate = useRef(now.toPlainDate());
  useEffect(() => {
    let timer: number;
    function tick() {
      window.clearTimeout(timer);
      const current = localTime(Temporal.Instant.fromEpochMilliseconds(Date.now() + offset));
      const date = current.toPlainDate();
      if (!date.equals(lastDate.current)) {
        lastDate.current = date;
        setCurrent(date);
      }
      setNow(current);
      timer = window.setTimeout(tick, 1000 - current.epochMilliseconds % 1000);
    }
    tick();
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [offset, setCurrent]);
  return <time className="moscow-clock" dateTime={now.toString({ timeZoneName: 'never', smallestUnit: 'second' })}>
    <span>{cap(now.toPlainDate().toLocaleString('ru-RU', { weekday: 'short', day: 'numeric', month: 'long' }))}</span>
    <span>{now.toPlainTime().toString({ smallestUnit: 'second' })} {placeAt(now.toInstant()) ?? 'МСК'}</span>
  </time>;
}
