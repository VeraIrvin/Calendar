import { useEffect, useState } from 'react';
import { Pencil, Plus, X } from 'lucide-react';
import { goalKinds } from '../../packages/domain/goals.js';
import type { Goal } from '../../packages/domain/goals.js';
import { api, ApiError, description } from './api.js';
import { Dialog } from './dialog.js';
import { EventMarker } from './editor.js';
import { GoalForm, kindLabels } from './goal-form.js';

export function GoalManager({ initialDate, close, unauthorized, changed }: {
  initialDate: string; close: () => void; unauthorized: () => void; changed: () => void;
}) {
  const [goals, setGoals] = useState<Goal[]>();
  const [error, setError] = useState('');
  const [editor, setEditor] = useState<Goal | 'new'>();
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void api<{ goals: Goal[] }>('/goals/catalog', 'GET', undefined, controller.signal).then(result => {
      if (!controller.signal.aborted) {
        setGoals(result.goals);
        setError('');
      }
    }).catch(failure => {
      if (controller.signal.aborted) return;
      if (failure instanceof ApiError && failure.status === 401) unauthorized();
      else setError(description(failure));
    });
    return () => controller.abort();
  }, [reload, unauthorized]);

  if (editor) return <GoalForm initialDate={initialDate} entry={editor === 'new' ? undefined : editor}
    close={() => setEditor(undefined)} unauthorized={unauthorized} stale={() => setReload(value => value + 1)}
    saved={() => {
      setGoals(undefined);
      setReload(value => value + 1);
      setEditor(undefined);
      changed();
    }} />;

  return <Dialog close={close}>
    <div className="dialog-heading">
      <h2 id="dialog-title">Цели</h2>
      <div className="goal-manager-actions">
        <button type="button" className="icon secondary" aria-label="Новая цель" title="Новая цель"
          onClick={() => setEditor('new')}><Plus size={19} /></button>
        <button type="button" className="icon" aria-label="Закрыть" onClick={close}><X size={19} /></button>
      </div>
    </div>
    <div className="editor goal-manager-list">
      {error ? <p className="error" role="alert">{error} <button type="button" className="text-button"
        onClick={() => { setError(''); setReload(value => value + 1); }}>Повторить</button></p> :
        !goals ? <p role="status">Загружаем цели…</p> : goals.length === 0 && <p>Пока нет целей.</p>}
      {goals && goalKinds.map(kind => {
        const group = goals.filter(goal => goal.kind === kind);
        if (!group.length) return null;
        return <section key={kind}>
          <h3>{kindLabels[kind]}</h3>
          <ul>{group.map(goal => <li key={goal.id}>
            <button type="button" className="text-button goal-manager-row" onClick={() => setEditor(goal)}>
              <EventMarker color={goal.color} emoji={goal.emoji} />
              <span>{goal.title}{goal.stopsOn && <small>Завершение с {goal.stopsOn.split('-').reverse().join('.')}</small>}</span>
              <Pencil size={15} aria-hidden="true" />
            </button>
          </li>)}</ul>
        </section>;
      })}
    </div>
  </Dialog>;
}
