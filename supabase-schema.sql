-- =====================================================================
-- NoteBase Supabase Production SQL Schema (Self-Healing & Idempotent)
-- Run this in your Supabase Dashboard: SQL Editor -> New Query -> Run
-- Safe to run multiple times without any errors or duplicate policy conflicts.
-- =====================================================================

-- Enable extensions
create extension if not exists "pgcrypto";

-- =====================================================================
-- 1. TABLES DEFINITIONS
-- =====================================================================

-- 1A. NOTES TABLE (Stores Notes PDF metadata & Google Drive public links)
create table if not exists public.notes (
  id text primary key,
  title text not null,
  year text not null,
  branch text not null,
  semester text not null,
  subject text not null,
  code text default 'DOC101',
  pages integer default 0,
  size text default '',
  owner text default 'Department Faculty',
  file_url text,           -- Google Drive public shareable link
  file_path text,          -- Google Drive file ID
  created_at timestamp with time zone default timezone('utc'::text, now()) not null
);

-- Ensure all columns exist even if table was created previously with older schema
alter table public.notes add column if not exists file_url text;
alter table public.notes add column if not exists file_path text;
alter table public.notes add column if not exists code text default 'DOC101';
alter table public.notes add column if not exists pages integer default 0;
alter table public.notes add column if not exists size text default '';
alter table public.notes add column if not exists owner text default 'Department Faculty';

create index if not exists idx_notes_lookup on public.notes(year, branch, semester, subject);


-- 1B. PYQS TABLE (Stores PYQ PDF metadata & Google Drive public links)
create table if not exists public.pyqs (
  id text primary key,
  title text not null,
  year text not null,
  branch text not null,
  semester text not null,
  subject text not null,
  code text default 'PYQ101',
  pages integer default 0,
  size text default '',
  owner text default 'Department Faculty',
  file_url text,           -- Google Drive public shareable link
  file_path text,          -- Google Drive file ID
  created_at timestamp with time zone default timezone('utc'::text, now()) not null
);

alter table public.pyqs add column if not exists file_url text;
alter table public.pyqs add column if not exists file_path text;
alter table public.pyqs add column if not exists code text default 'PYQ101';
alter table public.pyqs add column if not exists pages integer default 0;
alter table public.pyqs add column if not exists size text default '';
alter table public.pyqs add column if not exists owner text default 'Department Faculty';

create index if not exists idx_pyqs_lookup on public.pyqs(year, branch, semester, subject);


-- 1C. LAB MANUALS TABLE (Stores Lab Manual PDF metadata & Google Drive public links)
create table if not exists public.lab_manuals (
  id text primary key,
  title text not null,
  year text not null,
  branch text not null,
  semester text not null,
  subject text not null,
  code text default 'LAB101',
  pages integer default 0,
  size text default '',
  owner text default 'Department Faculty',
  file_url text,           -- Google Drive public shareable link
  file_path text,          -- Google Drive file ID
  created_at timestamp with time zone default timezone('utc'::text, now()) not null
);

alter table public.lab_manuals add column if not exists file_url text;
alter table public.lab_manuals add column if not exists file_path text;
alter table public.lab_manuals add column if not exists code text default 'LAB101';
alter table public.lab_manuals add column if not exists pages integer default 0;
alter table public.lab_manuals add column if not exists size text default '';
alter table public.lab_manuals add column if not exists owner text default 'Department Faculty';

create index if not exists idx_lab_manuals_lookup on public.lab_manuals(year, branch, semester, subject);


-- 1D. DOCUMENTS TABLE (Legacy fallback for backwards compatibility)
create table if not exists public.documents (
  id text primary key,
  title text not null,
  subject text not null,
  code text default 'DOC101',
  year text not null,
  branch text not null,
  semester text not null,
  type text not null default 'Notes',
  pages integer default 0,
  size text default '',
  owner text default 'Department Faculty',
  file_url text,
  file_path text,
  created_at timestamp with time zone default timezone('utc'::text, now()) not null
);

alter table public.documents add column if not exists file_url text;
alter table public.documents add column if not exists file_path text;
alter table public.documents add column if not exists code text default 'DOC101';
alter table public.documents add column if not exists pages integer default 0;
alter table public.documents add column if not exists size text default '';
alter table public.documents add column if not exists owner text default 'Department Faculty';


