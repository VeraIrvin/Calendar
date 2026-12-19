import { Pool } from 'pg';
import type { PoolClient } from 'pg';

export const pool = new Pool({
  host: process.env.PLANNER_DB_HOST ?? '127.0.0.1',
  port: Number(process.env.PLANNER_DB_PORT ?? 55432),
  database: process.env.PLANNER_DB_NAME ?? 'planner',
  user: process.env.PLANNER_DB_USER ?? 'planner',
  password: process.env.PLANNER_DB_PASSWORD,
  max: 5,
  connectionTimeoutMillis: 5000,
});

export async function transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

const migrations = [`
  CREATE TABLE planner_owner (
    id integer PRIMARY KEY CHECK (id = 1),
    username text UNIQUE NOT NULL,
    password_hash text NOT NULL
  );
  CREATE TABLE planner_session (
    digest text PRIMARY KEY,
    owner_id integer NOT NULL REFERENCES planner_owner ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
  );
  CREATE INDEX planner_session_expiry_idx ON planner_session(expires_at);
  CREATE TABLE planner_event (
    id uuid PRIMARY KEY,
    title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
    kind text NOT NULL CHECK (kind IN ('timed', 'note', 'period')),
    starts_on date NOT NULL,
    ends_on date NOT NULL CHECK (ends_on >= starts_on),
    starts_at timestamptz,
    ends_at timestamptz,
    color text NOT NULL CHECK (color IN ('violet', 'rose', 'green', 'blue', 'amber')),
    notes text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 2000),
    version integer NOT NULL DEFAULT 1,
    CHECK (
      (kind = 'timed' AND starts_at IS NOT NULL AND ends_at > starts_at AND ends_at IS NOT NULL)
      OR (kind IN ('note','period') AND starts_at IS NULL AND ends_at IS NULL)
    ),
    CHECK (kind <> 'note' OR ends_on = starts_on)
  );
  CREATE INDEX planner_event_dates_idx ON planner_event USING gist(daterange(starts_on, ends_on, '[]'));
`];

export async function migrate() {
  await transaction(async client => {
    await client.query('SELECT pg_advisory_xact_lock(58419721)');
    await client.query('CREATE TABLE IF NOT EXISTS planner_migration (id integer PRIMARY KEY)');
    const { rows } = await client.query<{ id: number }>('SELECT id FROM planner_migration ORDER BY id');
    for (const [index, migration] of migrations.entries()) {
      if (rows.some(row => row.id === index + 1)) continue;
      await client.query(migration);
      await client.query('INSERT INTO planner_migration(id) VALUES ($1)', [index + 1]);
    }
  });
}
