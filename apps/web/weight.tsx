import { useEffect, useMemo, useRef, useState } from 'react';
import { Scale, X } from 'lucide-react';
import { Temporal } from '@js-temporal/polyfill';
import { api, ApiError, description } from './api.js';
import { zone } from '../../packages/domain/calendar.js';
import { Dialog } from './dialog.js';
import { TrackerYearNav } from './year-grid.js';
import { bodyMassIndex } from '../../packages/domain/weight.js';
import type { WeightDay } from '../../packages/domain/weight.js';
import './weight.css';

type WeightResult = { today: string; height: number | null; days: WeightDay[] };
type Measurement = {
  id: string; measuredAt: string; kilograms: number; source: 'manual' | 'picooc_mini_lite' | null; version: number;
};
const format = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 1, maximumFractionDigits: 2 });
const displayTime = new Intl.DateTimeFormat('ru-RU', { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' });
const indexFormat = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const monthLabels = ['Янв', 'Фев', 'Мар', 'Апр', 'Май', 'Июн', 'Июл', 'Авг', 'Сен', 'Окт', 'Ноя', 'Дек'];
const periods = [
  { id: 'month', label: 'Месяц', title: 'за месяц', duration: { months: 1 } },
  { id: 'year', label: 'Год', title: 'за год', duration: { years: 1 } },
  { id: 'all', label: 'Всё время', title: 'за всё время', duration: null },
] as const;
type Period = (typeof periods)[number];

function axisLabels(first: Temporal.PlainDate, length: number, room: number) {
  const last = first.add({ days: length });
  const labels: { day: number; text: string }[] = [];
  if (length <= 92) {
    const step = Math.max(1, Math.ceil(length / Math.min(room, 6)));
    for (let day = length; day >= 0; day -= step) {
      const date = first.add({ days: day });
      labels.push({ day, text: date.day + ' ' + monthLabels[date.month - 1].toLowerCase() });
    }
    return labels;
  }
  const months = Math.ceil(length / 30.4);
  const step = [1, 2, 3, 6, 12, 24, 60, 120].find(value => months / value <= room) ?? 240;
  for (let date = first.with({ day: 1 }); Temporal.PlainDate.compare(date, last) <= 0; date = date.add({ months: 1 })) {
    if ((date.year * 12 + date.month - 1) % step || Temporal.PlainDate.compare(date, first) < 0) continue;
    labels.push({ day: first.until(date).days, text: step >= 12 || date.month === 1 ? String(date.year) : monthLabels[date.month - 1] });
  }
  return labels;
}

function WeightChart({ from, today, title, days }: { from: string; today: string; title: string; days: WeightDay[] }) {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const node = canvas.current;
    const context = node?.getContext('2d');
    if (!node || !context) return;

    const first = Temporal.PlainDate.from(from);
    const length = Math.max(1, first.until(today).days);
    const values = days.map(day => day.kilograms);
    const low = Math.min(...values);
    const high = Math.max(...values);
    const step = Math.max(.5, Math.ceil((high - low) / 2.5) / 2);
    const min = Math.max(0, Math.floor(low / step) * step - step);
    const max = Math.ceil(high / step) * step + step;
    const points = days.map(day => ({ day: first.until(day.date).days, value: day.kilograms }));

    function draw() {
      if (!node || !context) return;
      const { width, height } = node.getBoundingClientRect();
      if (!width || !height) return;
      const ratio = window.devicePixelRatio || 1;
      node.width = Math.round(width * ratio);
      node.height = Math.round(height * ratio);
      context.scale(ratio, ratio);
      const left = 43;
      const bottom = height - 31;
      const top = 14;
      const right = width - 18;
      const x = (day: number) => left + day * (right - left) / length;
      const y = (value: number) => bottom - (value - min) * (bottom - top) / (max - min);
      context.font = '12px system-ui, sans-serif';
      context.fillStyle = '#546f85';
      context.textAlign = 'right';
      context.textBaseline = 'middle';
      for (let value = min; value <= max; value += step) {
        const row = y(value);
        context.beginPath();
        context.moveTo(left, row);
        context.lineTo(right, row);
        context.strokeStyle = '#dae6ee';
        context.stroke();
        context.fillText(format.format(value), left - 6, row);
      }
      context.textAlign = 'center';
      for (const label of axisLabels(first, length, Math.floor((right - left) / 48))) {
        const half = context.measureText(label.text).width / 2;
        context.fillText(label.text, Math.min(x(label.day), width - half - 4), height - 12);
      }

      context.beginPath();
      points.forEach((point, index) => {
        if (index === 0) context.moveTo(x(point.day), y(point.value));
        else context.lineTo(x(point.day), y(point.value));
      });
      context.lineWidth = 2.5;
      context.lineJoin = 'round';
      context.strokeStyle = '#4184b3';
      context.stroke();
      context.fillStyle = '#4184b3';
      for (const point of points) {
        context.beginPath();
        context.arc(x(point.day), y(point.value), days.length < 60 ? 2.8 : 1.7, 0, Math.PI * 2);
        context.fill();
      }
    }

    const observer = new ResizeObserver(draw);
    observer.observe(node);
    draw();
    return () => observer.disconnect();
  }, [from, today, days]);

  return <canvas className="weight-chart" ref={canvas} role="img"
    aria-label={`Динамика веса ${title}. Дней с замерами: ${days.length}. От ${format.format(Math.min(...days.map(day => day.kilograms)))} до ${format.format(Math.max(...days.map(day => day.kilograms)))} кг.`} />;
}