-- 2. SUBJECTS TABLE (Dynamic subjects managed by Admin & Coordinators)
create table if not exists public.subjects (
  id uuid default gen_random_uuid() primary key,
  title text not null,
  code text not null,
  year text not null,
  branch text not null,
  semester text not null,
  category text not null default 'Subject',
  unit_snippets text[] default '{}'::text[],
  pyq_snippets text[] default '{}'::text[],
  created_at timestamp with time zone default timezone('utc'::text, now()) not null
);

alter table public.subjects add column if not exists category text not null default 'Subject';
alter table public.subjects add column if not exists unit_snippets text[] default '{}'::text[];
alter table public.subjects add column if not exists pyq_snippets text[] default '{}'::text[];

create index if not exists idx_subjects_lookup on public.subjects(year, branch, semester);


-- 3. LECTURES TABLE (Video classes, YouTube/Drive links)
create table if not exists public.lectures (
  id text primary key,
  title text not null,
  subject text not null,
  semester text not null,
  year text not null,
  branch text not null,
  faculty text default 'Department Faculty',
  link text,
  video_file_url text,
  date text default current_date::text,
  created_at timestamp with time zone default timezone('utc'::text, now()) not null
);

alter table public.lectures add column if not exists faculty text default 'Department Faculty';
alter table public.lectures add column if not exists link text;
alter table public.lectures add column if not exists video_file_url text;
alter table public.lectures add column if not exists date text default current_date::text;

create index if not exists idx_lectures_lookup on public.lectures(year, branch, semester, subject);


-- 4. COORDINATORS TABLE (Stores Coordinators, branch/year assignments, and login passwords)
create table if not exists public.coordinators (
  id text primary key,
  name text not null,
  branch text not null,
  year text not null,
  password text not null default '',
  initials text default '',
  mobile_number text default '',
  status text not null default 'Active',
  created_at timestamp with time zone default timezone('utc'::text, now()) not null
);

alter table public.coordinators add column if not exists password text not null default '';
alter table public.coordinators add column if not exists initials text default '';
alter table public.coordinators add column if not exists mobile_number text default '';
alter table public.coordinators add column if not exists status text not null default 'Active';
alter table public.coordinators add column if not exists active_session_id text;
alter table public.coordinators add column if not exists session_expires_at timestamp with time zone;

create index if not exists idx_coordinators_lookup on public.coordinators(year, branch);


-- 5. ADMIN CREDENTIALS TABLE (Stores Admin ID, Password, and Google Drive Cloud Sync)
create table if not exists public.admin_credentials (
  id text primary key,
  password text not null,
  updated_at timestamp with time zone default timezone('utc'::text, now()) not null
);

alter table public.admin_credentials add column if not exists gdrive_webhook text;
alter table public.admin_credentials add column if not exists gdrive_folder_id text;
alter table public.admin_credentials add column if not exists active_drive_id text;
alter table public.admin_credentials add column if not exists gdrive_drives jsonb default '[]'::jsonb;
alter table public.admin_credentials add column if not exists material_counts jsonb;
alter table public.admin_credentials add column if not exists active_session_id text;
alter table public.admin_credentials add column if not exists session_expires_at timestamp with time zone;
alter table public.admin_credentials add column if not exists updated_at timestamp with time zone default timezone('utc'::text, now()) not null;

-- Note: Initial Admin credentials must be seeded via `ADMIN_DEFAULT_PASSWORD` env var on first boot
-- or inserted manually below using a freshly generated scrypt/password hash. Never commit default passwords!
-- Example manual seed:
-- insert into public.admin_credentials (id, password)
-- select 'admin', '<your-scrypt-hash>'
-- where not exists (select 1 from public.admin_credentials);


-- 5B. COORDINATOR ISSUES TABLE (Coordinator-submitted issues managed & deleted by Admin)
create table if not exists public.coordinator_issues (
  id text primary key,
  coordinator_id text,
  coordinator_name text not null,
  year text not null,
  branch text not null,
  subject text not null,
  description text not null,
  status text not null default 'Open',
  admin_reply text,
  created_at timestamp with time zone default timezone('utc'::text, now()) not null,
  updated_at timestamp with time zone default timezone('utc'::text, now()) not null
);

