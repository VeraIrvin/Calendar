import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ListTodo, Plus, X } from 'lucide-react';
import { sortTodos } from '../../packages/domain/todo.js';
import type { Todo } from '../../packages/domain/todo.js';
import { api, ApiError, description } from './api.js';
import { Dialog } from './dialog.js';
import './todo.css';

export function TodoButton({ unauthorized }: { unauthorized: () => void }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="icon section-link" aria-label="Список дел" title="Список дел"
      aria-haspopup="dialog" onClick={() => setOpen(true)}><ListTodo size={17} aria-hidden="true" /></button>
    {open && <Dialog close={() => setOpen(false)}>
      <div className="dialog-heading">
        <h2 id="dialog-title">Список дел</h2>
        <button type="button" className="icon" aria-label="Закрыть" onClick={() => setOpen(false)}><X size={19} aria-hidden="true" /></button>
      </div>
      <TodoList unauthorized={unauthorized} />
    </Dialog>}
  </>;
}

export function TodoList({ unauthorized, onDone }: { unauthorized: () => void; onDone?: () => void }) {
  const [items, setItems] = useState<Todo[]>();
  const [title, setTitle] = useState('');
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  // Changes are sent one by one, and a list read before the latest change is ignored.
  const queue = useRef(Promise.resolve());
  const pending = useRef(0);
  const changes = useRef(0);

  useEffect(() => {
    const controller = new AbortController();
    async function read() {
      if (pending.current) return;
      const seen = changes.current;
      try {
        const result = await api<{ items: Todo[] }>('/todo', 'GET', undefined, controller.signal);
        if (controller.signal.aborted || seen !== changes.current) return;
        setItems(result.items);
      } catch (failure) {
        if (controller.signal.aborted) return;
        if (failure instanceof ApiError && failure.status === 401) unauthorized();
        else setError(description(failure));
      }
    }
    void read();
    const refresh = () => { if (document.visibilityState === 'visible') void read(); };
    const timer = window.setInterval(refresh, 30_000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [reload, unauthorized]);

  function change(update: (items: Todo[]) => Todo[], path: string, method: string, body?: unknown, failed?: () => void) {
    setItems(current => sortTodos(update(current ?? [])));
    setError('');
    changes.current += 1;
    pending.current += 1;
    queue.current = queue.current.then(async () => {
      let failure: unknown;
      try { await api(path, method, body); } catch (caught) { failure = caught; }
      pending.current -= 1;
      if (!failure) return;
      if (failure instanceof ApiError && failure.status === 401) return unauthorized();
      failed?.();
      setError(description(failure));
      setReload(value => value + 1);
    });
  }

  function add(event: FormEvent) {
    event.preventDefault();
    const text = title.trim();
    input.current?.focus();
    if (!text) return;
    const id = crypto.randomUUID();
    setTitle('');
    change(list => [...list, { id, title: text, createdAt: new Date().toISOString(), doneAt: null }],
      '/todo', 'POST', { id, title: text }, () => setTitle(current => current || text));
  }

  function toggle({ id, doneAt }: Todo) {
    const done = !doneAt;
    change(list => list.map(item => item.id === id ? { ...item, doneAt: done ? new Date().toISOString() : null } : item),
      '/todo/' + id, 'PUT', { done });
    if (done) onDone?.();
  }

  return <div className="todo">
    <form className="todo-form" onSubmit={add}>
      <input ref={input} value={title} maxLength={200} aria-label="Новое дело" placeholder="Что не забыть?" enterKeyHint="done"
        autoComplete="off" disabled={!items} onChange={event => setTitle(event.target.value)} />
      <button className="primary" aria-label="Добавить" title="Добавить" disabled={!items}><Plus size={19} aria-hidden="true" /></button>
    </form>
    {error && <p className="error" role="alert">{error} {!items && <button type="button" className="text-button"
      onClick={() => { setError(''); setReload(value => value + 1); }}>Повторить</button>}</p>}
    {!items && !error && <p className="todo-empty" role="status">Загружаем список…</p>}
    {items?.length === 0 && <p className="todo-empty">Пока пусто</p>}
    {!!items?.length && <ul className="todo-list">{items.map(item => <li key={item.id} className={item.doneAt ? 'done' : undefined}>
      <label><input type="checkbox" checked={!!item.doneAt} onChange={() => toggle(item)} /><span>{item.title}</span></label>
      {item.doneAt && <button type="button" className="icon" aria-label={`Удалить «${item.title}»`} title="Удалить"
        onClick={() => change(list => list.filter(other => other.id !== item.id), '/todo/' + item.id, 'DELETE')}><X size={16} aria-hidden="true" /></button>}
    </li>)}</ul>}
  </div>;
}
