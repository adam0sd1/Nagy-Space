-- Nagy-Space 2027-01-01: auto-generate upcoming group sessions (next 2 weeks only).
-- Run in Supabase SQL editor (project nagy-space). Idempotent; safe to re-run.
-- Sessions schema (repo): sessions(teacher_id, group_id, title, room_code UNIQUE
--   DEFAULT upper(substr(replace(gen_random_uuid()::text,'-',''),1,10)),
--   status DEFAULT 'scheduled', scheduled_at, duration_minutes DEFAULT 60,
--   is_recurring_weekly DEFAULT false, media_provider, waiting_room_enabled,
--   students_can_draw, allowed_tools, chat_enabled, follow_teacher).
-- Groups carry schedule_slots jsonb [{id,day(Arabic),time,duration_minutes}]
--   (+ legacy schedule_days/schedule_time/session_duration_minutes fallback).

-- 1) Unique guard: one scheduled session per group per instant.
--    Wrapped so pre-existing duplicates don't abort the migration; the
--    function below also guards with NOT EXISTS either way.
DO $$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS uq_sessions_group_scheduled_at
    ON public.sessions (group_id, scheduled_at)
    WHERE group_id IS NOT NULL AND status = 'scheduled' AND scheduled_at IS NOT NULL;
EXCEPTION WHEN unique_violation OR duplicate_table THEN
  RAISE NOTICE 'uq_sessions_group_scheduled_at skipped (existing duplicates); NOT EXISTS guard still applies';
END $$;

