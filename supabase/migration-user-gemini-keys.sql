-- Per-user Gemini API keys (teacher/student/admin each manages only their own).
-- Keys are stored ONLY as AES-256-GCM ciphertext produced by the server/edge
-- code with GEMINI_KEYS_ENCRYPTION_SECRET (same secret value in Vercel env and
-- Supabase Edge secrets). Plaintext keys never reach the database, and no RPC
-- returns plaintext or another user's rows. Direct table access is revoked;
-- every operation goes through SECURITY DEFINER RPCs scoped to auth.uid().

create extension if not exists pgcrypto;

create table if not exists public.user_gemini_keys (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  label text not null default '',
  masked_last4 text not null,
  key_fingerprint text not null,
  ciphertext text not null,
  iv text not null,
  "position" integer not null default 1,
  is_enabled boolean not null default true,
  cooldown_until timestamptz,
  last_error_kind text,
  last_used_at timestamptz,
  last_success_at timestamptz,
  failure_count integer not null default 0,
  success_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, key_fingerprint)
);

create index if not exists user_gemini_keys_user_position_idx
  on public.user_gemini_keys (user_id, "position", created_at);

alter table public.user_gemini_keys enable row level security;
revoke all on table public.user_gemini_keys from anon, authenticated;
-- Intentionally no RLS policies: anon/authenticated cannot read the table
-- (not even their own ciphertext) except through the RPCs below.

create or replace function public.list_my_gemini_keys()
returns table (
  id uuid,
  label text,
  masked text,
  "position" integer,
  is_enabled boolean,
  cooldown_until timestamptz,
  last_error_kind text,
  last_used_at timestamptz,
  last_success_at timestamptz,
  failure_count integer,
  success_count integer,
  created_at timestamptz,
  updated_at timestamptz
)
language sql
security definer
set search_path = public
as $$
  select k.id, k.label, '••••' || k.masked_last4, k."position", k.is_enabled,
         k.cooldown_until, k.last_error_kind, k.last_used_at, k.last_success_at,
         k.failure_count, k.success_count, k.created_at, k.updated_at
  from public.user_gemini_keys k
  where k.user_id = auth.uid()
  order by k."position", k.created_at;
$$;

