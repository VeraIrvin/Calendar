import { useEffect, useState } from 'react';
import { ChevronRight, Settings, X } from 'lucide-react';
import type { Goal } from '../../packages/domain/goals.js';
import { api, ApiError, description } from './api.js';
import { Dialog } from './dialog.js';
import { HealthSyncDialog } from './health-sync.js';
import { CalendarSettingsDialog } from './calendar-settings.js';

export function SettingsButton({ unauthorized, calendarChanged }: {
  unauthorized: () => void; calendarChanged?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return <>
    <button type="button" className="icon section-link" aria-label="Настройки" title="Настройки"
      aria-haspopup="dialog" onClick={() => setOpen(true)}><Settings size={17} aria-hidden="true" /></button>
    {open && (calendarChanged
      ? <CalendarSettingsDialog close={close} changed={calendarChanged} unauthorized={unauthorized} />
      : <SettingsDialog close={close} unauthorized={unauthorized} />)}
  </>;
}

function SettingsDialog({ close, unauthorized }: { close: () => void; unauthorized: () => void }) {
  const [goals, setGoals] = useState<Goal[]>();
  const [selected, setSelected] = useState('');
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    void api<{ goals: Goal[] }>('/goals/catalog', 'GET', undefined, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      setGoals(result.goals.filter(goal => goal.kind === 'daily'));
      setError('');
    }).catch(failure => {
      if (controller.signal.aborted) return;
      if (failure instanceof ApiError && failure.status === 401) unauthorized();
      else setError(description(failure));
    });
    return () => controller.abort();
  }, [revision, unauthorized]);

  const goal = goals?.find(item => item.id === selected);
  if (goal) return <HealthSyncDialog goal={goal} close={close} unauthorized={unauthorized}
    changed={() => setRevision(value => value + 1)} />;

  return <Dialog close={close}>
    <div className="dialog-heading">
      <h2 id="dialog-title">Настройки</h2>
      <button type="button" className="icon" aria-label="Закрыть" onClick={close}><X size={19} aria-hidden="true" /></button>
    </div>
    <div className="editor settings-content">
      {error ? <p className="error" role="alert">{error} <button type="button" className="text-button"
        onClick={() => { setError(''); setRevision(value => value + 1); }}>Повторить</button></p> : null}
      {!goals && !error && <p role="status">Загружаем настройки…</p>}
      {goals?.length === 0 && <p>Чтобы подключить Apple Health, создай цель типа «Шаги» в трекере.</p>}
      {goals?.map(item => <button key={item.id} type="button" className="secondary settings-health"
        onClick={() => setSelected(item.id)}>
        <span><strong>Apple Health</strong><small>{item.title} · {item.health ? 'Подключено' : 'Подключить шаги'}</small></span>
        <ChevronRight size={17} aria-hidden="true" />
      </button>)}
    </div>
  </Dialog>;
}