export function WeightBlock({ initialYear, current, unauthorized }: {
  initialYear: number; current: Temporal.PlainDate; unauthorized: () => void;
}) {
  const [year, setYear] = useState(initialYear);
  const [period, setPeriod] = useState<Period>(periods[0]);
  const [accepted, setAccepted] = useState<{ year: number; data: WeightResult; measurements: Measurement[] }>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [editing, setEditing] = useState<Measurement | null>();
  const historyButton = useRef<HTMLButtonElement>(null);
  const currentKey = current.toString();

  useEffect(() => {
    let pending: AbortController | undefined;
    async function read() {
      if (document.visibilityState === 'hidden') return;
      pending?.abort();
      const controller = new AbortController();
      pending = controller;
      try {
        const [data, history] = await Promise.all([
          api<WeightResult>('/weight', 'GET', undefined, controller.signal),
          api<{ measurements: Measurement[] }>('/weight/measurements?year=' + year, 'GET', undefined, controller.signal),
        ]);
        if (!controller.signal.aborted) {
          setAccepted({ year, data, measurements: history.measurements });
          setError('');
        }
      } catch (failure) {
        if (controller.signal.aborted) return;
        if (failure instanceof ApiError && failure.status === 401) unauthorized();
        else setError(description(failure));
      }
    }
    void read();
    const timer = window.setInterval(read, 30_000);
    document.addEventListener('visibilitychange', read);
    return () => {
      pending?.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', read);
    };
  }, [year, currentKey, retry, unauthorized]);

  const days = accepted?.data.days;
  const latest = days?.at(-1);
  const latestDate = latest && Temporal.PlainDate.from(latest.date);
  const latestLabel = latestDate?.toLocaleString('ru-RU', {
    day: 'numeric', month: 'long', ...(latestDate.year !== current.year && { year: 'numeric' }),
  });
  const measuredToday = latest?.date === currentKey;
  const index = latest && accepted?.data.height ? bodyMassIndex(latest.kilograms, accepted.data.height) : undefined;
  const from = period.duration ? current.subtract(period.duration).toString() : days?.[0]?.date ?? currentKey;
  const shown = useMemo(() => days?.filter(day => day.date >= from), [days, from]);
  const measurements = accepted?.year === year ? accepted.measurements : undefined;
  const moveYear = (direction: number) => { setError(''); setYear(value => value + direction); };
  const closeHistory = () => {
    setHistoryOpen(false);
    requestAnimationFrame(() => historyButton.current?.focus());
  };
  const retryMessage = error && <p className="error" role="alert">{error} <button type="button" className="text-button"
    onClick={() => { setError(''); setRetry(value => value + 1); }}>Повторить</button></p>;

  return <section className="money-block weight-block" aria-labelledby="weight-heading">
    <div className="money-cards">
      <section className="money-card weight-card">
        <header className="weight-heading">
          <button ref={historyButton} type="button" className="weight-icon" aria-haspopup="dialog"
            aria-label="История взвешиваний" title="История взвешиваний" onClick={() => setHistoryOpen(true)}>
            <Scale size={20} aria-hidden="true" />
          </button>
          <div>
            <h2 id="weight-heading">Вес</h2>
            <p>{latest && !measuredToday ? 'Последний замер ' + latestLabel : current.toLocaleString('ru-RU', { day: 'numeric', month: 'long' })}</p>
          </div>
        </header>
        <div className="weight-display">
          <div className="weight-scale">
            <div className="weight-screen" role="img" aria-label={latest ? `${measuredToday ? 'Сегодня' : 'Последний замер ' + latestLabel}: ${format.format(latest.kilograms)} кг` : 'Замеров пока нет'}>
              <strong>{latest ? format.format(latest.kilograms) : '—'}</strong><small>кг</small>
            </div>
          </div>
        </div>
        {index && <p className="weight-index"><span>ИМТ <strong>{indexFormat.format(index.value)}</strong></span>
          <span className="weight-index-status"><i style={{ backgroundColor: index.color }} />{index.label}</span></p>}
      </section>
      <section className="money-card weight-card" aria-label="Динамика веса">
        <header className="weight-chart-heading">
          <h2>Динамика веса</h2>
          <div className="segments weight-periods" role="group" aria-label="Период графика">
            {periods.map(item => <button key={item.id} type="button" aria-pressed={item.id === period.id}
              onClick={() => setPeriod(item)}>{item.label}</button>)}
          </div>
        </header>
        {shown?.length ? <WeightChart from={from} today={currentKey} title={period.title} days={shown} /> :
          <p className="weight-empty">{shown ? latest ? `Замеров ${period.title} нет.` : 'Замеров пока нет.' : error ? 'График недоступен.' : 'Загружаем замеры…'}</p>}
      </section>
    </div>
    {historyOpen && editing === undefined && <Dialog close={closeHistory}>
      <header className="dialog-heading">
        <h2 id="dialog-title">История взвешиваний</h2>
        <button type="button" className="icon" aria-label="Закрыть" onClick={closeHistory}><X size={20} /></button>
      </header>
      <div className="editor weight-history">
        <div className="weight-chart-heading">
          <TrackerYearNav year={year} label="История взвешиваний" move={moveYear} />
          <button type="button" className="text-button" onClick={() => setEditing(null)}>Добавить замер</button>
        </div>
        {measurements?.length ? <WeightHistory measurements={measurements} edit={setEditing} /> :
          measurements ? <p>За этот год пока нет замеров.</p> : !error && <p role="status">Загружаем замеры…</p>}
        {retryMessage}
      </div>
    </Dialog>}
    {editing !== undefined && <WeightEditor item={editing} close={() => setEditing(undefined)} unauthorized={unauthorized}
      saved={date => {
        setEditing(undefined);
        if (date) setYear(Temporal.PlainDate.from(date).year);
        setRetry(value => value + 1);
      }} />}
    {!historyOpen && retryMessage}
  </section>;
}

