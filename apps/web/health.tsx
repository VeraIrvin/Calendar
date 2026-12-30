import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { HeartPulse, MoonStar } from 'lucide-react';
import { Temporal } from '@js-temporal/polyfill';
import { average, duration, napMinutes } from '../../packages/domain/health.js';
import type { PulseDay, SleepNight } from '../../packages/domain/health.js';
import { api, ApiError, description } from './api.js';
import './health.css';

const phases = [
  { key: 'deep', label: 'Глубокий' }, { key: 'core', label: 'Базовый' }, { key: 'rem', label: 'Быстрый' }, { key: 'awake', label: 'Без сна' },
] as const;
const periods = [{ id: 'week', label: 'Неделя' }, { id: 'month', label: 'Месяц' }, { id: 'year', label: 'Год' }] as const;
type Period = (typeof periods)[number]['id'];
type Health = { nights: SleepNight[]; pulse: PulseDay[] };
type Slot = { key: string; label: string; title: string };
type Bar = Slot & { low: number; high: number; mark?: number | null; details: string[] };
type Toggle = { open: boolean; toggle: () => void };
type Choice = { period: Period; choose: (period: Period) => void };
type Scale = { min: number; max: number; step: number; unit: string };

const text = (date: Temporal.PlainDate, options: Intl.DateTimeFormatOptions) => date.toLocaleString('ru-RU', options);
const dayLabel = (date: string) => text(Temporal.PlainDate.from(date), { day: 'numeric', month: 'long' });

/** Days of the week or month, or months of the year. The key is the beginning of every date that belongs to the slot. */
function slots(period: Period, current: Temporal.PlainDate): Slot[] {
  if (period === 'year') {
    return Array.from({ length: 12 }, (_, index) => {
      const month = current.toPlainYearMonth().subtract({ months: 11 - index });
      const date = month.toPlainDate({ day: 1 });
      return { key: month.toString(), title: 'В среднем за ' + text(date, { month: 'long' }), label: text(date, { month: 'short' }).replace('.', '') };
    });
  }
  const count = period === 'week' ? 7 : 30;
  return Array.from({ length: count }, (_, index) => {
    const back = count - 1 - index;
    const date = current.subtract({ days: back });
    return {
      key: date.toString(), title: text(date, { day: 'numeric', month: 'long' }),
      label: count === 7 ? text(date, { weekday: 'short' }) : back % 7 ? '' : text(date, { day: 'numeric', month: 'short' }).replace('.', ''),
    };
  });
}

function Chart({ bars, scale: { min, max, step, unit } }: { bars: Bar[]; scale: Scale }) {
  const place = (value: number) => (value - min) / (max - min) * 100 + '%';
  const lines = Array.from({ length: Math.floor((max - min) / step) + 1 }, (_, index) => min + index * step);
  return <div className="health-chart">
    <div className="health-lines" aria-hidden="true">
      {lines.map(value => <span key={value} style={{ bottom: place(value) }}>{value}{unit}</span>)}
    </div>
    <ul>{bars.map((bar, index) => <li key={bar.key} tabIndex={bar.details.length ? 0 : undefined}
      aria-label={`${bar.title}: ${bar.details.join(', ') || 'нет данных'}`}>
      {bar.high > bar.low && <i style={{ bottom: place(bar.low), top: `calc(100% - ${place(bar.high)})` }} />}
      {bar.mark && <b style={{ bottom: place(bar.mark) }} />}
      <span aria-hidden="true">{bar.label}</span>
      {bar.details.length > 0 && <div className="health-tip" aria-hidden="true"
        data-side={index < bars.length / 4 ? 'left' : index >= bars.length * 3 / 4 ? 'right' : undefined}
        style={{ bottom: `calc(${place(Math.max(bar.high, bar.mark ?? 0))} + 9px)` }}>
        <small>{bar.title}</small>
        {bar.details.map((line, order) => order ? <em key={line}>{line}</em> : <strong key={line}>{line}</strong>)}
      </div>}
    </li>)}</ul>
  </div>;
}

