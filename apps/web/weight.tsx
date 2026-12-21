import { useEffect, useRef, useState } from 'react';
import { Scale } from 'lucide-react';
import { Temporal } from '@js-temporal/polyfill';
import { api, ApiError, description } from './api.js';
import { TrackerYearNav } from './year-grid.js';
import './weight.css';

type WeightDay = { date: string; kilograms: number };
type WeightResult = { today: { date: string; kilograms: number | null }; days: WeightDay[] };
const format = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 1, maximumFractionDigits: 2 });
const monthLabels = ['Янв', 'Фев', 'Мар', 'Апр', 'Май', 'Июн', 'Июл', 'Авг', 'Сен', 'Окт', 'Ноя', 'Дек'];

function WeightChart({ year, days }: { year: number; days: WeightDay[] }) {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const node = canvas.current;
    const context = node?.getContext('2d');
    if (!node || !context) return;

    const first = Temporal.PlainDate.from({ year, month: 1, day: 1 });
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
      const x = (day: number) => left + day * (right - left) / (first.daysInYear - 1);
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
      monthLabels.forEach((label, index) => {
        if (width < 490 && index % 2 !== 0) return;
        const middle = first.with({ month: index + 1, day: 15 });
        context.fillText(label, x(first.until(middle).days), height - 12);
      });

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
  }, [year, days]);

  return <canvas className="weight-chart" ref={canvas} role="img"
    aria-label={`Динамика веса за ${year} год. ${days.length} замеров по дням. От ${format.format(Math.min(...days.map(day => day.kilograms)))} до ${format.format(Math.max(...days.map(day => day.kilograms)))} кг.`} />;
}

export function WeightBlock({ initialYear, current, unauthorized }: {
  initialYear: number; current: Temporal.PlainDate; unauthorized: () => void;
}) {
  const [year, setYear] = useState(initialYear);
  const [accepted, setAccepted] = useState<{ year: number; data: WeightResult }>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const currentKey = current.toString();

  useEffect(() => {
    let pending: AbortController | undefined;
    async function read() {
      if (document.visibilityState === 'hidden') return;
      pending?.abort();
      const controller = new AbortController();
      pending = controller;
      try {
        const data = await api<WeightResult>('/weight?year=' + year, 'GET', undefined, controller.signal);
        if (!controller.signal.aborted) {
          setAccepted({ year, data });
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

  const today = accepted?.data.today.date === currentKey ? accepted.data.today.kilograms : null;
  const days = accepted?.year === year ? accepted.data.days : undefined;

  return <section className="money-block weight-block" aria-labelledby="weight-heading">
    <div className="money-cards">
      <section className="money-card weight-card">
        <header className="weight-heading">
          <span className="weight-icon"><Scale size={20} aria-hidden="true" /></span>
          <div>
            <h2 id="weight-heading">Вес</h2>
            <p>{current.toLocaleString('ru-RU', { day: 'numeric', month: 'long' })}</p>
          </div>
        </header>
        <div className="weight-display">
          <div className="weight-scale">
            <div className="weight-screen" role="img" aria-label={today === null ? 'Сегодня замеров нет' : `Сегодня ${format.format(today)} кг`}>
              <strong>{today === null ? '—' : format.format(today)}</strong><small>кг</small>
            </div>
          </div>
        </div>
      </section>
      <section className="money-card weight-card" aria-label="Динамика веса">
        <header className="weight-chart-heading">
          <h2>Динамика веса</h2>
          <TrackerYearNav year={year} label="Вес" move={direction => { setError(''); setYear(value => value + direction); }} />
        </header>
        {days?.length ? <WeightChart year={year} days={days} /> :
          <p className="weight-empty">{days ? 'За этот год пока нет замеров.' : error ? 'График недоступен.' : 'Загружаем замеры…'}</p>}
      </section>
    </div>
    {error && <p className="error" role="alert">{error} <button type="button" className="text-button"
      onClick={() => { setError(''); setRetry(value => value + 1); }}>Повторить</button></p>}
  </section>;
}