function WeightHistory({ measurements, edit }: { measurements: Measurement[]; edit: (item: Measurement) => void }) {
  const dated = measurements.map(item => ({
    item,
    date: Temporal.Instant.from(item.measuredAt).toZonedDateTimeISO(zone).toPlainDate().toString(),
  }));
  const totals = new Map<string, { count: number; minimum: number }>();
  for (const { item, date } of dated) {
    const total = totals.get(date);
    if (total) {
      total.count++;
      total.minimum = Math.min(total.minimum, item.kilograms);
    } else {
      totals.set(date, { count: 1, minimum: item.kilograms });
    }
  }
  return <ul>
    {dated.map(({ item, date }) => {
      const time = displayTime.format(new Date(item.measuredAt));
      const total = totals.get(date);
      return <li key={item.id}>
        <div><time dateTime={item.measuredAt}>{time}</time>
          {item.source === 'picooc_mini_lite' && <small>Picooc Mini Lite</small>}</div>
        <div><strong>{format.format(item.kilograms)} кг</strong>
          {total && total.count > 1 && total.minimum === item.kilograms && <small>Минимум за день</small>}</div>
        <button type="button" className="text-button" onClick={() => edit(item)}
          aria-label={`Изменить замер за ${time}`}>Изменить</button>
      </li>;
    })}
  </ul>;
}

