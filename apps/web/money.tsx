import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { ChevronLeft, ChevronRight, CornerUpLeft, Mountain, PiggyBank } from 'lucide-react';
import { Temporal } from '@js-temporal/polyfill';
import { activeGoalOn } from '../../packages/domain/goals.js';
import type { MoneyGoal, SavingsMonth } from '../../packages/domain/goals.js';
import { api, ApiError, description } from './api.js';
import { cap, monthLabel } from './calendar-header.js';
import './money.css';

const amountFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const monthFormat = new Intl.DateTimeFormat('ru-RU', { month: 'long', timeZone: 'UTC' });
const flags = ['#169b77', '#39a298', '#5b7ecb', '#8166dd', '#9559c1', '#367fbf', '#138dc0', '#1d9e91', '#d28455', '#df6a72', '#dd5384', '#e3b940'];
const quickAmounts = [100, 1000, 10000];
const confetti = [
  [-88,-36], [-68,-71], [-43,-96], [-13,-75], [24,-94], [51,-76], [82,-50],
  [88,10], [64,42], [29,55], [-41,51], [-76,26],
];
type MoneyChange = { id: string; goal: string; month: string; previous: number; amount: number };

const monthName = (month: string) => cap(monthFormat.format(new Date(month + '-01T00:00:00Z')));
const rubles = (value: number, unit: string) => amountFormat.format(value) + '\u00a0' + unit;
const percent = (stats: { amount: number; target: number | null }) => stats.target ? stats.amount * 100 / stats.target : null;
const percentLabel = (value: number) => amountFormat.format(Math.round(value * 10) / 10) + '%';
const fill = (stats: { amount: number; target: number | null }) => Math.max(0, Math.min(100, percent(stats) ?? 0));
const readMoney = (year: string, signal?: AbortSignal) =>
  api<{ money: MoneyGoal[] }>('/goals?month=' + year + '-01', 'GET', undefined, signal);

function point(value: number) {
  const x = .07 + .85 * value;
  const y = .86 - .68 * (.53 * value + .47 * value * value) +
    .023 * Math.sin(value * 4 * Math.PI) * Math.sin(value * Math.PI);
  return { x, y };
}

function location(value: number): CSSProperties {
  const { x, y } = point(value);
  return { left: (x * 100) + '%', top: (y * 100) + '%' };
}

function MountainTrail({ progress }: { progress: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const node = canvas.current;
    const context = node?.getContext('2d');
    if (!node || !context) return;
    function draw() {
      if (!node || !context) return;
      const { width, height } = node.getBoundingClientRect();
      const scale = window.devicePixelRatio || 1;
      node.width = Math.round(width * scale);
      node.height = Math.round(height * scale);
      context.scale(scale, scale);
      context.beginPath();
      for (let index = 0; index <= 100; index++) {
        const { x, y } = point(index / 100);
        if (!index) context.moveTo(x * width, y * height);
        else context.lineTo(x * width, y * height);
      }
      context.lineCap = 'round';
      context.lineWidth = width < 600 ? 6 : 10;
      context.strokeStyle = '#dce7f3';
      context.stroke();
      context.setLineDash(width < 600 ? [3, 5] : [5, 6]);
      context.lineWidth = width < 600 ? 1.5 : 2;
      context.strokeStyle = '#fff';
      context.stroke();
      if (progress > 0) {
        context.beginPath();
        const segments = Math.ceil(progress * 100);
        for (let index = 0; index <= segments; index++) {
          const { x, y } = point(progress * index / segments);
          if (!index) context.moveTo(x * width, y * height);
          else context.lineTo(x * width, y * height);
        }
        context.setLineDash([]);
        context.lineWidth = width < 600 ? 3.5 : 6;
        context.strokeStyle = '#238e76';
        context.stroke();
      }
    }
    const observer = new ResizeObserver(draw);
    observer.observe(node);
    draw();
    return () => observer.disconnect();
  }, [progress]);
  return <canvas ref={canvas} className="money-trail" aria-hidden="true" />;
}

