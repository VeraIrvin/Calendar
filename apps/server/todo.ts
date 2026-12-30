import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { sortTodos, todoTitle } from '../../packages/domain/todo.js';
import { pool } from './db.js';

const params = z.object({ id: z.uuid() });
const createInput = z.object({ id: z.uuid(), title: todoTitle }).strict();
const updateInput = z.object({ done: z.boolean() }).strict();
type Row = { id: string; title: string; created_at: Date; done_at: Date | null };
const todo = ({ id, title, created_at, done_at }: Row) =>
  ({ id, title, createdAt: created_at.toISOString(), doneAt: done_at?.toISOString() ?? null });

/** The database keeps microseconds, so its order settles items that share a millisecond. */
export async function readTodos() {
  const { rows } = await pool.query<Row>('SELECT id, title, created_at, done_at FROM planner_todo ORDER BY coalesce(done_at, created_at) DESC, id');
  return sortTodos(rows.map(todo));
}

export async function registerTodo(app: FastifyInstance) {
  app.get('/todo', async () => ({ items: await readTodos() }));

  // The page picks the id, so a repeated request does not add the item twice.
  app.post('/todo', async (request, reply) => {
    const input = createInput.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ message: 'Напиши дело, до 200 символов.' });
    await pool.query('INSERT INTO planner_todo(id, title) VALUES ($1,$2) ON CONFLICT DO NOTHING', [input.data.id, input.data.title]);
    return reply.code(204).send();
  });

  app.put('/todo/:id', async (request, reply) => {
    const target = params.safeParse(request.params);
    const input = updateInput.safeParse(request.body);
    if (!target.success || !input.success) return reply.code(400).send({ message: 'Не удалось отметить дело.' });
    const { rowCount } = await pool.query(
      'UPDATE planner_todo SET done_at = CASE WHEN $2 THEN coalesce(done_at, now()) END WHERE id=$1', [target.data.id, input.data.done]);
    return rowCount ? reply.code(204).send() : reply.code(404).send({ message: 'Этого дела уже нет в списке.' });
  });

  app.delete('/todo/:id', async (request, reply) => {
    const target = params.safeParse(request.params);
    if (!target.success) return reply.code(400).send({ message: 'Не удалось удалить дело.' });
    await pool.query('DELETE FROM planner_todo WHERE id=$1', [target.data.id]);
    return reply.code(204).send();
  });
}
