import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { day } from '../../packages/domain/calendar.js';
import { emotionNames, emotionNoteLimit } from '../../packages/domain/emotions.js';
import type { EmotionDay } from '../../packages/domain/emotions.js';
import { goalYear } from '../../packages/domain/goals.js';
import { pool } from './db.js';

const yearQuery = z.object({ year: z.string().regex(/^\d{4}$/).transform(Number).pipe(goalYear) }).strict();
const dateParam = z.object({ date: day.refine(date => goalYear.safeParse(Number(date.slice(0, 4))).success) });
const dayWrite = z.object({
  version: z.number().int().min(0).max(2147483646),
  emotions: z.array(z.string().refine(name => emotionNames.has(name))).max(emotionNames.size)
    .refine(items => new Set(items).size === items.length),
  // Pages opened before notes existed do not send one, so the stored note stays.
  note: z.string().trim().max(emotionNoteLimit).refine(text => !text.includes('\0')).optional(),
}).strict();
const columns = `to_char(recorded_on, 'YYYY-MM-DD') AS date, emotions, note, version`;

export async function registerEmotions(app: FastifyInstance) {
  app.get('/emotions', async (request, reply) => {
    const input = yearQuery.safeParse(request.query);
    if (!input.success) return reply.code(400).send({ message: 'Выбери год.' });
    const year = input.data.year;
    const { rows } = await pool.query<EmotionDay>(`
      SELECT ${columns} FROM planner_emotion_day
      WHERE recorded_on BETWEEN $1 AND $2 ORDER BY recorded_on
    `, [year + '-01-01', year + '-12-31']);
    return { days: rows };
  });

  app.put('/emotions/:date', async (request, reply) => {
    const params = dateParam.safeParse(request.params);
    const input = dayWrite.safeParse(request.body);
    if (!params.success || !input.success) return reply.code(400).send({ message: 'Проверь дату, эмоции и заметку.' });
    const { date } = params.data;
    const { version, emotions, note = null } = input.data;
    const { rows: [saved] } = version === 0 ?
      await pool.query<EmotionDay>(`
        INSERT INTO planner_emotion_day(recorded_on, emotions, note, version) VALUES ($1,$2,coalesce($3,''),1)
        ON CONFLICT DO NOTHING RETURNING ${columns}
      `, [date, emotions, note]) :
      await pool.query<EmotionDay>(`
        UPDATE planner_emotion_day SET emotions=$2, note=coalesce($4,note), version=version+1
        WHERE recorded_on=$1 AND version=$3 RETURNING ${columns}
      `, [date, emotions, version, note]);
    return saved ?? reply.code(409).send({ message: 'Эмоции за этот день уже изменились. Открой день заново.' });
  });
}