alter table public.coordinator_issues add column if not exists coordinator_id text;
alter table public.coordinator_issues add column if not exists admin_reply text;
alter table public.coordinator_issues add column if not exists updated_at timestamp with time zone default timezone('utc'::text, now()) not null;

create index if not exists idx_coordinator_issues_lookup on public.coordinator_issues(year, branch, status);


-- 5C. STUDENT ISSUES TABLE (Student-submitted issues viewed, solved, & deleted only by Admin)
create table if not exists public.student_issues (
  id text primary key,
  student_name text not null,
  year text not null,
  branch text not null,
  subject text not null,
  description text not null,
  status text not null default 'Open',
  admin_reply text,
  created_at timestamp with time zone default timezone('utc'::text, now()) not null,
  updated_at timestamp with time zone default timezone('utc'::text, now()) not null
);

alter table public.student_issues add column if not exists admin_reply text;
alter table public.student_issues add column if not exists updated_at timestamp with time zone default timezone('utc'::text, now()) not null;

create index if not exists idx_student_issues_lookup on public.student_issues(year, branch, status);


-- 5D. COORDINATOR LOGIN LOGS TABLE (Audit history stored in DB; Admin views latest 10 & can delete by date range)
create table if not exists public.coordinator_login_logs (
  id text primary key,
  coordinator_id text,
  coordinator_name text not null,
  year text not null,
  branch text not null,
  ip_address text default 'unknown',
  user_agent text default '',
  logged_in_at timestamp with time zone default timezone('utc'::text, now()) not null
);

create index if not exists idx_coordinator_login_logs_time on public.coordinator_login_logs(logged_in_at desc);

-- 5D. Coordinator Messages Table (Admin <-> Coordinator direct communication & Seen tracking)
create table if not exists public.coordinator_messages (
  id text primary key,
  year text not null,
  branch text not null,
  coordinator_id text,
  coordinator_name text not null default '',
  sender_role text not null default 'admin',
  sender_name text not null default 'Administrator',
  message text not null,
  is_seen boolean not null default false,
  seen_at timestamp with time zone,
  seen_by_coordinator_id text,
  seen_by_coordinator_name text,
  created_at timestamp with time zone default timezone('utc'::text, now()) not null
);

create index if not exists idx_coordinator_messages_target on public.coordinator_messages(year, branch, created_at desc);


-- 5E. Persistent Auth Rate-Limit Lockouts Table (Shared across serverless instances)
create table if not exists public.auth_rate_limits (
  key text primary key,
  attempts integer not null default 0,
  locked_until timestamp with time zone,
  updated_at timestamp with time zone default timezone('utc'::text, now()) not null
);


-- 5F. Student Portal Analytics Table (Tracks portal loads & filter search counts over time)
create table if not exists public.student_analytics (
  id text primary key,
  event_type text not null,
  year text not null default '',
  branch text not null default '',
  semester text not null default '',
  material_type text not null default '',
  filter_key text not null default '',
  platform text not null default 'web',
  created_at timestamp with time zone default timezone('utc'::text, now()) not null
);

alter table public.student_analytics add column if not exists material_type text not null default '';
alter table public.student_analytics add column if not exists filter_key text not null default '';
alter table public.student_analytics add column if not exists platform text not null default 'web';

create index if not exists idx_student_analytics_created_at on public.student_analytics(created_at desc);
create index if not exists idx_student_analytics_type_time on public.student_analytics(event_type, created_at desc);
create index if not exists idx_student_analytics_filter on public.student_analytics(filter_key, created_at desc);


-- =====================================================================
-- 6. STRICT PRODUCTION ROW LEVEL SECURITY (RLS) POLICIES
-- Sensitive staff/audit/issue/rate-limit tables are completely blocked for
-- `anon` and `authenticated`; only `service_role` on the Next.js server can access them.
-- Student curriculum tables allow read-only `SELECT` for `anon`/`authenticated`.
-- =====================================================================

