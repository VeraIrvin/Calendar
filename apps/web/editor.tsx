import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { CalendarDays, Clock3, Repeat2, X } from 'lucide-react';
import { Temporal } from '@js-temporal/polyfill';
import { asInstant, colors, durationMinutes, endAfter, eventInput, intensities, maxWeekInterval, nameOrEmojiMessage, placeAt, seriesEventInput, seriesInput, weekIntervalInput } from '../../packages/domain/calendar.js';
import type { Color, Entry, EventInput, Intensity } from '../../packages/domain/calendar.js';
import { api, ApiError, description } from './api.js';
import { Dialog } from './dialog.js';
import { EmojiPicker } from './emoji-picker.js';

export const weekdays = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
export const colorNames: Record<Color, string> = {
  violet: 'Лавандовый', rose: 'Розовый', pink: 'Малиновый', orange: 'Оранжевый', amber: 'Янтарный',
  green: 'Зелёный', teal: 'Бирюзовый', blue: 'Голубой', indigo: 'Синий', gray: 'Серый',
};
const intensityNames: Record<Intensity, string> = { soft: 'Мягкая', normal: 'Средняя', strong: 'Яркая' };
const lengths = [[30, '30 мин'], [60, '1 час'], [90, '1,5 часа'], [120, '2 часа'], [180, '3 часа']] as const;
const splitDuration = (minutes: number) => ({ hours: String(Math.floor(minutes / 60)), minutes: String(minutes % 60) });
const shortDate = (date: string) => Temporal.PlainDate.from(date).toLocaleString('ru-RU', { day: 'numeric', month: 'long' });
const monthDates = Array.from({ length: 31 }, (_, index) => index + 1);
const sameDates = (a: number[], b: number[]) => a.length === b.length && a.every(date => b.includes(date));
const toggleDate = (dates: number[], date: number) => dates.includes(date) ? dates.filter(value => value !== date) : [...dates, date];
type Display = { color: Color; emoji: string; intensity: Intensity };
type Panel = 'dates' | 'time' | 'repeat' | 'marker' | 'emoji' | 'unavailable';

export function EventMarker({ color, emoji, intensity = 'normal' }: {
  color: Color; emoji?: string | null; intensity?: Intensity;
}) {
  return <span className={`event-marker ${color} intensity-${intensity}`} aria-hidden="true">{emoji
    ? <span className="event-emoji">{emoji}</span> : <span className="event-square" />}</span>;
}

function MarkerFields({ value, change, openEmoji = false }: {
  value: Display; change: (value: Display) => void; openEmoji?: boolean;
}) {
  const [picking, setPicking] = useState(openEmoji);
  const pickerButton = useRef<HTMLButtonElement>(null);
  return <>
    <div className="form-options" role="group" aria-label="Цвет">
      {colors.map(color => <button key={color} type="button" className="option marker-option palette-color"
        aria-label={colorNames[color]} aria-pressed={value.color === color && !value.emoji}
        onClick={() => { change({ ...value, color, emoji: '' }); setPicking(false); }}>
        <EventMarker color={color} intensity={value.intensity} />
      </button>)}
    </div>
    <div className="form-options palette-actions">
      <div className="form-options palette-intensity" role="group" aria-label="Интенсивность цвета">
        {intensities.map(intensity => <button key={intensity} type="button" className="option"
          aria-pressed={value.intensity === intensity} onClick={() => change({ ...value, intensity })}>
          <EventMarker color={value.color} intensity={intensity} />{intensityNames[intensity]}
        </button>)}
      </div>
      <button className="option" type="button" ref={pickerButton} aria-expanded={picking}
        onClick={() => setPicking(!picking)}>Эмодзи</button>
    </div>
    {picking && <EmojiPicker value={value.emoji} onChoose={emoji => {
      change({ ...value, emoji });
      setPicking(false);
      pickerButton.current?.focus();
    }} />}
  </>;
}

