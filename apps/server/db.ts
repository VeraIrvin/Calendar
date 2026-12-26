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

export function calendarWrite<T>(work: (client: PoolClient) => Promise<T>) {
  return transaction(async client => {
    await client.query('SELECT pg_advisory_xact_lock(58419722)');
    return work(client);
  });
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
`, `
  CREATE TABLE planner_goal (
    id uuid PRIMARY KEY,
    title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 120),
    kind text NOT NULL CHECK (kind IN ('habit', 'daily', 'entries')),
    year smallint NOT NULL CHECK (year BETWEEN 1900 AND 9999),
    starts_on date NOT NULL CHECK (extract(year FROM starts_on) = year),
    color text NOT NULL CHECK (color IN ('violet', 'rose', 'pink', 'orange', 'amber', 'green', 'teal', 'blue', 'indigo', 'gray')),
    emoji text,
    unit text CHECK (char_length(btrim(unit)) BETWEEN 1 AND 24),
    routine text CHECK (routine IN ('morning', 'evening')),
    version integer NOT NULL DEFAULT 1,
    CHECK ((kind = 'habit' AND unit IS NULL) OR (kind <> 'habit' AND routine IS NULL))
  );
  CREATE INDEX planner_goal_year_idx ON planner_goal(year, starts_on);
  CREATE TABLE planner_goal_target (
    goal_id uuid NOT NULL REFERENCES planner_goal ON DELETE CASCADE,
    period text NOT NULL CHECK (period IN ('day', 'week', 'month', 'year')),
    effective_on date NOT NULL,
    amount numeric(14,2) CHECK (amount > 0),
    PRIMARY KEY (goal_id, period, effective_on)
  );
`, `
  ALTER TABLE planner_goal ADD UNIQUE (id, kind);
  CREATE TABLE planner_goal_activity (
    id uuid PRIMARY KEY,
    goal_id uuid NOT NULL,
    kind text NOT NULL,
    recorded_on date NOT NULL,
    status text,
    amount numeric(14,2),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    version integer NOT NULL DEFAULT 1,
    FOREIGN KEY (goal_id, kind) REFERENCES planner_goal(id, kind) ON DELETE CASCADE,
    CHECK (
      (kind = 'habit' AND status IS NOT NULL AND status IN ('done', 'skipped') AND amount IS NULL)
      OR (kind IN ('daily', 'entries') AND status IS NULL AND amount IS NOT NULL AND amount >= 0)
    )
  );
  CREATE UNIQUE INDEX planner_goal_activity_single_day_idx ON planner_goal_activity(goal_id, recorded_on) WHERE kind <> 'entries';
  CREATE INDEX planner_goal_activity_dates_idx ON planner_goal_activity(goal_id, recorded_on);
`, `
  CREATE TABLE planner_goal_health_link (
    goal_id uuid PRIMARY KEY,
    kind text NOT NULL DEFAULT 'daily' CHECK (kind = 'daily'),
    digest text UNIQUE NOT NULL,
    last_sync timestamptz,
    FOREIGN KEY (goal_id, kind) REFERENCES planner_goal(id, kind) ON DELETE CASCADE
  );
  CREATE TABLE planner_goal_health_step (
    goal_id uuid NOT NULL REFERENCES planner_goal ON DELETE CASCADE,
    recorded_on date NOT NULL,
    steps integer NOT NULL CHECK (steps >= 0),
    measured_at timestamptz NOT NULL,
    PRIMARY KEY (goal_id, recorded_on)
  );
`, `
  ALTER TABLE planner_goal ADD COLUMN stops_on date CHECK (stops_on > starts_on);
`, `
  ALTER TABLE planner_goal
    DROP CONSTRAINT planner_goal_kind_check,
    ADD CONSTRAINT planner_goal_kind_check CHECK (kind IN ('habit', 'daily', 'entries', 'emotion')),
    ADD CONSTRAINT planner_goal_emotion_unit_check CHECK (kind <> 'emotion' OR unit IS NULL);
