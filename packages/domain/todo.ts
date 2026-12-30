import { z } from 'zod';

export const todoTitle = z.string().trim().min(1).max(200).refine(text => !text.includes('\0'));
export type Todo = { id: string; title: string; createdAt: string; doneAt: string | null };

/** Open items first, newest on top. Finished ones go below, the latest finished first. */
export const sortTodos = (items: Todo[]) => [...items].sort((a, b) =>
  Number(!!a.doneAt) - Number(!!b.doneAt) ||
  (b.doneAt ?? b.createdAt).localeCompare(a.doneAt ?? a.createdAt) || a.id.localeCompare(b.id));