export function Editor({ selected, entry, close, saved, unauthorized }: {
  selected: string; entry?: Entry; close: () => void; saved: (date: string) => void; unauthorized: () => void;
}) {
  const [id] = useState(() => crypto.randomUUID());
  const [title, setTitle] = useState(entry?.title ?? '');
  const [date, setDate] = useState(entry?.date ?? selected);
  const [last, setLast] = useState(entry?.endDate ?? selected);
  const [period, setPeriod] = useState(entry?.kind === 'period');
  const [time, setTime] = useState(entry?.startTime ?? '');
  const [presetMinutes, setPresetMinutes] = useState(() => entry?.kind === 'timed' ? durationMinutes(entry) : 60);
  const [customDuration, setCustomDuration] = useState<{ hours: string; minutes: string } | null>(null);
  const [repeat, setRepeat] = useState(!!entry?.series);
  const [monthly, setMonthly] = useState(!!entry?.series?.monthDays);
  const [monthDays, setMonthDays] = useState(() => entry?.series?.monthDays ?? []);
  const [weekendToFriday, setWeekendToFriday] = useState(entry?.series?.weekendToFriday ?? false);
  const [week, setWeek] = useState(() => entry?.series?.monthDays || !entry?.series
    ? [Temporal.PlainDate.from(entry?.series?.originalDate ?? entry?.date ?? selected).dayOfWeek] : entry.series.weekdays);
  const [weekInterval, setWeekInterval] = useState<number | ''>(entry?.series?.weekInterval ?? 1);
  const [display, setDisplay] = useState<Display>({
    color: entry?.color ?? 'violet', emoji: entry?.series?.emoji ?? entry?.emoji ?? '', intensity: entry?.intensity ?? 'normal',
  });
  const [unavailable, setUnavailable] = useState<EventInput['unavailability'] | 'full'>(() => {
    const range = entry?.unavailability;
    return range && range.from === entry.date && range.through === entry.endDate ? 'full' : range ?? null;
  });
  const [scope, setScope] = useState<'single' | 'following'>('single');
  const [panel, setPanel] = useState<Panel | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const series = entry?.series;
  const shorthand = !time && !period ? /^(.*\S)\s+((?:[01]\d|2[0-3]):[0-5]\d)$/.exec(title.trim()) : null;
  const beginning = period ? '' : time || shorthand?.[2] || '';
  const lastDay = period && last >= date ? last : date;
  const insideEntry = (day: string) => day < date ? date : day > lastDay ? lastDay : day;
  const unavailableRange = unavailable && !beginning && !repeat
    ? unavailable === 'full' || !period ? { from: date, through: lastDay }
      : { from: insideEntry(unavailable.from), through: insideEntry(unavailable.through) }
    : null;
  const duration = customDuration ?? splitDuration(presetMinutes);
  const validDuration = /^\d*$/.test(duration.hours) && /^\d*$/.test(duration.minutes) && Number(duration.minutes) < 60;
  const minutes = validDuration ? Number(duration.hours) * 60 + Number(duration.minutes) : NaN;
  const showCustomDuration = customDuration !== null || !lengths.some(([value]) => value === presetMinutes);
  let shownEnd: ReturnType<typeof endAfter> | null = null;
  if (date && beginning && Number.isSafeInteger(minutes) && minutes > 0) {
    try { shownEnd = endAfter(date, beginning, minutes); }
    catch (failure) { if (!(failure instanceof RangeError)) throw failure; }
  }
  const scheduleDateLocked = !!series && scope === 'following';
  const dateLabel = date ? shortDate(date) + (period && last && last !== date ? ' — ' + shortDate(last) : '') : 'Выбрать дату';
  const daysUntilEnd = shownEnd ? Temporal.PlainDate.from(date).until(shownEnd.endDate).days : 0;
  const place = (date && placeAt(Temporal.Instant.from(asInstant(date, beginning || '12:00')))) || 'МСК';
  const timeLabel = shownEnd ? `${beginning}–${shownEnd.endTime}${daysUntilEnd ? ` (+${daysUntilEnd} дн.)` : ''} ${place}` : '+ Время';
  const repeatLabel = !repeat ? 'Повторить' : monthly ? 'Ежемесячно' : weekInterval === 1 ? 'Еженедельно' : weekInterval ? `Интервал ${weekInterval} нед.` : 'Повтор';
  const occurrenceUrl = series && `/series/${series.id}/occurrences/${series.originalDate}`;

  function toggle(value: Panel) { setPanel(panel === value ? null : value); }
  function changeDate(value: string) {
    if (date === last || !last || last < value) setLast(value);
    if (!series && week.length === 1 && date && value && week[0] === Temporal.PlainDate.from(date).dayOfWeek) {
      setWeek([Temporal.PlainDate.from(value).dayOfWeek]);
    }
    setDate(value);
  }
  function changeScope(value: typeof scope) {
    setScope(value);
    setConfirm(false);
    if (series && entry) setDate(value === 'following' ? series.originalDate : entry.date);
  }
  function withoutTime() {
    if (shorthand) setTitle(shorthand[1]);
    setTime('');
    setPanel(null);
  }
  async function request(target: string, method: string, body: unknown, next: string) {
    setBusy(true);
    setError('');
    try { await api(target, method, body); saved(next); }
    catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) unauthorized();
      else setError(description(failure));
    } finally { setBusy(false); }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (confirm || busy) return;
    if (!title.trim() && !display.emoji) { setError(nameOrEmojiMessage); return; }
    if (beginning && !shownEnd) { setError('Укажи длительность. Минуты должны быть от 0 до 59.'); setPanel('time'); return; }
    if (repeat && beginning && minutes > 1440) {
      setError('Укажи длительность до суток.');
      return;
    }
    if (repeat && (!series || scope === 'following')) {
      const days = monthly ? monthDays : week;
      if (!days.length || (!monthly && !weekIntervalInput.safeParse(weekInterval).success)) {
        setError(!days.length ? (monthly ? 'Выбери числа месяца.' : 'Выбери дни недели.') : 'Укажи целое число недель от 1.');
        setPanel('repeat');
        return;
      }
    }
    const recurrence = monthly ? { monthDays, weekendToFriday } : { weekdays: week, weekInterval };
    const marker = { color: display.color, intensity: display.intensity, emoji: display.emoji || null };
    const candidate = eventInput.safeParse({
      title: shorthand?.[1] ?? title,
      kind: period ? 'period' : beginning ? 'timed' : 'note',
      date, endDate: period ? last : shownEnd?.endDate ?? date, color: display.color,
      startTime: beginning || undefined, endTime: shownEnd?.endTime, notes: entry?.notes, unavailability: unavailableRange,
      emoji: repeat ? undefined : marker.emoji, intensity: repeat ? undefined : marker.intensity,
    });
    if (!candidate.success) {
      setError(candidate.error.issues.find(issue => issue.code === 'custom')?.message ?? 'Заполни название, дату и время.');
      return;
    }
    if (entry && series && occurrenceUrl) {
      const markerChanged = marker.color !== entry.color || marker.emoji !== series.emoji || marker.intensity !== (entry.intensity ?? 'normal');
      const scopeDate = scope === 'following' ? series.originalDate : entry.date;
      const ruleChanged = monthly !== !!series.monthDays || (monthly
        ? !sameDates(monthDays, series.monthDays ?? []) || weekendToFriday !== !!series.weekendToFriday
        : weekInterval !== series.weekInterval || !sameDates(week, series.weekdays));
      const scheduleChanged = candidate.data.title !== entry.title || date !== scopeDate ||
        beginning !== (entry.startTime ?? '') || (!!beginning && minutes !== durationMinutes(entry)) ||
        (scope === 'following' && ruleChanged);
      if (!scheduleChanged && markerChanged) {
        await request('/series/' + series.id + '/marker', 'PATCH', { ...marker, version: entry.version }, entry.date);
        return;
      }
      const occurrence = seriesEventInput.safeParse(candidate.data);
      if (!occurrence.success) { setError(occurrence.error.issues[0].message); return; }
      await request(occurrenceUrl, 'PUT', {
        scope, version: entry.version, event: occurrence.data,
        ...(scope === 'following' ? recurrence : {}),
        ...(markerChanged ? { marker } : {}),
      }, date);
    } else if (repeat) {
      const recurring = seriesInput.safeParse({
        event: candidate.data, ...recurrence, marker,
      });
      if (!recurring.success) { setError('Проверь даты повторения и данные события.'); return; }
      await request('/series', 'POST', { id, ...recurring.data }, date);
    } else {
      await request(entry ? '/events/' + entry.id : '/events', entry ? 'PUT' : 'POST',
        entry ? { version: entry.version, event: candidate.data } : { id, event: candidate.data }, date);
    }
  }

  return <Dialog close={() => { if (!busy) close(); }}>
    <div className="dialog-heading">
      <h2 id="dialog-title">{entry ? 'Изменить событие' : 'Новое событие'}</h2>
      <button className="icon" aria-label="Закрыть" onClick={close} disabled={busy}><X size={19} /></button>
    </div>
    <form className="editor" onSubmit={submit}>
      <div className="event-title-row">
        <input aria-label="Название" name="title" autoFocus
          placeholder={display.emoji ? 'Название (необязательно)' : 'Название или эмодзи'} maxLength={120}
          value={title} onChange={event => setTitle(event.target.value)} />
        <button className={series ? 'option marker-option series-marker-option' : 'option marker-option'}
          type="button" aria-label="Цвет или значок" aria-describedby={series ? 'series-marker-scope' : undefined}
          aria-expanded={panel === 'marker' || panel === 'emoji'} onClick={() => toggle(panel === 'emoji' ? 'emoji' : 'marker')}>
          <EventMarker {...display} />
          {series && <span id="series-marker-scope" className="series-marker-caption">Для всей серии</span>}
        </button>
      </div>
      {series && <div className="segments" role="group" aria-label="Область изменения">
        <button type="button" aria-pressed={scope === 'single'} onClick={() => changeScope('single')}>Только это событие</button>
        <button type="button" aria-pressed={scope === 'following'} onClick={() => changeScope('following')}>Это и следующие</button>
      </div>}
      <div className="form-options">
        <button className="option" type="button" aria-expanded={panel === 'dates'} onClick={() => toggle('dates')}><CalendarDays size={15} />{dateLabel}</button>
        {!repeat && <button className="option" type="button" aria-pressed={period} onClick={() => {
          setPeriod(!period); setLast(date); setPanel(!period ? 'dates' : null);
        }}>{period ? 'Один день' : '+ До даты'}</button>}
        {!period && <button className="option" type="button" aria-expanded={panel === 'time'} onClick={() => toggle('time')}><Clock3 size={15} />{timeLabel}</button>}
        {!period && (!entry || scope === 'following') && <button className="option" type="button" aria-expanded={panel === 'repeat'}
          onClick={() => toggle('repeat')}><Repeat2 size={15} />{repeatLabel}</button>}
        {!repeat && !beginning && <label className="check-label availability-toggle">
          <input type="checkbox" checked={!!unavailableRange} onChange={event => {
            setUnavailable(event.target.checked ? 'full' : null);
            if (period) setPanel(event.target.checked ? 'unavailable' : 'dates');
          }} /> Недоступность
        </label>}
        {period && unavailableRange && <button className="option" type="button" aria-expanded={panel === 'unavailable'}
          onClick={() => toggle('unavailable')}>{shortDate(unavailableRange.from)} — {shortDate(unavailableRange.through)}</button>}
      </div>
      {panel === 'unavailable' && period && unavailableRange && <div className="editor-panel form-grid">
        <label>Недоступна с<input type="date" min={date} max={unavailableRange.through} required value={unavailableRange.from}
          onChange={event => { if (event.target.value) setUnavailable({ ...unavailableRange, from: event.target.value }); }} /></label>
        <label>Недоступна по<input type="date" min={unavailableRange.from} max={lastDay} required value={unavailableRange.through}
          onChange={event => { if (event.target.value) setUnavailable({ ...unavailableRange, through: event.target.value }); }} /></label>
      </div>}
      {(panel === 'marker' || panel === 'emoji') && <div className="editor-panel">
        <MarkerFields key={panel} value={display} change={setDisplay} openEmoji={panel === 'emoji'} />
      </div>}
      {panel === 'dates' && <div className="editor-panel form-grid">
        <label>{scheduleDateLocked ? 'С какой даты применить' : 'Дата'}<input type="date" value={date} required readOnly={scheduleDateLocked}
          onChange={event => { if (event.target.value) changeDate(event.target.value); }} /></label>
        {period && <label>Последний день<input type="date" min={date} value={last} required
          onChange={event => setLast(event.target.value)} /></label>}
      </div>}
      {panel === 'time' && !period && <div className="editor-panel">
        <div className="form-options" aria-label="Быстрое время">
          {['10:00', '12:00', '13:00', '15:00', '18:00', '20:00'].map(value => <button key={value} className="option" type="button" aria-pressed={beginning === value}
            onClick={() => {
              if (shorthand) setTitle(shorthand[1]);
              setTime(value);
            }}>{value}</button>)}
        </div>
        <label>Начало, {place}<input type="time" value={beginning} onChange={event => {
          if (shorthand) setTitle(shorthand[1]);
          setTime(event.target.value);
        }} /></label>
        <div className="form-options" aria-label="Длительность">
          {lengths.map(([value, label]) => <button className="option" key={value} type="button"
            aria-pressed={customDuration === null && presetMinutes === value} onClick={() => {
              setPresetMinutes(value);
              setCustomDuration(null);
            }}>{label}</button>)}
        </div>
        {showCustomDuration && <div className="form-grid" role="group" aria-label="Своя длительность">
          <label>Часы<input inputMode="numeric" autoFocus value={duration.hours}
            onFocus={event => event.currentTarget.select()}
            onChange={event => setCustomDuration({ ...duration, hours: event.target.value })} /></label>
          <label>Минуты<input inputMode="numeric" maxLength={2} value={duration.minutes}
            onFocus={event => event.currentTarget.select()}
            onChange={event => setCustomDuration({ ...duration, minutes: event.target.value })} /></label>
        </div>}
        <div className="form-options">
          <button className="text-button" type="button" onClick={withoutTime}>Без времени</button>
          {!showCustomDuration &&
            <button className="text-button" type="button" onClick={() => setCustomDuration(splitDuration(presetMinutes))}>Своя длительность</button>}
          <button className="text-button" type="button" onClick={() => setPanel(null)}>Готово</button>
        </div>
      </div>}
      {panel === 'repeat' && !period && (!series || scope === 'following') && <div className="editor-panel">
        {!series && <label className="check-label"><input type="checkbox" checked={repeat} onChange={event => setRepeat(event.target.checked)} /> Повторять</label>}
        {repeat && <div className="segments" role="group" aria-label="Периодичность">
          <button type="button" aria-pressed={!monthly} onClick={() => setMonthly(false)}>По неделям</button>
          <button type="button" aria-pressed={monthly} onClick={() => setMonthly(true)}>По месяцам</button>
        </div>}
        {repeat && monthly && <>
          <div className="month-day-options" role="group" aria-label="Числа месяца">
            {monthDates.map(day => <button key={day} className="option" type="button" aria-pressed={monthDays.includes(day)}
              onClick={() => setMonthDays(previous => toggleDate(previous, day))}>{day}</button>)}
          </div>
          <label className="check-label">
            <input type="checkbox" checked={weekendToFriday} onChange={event => setWeekendToFriday(event.target.checked)} />
            Переносить с выходных на пятницу
          </label>
        </>}
        {repeat && !monthly && <>
          <label className="week-interval">Интервал, недель
            <input type="number" inputMode="numeric" min={1} max={maxWeekInterval} step={1} required value={weekInterval}
              onChange={event => setWeekInterval(event.target.value ? event.target.valueAsNumber : '')} />
          </label>
          <div className="form-options" role="group" aria-label="Дни недели">
            {weekdays.map((name, index) => <button key={name} className="option" type="button" aria-pressed={week.includes(index + 1)}
              onClick={() => setWeek(previous => toggleDate(previous, index + 1))}>{name}</button>)}
          </div>
        </>}
        {repeat && !series && <button className="text-button" type="button" onClick={() => setPanel('emoji')}>Выбрать эмодзи серии</button>}
      </div>}
      {error && <p className="error" role="alert">{error}</p>}
      {confirm && entry ? <div className="editor-panel" role="group" aria-label="Подтверждение удаления">
        <p>{series ? 'Какие события удалить?' : 'Удалить событие?'}</p>
        {series && <p className="delete-caption">При удалении всей серии исчезнут и прошлые события.</p>}
        <div className="form-options">
          <button className="danger" type="button" disabled={busy} onClick={() => void request(occurrenceUrl ?? '/events/' + entry.id,
            'DELETE', { version: entry.version, ...(series ? { scope: 'single' } : {}) }, selected)}>
            {series ? 'Только это событие' : 'Да, удалить'}
          </button>
          {series && <button className="danger" type="button" disabled={busy} onClick={() =>
            void request('/series/' + series.id, 'DELETE', { version: entry.version }, selected)}>Всю серию</button>}
          <button className="secondary" type="button" disabled={busy} autoFocus onClick={() => setConfirm(false)}>Отмена</button>
        </div>
      </div> : <div className="form-actions">
        {entry && <button className="text-button delete" type="button" disabled={busy} onClick={() => setConfirm(true)}>Удалить</button>}
        <button className="primary" disabled={busy}>{busy ? 'Сохраняем…' : 'Сохранить'}</button>
      </div>}
    </form>
  </Dialog>;
}
