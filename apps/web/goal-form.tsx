import { useState } from 'react';
import type { FormEvent } from 'react';
import { X } from 'lucide-react';
import { Temporal } from '@js-temporal/polyfill';
import { colors } from '../../packages/domain/calendar.js';
import { goalKinds, goalPeriods, goalWrite } from '../../packages/domain/goals.js';
import type { Goal, GoalInput, GoalTarget } from '../../packages/domain/goals.js';
import { api, ApiError, description } from './api.js';
import { Dialog } from './dialog.js';
import { colorNames, EventMarker } from './editor.js';
import { EmojiPicker } from './emoji-picker.js';

export const kindLabels: Record<GoalInput['kind'], string> = { entries: 'Деньги', habit: 'Привычки', daily: 'Шаги', emotion: 'Эмоции' };
const units = { entries: '₽', daily: 'шагов', habit: null, emotion: null };
const periodLabels = { day: 'в день', week: 'в неделю', month: 'в месяц', year: 'в год' };
const dateLabel = (date: string) => Temporal.PlainDate.from(date).toLocaleString('ru-RU', { day: 'numeric', month: 'long' });
const quantity = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const targetLabel = (target: GoalTarget, unit?: string | null) =>
  target.amount === null ? `Без нормы (${periodLabels[target.period]})` :
    [quantity.format(Number(target.amount)), unit, periodLabels[target.period]].filter(Boolean).join(' ');