function SavingsMountain({ goal, year, currentMonth, unit }: { goal: MoneyGoal; year: string; currentMonth: string; unit: string }) {
  const annual = percent(goal);
  const position = fill(goal) / 100;
  return <section className="money-mountain" aria-label="Годовой путь накоплений">
    <MountainTrail progress={position} />
    <div className="money-mountain-badge" title={goal.target ? rubles(goal.amount, unit) + ' из ' + rubles(goal.target, unit) : undefined}>
      <Mountain size={17} aria-hidden="true" />
      {annual === null ? rubles(goal.amount, unit) + ' за год' : percentLabel(annual) + ' пути'}
    </div>
    <span className="money-summit">{year}</span>
    {goal.months.map((item, index) => {
      const current = item.month === currentMonth;
      const label = monthName(item.month);
      return <div key={item.month} className={'money-stop ' + (index % 2 && index < 11 ? 'money-stop-above' : 'money-stop-below')}
        data-current={current || undefined}
        data-month={item.month.slice(5)}
        style={{ ...location((index + 1) / 12), '--flag': flags[index] } as CSSProperties}>
        <span className="money-flag" aria-hidden="true" />
        <span className="money-stop-pin" aria-hidden="true" />
        <span className="money-stop-label">{label}</span>
      </div>;
    })}
    {goal.target && <span className="money-hiker" style={location(position)} role="img"
      aria-label={`Накоплено ${rubles(goal.amount, unit)} из ${rubles(goal.target, unit)}`}>
      <i /><b /><em />
    </span>}
  </section>;
}

