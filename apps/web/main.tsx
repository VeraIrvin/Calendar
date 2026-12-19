import { StrictMode, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { ChevronDown, ChevronLeft, ChevronRight, LogOut, Plus, X } from 'lucide-react';
import { Temporal } from '@js-temporal/polyfill';
import { monthGrid, today, visibleEnd, zone } from '../../packages/domain/calendar.js';
import type { Entry } from '../../packages/domain/calendar.js';
import { api, ApiError, description } from './api.js';
import { Dialog } from './dialog.js';
import { Editor, MarkerEditor, EventMarker, weekdays } from './editor.js';
import { useEventDrag } from './event-drag.js';
import './style.css';

const cap = (text: string) => text[0].toUpperCase() + text.slice(1);
const monthLabel = (date: Temporal.PlainDate) => cap(date.toLocaleString('ru-RU', { month: 'long', year: 'numeric' }).replace(/\s*г\.$/, ''));
const shortDate = (date: Temporal.PlainDate) => date.toLocaleString('ru-RU', { day: 'numeric', month: 'long' });
const clock = (event: Entry) => event.kind === 'timed' ? `${event.startTime}–${event.endTime}` : event.kind === 'period' ? 'Период' : 'Без времени';
const visibleEventsPerDay = 5;
const unavailableOn = (entries: Entry[], day: string) =>
  entries.some(({ unavailability }) => unavailability && unavailability.from <= day && day <= unavailability.through);

function Brand() {
  return <div className="brand"><span className="brand-icon" aria-hidden="true"><span className="air-symbol" /></span><span>Planner</span></div>;
}

function MoscowClock({ setCurrent }: { setCurrent: (date: Temporal.PlainDate) => void }) {
  const [now, setNow] = useState(() => Temporal.Now.zonedDateTimeISO(zone));
  const lastDate = useRef(now.toPlainDate());
  useEffect(() => {
    let timer: number;
    function tick() {
      window.clearTimeout(timer);
      const current = Temporal.Now.zonedDateTimeISO(zone);
      const date = current.toPlainDate();
      if (!date.equals(lastDate.current)) {
        lastDate.current = date;
        setCurrent(date);
      }
      setNow(current);
      timer = window.setTimeout(tick, 1000 - Date.now() % 1000);
    }
    tick();
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [setCurrent]);
  return <time className="moscow-clock" dateTime={now.toString({ timeZoneName: 'never', smallestUnit: 'second' })}>
    <span>{cap(now.toPlainDate().toLocaleString('ru-RU', { weekday: 'short', day: 'numeric', month: 'long' }))}</span>
    <span>{now.toPlainTime().toString({ smallestUnit: 'second' })} МСК</span>
  </time>;
}

function Login({ signedIn }: { signedIn: (user: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      const session = await api<{ username: string }>('/auth/login', 'POST', {
        username: data.get('username'), password: data.get('password'),
      });
      signedIn(session.username);
    } catch (failure) {
      setError(description(failure));
    } finally { setBusy(false); }
  }
  return <main className="login" aria-label="Вход">
    <section className="login-card">
      <span className="air-symbol" role="img" aria-label="Алхимический символ воздуха 🜁" />
      <form onSubmit={submit}>
        <label>Логин<input name="username" autoComplete="username" autoCapitalize="none" required maxLength={48} /></label>
        <label>Пароль<input name="password" type="password" autoComplete="current-password" required maxLength={128} /></label>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" disabled={busy}>{busy ? 'Входим…' : 'Войти'}</button>
      </form>
    </section>
  </main>;
}

function Calendar({ signedOut }: { signedOut: () => void }) {
  const [current, setCurrent] = useState(today);
  const [selected, setSelected] = useState(() => today().toString());
  const [month, setMonth] = useState(() => today().toString().slice(0, 7));
  const [entries, setEntries] = useState<Entry[]>([]);
  const [error, setError] = useState('');
  const [moveError, setMoveError] = useState('');
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const [editor, setEditor] = useState<{ entry?: Entry } | null>(null);
  const [marker, setMarker] = useState<Entry | null>(null);
  const [picker, setPicker] = useState(false);
  const [mobileDay, setMobileDay] = useState(false);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const moving = useRef(false);
  const details = useRef<HTMLElement>(null);
  const selectedCell = useRef<HTMLButtonElement>(null);
  const days = monthGrid(month);
  const currentKey = current.toString();
  const active = Temporal.PlainDate.from(selected);
  const drag = useEventDrag((entry, source, target) => { void moveEvent(entry, source, target); });

  useEffect(() => {
    const controller = new AbortController();
    async function read() {
      try {
        const response = await api<{ entries: Entry[] }>('/months/' + month, 'GET', undefined, controller.signal);
        if (!controller.signal.aborted) {
          setEntries(response.entries);
          setError('');
          setLoading(false);
        }
      } catch (failure) {
        if (controller.signal.aborted) return;
        if (failure instanceof ApiError && failure.status === 401) signedOut();
        else { setError(description(failure)); setLoading(false); }
      }
    }
    void read();
    const refresh = () => {
      if (document.visibilityState === 'visible') {
        void read();
      }
    };
    const timer = window.setInterval(refresh, 30000);
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
    };
  }, [month, revision, signedOut]);

  useEffect(() => {
    if (mobileDay && window.matchMedia('(max-width: 660px)').matches) {
      details.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [mobileDay, selected]);

  function select(date: Temporal.PlainDate, detail = false) {
    const key = date.toString();
    const newMonth = key.slice(0, 7);
    if (newMonth !== month) {
      setEntries([]);
      setLoading(true);
      setError('');
      setMonth(newMonth);
    }
    setSelected(key);
    if (detail) setMobileDay(true);
  }

  function shift(amount: number) {
    select(Temporal.PlainDate.from(month + '-01').add({ months: amount }));
  }

  async function moveEvent(entry: Entry, source: string, target: string) {
    if (moving.current) return;
    moving.current = true;
    setMoveError('');
    try {
      const days = Temporal.PlainDate.from(source).until(target).days;
      const { id, version, series, startTime, endTime, ...fields } = entry;
      const shiftDay = (day: string) => Temporal.PlainDate.from(day).add({ days }).toString();
      const event = {
        ...fields, date: shiftDay(entry.date), endDate: shiftDay(entry.endDate),
        startTime: startTime ?? undefined, endTime: endTime ?? undefined,
      };
      if (event.unavailability) {
        event.unavailability = { from: shiftDay(event.unavailability.from), through: shiftDay(event.unavailability.through) };
      }
      if (series) {
        await api(`/series/${series.id}/occurrences/${series.originalDate}`, 'PUT', { version, scope: 'single', event });
      } else {
        await api('/events/' + id, 'PUT', { version, event });
      }
      select(Temporal.PlainDate.from(target));
      setRevision(value => value + 1);
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) signedOut();
      else {
        setMoveError(description(failure));
        setRevision(value => value + 1);
      }
    } finally { moving.current = false; }
  }

  const dayEntries = (key: string) => entries.filter(item => item.date <= key && visibleEnd(item) >= key);
  const selectedEntries = dayEntries(selected);
  return <div className="shell">
    <header className="site-bar">
      <Brand />
      <div className="profile">
        <button className="primary new-event" onClick={() => setEditor({})}><Plus size={17} /> Новое событие</button>
        <button className="icon logout" aria-label="Выйти" title="Выйти" onClick={async () => {
          try { await api('/auth/logout', 'POST'); signedOut(); }
          catch (failure) { setError(description(failure)); }
        }}><LogOut size={17} /></button>
      </div>
    </header>
    <main className="workspace" aria-label="Календарь">
      <header className="page-header">
        <h1><button className="month-title" aria-label="Выбрать месяц и год" onClick={() => setPicker(true)}>
          {monthLabel(Temporal.PlainDate.from(month + '-01'))}<ChevronDown size={16} />
        </button></h1>
        <div className="navigation">
          <button className="secondary today" onClick={() => select(today())}>Сегодня</button>
          <button className="icon nav" aria-label="Предыдущий месяц" onClick={() => shift(-1)}><ChevronLeft size={18} /></button>
          <button className="icon nav" aria-label="Следующий месяц" onClick={() => shift(1)}><ChevronRight size={18} /></button>
        </div>
      </header>
      <div className="workspace-grid">
        <section className="calendar-card" aria-label="Календарь на месяц">
          <div className="weekday-row">{weekdays.map(name => <span key={name}>{name}</span>)}</div>
          <div className={drag.preview ? 'month-grid is-dragging' : 'month-grid'}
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
            {days.map(date => {
              const key = date.toString();
              const items = dayEntries(key);
              const overflow = items.length - visibleEventsPerDay;
              const unavailable = unavailableOn(items, key);
              return <div key={key} data-calendar-day={key} className={`day ${key.slice(0, 7) === month ? '' : ' outside'} ${key === selected ? ' selected' : ''}${drag.preview?.target === key ? ' drop-target' : ''}${unavailable ? ' unavailable' : ''}`}>
                <button className={`day-number ${key === currentKey ? 'current' : ''}`}
                  ref={key === selected ? selectedCell : undefined}
                  aria-label={`${shortDate(date)}, событий: ${items.length}${unavailable ? ', недоступна' : ''}`} aria-pressed={key === selected}
                  aria-current={key === currentKey ? 'date' : undefined} onClick={() => select(date, true)}>{date.day}</button>
                <span className="cell-entries">
                  {items.slice(0, visibleEventsPerDay).map(item => <button key={item.id} className="event-chip" type="button" title={item.title}
                    onPointerDown={event => { if (!moving.current) drag.start(event, item, key); }}
                    onPointerMove={drag.track} onPointerUp={event => drag.finish(event, true)}
                    onPointerCancel={drag.finish} onLostPointerCapture={drag.finish} onContextMenu={event => event.preventDefault()}
                    onClick={event => { if (!event.detail || !drag.suppressedClick.current) setEditor({ entry: item }); }}>
                    <EventMarker color={item.color} emoji={item.series?.emoji ?? item.emoji} />
                    <span className="chip-label">{item.kind === 'timed' && item.date === key && <span className="chip-time">{item.startTime} </span>}{item.title}</span>
                  </button>)}
                  {overflow > 0 && <span className="overflow-count">+{overflow}</span>}
                </span>
              </div>;
            })}
          </div>
          {error && <p className="calendar-error error" role="alert">{error} <button className="text-button" onClick={() => setRevision(x => x + 1)}>Повторить</button></p>}
          {moveError && <p className="calendar-error error" role="alert">{moveError}</p>}
        </section>
        <section className={`day-card ${mobileDay ? ' day-open' : ''}`} aria-label="Детали дня" ref={details}>
          <div className="day-header">
            <div className="day-caption">
              <h2>{cap(active.toLocaleString('ru-RU', { weekday: 'long', month: 'long', day: 'numeric' }))}</h2>
              {unavailableOn(selectedEntries, selected) && <span className="unavailable-label">Недоступна</span>}
            </div>
            <div className="day-actions">
              <MoscowClock setCurrent={setCurrent} />
              <button className="icon mobile-close" aria-label="Закрыть день" onClick={() => {
                setMobileDay(false); selectedCell.current?.focus();
              }}><X size={19} /></button>
            </div>
          </div>
          {loading ? <p className="day-status" role="status">Загружаем события…</p> : error ? <p className="day-status">Не удалось обновить день.</p>
            : selectedEntries.length ? <ul className="agenda">{selectedEntries.map(item =>
              <li key={item.id}>
                <button className="agenda-item" onClick={() => setEditor({ entry: item })}>
                  <EventMarker color={item.color} emoji={item.series?.emoji ?? item.emoji} />
                  <small>{clock(item)}</small><b>{item.title}</b>
                </button>
                {item.series && <button className="text-button marker-action" onClick={() => setMarker(item)}
                  aria-label={`Значок серии «${item.title}»`}>Значок</button>}
              </li>)}</ul> : <p className="empty">Свободный день</p>}
        </section>
      </div>
      {drag.preview && <div className="drag-preview" aria-hidden="true"
        style={{ left: Math.max(6, Math.min(drag.preview.x + 12, window.innerWidth - 180)), top: drag.preview.y + 12 }}>
        <EventMarker color={drag.preview.entry.color} emoji={drag.preview.entry.series?.emoji ?? drag.preview.entry.emoji} />
        <span className="chip-label">{drag.preview.entry.title}</span>
      </div>}
      {editor && <Editor selected={selected} entry={editor.entry} close={() => setEditor(null)} unauthorized={signedOut}
        saved={value => {
          setEditor(null);
          select(Temporal.PlainDate.from(value), true);
          setRevision(previous => previous + 1);
        }} />}
      {marker && <MarkerEditor entry={marker} close={() => setMarker(null)} unauthorized={signedOut} saved={() => {
        setMarker(null); setRevision(previous => previous + 1);
      }} />}
      {picker && <Dialog close={() => setPicker(false)}>
        <div className="dialog-heading"><h2 id="dialog-title">Месяц и год</h2><button className="icon" aria-label="Закрыть" onClick={() => setPicker(false)}><X size={20} /></button></div>
        <form className="editor" onSubmit={event => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          select(Temporal.PlainDate.from(`${fields.get('year')}-${fields.get('month')}-01`));
          setPicker(false);
        }}>
          <div className="form-grid"><label>Месяц<select name="month" defaultValue={month.slice(5)}>
            {Array.from({ length: 12 }, (_, index) => {
              const value = String(index + 1).padStart(2, '0');
              return <option key={value} value={value}>{cap(Temporal.PlainDate.from(`2026-${value}-01`).toLocaleString('ru-RU', { month: 'long' }))}</option>;
            })}
          </select></label><label>Год<input type="number" name="year" required min={1000} max={9999} defaultValue={month.slice(0, 4)} /></label></div>
          <div className="form-actions"><button className="primary">Открыть</button></div>
        </form>
      </Dialog>}
    </main>
  </div>;

}

function App() {
  const [user, setUser] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState(false);
  const signOut = useRef(() => setUser(null)).current;
  useEffect(() => {
    const controller = new AbortController();
    void api<{ username: string }>('/auth/session', 'GET', undefined, controller.signal)
      .then(session => setUser(session.username))
      .catch(failure => {
        if (controller.signal.aborted) return;
        if (failure instanceof ApiError && failure.status === 401) setUser(null);
        else setError(true);
      });
    return () => controller.abort();
  }, []);
  if (error) return <main className="login"><div className="login-card"><Brand /><p role="alert">Календарь пока недоступен.</p>
    <button className="primary" onClick={() => window.location.reload()}>Повторить</button></div></main>;
  if (user === undefined) return <main className="login"><p role="status">Открываем календарь…</p></main>;
  if (user === null) return <Login signedIn={setUser} />;
  return <Calendar signedOut={signOut} />;
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
