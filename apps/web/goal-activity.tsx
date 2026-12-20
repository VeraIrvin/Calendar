import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { X } from 'lucide-react';
import { Temporal } from '@js-temporal/polyfill';
import { day } from '../../packages/domain/calendar.js';
import { activityInput } from '../../packages/domain/goals.js';
import type { ActivityInput, ActivityRecord, Goal, GoalActivity } from '../../packages/domain/goals.js';
import { api, ApiError, description } from './api.js';
import { Dialog } from './dialog.js';

const integerFormat = new Intl.NumberFormat('ru-RU');

function amountLabel(amount: string, unit: string | null) {
  const negative = amount.startsWith('-');
  const [whole, fraction = ''] = (negative ? amount.slice(1) : amount).split('.');
  const decimals = fraction.replace(/0+$/, '');
  const number = (negative ? '−' : '') + integerFormat.format(BigInt(whole)) + (decimals ? ',' + decimals : '');
  return unit ? `${number} ${unit}` : number;
}

export function ActivityDialog({ goal, initialDate, close, unauthorized }: {
  goal: Goal; initialDate: string; close: () => void; unauthorized: () => void;
}) {
  const monthStart = Temporal.PlainDate.from(initialDate).with({ day: 1 });
  const monthEnd = monthStart.with({ day: monthStart.daysInMonth }).toString();
  const firstDay = goal.startsOn > monthStart.toString() ? goal.startsOn : monthStart.toString();
  const lastDay = goal.stopsOn && goal.stopsOn <= monthEnd ? Temporal.PlainDate.from(goal.stopsOn).subtract({ days: 1 }).toString() : monthEnd;
  const [date, setDate] = useState(() => initialDate < firstDay ? firstDay : initialDate > lastDay ? lastDay : initialDate);
  const [result, setResult] = useState<{ key: string; data: GoalActivity }>();
  const [revision, setRevision] = useState(0);
  const [draft, setDraft] = useState<string>();
  const [editing, setEditing] = useState<string>();
  const [nextId, setNextId] = useState(() => crypto.randomUUID());
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const path = '/goals/' + goal.id + '/activity';
  const key = date.slice(0, 7);
  const valid = day.safeParse(date).success && firstDay <= date && date <= lastDay;

  useEffect(() => {
    if (!valid) return;
    const controller = new AbortController();
    void api<GoalActivity>(path + '?month=' + key, 'GET', undefined, controller.signal).then(data => {
      if (controller.signal.aborted) return;
      setResult({ key, data });
      setLoadError('');
    }).catch(failure => {
      if (controller.signal.aborted) return;
      if (failure instanceof ApiError && failure.status === 401) unauthorized();
      else setLoadError(description(failure));
    });
    return () => controller.abort();
  }, [path, key, revision, valid, unauthorized]);

  const data = valid && result?.key === key ? result.data : undefined;
  const records = data?.records.filter((record): record is Exclude<ActivityRecord, { kind: 'habit' }> => record.kind !== 'habit') ?? [];
  const selected = goal.kind === 'entries' ? records.find(record => record.id === editing) :
    records.find(record => record.date === date);

  function choose(value: string, id?: string) {
    if (value.slice(0, 7) !== key) {
      setLoadError('');
      setResult(undefined);
    }
    setDate(value);
    setEditing(id);
    setDraft(undefined);
    setNextId(crypto.randomUUID());
    setConfirm(false);
    setError('');
  }

  async function write(activity: ActivityInput | null) {
    if (busy || !data || (!activity && !selected)) return;
    const payload = activity ? activityInput.safeParse(activity) : null;
    if (payload && !payload.success) { setError(payload.error.issues[0]?.message ?? 'Проверь значение.'); return; }
    setBusy(true);
    setError('');
    try {
      if (selected) {
        await api(path + '/' + selected.id, activity ? 'PUT' : 'DELETE', { version: selected.version, activity: activity ?? undefined });
      } else {
        await api(path, 'POST', { id: nextId, activity });
      }
      choose(date);
      setResult(undefined);
      setRevision(value => value + 1);
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) unauthorized();
      else {
        if (failure instanceof ApiError && failure.status === 409) {
          choose(date);
          setResult(undefined);
          setRevision(value => value + 1);
        }
        setError(description(failure));
      }
    } finally { setBusy(false); }
  }

  function saveAmount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (goal.kind !== 'daily' && goal.kind !== 'entries') return;
    const amount = (draft ?? selected?.amount ?? '').trim().replace(',', '.');
    void write({ kind: goal.kind, date, amount });
  }

  function totalLabel(totals: GoalActivity['month']) {
    return totals.amount === null ? 'Нет данных' : amountLabel(totals.amount, goal.unit);
  }

  return <Dialog close={() => { if (!busy) close(); }}>
    <div className="dialog-heading">
      <h2 className="drop-description" id="dialog-title">{goal.title}</h2>
      <button type="button" className="icon" aria-label="Закрыть" onClick={close} disabled={busy}><X size={19} /></button>
    </div>
    <form className="editor" onSubmit={saveAmount}>
      <label>Дата<input type="date" required min={firstDay} max={lastDay} value={date}
        onChange={event => choose(event.target.value)} disabled={busy} /></label>
      <label>{goal.kind === 'daily' ? 'Итог за день' : 'Значение'}{goal.unit && `, ${goal.unit}`}
        <input required inputMode="decimal" value={draft ?? selected?.amount ?? ''}
          onChange={event => setDraft(event.target.value)} disabled={busy || !data} />
      </label>
      <div className="form-options">
        <button className="primary" type="submit" disabled={busy || !data || confirm}>{goal.kind === 'entries' && !selected ? 'Добавить' : 'Сохранить'}</button>
        {editing && <button className="secondary" type="button" disabled={busy} onClick={() => choose(date)}>Новая запись</button>}
        {selected && (confirm ? <>
          <button className="danger" type="button" disabled={busy} onClick={() => void write(null)}>Удалить запись</button>
          <button className="secondary" type="button" disabled={busy} onClick={() => setConfirm(false)}>Отмена</button>
        </> : <button className="text-button delete" type="button" disabled={busy} onClick={() => setConfirm(true)}>Удалить</button>)}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {loadError ? <p className="error" role="alert">{loadError} <button type="button" className="text-button"
        onClick={() => setRevision(value => value + 1)}>Повторить</button></p> : valid && !data && <p role="status">Загружаем записи…</p>}
      {data && <>
        <dl className="activity-totals" aria-label="Итоги">
          <div><dt>За месяц</dt><dd>{totalLabel(data.month)}</dd></div>
          <div><dt>За год</dt><dd>{totalLabel(data.year)}</dd></div>
        </dl>
        <section className="activity-history" aria-label="История за месяц">
          <h3>История за месяц</h3>
          {records.length ? <ul>
            {records.map(record => <li key={record.id}>
              <button type="button" className="text-button" disabled={busy}
                aria-pressed={record.id === selected?.id}
                onClick={() => choose(record.date, record.kind === 'entries' ? record.id : undefined)}>
                <span>{Temporal.PlainDate.from(record.date).toLocaleString('ru-RU', { day: 'numeric', month: 'long' })}</span>
                <strong>{amountLabel(record.amount, goal.unit)}</strong>
              </button>
            </li>)}
          </ul> : <p>В этом месяце пока нет записей.</p>}
        </section>
      </>}
    </form>
  </Dialog>;
}