function SavingsJar({ stats, unit, month, closed, disabled, busy, change, add, move, backToCurrent }: {
  stats: SavingsMonth; unit: string; month: Temporal.PlainDate; closed: boolean; disabled: boolean;
  busy: boolean; change?: MoneyChange; add: (value: number) => void; move: (direction: number) => void;
  backToCurrent?: () => void;
}) {
  const progress = percent(stats);
  const current = rubles(stats.amount, unit);
  const target = stats.target === null ? null : rubles(stats.target, unit);
  const style = { '--jar-fill': fill(stats) + '%' } as CSSProperties;
  const motion = change && stats.amount !== change.previous ? change : undefined;
  const funded = stats.target !== null && stats.amount >= stats.target;
  const celebrate = !!(funded && motion && motion.amount > 0 && stats.target !== null && motion.previous < stats.target);
  const [adjusting, setAdjusting] = useState(false);
  const [pressed, setPressed] = useState<number>();
  const [count, setCount] = useState(stats.amount);
  const visibleCount = useRef(stats.amount);
  const motionId = motion?.id;

  useEffect(() => {
    const from = visibleCount.current;
    if (!motionId || from === stats.amount || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      visibleCount.current = stats.amount;
      setCount(stats.amount);
      return;
    }

    let frame: number;
    const started = performance.now() + 180;
    function tick(now: number) {
      const progress = Math.max(0, Math.min(1, (now - started) / 520));
      const eased = 1 - (1 - progress) ** 3;
      const value = progress === 1 ? stats.amount : Math.round((from + (stats.amount - from) * eased) * 100) / 100;
      visibleCount.current = value;
      setCount(value);
      if (progress < 1) frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [motionId, stats.amount]);

  // A tap is too short for :active alone, so the button stays green for a moment.
  useEffect(() => {
    if (pressed === undefined || busy) return;
    const timer = window.setTimeout(() => setPressed(undefined), 350);
    return () => window.clearTimeout(timer);
  }, [pressed, busy]);

  const shown = motion ? count : stats.amount;
  const shownProgress = percent({ amount: shown, target: stats.target });
  function amountButton(value: number) {
    return <button key={value} type="button" disabled={disabled || busy} data-pressed={pressed === value || undefined}
      onClick={() => { setPressed(value); add(value); }}>
      {value < 0 ? '−' : '+'}{rubles(Math.abs(value), unit)}
      {motion?.amount === value && <i key={motion.id} className="money-button-ring" aria-hidden="true" />}
    </button>;
  }

  return <section className="money-card money-jar-card" aria-label="Накопления за месяц">
    <header className="money-card-heading">
      <div className="money-card-controls">
        <button type="button" className="money-card-icon" aria-label={closed ? 'Корректировка накоплений' : 'Кнопки списания'}
          title={closed ? 'Корректировка накоплений' : 'Кнопки списания'}
          aria-expanded={adjusting} aria-controls={closed ? 'money-deposit-buttons money-withdrawal-buttons' : 'money-withdrawal-buttons'}
          onClick={() => setAdjusting(value => !value)}><PiggyBank size={20} aria-hidden="true" /></button>
        {backToCurrent && <button type="button" className="money-card-icon money-back-current"
          aria-label="Вернуться к текущему месяцу" title="Вернуться к текущему месяцу"
          onClick={backToCurrent}><CornerUpLeft size={17} aria-hidden="true" /></button>}
      </div>
      <div>
        <h2>Накопления</h2>
        <p>{monthLabel(month)}</p>
      </div>
      <strong className="money-jar-percent" aria-label={progress === null ? 'Месячная норма не задана' : percentLabel(progress) + ' от месячной нормы'}>
        {shownProgress === null ? '—' : percentLabel(shownProgress)}
      </strong>
    </header>
    <div className="money-jar-display">
      <button type="button" className="icon nav" aria-label="Предыдущий месяц" disabled={month.month === 1}
        onClick={() => move(-1)}><ChevronLeft size={20} /></button>
      <div className="money-jar" style={style}>
        <div className="money-jar-lid" aria-hidden="true" />
        {motion && motion.amount > 0 && <div key={motion.id} className="money-deposit" aria-hidden="true">
          {[0, 1, 2].map(index => <span className="money-drop-coin" key={index}
            style={{ '--drop-delay': index * 75 + 'ms', '--drift': (index - 1) * 10 + 'px' } as CSSProperties}>₽</span>)}
          {celebrate && <div className="money-confetti">
            {confetti.map(([x, y], index) => <i key={index} style={{
              '--burst-x': x + 'px', '--burst-y': y + 'px', '--burst-color': flags[index], '--spin': (index % 2 ? '-' : '') + '155deg',
            } as CSSProperties} />)}
          </div>}
        </div>}
        <div className="money-jar-glass">
          <div className="money-jar-liquid" aria-hidden="true">
            {motion && fill(stats) > 0 && <span key={motion.id} className="money-liquid-ripple" />}
          </div>
          <div className="money-jar-glint" aria-hidden="true" />
          {stats.amount > 0 && <div className="money-jar-coins" aria-hidden="true">
            {Array.from({ length: Math.min(8, 2 + Math.floor(fill(stats) / 13)) }, (_, index) => <i key={index} />)}
          </div>}
          <div className="money-jar-label"><strong>{rubles(shown, unit)}</strong><span>{target ? 'из ' + target : 'Без нормы'}</span></div>
        </div>
        {funded && <span className={'money-funded' + (celebrate ? ' money-funded-pop' : '')} role="status">Норма выполнена</span>}
      </div>
      <button type="button" className="icon nav" aria-label="Следующий месяц" disabled={month.month === 12}
        onClick={() => move(1)}><ChevronRight size={20} /></button>
    </div>
    <div className="money-bar money-jar-progress" role="progressbar" aria-label="Наполнение банки" aria-valuenow={fill(stats)}
      aria-valuetext={target ? current + ' из ' + target : current} style={style}><span /></div>
    <div className="money-jar-caption">
      <span><strong>{rubles(shown, unit)}</strong>{target && <> из {target}</>}</span>
      {target && <span>{target} / месяц</span>}
    </div>
    <div className="money-quick-add" id="money-deposit-buttons" hidden={closed && !adjusting} aria-label="Пополнить накопления">
      {quickAmounts.map(amountButton)}
    </div>
    <div className="money-quick-add money-quick-withdraw" id="money-withdrawal-buttons" hidden={!adjusting} aria-label="Уменьшить накопления">
      {quickAmounts.map(value => amountButton(-value))}
    </div>
  </section>;
}

function MonthlySavings({ months, month, unit }: { months: SavingsMonth[]; month: string; unit: string }) {
  return <section className="money-card money-month-card" aria-label="Накопления по месяцам">
    <h2>По месяцам</h2>
    <ul className="money-months">
      {months.map(item => {
        const label = monthName(item.month);
        const progress = percent(item);
        return <li key={item.month} data-current={item.month === month || undefined}>
          <div><span>{label}</span><small>{rubles(item.amount, unit)}</small></div>
          <div className="money-bar" role="progressbar" aria-label={label} aria-valuenow={fill(item)}
            aria-valuetext={item.target && progress !== null ? rubles(item.amount, unit) + ' из ' + rubles(item.target, unit) + ', ' + percentLabel(progress)
              : rubles(item.amount, unit) + ', без нормы'} style={{ '--jar-fill': fill(item) + '%' } as CSSProperties}><span /></div>
        </li>;
      })}
    </ul>
  </section>;
}

export function MoneyBlock({ start, current, revision, unauthorized, goToCurrentYear }: {
  start: Temporal.PlainDate; current: Temporal.PlainDate; revision: number; unauthorized: () => void; goToCurrentYear: () => void;
}) {
  const [selected, setSelected] = useState(() => start.with({ day: 1 }));
  const year = String(start.year);
  const month = selected.toString().slice(0, 7);
  const currentMonth = current.toString().slice(0, 7);
  const closed = month < currentMonth;
  const [data, setData] = useState<{ year: string; goals: MoneyGoal[] }>();
  const [preferred, setPreferred] = useState('');
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [writeError, setWriteError] = useState('');
  const [change, setChange] = useState<MoneyChange>();
  const pending = useRef<{ key: string; id: string } | undefined>(undefined);
  const saving = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    void readMoney(year, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setData({ year, goals: result.money });
      setLoadError('');
    }).catch(failure => {
      if (controller.signal.aborted) return;
      if (failure instanceof ApiError && failure.status === 401) unauthorized();
      else setLoadError(description(failure));
    });
    return () => controller.abort();
  }, [year, revision, unauthorized]);

  const goals = data?.year === year ? data.goals : [];
  const goal = goals.find(item => item.id === preferred) ?? goals.find(item => /кредит/iu.test(item.title)) ?? goals[0];
  const stats = goal?.months.find(item => item.month === month);
  const shownChange = change?.goal === goal?.id && change?.month === month ? change : undefined;
  const last = selected.with({ day: selected.daysInMonth }).toString();
  const first = selected.toString();
  let date = currentMonth === month ? current.toString() : closed ? last : first;
  if (month > currentMonth && goal && date < goal.startsOn) date = goal.startsOn;
  const canRecord = !!goal && (closed || date <= last && activeGoalOn(goal, date));

  useEffect(() => {
    setChange(undefined);
  }, [goal?.id, month]);

  async function add(amount: number) {
    if (!goal || !stats || saving.current || !canRecord) return;
    const key = [goal.id, date, amount].join(':');
    if (pending.current?.key !== key) pending.current = { key, id: crypto.randomUUID() };
    saving.current = true;
    setBusy(true);
    setWriteError('');
    try {
      await api('/goals/' + goal.id + '/activity', 'POST', {
        id: pending.current.id,
        correction: closed ? true : undefined,
        activity: { kind: 'entries', date, amount: String(amount) },
      });
      const { money } = await readMoney(year);
      setData(current => current?.year === year ? { year, goals: money } : current);
      setChange({ id: pending.current.id, goal: goal.id, month, previous: stats.amount, amount });
      pending.current = undefined;
      setLoadError('');
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 401) unauthorized();
      else setWriteError(description(failure));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  if (!goal || !stats) return loadError ? <p className="error" role="alert">{loadError}</p> : null;
  const unit = goal.unit || '₽';
  return <section className="money-block" aria-label="Деньги">
    {goals.length > 1 && <label className="money-goal-picker">Цель
      <select value={goal.id} onChange={event => { setPreferred(event.target.value); setWriteError(''); }}>
        {goals.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
      </select>
    </label>}
    <SavingsMountain goal={goal} year={year} currentMonth={currentMonth} unit={unit} />
    <div className="money-cards">
      <SavingsJar key={goal.id + month + closed} stats={stats} unit={unit} month={selected} closed={closed} disabled={!canRecord}
        busy={busy} change={shownChange} add={value => void add(value)}
        move={direction => setSelected(value => value.add({ months: direction }))}
        backToCurrent={month === currentMonth ? undefined : () => {
          if (start.year === current.year) setSelected(current.with({ day: 1 }));
          else goToCurrentYear();
        }} />
      <MonthlySavings months={goal.months} month={currentMonth} unit={unit} />
    </div>
    {(writeError || loadError) && <p className="error" role="alert">{writeError || loadError}</p>}
  </section>;
}
