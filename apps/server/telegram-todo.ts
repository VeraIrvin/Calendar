import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { transaction } from './db.js';
import { readTodos } from './todo.js';
import { secureOrigin } from './telegram-tracker.js';
import type { Answer, Button } from './telegram-calendar.js';

export type TodoAction = { kind: 'todo'; ids: string[] };

/** Telegram opens Mini Apps only over HTTPS, so there is no link in local runs. */
export function todoUrl() {
  const origin = secureOrigin();
  return origin && origin + '/calendar/todo';
}
function openButton(): Button[][] {
  const url = todoUrl();
  return url ? [[{ text: '📝 Открыть список', web_app: { url } }]] : [];
}

export async function showTodos(): Promise<Answer> {
  const open = (await readTodos()).filter(item => !item.doneAt);
  const shown = open.slice(0, 15);
  const lines = shown.map(item => '• ' + item.title);
  if (open.length > shown.length) lines.push(`И ещё: ${open.length - shown.length}.`);
  return { text: lines.length ? 'В списке дел:\n' + lines.join('\n') : 'В списке дел пусто.', keyboard: openButton() };
}

/** Saves at once, even from a voice message: the answer shows what was written and one tap takes it back. */
export function addTodos(update: number, titles: string[]): Promise<Answer> {
  return transaction(async client => {
    const items = titles.map(title => ({ id: randomUUID(), title }));
    const result: Answer = {
      text: items.length === 1 ? `Записала в список: ${items[0].title}.` : 'Записала в список:\n' + items.map(item => '• ' + item.title).join('\n'),
      keyboard: [...openButton(), [{ text: 'Отменить действие', callback_data: 'undo:' + update }]],
    };
    const action: TodoAction = { kind: 'todo', ids: items.map(item => item.id) };
    const { rowCount } = await client.query(`
      INSERT INTO planner_telegram_command (update_id,action,state,result) VALUES ($1,$2,'saved',$3) ON CONFLICT DO NOTHING
    `, [update, action, result]);
    if (!rowCount) return { text: 'Эта команда уже обработана.' };
    // The first item named stays on top, as in the message.
    for (const [index, { id, title }] of items.entries()) {
      await client.query("INSERT INTO planner_todo(id, title, created_at) VALUES ($1,$2, now() - $3 * interval '1 millisecond')", [id, title, index]);
    }
    return result;
  });
}

export async function undoTodos(client: PoolClient, action: TodoAction) {
  await client.query('DELETE FROM planner_todo WHERE id = ANY($1::uuid[])', [action.ids]);
}