-- Enable RLS on all tables
alter table public.notes enable row level security;
alter table public.pyqs enable row level security;
alter table public.lab_manuals enable row level security;
alter table public.documents enable row level security;
alter table public.subjects enable row level security;
alter table public.lectures enable row level security;
alter table public.coordinators enable row level security;
alter table public.admin_credentials enable row level security;
alter table public.coordinator_issues enable row level security;
alter table public.student_issues enable row level security;
alter table public.coordinator_login_logs enable row level security;
alter table public.coordinator_messages enable row level security;
alter table public.auth_rate_limits enable row level security;
alter table public.student_analytics enable row level security;

-- Drop any legacy permissive policies
drop policy if exists "Allow all for notes" on public.notes;
drop policy if exists "Allow public read for notes" on public.notes;
drop policy if exists "Allow insert for notes" on public.notes;
drop policy if exists "Allow update for notes" on public.notes;
drop policy if exists "Allow delete for notes" on public.notes;
drop policy if exists "Public read for notes" on public.notes;

drop policy if exists "Allow all for pyqs" on public.pyqs;
drop policy if exists "Allow public read for pyqs" on public.pyqs;
drop policy if exists "Allow insert for pyqs" on public.pyqs;
drop policy if exists "Allow update for pyqs" on public.pyqs;
drop policy if exists "Allow delete for pyqs" on public.pyqs;
drop policy if exists "Public read for pyqs" on public.pyqs;

drop policy if exists "Allow all for lab_manuals" on public.lab_manuals;
drop policy if exists "Allow public read for lab_manuals" on public.lab_manuals;
drop policy if exists "Allow insert for lab_manuals" on public.lab_manuals;
drop policy if exists "Allow update for lab_manuals" on public.lab_manuals;
drop policy if exists "Allow delete for lab_manuals" on public.lab_manuals;
drop policy if exists "Public read for lab_manuals" on public.lab_manuals;

drop policy if exists "Allow all for documents" on public.documents;
drop policy if exists "Allow public read for documents" on public.documents;
drop policy if exists "Allow insert for documents" on public.documents;
drop policy if exists "Allow update for documents" on public.documents;
drop policy if exists "Allow delete for documents" on public.documents;
drop policy if exists "Public read for documents" on public.documents;

drop policy if exists "Allow all for subjects" on public.subjects;
drop policy if exists "Allow public read for subjects" on public.subjects;
drop policy if exists "Allow insert for subjects" on public.subjects;
drop policy if exists "Allow update for subjects" on public.subjects;
drop policy if exists "Allow delete for subjects" on public.subjects;
drop policy if exists "Public read for subjects" on public.subjects;

drop policy if exists "Allow all for lectures" on public.lectures;
drop policy if exists "Allow public read for lectures" on public.lectures;
drop policy if exists "Allow insert for lectures" on public.lectures;
drop policy if exists "Allow update for lectures" on public.lectures;
drop policy if exists "Allow delete for lectures" on public.lectures;
drop policy if exists "Public read for lectures" on public.lectures;

drop policy if exists "Allow all for coordinators" on public.coordinators;
drop policy if exists "Allow select for coordinators" on public.coordinators;
drop policy if exists "Allow insert for coordinators" on public.coordinators;
drop policy if exists "Allow update for coordinators" on public.coordinators;
drop policy if exists "Allow delete for coordinators" on public.coordinators;
drop policy if exists "Deny anon for coordinators" on public.coordinators;

drop policy if exists "Allow all for admin_credentials" on public.admin_credentials;
drop policy if exists "Allow select for admin_credentials" on public.admin_credentials;
drop policy if exists "Allow insert for admin_credentials" on public.admin_credentials;
drop policy if exists "Allow update for admin_credentials" on public.admin_credentials;
drop policy if exists "Allow delete for admin_credentials" on public.admin_credentials;
drop policy if exists "Deny anon for admin_credentials" on public.admin_credentials;

drop policy if exists "Allow all for coordinator_issues" on public.coordinator_issues;
drop policy if exists "Allow select for coordinator_issues" on public.coordinator_issues;
drop policy if exists "Allow insert for coordinator_issues" on public.coordinator_issues;
drop policy if exists "Allow update for coordinator_issues" on public.coordinator_issues;
drop policy if exists "Allow delete for coordinator_issues" on public.coordinator_issues;
drop policy if exists "Deny anon for coordinator_issues" on public.coordinator_issues;

