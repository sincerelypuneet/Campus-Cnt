-- CampusSpace Cloudflare D1 (SQLite) persistence schema
-- Supports both:
--   1) Collection JSON store (`campusspace_collections`)
--   2) Normalized relational entity tables (`CLOUDFLARE_STORAGE_MODE=relational`)
--
-- Apply via Wrangler:
--   npx wrangler d1 execute <database-name> --remote --file=backend/cloudflare-d1-schema.sql
--
-- Then upload initial data from `backend/data/*.json` via:
--   CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_D1_DATABASE_ID=... CLOUDFLARE_API_TOKEN=... npm run cloudflare:migrate

-- 1. Collection store (used for small config collections and collections-mode storage)
CREATE TABLE IF NOT EXISTS campusspace_collections (
  collection_name TEXT PRIMARY KEY,
  records TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_campusspace_collections_updated_at
  ON campusspace_collections (updated_at);

-- 2. Normalized Relational Tables (used when CLOUDFLARE_STORAGE_MODE=relational)
CREATE TABLE IF NOT EXISTS campus_users (
  id TEXT PRIMARY KEY,
  email TEXT,
  role TEXT,
  student_id TEXT,
  teacher_id TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_campus_users_email ON campus_users (lower(email));
CREATE INDEX IF NOT EXISTS idx_campus_users_role ON campus_users (role);

CREATE TABLE IF NOT EXISTS campus_students (
  id TEXT PRIMARY KEY,
  email TEXT,
  student_id TEXT,
  department TEXT,
  program TEXT,
  semester TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_campus_students_email ON campus_students (lower(email));
CREATE INDEX IF NOT EXISTS idx_campus_students_code ON campus_students (lower(student_id));
CREATE INDEX IF NOT EXISTS idx_campus_students_dept_sem ON campus_students (department, semester);

CREATE TABLE IF NOT EXISTS campus_teachers (
  id TEXT PRIMARY KEY,
  email TEXT,
  department_id TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_campus_teachers_email ON campus_teachers (lower(email));
CREATE INDEX IF NOT EXISTS idx_campus_teachers_dept ON campus_teachers (department_id);

CREATE TABLE IF NOT EXISTS campus_classrooms (
  id TEXT PRIMARY KEY,
  room_number TEXT,
  building TEXT,
  floor TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_campus_classrooms_building ON campus_classrooms (building, floor);

CREATE TABLE IF NOT EXISTS campus_laboratories (
  id TEXT PRIMARY KEY,
  name TEXT,
  category TEXT,
  building TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_campus_labs_category ON campus_laboratories (category);

CREATE TABLE IF NOT EXISTS campus_timetable (
  id TEXT PRIMARY KEY,
  day TEXT,
  teacher_id TEXT,
  classroom_id TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_campus_timetable_day_room ON campus_timetable (day, classroom_id);
CREATE INDEX IF NOT EXISTS idx_campus_timetable_teacher ON campus_timetable (teacher_id);

CREATE TABLE IF NOT EXISTS campus_classroom_reservations (
  id TEXT PRIMARY KEY,
  classroom_id TEXT,
  student_id TEXT,
  date TEXT,
  status TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_campus_res_date_room ON campus_classroom_reservations (date, classroom_id);
CREATE INDEX IF NOT EXISTS idx_campus_res_student ON campus_classroom_reservations (student_id);

CREATE TABLE IF NOT EXISTS campus_lab_bookings (
  id TEXT PRIMARY KEY,
  lab_id TEXT,
  computer_id TEXT,
  user_id TEXT,
  date TEXT,
  status TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_campus_lab_bookings_date_lab ON campus_lab_bookings (date, lab_id);
CREATE INDEX IF NOT EXISTS idx_campus_lab_bookings_user ON campus_lab_bookings (user_id);

CREATE TABLE IF NOT EXISTS campus_maintenance (
  id TEXT PRIMARY KEY,
  type TEXT,
  lab_id TEXT,
  classroom_id TEXT,
  date TEXT,
  status TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_campus_maint_date ON campus_maintenance (date, type);

CREATE TABLE IF NOT EXISTS campus_notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  target_role TEXT,
  read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_campus_notif_user_role ON campus_notifications (user_id, target_role, created_at);

CREATE TABLE IF NOT EXISTS campus_audit_logs (
  id TEXT PRIMARY KEY,
  actor_id TEXT,
  action TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_campus_audit_created_at ON campus_audit_logs (created_at);
CREATE INDEX IF NOT EXISTS idx_campus_audit_action ON campus_audit_logs (action);

CREATE TABLE IF NOT EXISTS campus_timetable_overrides (
  id TEXT PRIMARY KEY,
  classroom_id TEXT,
  teacher_id TEXT,
  start_date TEXT,
  end_date TEXT,
  mode TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_campus_tt_overrides_dates ON campus_timetable_overrides (start_date, end_date, classroom_id);

CREATE TABLE IF NOT EXISTS campus_push_subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  role TEXT,
  endpoint TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_campus_push_user ON campus_push_subscriptions (user_id, active);

CREATE TABLE IF NOT EXISTS campus_rate_limits (
  bucket_key TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0,
  reset_at INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_campus_rate_limits_reset ON campus_rate_limits (reset_at);
