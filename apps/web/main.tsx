import { StrictMode, useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Clock3, LogOut, Plus, X } from 'lucide-react';
import { Temporal } from '@js-temporal/polyfill';
import { colors, eventInput, monthGrid, today, visibleEnd } from '../../packages/domain/calendar.js';
import type { Color, Entry, EventInput } from '../../packages/domain/calendar.js';
import './style.css';

const endpoints = '/calendar/api/v1';
const weekdays = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const kinds = { timed: 'Со временем', note: 'Пометка', period: 'Период' } as const;
const colorNames: Record<Color, string> = { violet: 'Лавандовый', rose: 'Розовый', green: 'Зелёный', blue: 'Голубой', amber: 'Янтарный' };

class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function api<T>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(endpoints + path, {
    method, signal,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new ApiError(response.status, data.message ?? 'Не удалось подключиться к календарю.');
  }
  return response.status === 204 ? undefined as T : response.json();
}

const description = (error: unknown) =>
  error instanceof ApiError ? error.message : 'Не удалось подключиться. Попробуй ещё раз.';
const cap = (text: string) => text[0].toUpperCase() + text.slice(1);
const monthLabel = (date: Temporal.PlainDate) => cap(date.toLocaleString('ru-RU', { month: 'long', year: 'numeric' }).replace(/\s*г\.$/, ''));
const shortDate = (date: Temporal.PlainDate) => date.toLocaleString('ru-RU', { day: 'numeric', month: 'long' });
const clock = (event: Entry) => event.kind === 'timed' ? `${event.startTime}–${event.endTime}` : kinds[event.kind];

function Brand() {
  return <div className="brand"><span className="brand-icon"><CalendarDays size={21} /></span><span>Planner</span></div>;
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
  return <main className="login">
    <section className="login-card">
      <Brand />
      <h1>Личный календарь</h1>
      <form onSubmit={submit}>
        <label>Логин<input name="username" autoComplete="username" autoCapitalize="none" required maxLength={48} /></label>
        <label>Пароль<input name="password" type="password" autoComplete="current-password" required maxLength={128} /></label>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" disabled={busy}>{busy ? 'Входим…' : 'Войти'}</button>
      </form>
    </section>
  </main>;
}