-- 2) Generator: next p_weeks (default 2) occurrences per slot, Africa/Cairo.
CREATE OR REPLACE FUNCTION public.generate_group_sessions(
  p_group_id uuid,
  p_weeks int DEFAULT 2
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  g record;
  v_weeks int := GREATEST(1, LEAST(8, COALESCE(p_weeks, 2)));
  v_now timestamptz := now();
  v_today date := (now() AT TIME ZONE 'Africa/Cairo')::date;
  v_inserted int := 0;
  v_count int;
BEGIN
  SELECT * INTO g FROM public.groups WHERE id = p_group_id;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;

  WITH raw_slots AS (
    SELECT s AS slot
    FROM jsonb_array_elements(
      CASE WHEN jsonb_typeof(COALESCE(g.schedule_slots, '[]'::jsonb)) = 'array'
           THEN COALESCE(g.schedule_slots, '[]'::jsonb) ELSE '[]'::jsonb END
    ) AS s
    WHERE btrim(COALESCE(s ->> 'day', '')) <> ''
  ),
  slots AS (
    SELECT
      btrim(slot ->> 'day') AS day_name,
      COALESCE(NULLIF(btrim(slot ->> 'time'), ''), g.schedule_time, '18:00') AS time_text,
      GREATEST(10, LEAST(480,
        COALESCE(NULLIF(slot ->> 'duration_minutes', '')::int,
                 g.session_duration_minutes, 60))) AS duration_minutes
    FROM raw_slots
    UNION ALL
    -- Legacy fallback only when no schedule_slots exist.
    SELECT d, COALESCE(g.schedule_time, '18:00'),
           GREATEST(10, LEAST(480, COALESCE(g.session_duration_minutes, 60)))
    FROM unnest(COALESCE(g.schedule_days, ARRAY[]::text[])) AS d
    WHERE NOT EXISTS (SELECT 1 FROM raw_slots)
  ),
  mapped AS (
    SELECT *,
      CASE day_name
        WHEN 'الأحد' THEN 0 WHEN 'الاحد' THEN 0
        WHEN 'الاثنين' THEN 1 WHEN 'الإثنين' THEN 1 WHEN 'الاتنين' THEN 1
        WHEN 'الثلاثاء' THEN 2 WHEN 'التلات' THEN 2
        WHEN 'الأربعاء' THEN 3 WHEN 'الاربعاء' THEN 3
        WHEN 'الخميس' THEN 4
        WHEN 'الجمعة' THEN 5
        WHEN 'السبت' THEN 6
      END AS dow
    FROM slots
  ),
  occurrences AS (
    SELECT
      m.day_name,
      m.duration_minutes,
      ((v_today + offs)::timestamp
        + (split_part(m.time_text, ':', 1)::int * interval '1 hour')
        + (COALESCE(NULLIF(split_part(m.time_text, ':', 2), '')::int, 0) * interval '1 minute')
      ) AT TIME ZONE 'Africa/Cairo' AS scheduled_at
    FROM mapped m
    CROSS JOIN generate_series(0, v_weeks * 7 - 1) AS offs
    WHERE m.dow IS NOT NULL
      AND EXTRACT(DOW FROM (v_today + offs))::int = m.dow
      AND m.time_text ~ '^[0-9]{1,2}:[0-9]{2}'
  )
  INSERT INTO public.sessions (
    teacher_id, group_id, title, status, scheduled_at,
    duration_minutes, is_recurring_weekly, media_provider,
    waiting_room_enabled, students_can_draw, allowed_tools,
    chat_enabled, follow_teacher
  )
  SELECT
    g.teacher_id,
    g.id,
    left(g.name || ' — حصة ' || o.day_name, 180),
    'scheduled',
    o.scheduled_at,
    o.duration_minutes,
    COALESCE(g.schedule_recurring_weekly, true),
    'p2p', true, false,
    '["selection","hand","laser"]'::jsonb,
    true, true
  FROM occurrences o
  WHERE o.scheduled_at > v_now
    AND o.scheduled_at <= v_now + (v_weeks * 7) * interval '1 day'
    AND NOT EXISTS (
      SELECT 1 FROM public.sessions s
      WHERE s.group_id = g.id
        AND s.scheduled_at = o.scheduled_at
        AND s.status IN ('scheduled', 'live')
    )
  ON CONFLICT DO NOTHING;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  v_inserted := v_count;
  RETURN v_inserted;
END;
$$;

REVOKE ALL ON FUNCTION public.generate_group_sessions(uuid, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.generate_group_sessions(uuid, int) TO authenticated, service_role;

-- 3) Trigger: regenerate on group create / schedule change.
--    On schedule change, drop future auto (recurring, still scheduled) rows
--    first so stale times don't linger; live/ended/manual rows untouched.
CREATE OR REPLACE FUNCTION public.trg_generate_group_sessions()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    DELETE FROM public.sessions
    WHERE group_id = NEW.id
      AND status = 'scheduled'
      AND is_recurring_weekly = true
      AND scheduled_at > now();
  END IF;
  PERFORM public.generate_group_sessions(NEW.id, 2);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_groups_auto_sessions ON public.groups;
CREATE TRIGGER trg_groups_auto_sessions
AFTER INSERT OR UPDATE OF schedule_slots, schedule_days, schedule_time,
  session_duration_minutes, schedule_recurring_weekly, teacher_id
ON public.groups
FOR EACH ROW
EXECUTE FUNCTION public.trg_generate_group_sessions();

-- 4) Daily top-up via pg_cron when available (keeps a rolling 2-week window).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'nagy-auto-sessions';
    PERFORM cron.schedule(
      'nagy-auto-sessions',
      '15 1 * * *',
      $cron$SELECT public.generate_group_sessions(id, 2) FROM public.groups$cron$
    );
    RAISE NOTICE 'pg_cron daily top-up scheduled (nagy-auto-sessions)';
  ELSE
    RAISE NOTICE 'pg_cron not installed: enable it in Supabase Dashboard > Database > Extensions, then re-run this file';
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pg_cron scheduling skipped: %', SQLERRM;
END $$;

-- 5) Backfill all existing groups.
SELECT public.generate_group_sessions(id, 2) AS inserted, name
FROM public.groups
ORDER BY name;

-- 6) Verify: upcoming sessions per group (next 14 days).
SELECT
  p.full_name AS teacher,
  g.name AS group_name,
  s.title,
  s.room_code,
  s.scheduled_at AT TIME ZONE 'Africa/Cairo' AS scheduled_cairo,
  s.duration_minutes,
  s.status
FROM public.sessions s
JOIN public.groups g ON g.id = s.group_id
JOIN public.profiles p ON p.id = s.teacher_id
WHERE s.status IN ('scheduled', 'live')
  AND s.scheduled_at > now()
  AND s.scheduled_at <= now() + interval '14 days'
ORDER BY s.scheduled_at, g.name;