function WeightEditor({ item, close, saved, unauthorized }: {
  item: Measurement | null; close: () => void; saved: (date?: string) => void; unauthorized: () => void;
}) {
  const initialTime = (item ? Temporal.Instant.from(item.measuredAt) : Temporal.Now.instant())
    .toZonedDateTimeISO(zone).toPlainDateTime().toString({ smallestUnit: 'second' });
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState('');
  const endpoint = '/weight/measurements' + (item ? '/' + item.id : '');

  async function submit(method: string, fields: unknown) {
    setBusy(true);
    setError('');
    try {
      const result = await api<{ date: string } | undefined>(endpoint, method, fields);
      saved(result?.date);
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) unauthorized();
      else setError(description(failure));
    } finally {
      setBusy(false);
    }
  }

  return <Dialog close={() => { if (!busy) close(); }}>
    <form className="weight-editor" onSubmit={event => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const localTime = String(fields.get('measuredAt'));
      const measuredAt = item && Temporal.PlainDateTime.compare(localTime, initialTime) === 0 ? item.measuredAt :
        Temporal.PlainDateTime.from(localTime).toZonedDateTime(zone).toInstant().toString();
      void submit(item ? 'PUT' : 'POST', {
        kilograms: Number(fields.get('kilograms')), measuredAt, ...(item && { version: item.version }),
      });
    }}>
      <h2 id="dialog-title">{item ? 'Изменить замер' : 'Добавить замер'}</h2>
      {confirmDelete && item ? <>
        <p>Удалить этот замер из истории?</p>
        <div className="weight-editor-actions">
          <button type="button" disabled={busy} onClick={() => setConfirmDelete(false)}>Назад</button>
          <button type="button" disabled={busy} onClick={() => void submit('DELETE', { version: item.version })}>Удалить</button>
        </div>
      </> : <>
        <label>Вес, кг<input name="kilograms" type="number" step="0.01" min="0.01" max="9999.99"
          defaultValue={item?.kilograms} required disabled={busy} /></label>
        <label>Дата и время (Москва)<input name="measuredAt" type="datetime-local" step="1"
          defaultValue={initialTime} min="1900-01-01T00:00" max="9999-12-31T23:59:59" required disabled={busy} /></label>
        <div className="weight-editor-actions">
          {item && <button type="button" disabled={busy} onClick={() => setConfirmDelete(true)}>Удалить</button>}
          <button type="button" disabled={busy} onClick={close}>Отмена</button>
          <button type="submit" disabled={busy}>Сохранить</button>
        </div>
      </>}
      {error && <p className="error" role="alert">{error}</p>}
    </form>
  </Dialog>;
}