function Dialog({ children, close }: { children: ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return <dialog ref={ref} aria-labelledby="dialog-title" onCancel={event => { event.preventDefault(); close(); }}>
    {children}
  </dialog>;
}

function Editor({ selected, entry, close, saved, unauthorized }: {
  selected: string; entry?: Entry; close: () => void; saved: (date: string) => void; unauthorized: () => void;
}) {
  const [kind, setKind] = useState<EventInput['kind']>(entry?.kind ?? 'timed');
  const [date, setDate] = useState(entry?.date ?? selected);
  const [endDate, setEndDate] = useState(entry?.endDate ?? selected);
  const [color, setColor] = useState<Color>(entry?.color ?? 'violet');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [id] = useState(() => entry?.id ?? crypto.randomUUID());
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    let title = String(form.get('title'));
    let startTime = String(form.get('startTime') ?? '');
    const shorthand = /^(.*?)\s+((?:[01]\d|2[0-3]):[0-5]\d)$/.exec(title.trim());
    if (kind === 'timed' && !startTime && shorthand) [, title, startTime] = shorthand;
    const candidate = eventInput.safeParse({
      title, kind, color, date, endDate: kind === 'note' ? date : endDate,
      startTime: kind === 'timed' ? startTime || undefined : undefined,
      endTime: kind === 'timed' ? String(form.get('endTime') ?? '') || undefined : undefined,
      notes: String(form.get('notes') ?? ''),
    });
    if (!candidate.success) {
      setError(candidate.error.issues.find(issue => issue.code === 'custom')?.message ?? 'Заполни название, даты и время.');
      return;
    }
    await change(entry ? 'PUT' : 'POST',
      entry ? { version: entry.version, event: candidate.data } : { id, event: candidate.data }, date);
  }
  async function change(method: string, data: unknown, day: string) {
    setBusy(true);
    setError('');
    try {
      const target = method === 'POST' ? '/events' : '/events/' + id;
      await api(target, method, data);
      saved(day);
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) unauthorized();
      else setError(description(failure));
    } finally { setBusy(false); }
  }
  return <Dialog close={() => { if (!busy) close(); }}>
    <div className="dialog-heading">
      <h2 id="dialog-title">{entry ? 'Изменить событие' : 'Новое событие'}</h2>
      <button className="icon" aria-label="Закрыть" onClick={close} disabled={busy}><X size={20} /></button>
    </div>
    <form className="editor" onSubmit={submit}>
      <div className="segments" aria-label="Тип записи">
        {Object.entries(kinds).map(([key, label]) => <button key={key} type="button" aria-pressed={kind === key}
          onClick={() => setKind(key as EventInput['kind'])}>{label}</button>)}
      </div>
      <label>Название<input name="title" autoFocus defaultValue={entry?.title} placeholder="Например, встреча" required maxLength={120} /></label>
      <div className="form-grid">
        <label>Дата<input type="date" value={date} required onChange={event => {
          const value = event.target.value;
          if (endDate === date || endDate < value) setEndDate(value);
          setDate(value);
        }} /></label>
        {kind !== 'note' && <label>Дата окончания<input type="date" min={date} value={endDate} required onChange={event => setEndDate(event.target.value)} /></label>}
        {kind === 'timed' && <>
          <label>Начало, МСК<input type="time" name="startTime" defaultValue={entry?.startTime} /></label>
          <label>Окончание, МСК<input type="time" name="endTime" defaultValue={entry?.endTime} required /></label>
        </>}
      </div>
      <label>Заметка<textarea name="notes" rows={2} defaultValue={entry?.notes} maxLength={2000} /></label>
      <fieldset className="palette"><legend>Цвет</legend>
        {colors.map(value => <button key={value} type="button" className={`swatch ${value}`} aria-label={colorNames[value]}
          aria-pressed={color === value} onClick={() => setColor(value)} />)}
      </fieldset>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="form-actions">
        {entry && (confirm
          ? <button className="danger" type="button" disabled={busy} onClick={() => void change('DELETE', { version: entry.version }, selected)}>Да, удалить</button>
          : <button className="text-button delete" type="button" onClick={() => setConfirm(true)}>Удалить</button>)}
        <button className="secondary cancel" type="button" disabled={busy} onClick={close}>Отмена</button>
        <button className="primary" disabled={busy}>{busy ? 'Сохраняем…' : 'Сохранить'}</button>
      </div>
    </form>
  </Dialog>;
}