function Card({ kind, title, note, icon, panel, summary, chart, open, toggle, period, choose }: Toggle & Choice & {
  kind: string; title: string; note: string; icon: ReactNode; panel: ReactNode; summary: string; chart: ReactNode;
}) {
  const action = open ? 'Скрыть график' : 'Показать график';
  return <section className={'money-card health-card health-' + kind} aria-label={title}>
    <header className="health-heading">
      {chart ? <button type="button" className="health-icon" aria-label={`${action}: ${title}`} title={action}
        aria-expanded={open} onClick={toggle}>{icon}</button> : <span className="health-icon">{icon}</span>}
      <div><h2>{title}</h2><p>{note}</p></div>
      {open && chart && <div className="segments" role="group" aria-label={`Период графика: ${title}`}>
        {periods.map(item => <button key={item.id} type="button" aria-pressed={item.id === period}
          onClick={() => choose(item.id)}>{item.label}</button>)}
      </div>}
    </header>
    <div className="health-panel">{panel}</div>
    {open && chart && <>{summary && <p className="health-summary">{summary}</p>}{chart}</>}
  </section>;
}

function SleepCard({ nights, current, ...toggle }: Toggle & { nights: SleepNight[]; current: Temporal.PlainDate }) {
  const [period, setPeriod] = useState<Period>('week');
  const last = nights.at(-1);
  const nap = last ? napMinutes(last) : 0;
  const known = last ? phases.filter(phase => last[phase.key] > 0) : [];
  const bars = slots(period, current).map((slot): Bar => {
    const found = nights.filter(night => night.date.startsWith(slot.key));
    const minutes = average(found.map(night => night.asleep));
    const nap = found.length === 1 && period !== 'year' && napMinutes(found[0]);
    return { ...slot, low: 0, high: (minutes ?? 0) / 60, details: minutes === null ? [] : [duration(minutes), ...(nap ? ['днём ' + duration(nap)] : [])] };
  });
  const first = slots(period, current)[0].key;
  const mean = average(nights.filter(night => night.date >= first).map(night => night.asleep));
  return <Card {...toggle} period={period} choose={setPeriod} kind="sleep" title="Сон" icon={<MoonStar size={20} aria-hidden="true" />}
    note={nap ? 'Ночью и днём' + (last!.date === current.toString() ? ', сегодня' : ', ' + dayLabel(last!.date))
      : !last || last.date === current.toString() ? 'Сегодня ночью' : 'Ночь на ' + dayLabel(last.date)}
    panel={last ? <>
      <strong>{duration(last.asleep)}</strong>
      <p>{[last, ...last.naps].map(item => `${item.start} — ${item.end}`).join(' и ')}</p>
      {(nap > 0 || known.some(phase => phase.key !== 'awake')) && <>
        <div className="sleep-phases" aria-hidden="true">
          {known.map(phase => <i key={phase.key} className={'sleep-' + phase.key} style={{ flexGrow: last[phase.key] }} />)}
          {nap > 0 && <i className="sleep-nap" style={{ flexGrow: nap }} />}
        </div>
        <ul>{known.map(phase => <li key={phase.key}>
          <i className={'sleep-' + phase.key} />{phase.label}<b>{duration(last[phase.key])}</b>
        </li>)}{nap > 0 && <li><i className="sleep-nap" />Днём<b>{duration(nap)}</b></li>}</ul>
      </>}
    </> : <p>Здесь появится первая ночь, проведённая в часах.</p>}
    summary={mean === null ? 'За этот период записей нет' : 'В среднем ' + duration(mean)}
    chart={last && <Chart bars={bars} scale={{ min: 0, max: Math.max(8, Math.ceil(Math.max(...bars.map(bar => bar.high)) / 2) * 2), step: 4, unit: ' ч' }} />} />;
}