drop policy if exists "Allow all for student_issues" on public.student_issues;
drop policy if exists "Allow select for student_issues" on public.student_issues;
drop policy if exists "Allow insert for student_issues" on public.student_issues;
drop policy if exists "Allow update for student_issues" on public.student_issues;
drop policy if exists "Allow delete for student_issues" on public.student_issues;
drop policy if exists "Deny anon for student_issues" on public.student_issues;

drop policy if exists "Allow all for coordinator_login_logs" on public.coordinator_login_logs;
drop policy if exists "Allow select for coordinator_login_logs" on public.coordinator_login_logs;
drop policy if exists "Allow insert for coordinator_login_logs" on public.coordinator_login_logs;
drop policy if exists "Allow update for coordinator_login_logs" on public.coordinator_login_logs;
drop policy if exists "Allow delete for coordinator_login_logs" on public.coordinator_login_logs;
drop policy if exists "Deny anon for coordinator_login_logs" on public.coordinator_login_logs;

drop policy if exists "Allow all for coordinator_messages" on public.coordinator_messages;
drop policy if exists "Allow select for coordinator_messages" on public.coordinator_messages;
drop policy if exists "Allow insert for coordinator_messages" on public.coordinator_messages;
drop policy if exists "Allow update for coordinator_messages" on public.coordinator_messages;
drop policy if exists "Allow delete for coordinator_messages" on public.coordinator_messages;
drop policy if exists "Deny anon for coordinator_messages" on public.coordinator_messages;

drop policy if exists "Allow all for auth_rate_limits" on public.auth_rate_limits;
drop policy if exists "Allow select for auth_rate_limits" on public.auth_rate_limits;
drop policy if exists "Allow insert for auth_rate_limits" on public.auth_rate_limits;
drop policy if exists "Allow update for auth_rate_limits" on public.auth_rate_limits;
drop policy if exists "Allow delete for auth_rate_limits" on public.auth_rate_limits;
drop policy if exists "Deny anon for auth_rate_limits" on public.auth_rate_limits;

drop policy if exists "Allow all for student_analytics" on public.student_analytics;
drop policy if exists "Allow select for student_analytics" on public.student_analytics;
drop policy if exists "Allow insert for student_analytics" on public.student_analytics;
drop policy if exists "Deny anon for student_analytics" on public.student_analytics;

-- 6A. Strictly deny all access to staff, credential, audit, issue, and rate-limit tables for anon/authenticated
create policy "Deny anon for admin_credentials" on public.admin_credentials for all to anon, authenticated using (false) with check (false);
create policy "Deny anon for coordinators" on public.coordinators for all to anon, authenticated using (false) with check (false);
create policy "Deny anon for coordinator_issues" on public.coordinator_issues for all to anon, authenticated using (false) with check (false);
create policy "Deny anon for student_issues" on public.student_issues for all to anon, authenticated using (false) with check (false);
create policy "Deny anon for coordinator_login_logs" on public.coordinator_login_logs for all to anon, authenticated using (false) with check (false);
create policy "Deny anon for coordinator_messages" on public.coordinator_messages for all to anon, authenticated using (false) with check (false);
create policy "Deny anon for auth_rate_limits" on public.auth_rate_limits for all to anon, authenticated using (false) with check (false);
create policy "Deny anon for student_analytics" on public.student_analytics for all to anon, authenticated using (false) with check (false);

-- 6B. Public read-only SELECT on student curriculum tables (all writes strictly via service_role on server)
create policy "Public read for notes" on public.notes for select to anon, authenticated using (true);
create policy "Public read for pyqs" on public.pyqs for select to anon, authenticated using (true);
create policy "Public read for lab_manuals" on public.lab_manuals for select to anon, authenticated using (true);
create policy "Public read for documents" on public.documents for select to anon, authenticated using (true);
create policy "Public read for subjects" on public.subjects for select to anon, authenticated using (true);
create policy "Public read for lectures" on public.lectures for select to anon, authenticated using (true);

-- Grant least-privilege permissions (writes exclusively via service_role)
grant usage on schema public to anon, authenticated, service_role;
revoke all on all tables in schema public from anon, authenticated;
grant select on public.notes, public.pyqs, public.lab_manuals, public.documents, public.subjects, public.lectures to anon, authenticated;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant all on all routines in schema public to service_role;
