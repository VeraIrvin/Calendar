import { useEffect, useState } from 'react';
import { Pencil, Plus, X } from 'lucide-react';
import { Temporal } from '@js-temporal/polyfill';
import { api, ApiError, description } from './api.js';
import { Dialog } from './dialog.js';

type Birthday = { id: string; name: string; month: number; day: number };
type Settings = { paydays: number[]; birthdays: Birthday[] };
const endpoint = '/calendar-settings';
const monthNames = Array.from({ length: 12 }, (_, index) =>
  Temporal.PlainDate.from({ year: 2000, month: index + 1, day: 1 }).toLocaleString('ru-RU', { month: 'long' }));

function birthdayDate({ month, day }: Birthday) {
  return Temporal.PlainDate.from({ year: 2000, month, day }).toLocaleString('ru-RU', { day: 'numeric', month: 'long' });
}

export function CalendarSettingsDialog({ close, changed, unauthorized }: {
  close: () => void; changed: () => void; unauthorized: () => void;
}) {
  const [settings, setSettings] = useState<Settings>();
  const [days, setDays] = useState<number[]>([]);
  const [editing, setEditing] = useState<Birthday | null>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void api<Settings>(endpoint, 'GET', undefined, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setSettings(result);
      setDays(result.paydays);
    }).catch(failure => {
      if (controller.signal.aborted) return;
      if (failure instanceof ApiError && failure.status === 401) unauthorized();
      else setError(description(failure));
    });
    return () => controller.abort();
  }, [unauthorized, revision]);

  async function save(action: () => Promise<void>) {
    setError('');
    setBusy(true);
    try {
      await action();
      changed();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) unauthorized();
      else setError(description(failure));
    } finally { setBusy(false); }
  }

  return <Dialog close={close}>
    <header className="dialog-heading">
      <h2 id="dialog-title">Настройки</h2>
      <button type="button" className="icon" aria-label="Закрыть" onClick={close}><X size={19} /></button>
    </header>
    <div className="editor calendar-settings">
      {!settings && !error && <p role="status">Загружаем настройки…</p>}
      {settings && <>
        <section className="calendar-settings-section" aria-labelledby="payday-settings">
          <h3 id="payday-settings">Дни зарплаты</h3>
          <p>Если дата выпадает на выходные, 💰 появится в пятницу.</p>
          <div className="payday-options" role="group" aria-labelledby="payday-settings">
            {Array.from({ length: 31 }, (_, index) => {
              const day = index + 1;
              const selected = days.includes(day);
              return <button key={day} type="button" className="option" aria-pressed={selected} disabled={busy}
                onClick={() => setDays(previous => selected ? previous.filter(value => value !== day) :
                  [...previous, day].toSorted((a, b) => a - b))}>{day}</button>;
            })}
          </div>
          <button type="button" className="secondary" disabled={busy || days.join() === settings.paydays.join()}
            onClick={() => void save(async () => {
              const result = await api<Pick<Settings, 'paydays'>>(endpoint + '/paydays', 'PUT', { days });
              setSettings(previous => previous && { ...previous, ...result });
            })}>Сохранить дни зарплаты</button>
        </section>
        <section className="calendar-settings-section birthday-settings" aria-labelledby="birthday-settings">
          <div className="calendar-settings-heading">
            <h3 id="birthday-settings">Дни рождения</h3>
            {editing === undefined && <button type="button" className="secondary" disabled={busy}
              onClick={() => { setError(''); setEditing(null); }}><Plus size={16} />Добавить</button>}
          </div>
          {settings.birthdays.length > 0 && <ul>
            {settings.birthdays.map(item => <li key={item.id}>
              <span><strong>{item.name}</strong><small>{birthdayDate(item)}</small></span>
              <button type="button" className="icon" aria-label={`Изменить день рождения: ${item.name}`} disabled={busy}
                onClick={() => { setError(''); setEditing(item); }}><Pencil size={16} /></button>
            </li>)}
          </ul>}
          {editing !== undefined && <form key={editing?.id ?? 'new'} className="birthday-form" onSubmit={event => {
            event.preventDefault();
            const fields = new FormData(event.currentTarget);
            const body = { name: fields.get('name'), day: Number(fields.get('day')), month: Number(fields.get('month')) };
            void save(async () => {
              const path = endpoint + '/birthdays' + (editing ? '/' + editing.id : '');
              const birthday = await api<Birthday>(path, editing ? 'PUT' : 'POST', body);
              setSettings(previous => previous && {
                ...previous,
                birthdays: [...previous.birthdays.filter(item => item.id !== birthday.id), birthday]
                  .sort((a, b) => a.month - b.month || a.day - b.day || a.name.localeCompare(b.name, 'ru')),
              });
              setEditing(undefined);
            });
          }}>
            <label>Имя<input name="name" required maxLength={100} defaultValue={editing?.name} disabled={busy} /></label>
            <div className="birthday-date-fields">
              <label>День<input type="number" name="day" required min={1} max={31} defaultValue={editing?.day}
                disabled={busy} /></label>
              <label><span id="birthday-month-label">Месяц</span><select name="month" aria-labelledby="birthday-month-label"
                defaultValue={editing?.month ?? 1} disabled={busy}>
                {monthNames.map((name, index) => <option key={name} value={index + 1}>{name}</option>)}
              </select></label>
            </div>
            <div className="birthday-actions">
              {editing && <button type="button" className="danger" disabled={busy} onClick={() => {
                const { id } = editing;
                void save(async () => {
                  await api(endpoint + '/birthdays/' + id, 'DELETE');
                  setSettings(previous => previous && {
                    ...previous, birthdays: previous.birthdays.filter(item => item.id !== id),
                  });
                  setEditing(undefined);
                });
              }}>Удалить</button>}
              <button type="button" className="text-button" disabled={busy}
                onClick={() => { setError(''); setEditing(undefined); }}>Отмена</button>
              <button className="primary" disabled={busy}>Сохранить</button>
            </div>
          </form>}
        </section>
      </>}
      {error && <p className="error" role="alert">{error}{!settings && <button type="button" className="text-button"
        onClick={() => { setError(''); setRevision(value => value + 1); }}>Повторить</button>}</p>}
    </div>
  </Dialog>;
}
