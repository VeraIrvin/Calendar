import { StrictMode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { ChevronDown, ChevronLeft, ChevronRight, Mountain, Pencil, Plus, WalletCards, X } from 'lucide-react';
import { Temporal } from '@js-temporal/polyfill';
import { eventLabel, today } from '../../packages/domain/calendar.js';
import type { Entry } from '../../packages/domain/calendar.js';
import { cycleEmoji, cycleLabels } from '../../packages/domain/cycle.js';
import type { CycleBand } from '../../packages/domain/cycle.js';
import { SettingsButton } from './settings.js';
import { api, ApiError, description } from './api.js';
import { Editor, EventMarker, weekdays } from './editor.js';
import { MonthGrid, entriesForDay, unavailableOn } from './month-grid.js';
import { MonthPicker } from './month-picker.js';
import { Brand, cap, LogoutButton, monthLabel, MoscowClock } from './calendar-header.js';
import { Dialog } from './dialog.js';
import { Tracker } from './goals.js';
import { FinancePage } from './finance.js';
import { Schedule } from './schedule.js';
import './style.css';

const clock = (event: Entry) => event.kind === 'timed' ? `${event.startTime}–${event.endTime}` : 'Период';
type Drop = { entry: Entry; source: string; target: string; copyId: string };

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
  const [cycle, setCycle] = useState<CycleBand[]>([]);
  const [error, setError] = useState('');
  const [drop, setDrop] = useState<Drop | null>(null);
  const [dropError, setDropError] = useState('');
  const [dropBusy, setDropBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const [editor, setEditor] = useState<{ entry?: Entry } | null>(null);
  const [picker, setPicker] = useState(false);
  const [mobileDay, setMobileDay] = useState(false);
  const [todayFocus, setTodayFocus] = useState(0);
  const moving = useRef(false);
  const details = useRef<HTMLElement>(null);
  const selectedCell = useRef<HTMLButtonElement>(null);
  const active = Temporal.PlainDate.from(selected);

  useLayoutEffect(() => {
    if (todayFocus) selectedCell.current?.focus({ preventScroll: true });
  }, [todayFocus]);

  useEffect(() => {
    const controller = new AbortController();
    async function read() {
      try {
        const response = await api<{ entries: Entry[]; cycle: CycleBand[] }>('/months/' + month, 'GET', undefined, controller.signal);
        if (!controller.signal.aborted) {
          setEntries(response.entries);
          setCycle(response.cycle);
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
    if (detail) {
      if (mobileDay && selected === key && window.matchMedia('(max-width: 660px)').matches) {
        details.current?.scrollIntoView({ block: 'nearest' });
      }
      setMobileDay(true);
    }
  }

  function shift(amount: number) {
    select(Temporal.PlainDate.from(month + '-01').add({ months: amount }));
  }

  async function applyDrop(action: 'move' | 'copy') {
    if (!drop || moving.current) return;
    const { entry, source, target, copyId } = drop;
    moving.current = true;
    setDropBusy(true);
    setDropError('');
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
      if (action === 'copy') {
        await api('/events', 'POST', { id: copyId, event: { ...event, emoji: series?.emoji ?? entry.emoji } });
      } else if (series) {
        await api(`/series/${series.id}/occurrences/${series.originalDate}`, 'PUT', { version, scope: 'single', event });
      } else {
        await api('/events/' + id, 'PUT', { version, event });
      }
      setDrop(null);
      select(Temporal.PlainDate.from(target));
      setRevision(value => value + 1);
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) signedOut();
      else {
        setDropError(description(failure));
        setRevision(value => value + 1);
      }
    } finally {
      moving.current = false;
      setDropBusy(false);
    }
  }

  const selectedEntries = entriesForDay(entries, selected);
  return <div className="shell">
    <header className="site-bar">
      <Brand />
      <div className="profile">
        <button className="primary new-event" aria-label="Новое событие" title="Новое событие" onClick={() => setEditor({})}>
          <Plus size={17} aria-hidden="true" /><span>Новое событие</span>
        </button>
        <a className="icon section-link" href="/tracker" aria-label="Трекер целей" title="Трекер целей"><Mountain size={17} /></a>
        <a className="icon section-link" href="/finance" aria-label="Финансы" title="Финансы"><WalletCards size={17} /></a>
        <SettingsButton unauthorized={signedOut} calendarChanged={() => setRevision(value => value + 1)} />
        <LogoutButton signedOut={signedOut} onError={setError} />
      </div>
    </header>
    <main className="workspace" aria-label="Календарь">
      <header className="page-header">
        <h1><button className="month-title" aria-label="Выбрать месяц и год" onClick={() => setPicker(true)}>
          {monthLabel(Temporal.PlainDate.from(month + '-01'))}<ChevronDown size={16} />
        </button></h1>
        <div className="navigation">
          <button className="icon nav" aria-label="Предыдущий месяц" onClick={() => shift(-1)}><ChevronLeft size={18} /></button>
          <button className="secondary today" onClick={() => {
            const date = today();
            setCurrent(date);
            select(date);
            setTodayFocus(value => value + 1);
          }}>Сегодня</button>
          <button className="icon nav" aria-label="Следующий месяц" onClick={() => shift(1)}><ChevronRight size={18} /></button>
        </div>
      </header>
      <div className="workspace-grid">
        <section className="calendar-card" aria-label="Календарь на месяц">
          <div className="weekday-row">{weekdays.map(name => <span key={name}>{name}</span>)}</div>
          <MonthGrid month={month} current={current.toString()} selected={selected} entries={entries} cycle={cycle} selectedCell={selectedCell}
            choose={date => select(date, true)} shift={shift} move={(entry, source, target) => {
              setDropError('');
              setDrop({ entry, source, target, copyId: crypto.randomUUID() });
            }} />
          {error && <p className="calendar-error error" role="alert">{error} <button className="text-button" onClick={() => setRevision(x => x + 1)}>Повторить</button></p>}
        </section>
        <section className={`day-card ${mobileDay ? ' day-open' : ''}`} aria-label="Детали дня" ref={details}>
          <div className="day-header">
            <div className="day-caption">
              <h2>{cap(active.toLocaleString('ru-RU', { weekday: 'long', month: 'long', day: 'numeric' }))}</h2>
              {unavailableOn(selectedEntries, selected) && <span className="unavailable-label">Недоступна</span>}
            </div>
            <div className="day-actions">
              <MoscowClock setCurrent={setCurrent} />
              <button className="icon mobile-close" aria-label="Закрыть день" onClick={event => {
                setMobileDay(false);
                if (event.detail === 0) selectedCell.current?.focus();
                else selectedCell.current?.scrollIntoView({ block: 'nearest' });
              }}><X size={19} /></button>
            </div>
          </div>
          {cycle.filter(band => band.date <= selected && band.endDate >= selected).map(band =>
            <div key={band.id} className="cycle-day-detail"><span aria-hidden="true">{cycleEmoji(band.kind)}</span>{cycleLabels[band.kind]}</div>)}
          {loading ? <p className="day-status" role="status">Загружаем события…</p> : error ? <p className="day-status">Не удалось обновить день.</p>
            : selectedEntries.length ? <ul className="agenda">{selectedEntries.map(item =>
              <li key={item.id}>
                <div className="agenda-item">
                  <EventMarker color={item.color} emoji={item.series?.emoji ?? item.emoji} intensity={item.intensity} />
                  {item.kind !== 'note' && <small>{clock(item)}</small>}
                  <b>{item.title}</b>
                </div>
                {!item.calendarMarker && <button className="icon agenda-edit" onClick={() => setEditor({ entry: item })}
                  aria-label={`Изменить «${eventLabel(item)}»`} title="Изменить"><Pencil size={17} /></button>}
              </li>)}</ul> : <p className="empty">Свободный день</p>}
        </section>
      </div>
      {drop && <Dialog close={() => { if (!dropBusy) setDrop(null); }}>
        <div className="dialog-heading"><h2 id="dialog-title">Перенести или копировать?</h2></div>
        <div className="editor">
          <p className="drop-description">«{eventLabel(drop.entry)}» на {Temporal.PlainDate.from(drop.target).toLocaleString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })}</p>
          {dropError && <p className="error" role="alert">{dropError}</p>}
          <div className="form-options drop-options">
            <button type="button" className="secondary" disabled={dropBusy} autoFocus onClick={() => setDrop(null)}>Отмена</button>
            <button type="button" className="secondary" disabled={dropBusy} onClick={() => void applyDrop('move')}>Перенести</button>
            <button type="button" className="primary" disabled={dropBusy} onClick={() => void applyDrop('copy')}>Копировать</button>
          </div>
        </div>
      </Dialog>}
      {editor && <Editor selected={selected} entry={editor.entry} close={() => setEditor(null)} unauthorized={signedOut}
        saved={value => {
          setEditor(null);
          select(Temporal.PlainDate.from(value), true);
          setRevision(previous => previous + 1);
        }} />}
      {picker && <MonthPicker month={month} close={() => setPicker(false)} choose={date => {
        select(date);
        setPicker(false);
      }} />}
    </main>
  </div>;

}

const sections = {
  calendar: { brand: 'Calendar', name: 'Календарь', opening: 'Открываем календарь…', page: Calendar },
  tracker: { brand: 'Tracker', name: 'Трекер', opening: 'Открываем трекер…', page: Tracker },
  finance: { brand: 'Finance', name: 'Раздел финансов', opening: 'Открываем финансы…', page: FinancePage },
} as const;

function App({ section }: { section: keyof typeof sections }) {
  const { brand, name, opening, page: Page } = sections[section];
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
  if (error) return <main className="login"><div className="login-card"><Brand label={brand} /><p role="alert">{name} пока недоступен.</p>
    <button className="primary" onClick={() => window.location.reload()}>Повторить</button></div></main>;
  if (user === undefined) return <main className="login"><p role="status">{opening}</p></main>;
  if (user === null) return <Login signedIn={setUser} />;
  return <Page signedOut={signOut} />;
}

const guest = /^\/schedule\/?$/.test(window.location.pathname);
const { pathname } = window.location;
const section = /^\/tracker\/?$/.test(pathname) ? 'tracker' : /^\/finance\/?$/.test(pathname) ? 'finance' : 'calendar';
document.title = guest ? document.title : sections[section].brand;
createRoot(document.getElementById('root')!).render(<StrictMode>{guest ? <Schedule /> : <App section={section} />}</StrictMode>);
