import { useEffect, useState } from 'react';
import { MoonStar } from 'lucide-react';
import { Temporal } from '@js-temporal/polyfill';
import { averageSleep, duration } from '../../packages/domain/sleep.js';
import type { SleepNight } from '../../packages/domain/sleep.js';
import { api, ApiError, description } from './api.js';
import './sleep.css';

const phases = [
  { key: 'deep', label: 'Глубокий' }, { key: 'core', label: 'Базовый' }, { key: 'rem', label: 'Быстрый' }, { key: 'awake', label: 'Без сна' },
] as const;
const periods = [{ id: 'week', label: 'Неделя' }, { id: 'month', label: 'Месяц' }, { id: 'year', label: 'Год' }] as const;
type Period = (typeof periods)[number]['id'];
type Bar = { key: string; label: string; title: string; minutes: number };

const text = (date: Temporal.PlainDate, options: Intl.DateTimeFormatOptions) => date.toLocaleString('ru-RU', options);

function nightBars(nights: SleepNight[], current: Temporal.PlainDate, count: number): Bar[] {
  return Array.from({ length: count }, (_, index) => {
    const date = current.subtract({ days: count - 1 - index });
    const minutes = nights.find(night => night.date === date.toString())?.asleep ?? 0;
    return {
      key: date.toString(), minutes, title: text(date, { day: 'numeric', month: 'long' }),
      label: count === 7 ? text(date, { weekday: 'short' }) : (count - 1 - index) % 7 ? '' : text(date, { day: 'numeric', month: 'short' }).replace('.', ''),
    };
  });
}

function monthBars(nights: SleepNight[], current: Temporal.PlainDate): Bar[] {
  return Array.from({ length: 12 }, (_, index) => {
    const month = current.toPlainYearMonth().subtract({ months: 11 - index });
    const date = month.toPlainDate({ day: 1 });
    return {
      key: month.toString(), minutes: averageSleep(nights.filter(night => night.date.startsWith(month.toString()))),
      title: 'В среднем за ' + text(date, { month: 'long' }), label: text(date, { month: 'short' }).replace('.', ''),
    };
  });
}

function SleepChart({ bars }: { bars: Bar[] }) {
  const top = Math.max(8, Math.ceil(Math.max(...bars.map(bar => bar.minutes)) / 120) * 2);
  const lines = Array.from({ length: Math.floor(top / 4) + 1 }, (_, index) => index * 4);
  return <div className="sleep-chart">
    <div className="sleep-lines" aria-hidden="true">
      {lines.map(hours => <span key={hours} style={{ bottom: hours / top * 100 + '%' }}>{hours} ч</span>)}
    </div>
    <ul>{bars.map(bar => {
      const value = bar.minutes ? duration(bar.minutes) : 'нет данных';
      return <li key={bar.key} title={`${bar.title}: ${value}`} aria-label={`${bar.title}: ${value}`}>
        <i style={{ height: bar.minutes / 60 / top * 100 + '%' }} />
        <span aria-hidden="true">{bar.label}</span>
      </li>;
    })}</ul>
  </div>;
}

export function SleepBlock({ current, unauthorized }: { current: Temporal.PlainDate; unauthorized: () => void }) {
  const [nights, setNights] = useState<SleepNight[]>();
  const [period, setPeriod] = useState<Period>('week');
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
        const result = await api<{ nights: SleepNight[] }>('/sleep', 'GET', undefined, controller.signal);
        if (controller.signal.aborted) return;
        setNights(result.nights);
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

  const last = nights?.at(-1);
  const from = current.subtract(period === 'week' ? { days: 6 } : period === 'month' ? { days: 29 } : { years: 1 }).toString();
  const shown = nights?.filter(night => night.date >= from) ?? [];
  const known = last ? phases.filter(phase => last[phase.key] > 0) : [];
  const staged = known.some(phase => phase.key !== 'awake');

  return <section className="money-block sleep-block" aria-labelledby="sleep-heading">
    <div className="money-cards">
      <section className="money-card sleep-card">
        <header className="sleep-heading">
          <span className="sleep-icon"><MoonStar size={20} aria-hidden="true" /></span>
          <div>
            <h2 id="sleep-heading">Сон</h2>
            <p>{!last || last.date === currentKey ? 'Сегодня ночью' :
              'Ночь на ' + text(Temporal.PlainDate.from(last.date), { day: 'numeric', month: 'long' })}</p>
          </div>
        </header>
        <div className="sleep-night">
          {last ? <>
            <strong>{duration(last.asleep)}</strong>
            <p>{last.start} — {last.end}</p>
            {staged && <>
              <div className="sleep-phases" aria-hidden="true">
                {known.map(phase => <i key={phase.key} className={'sleep-' + phase.key} style={{ flexGrow: last[phase.key] }} />)}
              </div>
              <ul>{known.map(phase => <li key={phase.key}>
                <i className={'sleep-' + phase.key} />{phase.label}<b>{duration(last[phase.key])}</b>
              </li>)}</ul>
            </>}
          </> : <p>{nights ? 'Здесь появится первая ночь после выгрузки из Apple Health.' : error ? 'Сон недоступен.' : 'Загружаем сон…'}</p>}
        </div>
      </section>
      <section className="money-card sleep-card" aria-label="Динамика сна">
        <header className="sleep-chart-heading">
          <div>
            <h2>Динамика сна</h2>
            {!!shown.length && <p>В среднем {duration(averageSleep(shown))}</p>}
          </div>
          <div className="segments" role="group" aria-label="Период графика сна">
            {periods.map(item => <button key={item.id} type="button" aria-pressed={item.id === period}
              onClick={() => setPeriod(item.id)}>{item.label}</button>)}
          </div>
        </header>
        {shown.length ? <SleepChart bars={period === 'year' ? monthBars(shown, current) : nightBars(shown, current, period === 'week' ? 7 : 30)} /> :
          <p className="sleep-empty">{nights ? 'Записей за этот период нет.' : ''}</p>}
      </section>
    </div>
    {error && <p className="error" role="alert">{error}</p>}
  </section>;
}
