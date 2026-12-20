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
`, `
  CREATE TABLE planner_series (
    id uuid PRIMARY KEY,
    color text NOT NULL CHECK (color IN ('violet', 'rose', 'green', 'blue', 'amber')),
    emoji text,
    stops_on date,
    version integer NOT NULL DEFAULT 1
  );
  CREATE TABLE planner_series_rule (
    series_id uuid NOT NULL REFERENCES planner_series ON DELETE CASCADE,
    starts_on date NOT NULL,
    weekdays smallint[] NOT NULL CHECK (cardinality(weekdays) BETWEEN 1 AND 7),
    starts_at time NOT NULL,
    minutes integer NOT NULL CHECK (minutes BETWEEN 1 AND 1440),
    title text NOT NULL,
    notes text NOT NULL DEFAULT '',
    PRIMARY KEY (series_id, starts_on)
  );
  CREATE TABLE planner_series_exception (
    series_id uuid NOT NULL REFERENCES planner_series ON DELETE CASCADE,
    original_on date NOT NULL,
    starts_on date,
    ends_on date,
    starts_at timestamptz,
    ends_at timestamptz,
    title text,
    notes text,
    PRIMARY KEY (series_id, original_on),
    CHECK (
      (starts_on IS NULL AND ends_on IS NULL AND starts_at IS NULL AND ends_at IS NULL AND title IS NULL)
      OR (starts_on IS NOT NULL AND ends_on IS NOT NULL AND ends_on >= starts_on
        AND starts_at IS NOT NULL AND ends_at IS NOT NULL AND ends_at > starts_at AND title IS NOT NULL)
    )
  );
  CREATE INDEX planner_exception_dates_idx ON planner_series_exception USING gist(daterange(starts_on, ends_on, '[]'))
    WHERE starts_on IS NOT NULL;
`, `
  ALTER TABLE planner_series_rule
    ADD COLUMN week_interval integer NOT NULL DEFAULT 1 CHECK (week_interval >= 1);
`, `
  ALTER TABLE planner_event
    ADD COLUMN unavailable_from date,
    ADD COLUMN unavailable_through date,
    ADD CONSTRAINT planner_event_unavailability CHECK (
      (unavailable_from IS NULL AND unavailable_through IS NULL)
      OR (kind IN ('note', 'period') AND unavailable_from IS NOT NULL AND unavailable_through IS NOT NULL
          AND starts_on <= unavailable_from AND unavailable_from <= unavailable_through AND unavailable_through <= ends_on)
    );
`, `
  ALTER TABLE planner_event ADD COLUMN emoji text;
`, `
  ALTER TABLE planner_event
    DROP CONSTRAINT planner_event_color_check,
    ADD CONSTRAINT planner_event_color_check CHECK (color IN ('violet', 'rose', 'pink', 'orange', 'amber', 'green', 'teal', 'blue', 'indigo', 'gray')),
    ADD COLUMN intensity text NOT NULL DEFAULT 'normal' CHECK (intensity IN ('soft', 'normal', 'strong'));
  ALTER TABLE planner_series
    DROP CONSTRAINT planner_series_color_check,
    ADD CONSTRAINT planner_series_color_check CHECK (color IN ('violet', 'rose', 'pink', 'orange', 'amber', 'green', 'teal', 'blue', 'indigo', 'gray')),
    ADD COLUMN intensity text NOT NULL DEFAULT 'normal' CHECK (intensity IN ('soft', 'normal', 'strong'));
`, `
  ALTER TABLE planner_event
    DROP CONSTRAINT planner_event_title_check,
    ADD CONSTRAINT planner_event_title_check CHECK (char_length(title) <= 120 AND (btrim(title) <> '' OR emoji IS NOT NULL));
  ALTER TABLE planner_series_rule
    ALTER COLUMN weekdays DROP NOT NULL,
    ADD COLUMN month_days smallint[],
    ADD CONSTRAINT planner_series_rule_schedule_check CHECK (
      (weekdays IS NOT NULL AND month_days IS NULL)
      OR (weekdays IS NULL AND month_days IS NOT NULL AND week_interval = 1
          AND cardinality(month_days) BETWEEN 1 AND 31
          AND month_days <@ ARRAY[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31]::smallint[])
    );
`, `
  ALTER TABLE planner_series_rule
    ADD COLUMN weekend_to_friday boolean NOT NULL DEFAULT false CHECK (NOT weekend_to_friday OR month_days IS NOT NULL),
    ALTER COLUMN starts_at DROP NOT NULL,
    DROP CONSTRAINT planner_series_rule_minutes_check,
    ADD CONSTRAINT planner_series_rule_time_check CHECK (
      (starts_at IS NULL AND minutes = 0) OR (starts_at IS NOT NULL AND minutes BETWEEN 1 AND 1440)
    );
  ALTER TABLE planner_series_exception
    DROP CONSTRAINT planner_series_exception_check,
    ADD CONSTRAINT planner_series_exception_check CHECK (
      (starts_on IS NULL AND ends_on IS NULL AND starts_at IS NULL AND ends_at IS NULL AND title IS NULL)
      OR (starts_on IS NOT NULL AND ends_on IS NOT NULL AND title IS NOT NULL AND
        ((starts_at IS NULL AND ends_at IS NULL AND ends_on = starts_on)
          OR (starts_at IS NOT NULL AND ends_at IS NOT NULL AND ends_at > starts_at AND ends_on >= starts_on)))
    );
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