export function GoalForm({ initialDate, entry, close, saved, unauthorized, stale }: {
  initialDate: string; entry?: Goal; close: () => void; saved: () => void; unauthorized: () => void; stale?: () => void;
}) {
  const [id] = useState(() => crypto.randomUUID());
  const year = entry?.year ?? Number(initialDate.slice(0, 4));
  const [draft, setDraft] = useState<GoalInput>(() => ({
    title: entry?.title ?? '', kind: entry?.kind ?? 'habit', startsOn: entry?.startsOn ?? initialDate,
    color: entry?.color ?? 'violet', emoji: entry?.emoji ?? null, unit: entry?.unit ?? null, routine: entry?.routine ?? null,
  }));
  const [marker, setMarker] = useState(false);
  const [picking, setPicking] = useState(false);
  const [plan, setPlan] = useState(false);
  const [period, setPeriod] = useState<GoalTarget['period']>('month');
  const [from, setFrom] = useState(() => entry && entry.startsOn > initialDate ? entry.startsOn : initialDate);
  const [amount, setAmount] = useState('');
  const [pause, setPause] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ending, setEnding] = useState(false);
  const [lastDay, setLastDay] = useState(() => entry && entry.startsOn > initialDate ? entry.startsOn : initialDate);
  const money = !entry && draft.kind === 'entries';
  const steps = draft.kind === 'daily';

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || conflict) return;
    const goal = {
      ...draft, unit: draft.kind === 'entries' || draft.kind === 'daily' ? draft.unit?.trim() || units[draft.kind] : null,
      routine: draft.kind === 'habit' ? draft.routine : null,
    };
    const target = money && amount.trim() ? { period: 'month', from: draft.startsOn, amount: amount.trim().replace(',', '.') } :
      !money && plan && draft.kind !== 'emotion' ? { period: steps ? 'day' : period, from: entry ? from : draft.startsOn, amount: pause ? null : amount.trim().replace(',', '.') } : undefined;
    const result = goalWrite.safeParse({ goal, target });
    if (!result.success) { setError(result.error.issues[0]?.message ?? 'Проверь поля цели.'); return; }
    setBusy(true);
    setError('');
    try {
      const body = entry ? { ...result.data, version: entry.version } : { ...result.data, year, id };
      await api<Goal>(entry ? '/goals/' + entry.id : '/goals', entry ? 'PUT' : 'POST', body);
      saved();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) unauthorized();
      else {
        setError(description(failure));
        if (failure instanceof ApiError && failure.status === 409) {
          setConflict(true);
          stale?.();
        }
      }
    } finally { setBusy(false); }
  }

  async function changeTracking() {
    if (!entry || busy || conflict) return;
    setBusy(true);
    setError('');
    try {
      const stopsOn = entry.stopsOn ? null : Temporal.PlainDate.from(lastDay).add({ days: 1 }).toString();
      await api('/goals/' + entry.id + '/tracking', 'PATCH', { version: entry.version, stopsOn });
      saved();
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) unauthorized();
      else {
        setError(description(failure));
        if (failure instanceof ApiError && failure.status === 409) {
          setConflict(true);
          stale?.();
        }
      }
    } finally { setBusy(false); }
  }

  return <Dialog close={() => { if (!busy) close(); }}>
    <div className="dialog-heading">
      <h2 id="dialog-title">{entry ? 'Изменить цель' : 'Новая цель'}</h2>
      <button type="button" className="icon" aria-label="Закрыть" onClick={close} disabled={busy}><X size={19} /></button>
    </div>
    <form className="editor" onSubmit={submit}>
      <div className="goal-title-row">
        <label>Название<input autoFocus required maxLength={120} value={draft.title}
          onChange={event => setDraft({ ...draft, title: event.target.value })} /></label>
        <button className="option marker-option" type="button" aria-label="Цвет или значок" aria-expanded={marker}
          onClick={() => setMarker(!marker)}><EventMarker color={draft.color} emoji={draft.emoji} /></button>
      </div>
      {marker && <div className="editor-panel">
        <div className="form-options" role="group" aria-label="Цвет">
          {colors.map(color => <button key={color} type="button" className="option marker-option palette-color"
            aria-label={colorNames[color]} aria-pressed={draft.color === color}
            onClick={() => setDraft({ ...draft, color })}><EventMarker color={color} /></button>)}
        </div>
        <div className="form-options">
          <button className="option" type="button" aria-expanded={picking} onClick={() => setPicking(!picking)}>Эмодзи</button>
          {draft.emoji && <button className="text-button" type="button" onClick={() => setDraft({ ...draft, emoji: null })}>Убрать эмодзи</button>}
        </div>
        {picking && <EmojiPicker value={draft.emoji ?? ''} onChoose={emoji => {
          setDraft({ ...draft, emoji });
          setPicking(false);
        }} />}
      </div>}
      <div className="form-grid">
        <label>Тип цели
          <select value={draft.kind} onChange={event => {
            const kind = event.target.value as GoalInput['kind'];
            setDraft({ ...draft, kind, unit: units[kind] });
            setPlan(false);
            setAmount('');
          }}>
            {goalKinds.filter(kind => kind !== 'emotion' || draft.kind === 'emotion')
              .map(kind => <option key={kind} value={kind} disabled={kind === 'emotion'}>{kindLabels[kind]}</option>)}
          </select>
        </label>
        <label>Дата начала<input type="date" required min={`${year}-01-01`} max={`${year}-12-31`} value={draft.startsOn}
          onChange={event => setDraft({ ...draft, startsOn: event.target.value })} /></label>
      </div>
      {draft.kind === 'habit' ?
        <label>Когда делаю
          <select value={draft.routine ?? ''} onChange={event => setDraft({ ...draft, routine: event.target.value as GoalInput['routine'] || null })}>
            <option value="">Не выбрано</option><option value="morning">Утром</option><option value="evening">Вечером</option>
          </select>
        </label> : (!money && draft.kind === 'entries') || draft.kind === 'daily' ?
        <label>Единица измерения<input placeholder="Например, ₽ или шаги" maxLength={24} value={draft.unit ?? units[draft.kind] ?? ''}
          onChange={event => setDraft({ ...draft, unit: event.target.value })} /></label> : null}
      {entry && entry.targets.length > 0 && <details className="goal-history">
        <summary>История норм</summary>
        <ul>{entry.targets.map(target => <li key={target.period + target.from}>
          <span>{dateLabel(target.from)}</span><strong>{targetLabel(target, entry.unit)}</strong>
        </li>)}</ul>
      </details>}
      {money && <label>Месячная норма, ₽<input inputMode="decimal" value={amount}
        onChange={event => setAmount(event.target.value)} /></label>}
      {!money && draft.kind !== 'emotion' && <label className="check-label"><input type="checkbox" checked={plan} onChange={event => setPlan(event.target.checked)} />
        {entry?.targets.length ? 'Изменить норму' : 'Задать норму'}
      </label>}
      {plan && <div className="editor-panel">
        <div className="form-grid">
          {!steps && <label>Период
            <select value={period} onChange={event => setPeriod(event.target.value as GoalTarget['period'])}>
              {goalPeriods.map(item => <option key={item} value={item}>{periodLabels[item]}</option>)}
            </select>
          </label>}
          {!pause && <label>{steps ? 'Шагов в день' : 'Норма'}<input required inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} /></label>}
        </div>
        {entry && <>
          <label>Действует с<input type="date" required min={draft.startsOn}
            max={entry.stopsOn ? Temporal.PlainDate.from(entry.stopsOn).subtract({ days: 1 }).toString() : '9999-12-31'} value={from}
            onChange={event => setFrom(event.target.value)} /></label>
          {entry.targets.length > 0 && <label className="check-label">
            <input type="checkbox" checked={pause} onChange={event => setPause(event.target.checked)} /> Снять норму с этой даты
          </label>}
        </>}
      </div>}
      {entry && ending && <div className="editor-panel">
        <label>Последний день отслеживания
          <input type="date" min={entry.startsOn} max="9999-12-30" value={lastDay} onChange={event => {
            if (event.target.value) setLastDay(event.target.value);
          }} />
        </label>
        <div className="form-options">
          <button type="button" className="secondary" disabled={busy} onClick={() => setEnding(false)}>Отмена</button>
          <button type="button" className="danger" disabled={busy || conflict || lastDay < entry.startsOn || lastDay > '9999-12-30'}
            onClick={() => void changeTracking()}>Завершить</button>
        </div>
      </div>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="form-actions">
        {entry && !ending && <button className="text-button delete" type="button" disabled={busy || conflict} onClick={() => {
          if (entry.stopsOn) void changeTracking();
          else setEnding(true);
        }}>{entry.stopsOn ? 'Отменить завершение' : 'Завершить отслеживание'}</button>}
        <button className="primary" disabled={busy || conflict || ending}>{busy ? 'Сохраняем…' : 'Сохранить'}</button>
      </div>
    </form>
  </Dialog>;
}