`, `
  ALTER TABLE planner_goal_activity
    DROP CONSTRAINT planner_goal_activity_check,
    ADD CONSTRAINT planner_goal_activity_check CHECK (
      (kind = 'habit' AND status IS NOT NULL AND status IN ('done', 'skipped') AND amount IS NULL)
      OR (kind IN ('daily', 'entries') AND status IS NULL AND amount IS NOT NULL AND (kind = 'entries' OR amount >= 0))
    );
`, `
  CREATE TABLE planner_emotion_day (
    recorded_on date PRIMARY KEY CHECK (extract(year FROM recorded_on) BETWEEN 1900 AND 9999),
    emotions text[] NOT NULL,
    version integer NOT NULL CHECK (version > 0)
  );
`, `
  CREATE TABLE planner_cycle_day (
    recorded_on date PRIMARY KEY CHECK (extract(year FROM recorded_on) BETWEEN 1900 AND 9999)
  );
`, `
  CREATE TABLE planner_cycle_ovulation_history (
    starts_on date PRIMARY KEY CHECK (extract(year FROM starts_on) BETWEEN 1900 AND 9999),
    ends_on date NOT NULL CHECK (ends_on >= starts_on AND extract(year FROM ends_on) <= 9999)
  );
`, `
  CREATE TABLE planner_weight_measurement (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    recorded_on date NOT NULL CHECK (extract(year FROM recorded_on) BETWEEN 1900 AND 9999),
    measured_at timestamptz NOT NULL,
    kilograms numeric(6,2) NOT NULL CHECK (kilograms > 0)
  );
  CREATE INDEX planner_weight_date_idx ON planner_weight_measurement(recorded_on);
`, `
  ALTER TABLE planner_weight_measurement
    ADD COLUMN source text CHECK (source IN ('manual', 'picooc_mini_lite')),
    ADD COLUMN version integer NOT NULL DEFAULT 1;
  CREATE TABLE planner_picooc_receipt (
    id uuid PRIMARY KEY,
    digest text NOT NULL
  );
`, `
  CREATE TABLE planner_calendar_preferences (
    id integer PRIMARY KEY CHECK (id = 1),
    payday_days integer[] NOT NULL
  );
  CREATE TABLE planner_birthday (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL,
    month smallint NOT NULL,
    day smallint NOT NULL
  );
`, `
  CREATE TABLE planner_telegram_command (
    update_id bigint PRIMARY KEY,
    action jsonb,
    conflict_entries jsonb NOT NULL DEFAULT '[]',
    revision integer NOT NULL DEFAULT 1,
    state text NOT NULL CHECK (state IN ('pending', 'saved', 'skipped', 'undone')),
    result jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
  );
`, `
  CREATE TABLE planner_telegram_digest (
    day date PRIMARY KEY,
    sent_at timestamptz NOT NULL DEFAULT now()
  );
`, `
  ALTER TABLE planner_telegram_digest
    ADD COLUMN kind text NOT NULL DEFAULT 'morning',
    DROP CONSTRAINT planner_telegram_digest_pkey,
    ADD PRIMARY KEY (day, kind);
`, `
  ALTER TABLE planner_emotion_day
    ADD COLUMN note text NOT NULL DEFAULT '' CHECK (char_length(note) <= 2000);