function Calendar({ username, signedOut }: { username: string; signedOut: () => void }) {
  const [current, setCurrent] = useState(today);
  const [selected, setSelected] = useState(() => today().toString());
  const [month, setMonth] = useState(() => today().toString().slice(0, 7));
  const [entries, setEntries] = useState<Entry[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const [editor, setEditor] = useState<{ entry?: Entry } | null>(null);
  const [picker, setPicker] = useState(false);
  const [mobileDay, setMobileDay] = useState(false);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const days = monthGrid(month);
  const currentKey = current.toString();
  const active = Temporal.PlainDate.from(selected);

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
        setCurrent(today());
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
  const dayEntries = (key: string) => entries.filter(item => item.date <= key && visibleEnd(item) >= key);
  const selectedEntries = dayEntries(selected);
  return <div className="shell">
    <aside className="sidebar">
      <Brand />
      <div className="nav-active"><CalendarDays size={19} /> <span>Календарь</span></div>
      <div className="profile">
        <span className="avatar">{username.slice(0, 1).toUpperCase()}</span>
        <span className="profile-name">{username}</span>
        <button className="icon logout" aria-label="Выйти" title="Выйти" onClick={async () => {
          try { await api('/auth/logout', 'POST'); signedOut(); }
          catch (failure) { setError(description(failure)); }
        }}><LogOut size={17} /></button>
      </div>
    </aside>
    <main className="workspace">
      <header className="page-header">
        <div><p className="eyebrow">{cap(current.toLocaleString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' }))}</p><h1>Календарь</h1></div>
        <button className="primary new-event" onClick={() => setEditor({})}><Plus size={19} /> <span>Новое событие</span></button>
      </header>
      <div className="workspace-grid">
        <section className="calendar-card" aria-label="Календарь на месяц">
          <div className="calendar-toolbar">
            <button className="month-title" aria-label="Выбрать месяц и год" onClick={() => setPicker(true)}>
              {monthLabel(Temporal.PlainDate.from(month + '-01'))}<ChevronDown size={16} />
            </button>
            <div className="navigation">
              <button className="secondary today" onClick={() => select(today())}>Сегодня</button>
              <button className="icon nav" aria-label="Предыдущий месяц" onClick={() => shift(-1)}><ChevronLeft size={19} /></button>
              <button className="icon nav" aria-label="Следующий месяц" onClick={() => shift(1)}><ChevronRight size={19} /></button>
            </div>
          </div>
          <div className="weekday-row">{weekdays.map(name => <span key={name}>{name}</span>)}</div>
          <div className="month-grid"
            onTouchStart={event => { const point = event.touches[0]; touch.current = { x: point.clientX, y: point.clientY }; }}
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
              return <button key={key} className={`day ${key.slice(0, 7) === month ? '' : ' outside'} ${key === selected ? ' selected' : ''}`}
                aria-label={`${shortDate(date)}, событий: ${items.length}`} aria-pressed={key === selected}
                aria-current={key === currentKey ? 'date' : undefined} onClick={() => select(date, true)}>
                <span className={`day-number ${key === currentKey ? 'current' : ''}`}>{date.day}</span>
                {items.slice(0, 2).map(item => <span key={item.id} className={`event-chip ${item.color}`}>
                  {item.kind === 'timed' && item.date === key && <span className="chip-time">{item.startTime} </span>}
                  <span>{item.title}</span>
                </span>)}
                {items.length > 2 && <span className="overflow-count">ещё {items.length - 2}</span>}
              </button>;
            })}
          </div>
          {error && <p className="calendar-error error" role="alert">{error} <button className="text-button" onClick={() => setRevision(x => x + 1)}>Повторить</button></p>}
        </section>
        <section className={`day-card ${mobileDay ? ' day-open' : ''}`} aria-label="Детали дня">
          <div className="day-header">
            <div><p className="eyebrow">{cap(active.toLocaleString('ru-RU', { weekday: 'long' }))}</p><h2>{shortDate(active)}</h2></div>
            <button className="icon mobile-close" aria-label="Закрыть день" onClick={() => setMobileDay(false)}><X size={19} /></button>
          </div>
          <div className="day-meta"><Clock3 size={15} /> Московское время</div>
          {loading ? <p className="day-status" role="status">Загружаем события…</p> : error ? <p className="day-status">Не удалось обновить день.</p>
            : selectedEntries.length ? <ul className="agenda">{selectedEntries.map(item =>
              <li key={item.id}><button className="agenda-item" onClick={() => setEditor({ entry: item })}>
                <span className={`agenda-mark ${item.color}`} /><span><b>{item.title}</b><small>{clock(item)}</small></span>
              </button></li>)}</ul> : <div className="empty">
                <span className="empty-icon"><CalendarDays size={26} strokeWidth={1.6} /></span><strong>Свободный день</strong>
              </div>}
          <button className="add-day" onClick={() => setEditor({})}><Plus size={17} /> Добавить событие</button>
        </section>
      </div>
      {editor && <Editor selected={selected} entry={editor.entry} close={() => setEditor(null)} unauthorized={signedOut}
        saved={value => {
          closeEditor();
          select(Temporal.PlainDate.from(value), true);
          setRevision(previous => previous + 1);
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

  function closeEditor() { setEditor(null); }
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
  return <Calendar username={user} signedOut={signOut} />;
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
