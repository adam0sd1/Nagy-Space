-- =============================================================================
-- Nagy-Space — AI Agent in live class
-- =============================================================================
-- Adds two tables for AI agents that join a live session:
--   * public.ai_agents       — one row per agent in a session (identity,
--                              role, preset/personality, voice, permissions,
--                              live state: status / hand_raised / speaking).
--   * public.ai_agent_events — append-style log for an agent: chat messages,
--                              poll answers, reactions and any other event
--                              (event_type is free text; details in meta).
--
-- Access model (RLS):
--   * The session teacher fully manages (SELECT/INSERT/UPDATE/DELETE) the
--     agents and events of their own session; admins can manage all.
--   * Admitted participants and the session teacher (and admins) can SELECT
--     the agents and events of their session — students never write here.
--   * Uses the existing helpers from migration-live-room-fixes.sql:
--       public.is_admin(auth.uid())
--       public.is_session_teacher(session_id, auth.uid())
--       public.is_admitted_participant(session_id, auth.uid())
--     Run that migration first if these do not exist yet.
--
-- Idempotent: safe to re-run (CREATE ... IF NOT EXISTS, DROP POLICY IF
-- EXISTS before CREATE POLICY, publication membership checked first).
-- =============================================================================

BEGIN;

-- Needed for gen_random_uuid() on older setups; no-op where already present.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- -----------------------------------------------------------------------------
-- 1. Tables
-- -----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.ai_agents (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id   uuid NOT NULL REFERENCES public.sessions(id) ON DELETE CASCADE,
  teacher_id   uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  name         text NOT NULL DEFAULT '',
  role         text NOT NULL DEFAULT 'student'
               CHECK (role IN ('student', 'assistant', 'teacher')),
  preset       text,
  personality  text,
  voice_name   text,
  permissions  jsonb NOT NULL DEFAULT '{}'::jsonb,
  status       text NOT NULL DEFAULT 'active'
               CHECK (status IN ('active', 'stopped')),
  hand_raised  boolean NOT NULL DEFAULT false,
  speaking     boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now(),
  stopped_at   timestamptz
);

CREATE TABLE IF NOT EXISTS public.ai_agent_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id    uuid NOT NULL REFERENCES public.ai_agents(id) ON DELETE CASCADE,
  session_id  uuid NOT NULL REFERENCES public.sessions(id) ON DELETE CASCADE,
  event_type  text NOT NULL,
  content     text,
  meta        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.ai_agents IS
  'AI agents participating in a live session (student/assistant/teacher role).';
COMMENT ON TABLE public.ai_agent_events IS
  'Log of AI agent activity: chat, poll answers, reactions, etc. (event_type + content + meta).';

-- -----------------------------------------------------------------------------
-- 2. Indexes
-- -----------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS ai_agents_session_id_idx
  ON public.ai_agents (session_id);

CREATE INDEX IF NOT EXISTS ai_agent_events_session_id_idx
  ON public.ai_agent_events (session_id);

CREATE INDEX IF NOT EXISTS ai_agent_events_agent_id_created_at_idx
  ON public.ai_agent_events (agent_id, created_at);

-- -----------------------------------------------------------------------------
-- 3. Row Level Security
-- -----------------------------------------------------------------------------

ALTER TABLE public.ai_agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_agent_events ENABLE ROW LEVEL SECURITY;

-- ai_agents -------------------------------------------------------------------

DROP POLICY IF EXISTS ai_agents_select_scoped ON public.ai_agents;
CREATE POLICY ai_agents_select_scoped
  ON public.ai_agents
  FOR SELECT
  TO authenticated
  USING (
    public.is_admin(auth.uid())
    OR public.is_session_teacher(session_id, auth.uid())
    OR public.is_admitted_participant(session_id, auth.uid())
  );

DROP POLICY IF EXISTS ai_agents_insert_teacher_or_admin ON public.ai_agents;
CREATE POLICY ai_agents_insert_teacher_or_admin
  ON public.ai_agents
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_admin(auth.uid())
    OR (
      teacher_id = auth.uid()
      AND public.is_session_teacher(session_id, auth.uid())
    )
  );

DROP POLICY IF EXISTS ai_agents_update_teacher_or_admin ON public.ai_agents;
CREATE POLICY ai_agents_update_teacher_or_admin
  ON public.ai_agents
  FOR UPDATE
  TO authenticated
  USING (
    public.is_admin(auth.uid())
    OR (
      teacher_id = auth.uid()
      AND public.is_session_teacher(session_id, auth.uid())
    )
  )
  WITH CHECK (
    public.is_admin(auth.uid())
    OR (
      teacher_id = auth.uid()
      AND public.is_session_teacher(session_id, auth.uid())
    )
  );

DROP POLICY IF EXISTS ai_agents_delete_teacher_or_admin ON public.ai_agents;
CREATE POLICY ai_agents_delete_teacher_or_admin
  ON public.ai_agents
  FOR DELETE
  TO authenticated
  USING (
    public.is_admin(auth.uid())
    OR (
      teacher_id = auth.uid()
      AND public.is_session_teacher(session_id, auth.uid())
    )
  );