`, `
  CREATE TABLE planner_expense (
    id uuid PRIMARY KEY,
    title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 60),
    emoji text,
    kind text NOT NULL CHECK (kind IN ('monthly', 'limit', 'periodic', 'once')),
    amount numeric(12,2) CHECK (amount > 0),
    times smallint NOT NULL DEFAULT 1 CHECK (times BETWEEN 1 AND 31),
    due_day smallint CHECK (due_day BETWEEN 1 AND 31),
    every_months smallint CHECK (every_months BETWEEN 2 AND 60),
    starts_on date,
    remind boolean NOT NULL DEFAULT true,
    created_on date NOT NULL,
    deleted_on date,
    version integer NOT NULL DEFAULT 1,
    CHECK ((kind IN ('periodic', 'once')) = (starts_on IS NOT NULL)),
    CHECK ((kind = 'periodic') = (every_months IS NOT NULL)),
    CHECK (kind = 'monthly' OR (times = 1 AND due_day IS NULL))
  );
  CREATE TABLE planner_expense_month (
    expense_id uuid NOT NULL REFERENCES planner_expense ON DELETE CASCADE,
    month date NOT NULL CHECK (extract(day FROM month) = 1),
    amount numeric(12,2) NOT NULL CHECK (amount >= 0),
    PRIMARY KEY (expense_id, month)
  );
  CREATE TABLE planner_payment (
    id uuid PRIMARY KEY,
    expense_id uuid REFERENCES planner_expense ON DELETE CASCADE,
    title text CHECK (char_length(btrim(title)) BETWEEN 1 AND 60),
    spent_on date NOT NULL,
    amount numeric(12,2) NOT NULL CHECK (amount > 0),
    CHECK ((expense_id IS NULL) = (title IS NOT NULL))
  );
  CREATE INDEX planner_payment_dates_idx ON planner_payment(spent_on);
  CREATE TABLE planner_salary (
    payday smallint PRIMARY KEY CHECK (payday BETWEEN 1 AND 31),
    amount numeric(12,2) NOT NULL CHECK (amount >= 0)
  );
  CREATE TABLE planner_salary_month (
    month date NOT NULL CHECK (extract(day FROM month) = 1),
    payday smallint NOT NULL CHECK (payday BETWEEN 1 AND 31),
    amount numeric(12,2) NOT NULL CHECK (amount >= 0),
    PRIMARY KEY (month, payday)
  );
  CREATE TABLE planner_income (
    id uuid PRIMARY KEY,
    title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 60),
    received_on date NOT NULL,
    amount numeric(12,2) NOT NULL CHECK (amount > 0)
  );
`, `
  ALTER TABLE planner_expense
    ADD COLUMN split jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(split) = 'array'),
    ADD COLUMN uncertain boolean NOT NULL DEFAULT false;
  UPDATE planner_expense SET split = jsonb_build_array(jsonb_build_object('day', 1, 'amount', amount * times)) WHERE amount IS NOT NULL;
  ALTER TABLE planner_expense DROP COLUMN amount, DROP COLUMN times, ADD CHECK (kind = 'monthly' OR due_day IS NULL);
  ALTER TABLE planner_expense_month ADD COLUMN split jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(split) = 'array');
  UPDATE planner_expense_month SET split = jsonb_build_array(jsonb_build_object('day', 1, 'amount', amount)) WHERE amount > 0;
  ALTER TABLE planner_expense_month DROP COLUMN amount;
`, `
  ALTER TABLE planner_expense ADD COLUMN created_at timestamptz NOT NULL DEFAULT clock_timestamp();
`, `
  CREATE TABLE planner_expense_reserve (
    expense_id uuid NOT NULL REFERENCES planner_expense ON DELETE CASCADE,
    month date NOT NULL CHECK (extract(day FROM month) = 1),
    split jsonb NOT NULL CHECK (jsonb_typeof(split) = 'array'),
    PRIMARY KEY (expense_id, month)
  );
  ALTER TABLE planner_income ADD COLUMN vacation boolean NOT NULL DEFAULT false;
`, `
  CREATE TABLE planner_sleep (
    day date PRIMARY KEY,
    asleep smallint NOT NULL CHECK (asleep BETWEEN 1 AND 1440),
    core smallint NOT NULL,
    deep smallint NOT NULL,
    rem smallint NOT NULL,
    awake smallint NOT NULL,
    started_at timestamp NOT NULL,
    ended_at timestamp NOT NULL,
    updated_at timestamptz NOT NULL
  );
`, `
  CREATE TABLE planner_pulse (
    day date PRIMARY KEY,
    resting smallint,
    low smallint,
    average smallint,
    high smallint,
    updated_at timestamptz NOT NULL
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
