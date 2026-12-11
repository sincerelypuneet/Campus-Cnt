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

alter table public.campus_users enable row level security;
alter table public.campus_students enable row level security;
alter table public.campus_teachers enable row level security;
alter table public.campus_classrooms enable row level security;
alter table public.campus_laboratories enable row level security;
alter table public.campus_timetable enable row level security;
alter table public.campus_classroom_reservations enable row level security;
alter table public.campus_lab_bookings enable row level security;
alter table public.campus_maintenance enable row level security;
alter table public.campus_notifications enable row level security;
alter table public.campus_audit_logs enable row level security;

revoke all on table
  public.campus_users,
  public.campus_students,
  public.campus_teachers,
  public.campus_classrooms,
  public.campus_laboratories,
  public.campus_timetable,
  public.campus_classroom_reservations,
  public.campus_lab_bookings,
  public.campus_maintenance,
  public.campus_notifications,
  public.campus_audit_logs
from anon, authenticated;

grant select, insert, update, delete on table
  public.campus_users,
  public.campus_students,
  public.campus_teachers,
  public.campus_classrooms,
  public.campus_laboratories,
  public.campus_timetable,
  public.campus_classroom_reservations,
  public.campus_lab_bookings,
  public.campus_maintenance,
  public.campus_notifications,
  public.campus_audit_logs
to service_role;