-- ai_agent_events -------------------------------------------------------------
-- Writes additionally require the event's session_id to match the agent's own
-- session, so an event can never be attached to (or leaked into) a session
-- the agent does not belong to.

DROP POLICY IF EXISTS ai_agent_events_select_scoped ON public.ai_agent_events;
CREATE POLICY ai_agent_events_select_scoped
  ON public.ai_agent_events
  FOR SELECT
  TO authenticated
  USING (
    public.is_admin(auth.uid())
    OR public.is_session_teacher(session_id, auth.uid())
    OR public.is_admitted_participant(session_id, auth.uid())
  );

DROP POLICY IF EXISTS ai_agent_events_insert_teacher_or_admin ON public.ai_agent_events;
CREATE POLICY ai_agent_events_insert_teacher_or_admin
  ON public.ai_agent_events
  FOR INSERT
  TO authenticated
  WITH CHECK (
    (
      public.is_admin(auth.uid())
      OR public.is_session_teacher(session_id, auth.uid())
    )
    AND EXISTS (
      SELECT 1
      FROM public.ai_agents a
      WHERE a.id = agent_id
        AND a.session_id = session_id
    )
  );

DROP POLICY IF EXISTS ai_agent_events_update_teacher_or_admin ON public.ai_agent_events;
CREATE POLICY ai_agent_events_update_teacher_or_admin
  ON public.ai_agent_events
  FOR UPDATE
  TO authenticated
  USING (
    public.is_admin(auth.uid())
    OR public.is_session_teacher(session_id, auth.uid())
  )
  WITH CHECK (
    (
      public.is_admin(auth.uid())
      OR public.is_session_teacher(session_id, auth.uid())
    )
    AND EXISTS (
      SELECT 1
      FROM public.ai_agents a
      WHERE a.id = agent_id
        AND a.session_id = session_id
    )
  );

DROP POLICY IF EXISTS ai_agent_events_delete_teacher_or_admin ON public.ai_agent_events;
CREATE POLICY ai_agent_events_delete_teacher_or_admin
  ON public.ai_agent_events
  FOR DELETE
  TO authenticated
  USING (
    public.is_admin(auth.uid())
    OR public.is_session_teacher(session_id, auth.uid())
  );

-- -----------------------------------------------------------------------------
-- 4. Grants (RLS above scopes every row; the grant only opens the door)
-- -----------------------------------------------------------------------------

REVOKE ALL ON TABLE public.ai_agents, public.ai_agent_events FROM PUBLIC, anon;

GRANT SELECT, INSERT, UPDATE, DELETE
  ON TABLE public.ai_agents, public.ai_agent_events
  TO authenticated;

GRANT ALL
  ON TABLE public.ai_agents, public.ai_agent_events
  TO service_role;

-- -----------------------------------------------------------------------------
-- 5. Realtime publication + full replica identity (so UPDATE/DELETE payloads
--    carry the old row, e.g. hand_raised / speaking / status changes)
-- -----------------------------------------------------------------------------

ALTER TABLE public.ai_agents REPLICA IDENTITY FULL;
ALTER TABLE public.ai_agent_events REPLICA IDENTITY FULL;

DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['ai_agents', 'ai_agent_events']
  LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = tbl
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', tbl);
    END IF;
  END LOOP;
END;
$$;

COMMIT;

-- =============================================================================
-- 6. Verify (read-only; expect: both tables with rls_enabled = true,
--    4 policies per table, authenticated grants without anon/PUBLIC rows,
--    both tables in supabase_realtime, 3 indexes)
-- =============================================================================

SELECT relname AS table_name,
       relrowsecurity AS rls_enabled,
       relforcerowsecurity AS rls_forced,
       relreplident AS replica_identity
FROM pg_class
WHERE relnamespace = 'public'::regnamespace
  AND relname IN ('ai_agents', 'ai_agent_events')
ORDER BY relname;

SELECT tablename, policyname, cmd, roles
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN ('ai_agents', 'ai_agent_events')
ORDER BY tablename, cmd, policyname;

SELECT table_name, grantee,
       string_agg(privilege_type, ', ' ORDER BY privilege_type) AS privileges
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND table_name IN ('ai_agents', 'ai_agent_events')
  AND grantee IN ('authenticated', 'service_role', 'anon', 'PUBLIC')
GROUP BY table_name, grantee
ORDER BY table_name, grantee;

SELECT tablename
FROM pg_publication_tables
WHERE pubname = 'supabase_realtime'
  AND schemaname = 'public'
  AND tablename IN ('ai_agents', 'ai_agent_events')
ORDER BY tablename;

SELECT indexname, tablename
FROM pg_indexes
WHERE schemaname = 'public'
  AND indexname IN (
    'ai_agents_session_id_idx',
    'ai_agent_events_session_id_idx',
    'ai_agent_events_agent_id_created_at_idx'
  )
ORDER BY indexname;
