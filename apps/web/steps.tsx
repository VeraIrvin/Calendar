import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, CornerUpLeft } from 'lucide-react';
import type { Temporal } from '@js-temporal/polyfill';
import { activeGoalOn } from '../../packages/domain/goals.js';
import type { StepsGoal } from '../../packages/domain/goals.js';
import { api, ApiError, description } from './api.js';
import { StepTrail } from './step-trail.js';
import './steps.css';

const number = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const plural = new Intl.PluralRules('ru-RU');
const stepLabels: Partial<Record<Intl.LDMLPluralRule, string>> = { one: 'шаг', few: 'шага' };
const stepsLabel = (steps: number) => stepLabels[plural.select(steps)] ?? 'шагов';

export function StepsBlock({ start, current, revision, unauthorized, goToCurrentYear }: {
  start: Temporal.PlainDate; current: Temporal.PlainDate; revision: number; unauthorized: () => void; goToCurrentYear: () => void;
}) {
  const year = start.year;
  const [picked, setPicked] = useState<Temporal.PlainDate | null>(start.equals(current) ? null : start);
  const [preferred, setPreferred] = useState('');
  const [goals, setGoals] = useState<StepsGoal[]>([]);
  const [error, setError] = useState('');
  const day = picked ?? (current.year === year ? current : start.with({ month: 12, day: 31 }));
  const key = day.toString();
  const live = current.year === year;
  const todayKey = current.toString();
  const first = start.with({ month: 1, day: 1 });
  const last = live ? current : start.with({ month: 12, day: 31 });
  const goal = goals.find(item => item.id === preferred) ?? goals.find(item => activeGoalOn(item, key)) ?? goals[0];

  useEffect(() => {
    let pending: AbortController | undefined;
    async function read() {
      if (document.visibilityState === 'hidden') return;
      pending?.abort();
      const controller = new AbortController();
      pending = controller;
      try {
        const result = await api<{ goals: StepsGoal[] }>('/goals/steps?year=' + year, 'GET', undefined, controller.signal);
        if (!controller.signal.aborted) {
          setGoals(result.goals);
          setError('');
        }
      } catch (failure) {
        if (controller.signal.aborted) return;
        if (failure instanceof ApiError && failure.status === 401) unauthorized();
        else setError(description(failure));
      }
    }
    void read();
    const timer = live ? window.setInterval(read, 30_000) : undefined;
    document.addEventListener('visibilitychange', read);
    return () => {
      pending?.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', read);
    };
  }, [year, revision, live, todayKey, unauthorized]);

  function move(direction: number) {
    const next = day.add({ days: direction });
    setPicked(next.equals(current) ? null : next);
  }

  if (!goal) return error ? <p className="steps-block error" role="alert">{error}</p> : null;
  const steps = goal.days[key];
  const amount = steps ?? 0;
  const target = activeGoalOn(goal, key) ? Number(goal.targets.findLast(item => item.from <= key)?.amount ?? 0) : 0;
  const progress = target ? Math.min(1, amount / target) : 0;

  return <section className="steps-block" aria-label="Шаги">
    <div className="steps-inset">
      {goals.length > 1 && <label className="steps-goal">Цель по шагам
        <select value={goal.id} onChange={event => setPreferred(event.target.value)}>
          {goals.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
        </select>
      </label>}
    </div>
    <div className="steps-stage">
      <button type="button" className="icon nav" aria-label="Предыдущий день шагов" disabled={day.equals(first)}
        onClick={() => move(-1)}><ChevronLeft size={20} /></button>
      <div className="steps-scene">
        <div className="steps-totals" aria-live="polite">
          <h2 className="steps-daily" aria-label={target ? `Пройдено ${number.format(amount)} из ${number.format(target)} шагов` : undefined}>
            <strong>{number.format(amount)}</strong>
            <span>{target ? '/ ' + number.format(target) + ' ' + stepsLabel(target) : stepsLabel(amount)}</span>
          </h2>
          <p className="steps-annual">За год <strong>{number.format(goal.annual)} {stepsLabel(goal.annual)}</strong></p>
        </div>
        <StepTrail progress={progress} />
        <div className="steps-date-controls">
          <time className="steps-date" dateTime={key}>
            {day.toLocaleString('ru-RU', { day: 'numeric', month: 'long' })}
          </time>
          <div className="steps-date-year">
            {!day.equals(current) && <button type="button" className="icon steps-back-current"
              aria-label="Вернуться к текущему дню" title="Вернуться к текущему дню" onClick={() => {
                if (live) setPicked(null);
                else goToCurrentYear();
              }}><CornerUpLeft size={17} aria-hidden="true" /></button>}
            <span>{year}</span>
          </div>
        </div>
      </div>
      <button type="button" className="icon nav" aria-label="Следующий день шагов" disabled={key >= last.toString()}
        onClick={() => move(1)}><ChevronRight size={20} /></button>
    </div>
    <div className="steps-inset">
      {steps !== undefined && !target && <p className="steps-note">Дневная норма не задана.</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  </section>;
}
