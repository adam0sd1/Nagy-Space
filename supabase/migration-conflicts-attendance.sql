-- Nagy-Space 2027-01-01: schedule-conflict warnings + attendance truth.
-- Run in Supabase SQL editor (project nagy-space). Idempotent.
-- 1) validate_group_code also returns the matching group's schedule, so the
--    client can warn about overlaps BEFORE joining (signup/settings/dashboard).
--    Still returns ONLY the group matching the code (no directory exposure).
CREATE OR REPLACE FUNCTION public.validate_group_code(p_invite_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v jsonb;
BEGIN
  SELECT jsonb_build_object(
    'valid', true,
    'group_name', g.name,
    'subject', g.subject,
    'teacher_name', p.full_name,
    'is_open', COALESCE(g.is_open_for_join, true),
    'is_full', (g.max_students IS NOT NULL AND
      (SELECT count(*) FROM public.group_members gm WHERE gm.group_id = g.id) >= g.max_students),
    'auto_approve', COALESCE(g.auto_approve_override, p.auto_approve_students, false),
    'schedule_slots', COALESCE(g.schedule_slots, '[]'::jsonb),
    'schedule_days', COALESCE(to_jsonb(g.schedule_days), '[]'::jsonb),
    'schedule_time', g.schedule_time,
    'session_duration_minutes', g.session_duration_minutes
  ) INTO v
  FROM public.groups g
  JOIN public.profiles p ON p.id = g.teacher_id
  WHERE upper(btrim(g.invite_code)) = upper(btrim(COALESCE(p_invite_code, '')))
    AND btrim(COALESCE(p_invite_code, '')) <> ''
    AND p.role = 'teacher' AND p.account_status = 'approved';
  RETURN COALESCE(v, jsonb_build_object('valid', false));
END;
$$;
REVOKE ALL ON FUNCTION public.validate_group_code(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.validate_group_code(text) TO anon, authenticated;

-- 2) admitted_at: actual entry/approval time. joined_at is the waiting-room
--    REQUEST time and must not be read as attendance entry.
ALTER TABLE public.session_participants
  ADD COLUMN IF NOT EXISTS admitted_at timestamptz;

-- Legacy admitted/kicked rows: best available entry time is joined_at.
UPDATE public.session_participants
SET admitted_at = joined_at
WHERE admitted_at IS NULL AND status IN ('admitted', 'kicked');

CREATE OR REPLACE FUNCTION public.set_participant_admitted_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.status = 'admitted' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'admitted') THEN
    NEW.admitted_at := COALESCE(NEW.admitted_at, now());
  ELSIF NEW.status = 'waiting' THEN
    -- Back to waiting = not entered (yet); clear any stale entry time.
    NEW.admitted_at := NULL;
    NEW.total_seconds := 0;
    NEW.left_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_session_participants_admitted_at ON public.session_participants;
CREATE TRIGGER trg_session_participants_admitted_at
  BEFORE INSERT OR UPDATE OF status ON public.session_participants
  FOR EACH ROW EXECUTE FUNCTION public.set_participant_admitted_at();

-- Verify
SELECT status, count(*) AS rows, count(admitted_at) AS with_admitted_at
FROM public.session_participants GROUP BY status ORDER BY status;