function PulseCard({ pulse, current, ...toggle }: Toggle & { pulse: PulseDay[]; current: Temporal.PlainDate }) {
  const [period, setPeriod] = useState<Period>('week');
  // The resting pulse of today appears only after some hours, until then the previous one is shown.
  const last = pulse.findLast(day => day.resting !== null) ?? pulse.at(-1);
  const bars = slots(period, current).map((slot): Bar => {
    const days = pulse.filter(day => day.date.startsWith(slot.key));
    const [low, high, mark] = [average(days.map(day => day.low)), average(days.map(day => day.high)), average(days.map(day => day.resting))];
    const middle = average(days.map(day => day.average));
    const details = [low !== null && `${low}–${high} уд/мин`, middle !== null && `в среднем ${middle}`, mark !== null && `в покое ${mark}`]
      .filter(line => line !== false);
    return { ...slot, low: low ?? 0, high: high ?? 0, mark, details };
  });
  const first = slots(period, current)[0].key;
  const mean = average(pulse.filter(day => day.date >= first).map(day => day.resting));
  const shown = bars.flatMap(bar => [...(bar.high ? [bar.low, bar.high] : []), ...(bar.mark ? [bar.mark] : [])]);
  const min = shown.length ? Math.floor(Math.min(...shown) / 20) * 20 : 40;
  const max = shown.length ? Math.max(min + 40, Math.ceil(Math.max(...shown) / 20) * 20) : 120;
  return <Card {...toggle} period={period} choose={setPeriod} kind="pulse" title="Пульс" icon={<HeartPulse size={20} aria-hidden="true" />}
    note={!last || last.date === current.toString() ? 'Сегодня' : dayLabel(last.date)}
    panel={last ? <>
      <strong>{last.resting ?? last.average}<small> уд/мин</small></strong>
      <p>{last.resting === null ? 'в среднем за день' : 'в покое'}</p>
      {last.low !== null && <dl>
        <div><dt>Минимум</dt><dd>{last.low}</dd></div>
        <div><dt>В среднем</dt><dd>{last.average}</dd></div>
        <div><dt>Максимум</dt><dd>{last.high}</dd></div>
      </dl>}
    </> : <p>Здесь появится пульс после выгрузки из Apple Health.</p>}
    summary={mean === null ? '' : `В покое в среднем ${mean}`}
    chart={last && <Chart bars={bars} scale={{ min, max, step: max - min > 100 ? 40 : 20, unit: '' }} />} />;
}

export function HealthBlock({ current, unauthorized }: { current: Temporal.PlainDate; unauthorized: () => void }) {
  const [health, setHealth] = useState<Health>();
  const [sleepOpen, setSleepOpen] = useState(false);
  const [pulseOpen, setPulseOpen] = useState(false);
  const [error, setError] = useState('');
  const currentKey = current.toString();

  useEffect(() => {
    let pending: AbortController | undefined;
    async function read() {
      if (document.visibilityState === 'hidden') return;
      pending?.abort();
      const controller = new AbortController();
      pending = controller;
      try {
        const result = await api<Health>('/health', 'GET', undefined, controller.signal);
        if (controller.signal.aborted) return;
        setHealth(result);
        setError('');
      } catch (failure) {
        if (controller.signal.aborted) return;
        if (failure instanceof ApiError && failure.status === 401) unauthorized();
        else setError(description(failure));
      }
    }
    void read();
    const timer = window.setInterval(read, 60_000);
    document.addEventListener('visibilitychange', read);
    return () => {
      pending?.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', read);
    };
  }, [currentKey, unauthorized]);

  return <section className="money-block health-block" aria-label="Здоровье">
    {error && <p className="error" role="alert">{error}</p>}
    {health ? <div className="money-cards" data-uneven={sleepOpen !== pulseOpen}>
      <SleepCard nights={health.nights} current={current} open={sleepOpen} toggle={() => setSleepOpen(value => !value)} />
      <PulseCard pulse={health.pulse} current={current} open={pulseOpen} toggle={() => setPulseOpen(value => !value)} />
    </div> : !error && <p role="status">Загружаем здоровье…</p>}
  </section>;
}