create or replace function public.upsert_my_gemini_key(
  p_label text,
  p_masked_last4 text,
  p_key_fingerprint text,
  p_ciphertext text,
  p_iv text
)
returns table (
  id uuid,
  label text,
  masked text,
  "position" integer,
  is_enabled boolean,
  cooldown_until timestamptz,
  last_error_kind text,
  last_used_at timestamptz,
  last_success_at timestamptz,
  failure_count integer,
  success_count integer,
  created_at timestamptz,
  updated_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_count integer;
  v_id uuid;
begin
  if v_user is null then
    raise exception 'Authentication required';
  end if;
  if coalesce(length(trim(p_ciphertext)), 0) < 16
     or coalesce(length(trim(p_iv)), 0) < 8
     or coalesce(length(trim(p_key_fingerprint)), 0) < 16 then
    raise exception 'Invalid encrypted key payload';
  end if;

  select count(*) into v_count
  from public.user_gemini_keys
  where user_id = v_user;

  insert into public.user_gemini_keys (
    user_id, label, masked_last4, key_fingerprint, ciphertext, iv, "position"
  )
  values (
    v_user,
    left(coalesce(trim(p_label), ''), 60),
    right(coalesce(trim(p_masked_last4), '••••'), 4),
    trim(p_key_fingerprint),
    trim(p_ciphertext),
    trim(p_iv),
    coalesce((select max("position") + 1 from public.user_gemini_keys where user_id = v_user), 1)
  )
  on conflict (user_id, key_fingerprint) do update
    set label = case when excluded.label <> '' then excluded.label else public.user_gemini_keys.label end,
        masked_last4 = excluded.masked_last4,
        ciphertext = excluded.ciphertext,
        iv = excluded.iv,
        is_enabled = true,
        cooldown_until = null,
        last_error_kind = null,
        updated_at = now()
  returning public.user_gemini_keys.id into v_id;

  -- Cap AFTER upsert so re-adding an existing key never trips the limit.
  select count(*) into v_count
  from public.user_gemini_keys
  where user_id = v_user;
  if v_count > 10 then
    delete from public.user_gemini_keys where id = v_id and user_id = v_user;
    raise exception 'GEMINI_KEY_LIMIT_REACHED';
  end if;

  return query select * from public.list_my_gemini_keys() where list_my_gemini_keys.id = v_id;
end;
$$;

create or replace function public.delete_my_gemini_key(p_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_deleted integer;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;
  delete from public.user_gemini_keys
  where id = p_id and user_id = auth.uid();
  get diagnostics v_deleted = row_count;
  return v_deleted > 0;
end;
$$;

create or replace function public.set_my_gemini_key_enabled(p_id uuid, p_enabled boolean)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_updated integer;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;
  update public.user_gemini_keys
  set is_enabled = coalesce(p_enabled, true),
      cooldown_until = case when coalesce(p_enabled, true) then null else cooldown_until end,
      updated_at = now()
  where id = p_id and user_id = auth.uid();
  get diagnostics v_updated = row_count;
  return v_updated > 0;
end;
$$;

create or replace function public.reorder_my_gemini_keys(p_ids uuid[])
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;
  update public.user_gemini_keys k
  set "position" = ordered.pos,
      updated_at = now()
  from (
    select id, row_number() over () as pos
    from unnest(coalesce(p_ids, array[]::uuid[])) as id
  ) ordered
  where k.id = ordered.id and k.user_id = auth.uid();
  return true;
end;
$$;

-- Ciphertexts for the CALLER's own enabled keys only. Safe to expose to the
-- owner: without GEMINI_KEYS_ENCRYPTION_SECRET (server/edge only) the
-- ciphertext cannot be decrypted. Used by Vercel API + gemini-assist edge fn.
create or replace function public.get_my_gemini_key_ciphertexts()
returns table (
  id uuid,
  label text,
  masked text,
  ciphertext text,
  iv text,
  "position" integer,
  cooldown_until timestamptz
)
language sql
security definer
set search_path = public
as $$
  select k.id, k.label, '••••' || k.masked_last4, k.ciphertext, k.iv,
         k."position", k.cooldown_until
  from public.user_gemini_keys k
  where k.user_id = auth.uid() and k.is_enabled
  order by k."position", k.created_at;
$$;

create or replace function public.record_my_gemini_key_result(
  p_id uuid,
  p_success boolean,
  p_error_kind text default null,
  p_cooldown_seconds integer default 0
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_updated integer;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;
  update public.user_gemini_keys
  set last_used_at = now(),
      last_success_at = case when p_success then now() else last_success_at end,
      success_count = success_count + case when p_success then 1 else 0 end,
      failure_count = failure_count + case when p_success then 0 else 1 end,
      last_error_kind = case when p_success then null else left(coalesce(p_error_kind, 'other'), 40) end,
      cooldown_until = case
        when p_success then null
        when coalesce(p_cooldown_seconds, 0) > 0
          then now() + make_interval(secs => least(p_cooldown_seconds, 86400))
        else cooldown_until
      end,
      updated_at = now()
  where id = p_id and user_id = auth.uid();
  get diagnostics v_updated = row_count;
  return v_updated > 0;
end;
$$;

revoke all on function public.list_my_gemini_keys() from public, anon;
revoke all on function public.upsert_my_gemini_key(text, text, text, text, text) from public, anon;
revoke all on function public.delete_my_gemini_key(uuid) from public, anon;
revoke all on function public.set_my_gemini_key_enabled(uuid, boolean) from public, anon;
revoke all on function public.reorder_my_gemini_keys(uuid[]) from public, anon;
revoke all on function public.get_my_gemini_key_ciphertexts() from public, anon;
revoke all on function public.record_my_gemini_key_result(uuid, boolean, text, integer) from public, anon;

grant execute on function public.list_my_gemini_keys() to authenticated;
grant execute on function public.upsert_my_gemini_key(text, text, text, text, text) to authenticated;
grant execute on function public.delete_my_gemini_key(uuid) to authenticated;
grant execute on function public.set_my_gemini_key_enabled(uuid, boolean) to authenticated;
grant execute on function public.reorder_my_gemini_keys(uuid[]) to authenticated;
grant execute on function public.get_my_gemini_key_ciphertexts() to authenticated;
grant execute on function public.record_my_gemini_key_result(uuid, boolean, text, integer) to authenticated;

-- Verification: table exists, RLS on, no direct policies, RPCs are definer.
select
  (select count(*) from public.user_gemini_keys) >= 0 as table_ready,
  (select relrowsecurity from pg_class where oid = 'public.user_gemini_keys'::regclass) as rls_enabled,
  (select count(*) from pg_policies
    where schemaname = 'public' and tablename = 'user_gemini_keys') as direct_policies,
  (select count(*) from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in (
        'list_my_gemini_keys', 'upsert_my_gemini_key', 'delete_my_gemini_key',
        'set_my_gemini_key_enabled', 'reorder_my_gemini_keys',
        'get_my_gemini_key_ciphertexts', 'record_my_gemini_key_result'
      )
      and p.prosecdef) as definer_rpcs;

-- ---------------------------------------------------------------------------
-- Admin shared trial pool: admin adds multiple Gemini keys used by ALL
-- students/teachers first (trial), then the user's own keys. Same encryption
-- and owner-scoping rules: ciphertext only, no direct table access, admin
-- CRUD verified against profiles.role, ciphertext fetch for any approved
-- authenticated user (useless without the server encryption secret).
-- Cooldown recording for the shared pool is admin-only to prevent a student
-- poisoning the pool; per-instance in-memory cooldown still rotates keys
-- within/across requests on each server instance.
-- ---------------------------------------------------------------------------

create table if not exists public.admin_gemini_keys (
  id uuid primary key default gen_random_uuid(),
  created_by uuid references public.profiles(id) on delete set null,
  label text not null default '',
  masked_last4 text not null,
  key_fingerprint text not null unique,
  ciphertext text not null,
  iv text not null,
  "position" integer not null default 1,
  is_enabled boolean not null default true,
  cooldown_until timestamptz,
  last_error_kind text,
  last_used_at timestamptz,
  last_success_at timestamptz,
  failure_count integer not null default 0,
  success_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists admin_gemini_keys_position_idx
  on public.admin_gemini_keys ("position", created_at);

alter table public.admin_gemini_keys enable row level security;
revoke all on table public.admin_gemini_keys from anon, authenticated;

create or replace function public.is_approved_admin()
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin' and account_status = 'approved'
  );
$$;

create or replace function public.is_approved_user()
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and account_status = 'approved'
  );
$$;

create or replace function public.list_admin_gemini_keys()
returns table (
  id uuid, label text, masked text, "position" integer, is_enabled boolean,
  cooldown_until timestamptz, last_error_kind text, last_used_at timestamptz,
  last_success_at timestamptz, failure_count integer, success_count integer,
  created_at timestamptz, updated_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_approved_admin() then
    raise exception 'Admin only';
  end if;
  return query
    select k.id, k.label, '••••' || k.masked_last4, k."position", k.is_enabled,
           k.cooldown_until, k.last_error_kind, k.last_used_at, k.last_success_at,
           k.failure_count, k.success_count, k.created_at, k.updated_at
    from public.admin_gemini_keys k
    order by k."position", k.created_at;
end;
$$;

create or replace function public.upsert_admin_gemini_key(
  p_label text, p_masked_last4 text, p_key_fingerprint text,
  p_ciphertext text, p_iv text
)
returns table (
  id uuid, label text, masked text, "position" integer, is_enabled boolean,
  cooldown_until timestamptz, last_error_kind text, last_used_at timestamptz,
  last_success_at timestamptz, failure_count integer, success_count integer,
  created_at timestamptz, updated_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_count integer;
begin
  if not public.is_approved_admin() then
    raise exception 'Admin only';
  end if;
  if coalesce(length(trim(p_ciphertext)), 0) < 16
     or coalesce(length(trim(p_iv)), 0) < 8
     or coalesce(length(trim(p_key_fingerprint)), 0) < 16 then
    raise exception 'Invalid encrypted key payload';
  end if;
  insert into public.admin_gemini_keys (
    created_by, label, masked_last4, key_fingerprint, ciphertext, iv, "position"
  )
  values (
    auth.uid(), left(coalesce(trim(p_label), ''), 60),
    right(coalesce(trim(p_masked_last4), '••••'), 4),
    trim(p_key_fingerprint), trim(p_ciphertext), trim(p_iv),
    coalesce((select max("position") + 1 from public.admin_gemini_keys), 1)
  )
  on conflict (key_fingerprint) do update
    set label = case when excluded.label <> '' then excluded.label else public.admin_gemini_keys.label end,
        masked_last4 = excluded.masked_last4,
        ciphertext = excluded.ciphertext,
        iv = excluded.iv,
        is_enabled = true,
        cooldown_until = null,
        last_error_kind = null,
        updated_at = now()
  returning public.admin_gemini_keys.id into v_id;

  select count(*) into v_count from public.admin_gemini_keys;
  if v_count > 20 then
    delete from public.admin_gemini_keys where id = v_id;
    raise exception 'GEMINI_KEY_LIMIT_REACHED';
  end if;
  return query select * from public.list_admin_gemini_keys() l where l.id = v_id;
end;
$$;

create or replace function public.delete_admin_gemini_key(p_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare v_deleted integer;
begin
  if not public.is_approved_admin() then raise exception 'Admin only'; end if;
  delete from public.admin_gemini_keys where id = p_id;
  get diagnostics v_deleted = row_count;
  return v_deleted > 0;
end;
$$;

create or replace function public.set_admin_gemini_key_enabled(p_id uuid, p_enabled boolean)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare v_updated integer;
begin
  if not public.is_approved_admin() then raise exception 'Admin only'; end if;
  update public.admin_gemini_keys
  set is_enabled = coalesce(p_enabled, true),
      cooldown_until = case when coalesce(p_enabled, true) then null else cooldown_until end,
      updated_at = now()
  where id = p_id;
  get diagnostics v_updated = row_count;
  return v_updated > 0;
end;
$$;

create or replace function public.reorder_admin_gemini_keys(p_ids uuid[])
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_approved_admin() then raise exception 'Admin only'; end if;
  update public.admin_gemini_keys k
  set "position" = ordered.pos, updated_at = now()
  from (select id, row_number() over () as pos
        from unnest(coalesce(p_ids, array[]::uuid[])) as id) ordered
  where k.id = ordered.id;
  return true;
end;
$$;

-- Shared-pool ciphertexts for any approved authenticated user (trial use).
create or replace function public.get_admin_gemini_key_ciphertexts()
returns table (
  id uuid, label text, masked text, ciphertext text, iv text,
  "position" integer, cooldown_until timestamptz
)
language sql
security definer
set search_path = public
as $$
  select k.id, k.label, '••••' || k.masked_last4, k.ciphertext, k.iv,
         k."position", k.cooldown_until
  from public.admin_gemini_keys k
  where k.is_enabled and public.is_approved_user()
  order by k."position", k.created_at;
$$;

create or replace function public.record_admin_gemini_key_result(
  p_id uuid, p_success boolean,
  p_error_kind text default null, p_cooldown_seconds integer default 0
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare v_updated integer;
begin
  if not public.is_approved_admin() then raise exception 'Admin only'; end if;
  update public.admin_gemini_keys
  set last_used_at = now(),
      last_success_at = case when p_success then now() else last_success_at end,
      success_count = success_count + case when p_success then 1 else 0 end,
      failure_count = failure_count + case when p_success then 0 else 1 end,
      last_error_kind = case when p_success then null else left(coalesce(p_error_kind, 'other'), 40) end,
      cooldown_until = case
        when p_success then null
        when coalesce(p_cooldown_seconds, 0) > 0
          then now() + make_interval(secs => least(p_cooldown_seconds, 86400))
        else cooldown_until end,
      updated_at = now()
  where id = p_id;
  get diagnostics v_updated = row_count;
  return v_updated > 0;
end;
$$;

revoke all on function public.is_approved_admin() from public, anon;
revoke all on function public.is_approved_user() from public, anon;
revoke all on function public.list_admin_gemini_keys() from public, anon;
revoke all on function public.upsert_admin_gemini_key(text, text, text, text, text) from public, anon;
revoke all on function public.delete_admin_gemini_key(uuid) from public, anon;
revoke all on function public.set_admin_gemini_key_enabled(uuid, boolean) from public, anon;
revoke all on function public.reorder_admin_gemini_keys(uuid[]) from public, anon;
revoke all on function public.get_admin_gemini_key_ciphertexts() from public, anon;
revoke all on function public.record_admin_gemini_key_result(uuid, boolean, text, integer) from public, anon;

grant execute on function public.is_approved_admin() to authenticated;
grant execute on function public.is_approved_user() to authenticated;
grant execute on function public.list_admin_gemini_keys() to authenticated;
grant execute on function public.upsert_admin_gemini_key(text, text, text, text, text) to authenticated;
grant execute on function public.delete_admin_gemini_key(uuid) to authenticated;
grant execute on function public.set_admin_gemini_key_enabled(uuid, boolean) to authenticated;
grant execute on function public.reorder_admin_gemini_keys(uuid[]) to authenticated;
grant execute on function public.get_admin_gemini_key_ciphertexts() to authenticated;
grant execute on function public.record_admin_gemini_key_result(uuid, boolean, text, integer) to authenticated;

select
  (select count(*) from public.admin_gemini_keys) >= 0 as admin_table_ready,
  (select relrowsecurity from pg_class where oid = 'public.admin_gemini_keys'::regclass) as admin_rls_enabled,
  (select count(*) from pg_policies
    where schemaname = 'public' and tablename = 'admin_gemini_keys') as admin_direct_policies;
