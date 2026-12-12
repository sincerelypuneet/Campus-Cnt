-- CampusSpace Supabase / Postgres persistence schema
-- Supports both:
--   1) Legacy JSON collection store (`public.campusspace_collections`)
--   2) Normalized relational entity tables (`SUPABASE_STORAGE_MODE=relational`)
--
-- Run this SQL once in your Supabase SQL Editor, then set:
--   SUPABASE_URL=https://<project-ref>.supabase.co
--   SUPABASE_SERVICE_ROLE_KEY=<your-service-role-key>
--   SUPABASE_STORAGE_MODE=relational   (optional; defaults to collections for backwards compatibility)
--
-- After running this SQL, run `npm run supabase:migrate` locally to upload `backend/data/*.json`.

-- 1. Collection store (used for small config collections and legacy fallback)
create table if not exists public.campusspace_collections (
  collection_name text primary key,
  records jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);

create index if not exists idx_campusspace_collections_updated_at
  on public.campusspace_collections (updated_at desc);

alter table public.campusspace_collections enable row level security;
revoke all on table public.campusspace_collections from anon, authenticated;
grant select, insert, update, delete on table public.campusspace_collections to service_role;

-- 2. Normalized Relational Tables (for large/high-write collections)
create table if not exists public.campus_users (
  id text primary key,
  email text,
  role text,
  student_id text,
  teacher_id text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  data jsonb not null
);
create index if not exists idx_campus_users_email on public.campus_users (lower(email));
create index if not exists idx_campus_users_role on public.campus_users (role);

create table if not exists public.campus_students (
  id text primary key,
  email text,
  student_id text,
  department text,
  program text,
  semester text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  data jsonb not null
);
create index if not exists idx_campus_students_email on public.campus_students (lower(email));
create index if not exists idx_campus_students_code on public.campus_students (lower(student_id));
create index if not exists idx_campus_students_dept_sem on public.campus_students (department, semester);

create table if not exists public.campus_teachers (
  id text primary key,
  email text,
  department_id text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  data jsonb not null
);
create index if not exists idx_campus_teachers_email on public.campus_teachers (lower(email));
create index if not exists idx_campus_teachers_dept on public.campus_teachers (department_id);

create table if not exists public.campus_classrooms (
  id text primary key,
  room_number text,
  building text,
  floor text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  data jsonb not null
);
create index if not exists idx_campus_classrooms_building on public.campus_classrooms (building, floor);

create table if not exists public.campus_laboratories (
  id text primary key,
  name text,
  category text,
  building text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  data jsonb not null
);
create index if not exists idx_campus_labs_category on public.campus_laboratories (category);

create table if not exists public.campus_timetable (
  id text primary key,
  day text,
  teacher_id text,
  classroom_id text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  data jsonb not null
);
create index if not exists idx_campus_timetable_day_room on public.campus_timetable (day, classroom_id);
create index if not exists idx_campus_timetable_teacher on public.campus_timetable (teacher_id);

create table if not exists public.campus_classroom_reservations (
  id text primary key,
  classroom_id text,
  student_id text,
  date text,
  status text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  data jsonb not null
);
create index if not exists idx_campus_res_date_room on public.campus_classroom_reservations (date, classroom_id);
create index if not exists idx_campus_res_student on public.campus_classroom_reservations (student_id);

create table if not exists public.campus_lab_bookings (
  id text primary key,
  lab_id text,
  computer_id text,
  user_id text,
  date text,
  status text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  data jsonb not null
);
create index if not exists idx_campus_lab_bookings_date_lab on public.campus_lab_bookings (date, lab_id);
create index if not exists idx_campus_lab_bookings_user on public.campus_lab_bookings (user_id);

create table if not exists public.campus_maintenance (
  id text primary key,
  type text,
  lab_id text,
  classroom_id text,
  date text,
  status text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  data jsonb not null
);
create index if not exists idx_campus_maint_date on public.campus_maintenance (date, type);

create table if not exists public.campus_notifications (
  id text primary key,
  user_id text,
  target_role text,
  read boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  data jsonb not null
);
create index if not exists idx_campus_notif_user_role on public.campus_notifications (user_id, target_role, created_at desc);

create table if not exists public.campus_audit_logs (
  id text primary key,
  actor_id text,
  action text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  data jsonb not null
);
create index if not exists idx_campus_audit_created_at on public.campus_audit_logs (created_at desc);
create index if not exists idx_campus_audit_action on public.campus_audit_logs (action);

create table if not exists public.campus_timetable_overrides (
  id text primary key,
  classroom_id text,
  teacher_id text,
  start_date text,
  end_date text,
  mode text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  data jsonb not null
);
create index if not exists idx_campus_tt_overrides_dates on public.campus_timetable_overrides (start_date, end_date, classroom_id);

create table if not exists public.campus_push_subscriptions (
  id text primary key,
  user_id text,
  role text,
  endpoint text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  data jsonb not null
);
create index if not exists idx_campus_push_user on public.campus_push_subscriptions (user_id, active);

create table if not exists public.campus_rate_limits (
  bucket_key text primary key,
  count integer not null default 0,
  reset_at timestamptz not null,
  updated_at timestamptz not null default now()
);
create index if not exists idx_campus_rate_limits_reset on public.campus_rate_limits (reset_at);

alter table public.campus_users enable row level security;
alter table public.campus_students enable row level security;
alter table public.campus_teachers enable row level security;
alter table public.campus_classrooms enable row level security;
alter table public.campus_laboratories enable row level security;
alter table public.campus_timetable enable row level security;
alter table public.campus_timetable_overrides enable row level security;
alter table public.campus_classroom_reservations enable row level security;
alter table public.campus_lab_bookings enable row level security;
alter table public.campus_maintenance enable row level security;
alter table public.campus_notifications enable row level security;
alter table public.campus_push_subscriptions enable row level security;
alter table public.campus_audit_logs enable row level security;
alter table public.campus_rate_limits enable row level security;

revoke all on table
  public.campus_users,
  public.campus_students,
  public.campus_teachers,
  public.campus_classrooms,
  public.campus_laboratories,
  public.campus_timetable,
  public.campus_timetable_overrides,
  public.campus_classroom_reservations,
  public.campus_lab_bookings,
  public.campus_maintenance,
  public.campus_notifications,
  public.campus_push_subscriptions,
  public.campus_audit_logs,
  public.campus_rate_limits
from anon, authenticated;

grant select, insert, update, delete on table
  public.campus_users,
  public.campus_students,
  public.campus_teachers,
  public.campus_classrooms,
  public.campus_laboratories,
  public.campus_timetable,
  public.campus_timetable_overrides,
  public.campus_classroom_reservations,
  public.campus_lab_bookings,
  public.campus_maintenance,
  public.campus_notifications,
  public.campus_push_subscriptions,
  public.campus_audit_logs,
  public.campus_rate_limits
to service_role;

-- 3. Atomic Postgres RPCs for multi-instance / serverless concurrency safety
create or replace function public.consume_rate_limit(
  p_bucket_key text,
  p_window_ms integer,
  p_max integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := now();
  v_reset timestamptz := v_now + (p_window_ms * interval '1 millisecond');
  v_count integer;
  v_existing_reset timestamptz;
begin
  perform pg_advisory_xact_lock(hashtext('rate:' || p_bucket_key));

  select count, reset_at into v_count, v_existing_reset
  from public.campus_rate_limits
  where bucket_key = p_bucket_key;

  if not found or v_now >= v_existing_reset then
    insert into public.campus_rate_limits (bucket_key, count, reset_at, updated_at)
    values (p_bucket_key, 1, v_reset, v_now)
    on conflict (bucket_key) do update
      set count = 1, reset_at = v_reset, updated_at = v_now;
    return jsonb_build_object('allowed', true, 'count', 1, 'retry_after_seconds', 0);
  end if;

  v_count := v_count + 1;
  update public.campus_rate_limits
    set count = v_count, updated_at = v_now
    where bucket_key = p_bucket_key;

  return jsonb_build_object(
    'allowed', v_count <= p_max,
    'count', v_count,
    'retry_after_seconds', greatest(1, ceil(extract(epoch from (v_existing_reset - v_now)))::integer)
  );
end;
$$;

create or replace function public.reserve_classroom_atomic(
  p_id text,
  p_classroom_id text,
  p_student_id text,
  p_date text,
  p_start_time text,
  p_end_time text,
  p_payload jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_conflict_id text;
begin
  perform pg_advisory_xact_lock(hashtext('classroom:' || p_classroom_id || ':' || p_date));

  select id into v_conflict_id
  from public.campus_classroom_reservations
  where classroom_id = p_classroom_id
    and date = p_date
    and active = true
    and lower(coalesce(status, 'confirmed')) not in ('cancelled', 'canceled', 'rejected', 'denied', 'expired', 'completed', 'resolved', 'released')
    and (data->>'startTime') < p_end_time
    and (data->>'endTime') > p_start_time
  limit 1;

  if v_conflict_id is not null then
    return jsonb_build_object('inserted', false, 'conflict_id', v_conflict_id);
  end if;

  insert into public.campus_classroom_reservations (id, classroom_id, student_id, date, status, active, created_at, updated_at, data)
  values (p_id, p_classroom_id, p_student_id, p_date, coalesce(p_payload->>'status', 'confirmed'), true, now(), now(), p_payload);

  return jsonb_build_object('inserted', true, 'id', p_id);
end;
$$;

create or replace function public.book_lab_computer_atomic(
  p_id text,
  p_lab_id text,
  p_computer_id text,
  p_user_id text,
  p_date text,
  p_start_time text,
  p_end_time text,
  p_payload jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_conflict_id text;
begin
  perform pg_advisory_xact_lock(hashtext('lab_pc:' || p_lab_id || ':' || p_computer_id || ':' || p_date));

  select id into v_conflict_id
  from public.campus_lab_bookings
  where lab_id = p_lab_id
    and computer_id = p_computer_id
    and date = p_date
    and active = true
    and lower(coalesce(status, '')) in ('confirmed', 'approved')
    and (data->>'startTime') < p_end_time
    and (data->>'endTime') > p_start_time
  limit 1;

  if v_conflict_id is not null then
    return jsonb_build_object('inserted', false, 'conflict_id', v_conflict_id);
  end if;

  insert into public.campus_lab_bookings (id, lab_id, computer_id, user_id, date, status, active, created_at, updated_at, data)
  values (p_id, p_lab_id, p_computer_id, p_user_id, p_date, coalesce(p_payload->>'status', 'confirmed'), true, now(), now(), p_payload);

  return jsonb_build_object('inserted', true, 'id', p_id);
end;
$$;

revoke all on function public.consume_rate_limit(text, integer, integer) from public, anon, authenticated;
revoke all on function public.reserve_classroom_atomic(text, text, text, text, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.book_lab_computer_atomic(text, text, text, text, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.consume_rate_limit(text, integer, integer) to service_role;
grant execute on function public.reserve_classroom_atomic(text, text, text, text, text, text, jsonb) to service_role;
grant execute on function public.book_lab_computer_atomic(text, text, text, text, text, text, text, jsonb) to service_role;
