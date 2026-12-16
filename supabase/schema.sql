-- =========================================================
-- PSC Current Affairs - Supabase Schema
-- Run this whole file in Supabase Dashboard -> SQL Editor
-- =========================================================

-- 1. CATEGORIES ------------------------------------------------
create table if not exists categories (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  slug text not null unique,
  description text,
  created_at timestamptz not null default now()
);

-- 2. POSTS -------------------------------------------------------
create table if not exists posts (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  slug text not null unique,
  excerpt text,
  content_html text not null default '',      -- rendered HTML from rich text editor
  content_markdown text,                       -- raw markdown, if written in markdown mode
  editor_mode text not null default 'richtext' check (editor_mode in ('richtext','markdown')),
  cover_image text,
  category_id uuid references categories(id) on delete set null,
  tags text[] default '{}',
  status text not null default 'draft' check (status in ('draft','published','scheduled')),
  published_at timestamptz,
  meta_title text,
  meta_description text,
  views integer not null default 0,
  telegram_posted boolean not null default false,
  author_id uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists posts_status_published_idx on posts (status, published_at desc);
create index if not exists posts_category_idx on posts (category_id);
create index if not exists posts_slug_idx on posts (slug);

-- Auto-update updated_at
create or replace function set_updated_at()
returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

drop trigger if exists posts_set_updated_at on posts;
create trigger posts_set_updated_at
before update on posts
for each row execute function set_updated_at();

-- 3. ROW LEVEL SECURITY --------------------------------------
alter table posts enable row level security;
alter table categories enable row level security;

-- Public (anon) can read published posts only
drop policy if exists "public read published posts" on posts;
create policy "public read published posts"
on posts for select
to anon
using (status = 'published' and (published_at is null or published_at <= now()));

-- Logged-in users (admins) can do everything on posts
drop policy if exists "admins manage posts" on posts;
create policy "admins manage posts"
on posts for all
to authenticated
using (true)
with check (true);

-- Categories: public can read all, admins can manage
drop policy if exists "public read categories" on categories;
create policy "public read categories"
on categories for select
to anon
using (true);

drop policy if exists "admins manage categories" on categories;
create policy "admins manage categories"
on categories for all
to authenticated
using (true)
with check (true);

-- 4. STORAGE BUCKET FOR IMAGES --------------------------------
insert into storage.buckets (id, name, public)
values ('post-images', 'post-images', true)
on conflict (id) do nothing;

drop policy if exists "public read post images" on storage.objects;
create policy "public read post images"
on storage.objects for select
to public
using (bucket_id = 'post-images');

drop policy if exists "authenticated upload post images" on storage.objects;
create policy "authenticated upload post images"
on storage.objects for insert
to authenticated
with check (bucket_id = 'post-images');

drop policy if exists "authenticated manage post images" on storage.objects;
create policy "authenticated manage post images"
on storage.objects for update
to authenticated
using (bucket_id = 'post-images');

drop policy if exists "authenticated delete post images" on storage.objects;
create policy "authenticated delete post images"
on storage.objects for delete
to authenticated
using (bucket_id = 'post-images');

-- 5. SEED CATEGORIES -------------------------------------------
insert into categories (name, slug, description) values
  ('Kerala', 'kerala', 'Kerala current affairs'),
  ('National', 'national', 'National current affairs'),
  ('International', 'international', 'International current affairs'),
  ('Sports', 'sports', 'Sports current affairs'),
  ('Science & Tech', 'science-tech', 'Science and technology updates'),
  ('Obituary', 'obituary', 'Notable deaths'),
  ('Appointments', 'appointments', 'New appointments'),
  ('Awards', 'awards', 'Awards and honours')
on conflict (slug) do nothing;

-- =========================================================
-- 6. QUIZZES
-- =========================================================
create table if not exists quizzes (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  slug text not null unique,
  description text,
  post_id uuid references posts(id) on delete set null,
  status text not null default 'draft' check (status in ('draft','published')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists quizzes_set_updated_at on quizzes;
create trigger quizzes_set_updated_at
before update on quizzes
for each row execute function set_updated_at();

create table if not exists quiz_questions (
  id uuid primary key default gen_random_uuid(),
  quiz_id uuid not null references quizzes(id) on delete cascade,
  question text not null,
  options text[] not null,
  correct_index int not null,
  explanation text,
  position int not null default 0
);

create table if not exists quiz_attempts (
  id uuid primary key default gen_random_uuid(),
  quiz_id uuid not null references quizzes(id) on delete cascade,
  name text not null,
  score int not null,
  total int not null,
  created_at timestamptz not null default now()
);

create index if not exists quiz_questions_quiz_idx on quiz_questions (quiz_id, position);
create index if not exists quiz_attempts_quiz_idx on quiz_attempts (quiz_id, score desc);
create index if not exists quizzes_post_idx on quizzes (post_id);

alter table quizzes enable row level security;
alter table quiz_questions enable row level security;
alter table quiz_attempts enable row level security;

drop policy if exists "public read published quizzes" on quizzes;
create policy "public read published quizzes"
on quizzes for select to anon
using (status = 'published');

drop policy if exists "admins manage quizzes" on quizzes;
create policy "admins manage quizzes"
on quizzes for all to authenticated
using (true) with check (true);

drop policy if exists "public read quiz questions" on quiz_questions;
create policy "public read quiz questions"
on quiz_questions for select to anon
using (true);

drop policy if exists "admins manage quiz questions" on quiz_questions;
create policy "admins manage quiz questions"
on quiz_questions for all to authenticated
using (true) with check (true);

drop policy if exists "public read attempts" on quiz_attempts;
create policy "public read attempts"
on quiz_attempts for select to anon
using (true);

drop policy if exists "public insert attempts" on quiz_attempts;
create policy "public insert attempts"
on quiz_attempts for insert to anon
with check (true);

drop policy if exists "admins manage attempts" on quiz_attempts;
create policy "admins manage attempts"
on quiz_attempts for all to authenticated
using (true) with check (true);

-- =========================================================
-- 7. PAGE VIEW TRACKING (for admin statistics chart)
-- =========================================================
create table if not exists page_views (
  id uuid primary key default gen_random_uuid(),
  path text not null,
  created_at timestamptz not null default now()
);

create index if not exists page_views_created_idx on page_views (created_at);

alter table page_views enable row level security;

drop policy if exists "public insert page views" on page_views;
create policy "public insert page views"
on page_views for insert to anon
with check (true);

drop policy if exists "admins read page views" on page_views;
create policy "admins read page views"
on page_views for select to authenticated
using (true);

-- Security-definer function so anonymous visitors can increment a post's
-- view count without being granted direct UPDATE access to the posts table.
create or replace function increment_post_views(post_slug text)
returns void as $$
begin
  update posts set views = views + 1
  where slug = post_slug and status = 'published';
end;
$$ language plpgsql security definer;

grant execute on function increment_post_views(text) to anon;

-- =========================================================
-- 8. PSC AUTO-UPDATES (scraped from keralapsc.gov.in)
-- =========================================================
create table if not exists psc_updates (
  id uuid primary key default gen_random_uuid(),
  source text not null,                 -- e.g. 'notifications', 'examination_notification', 'syllabus', 'exam_programme', 'result_notifications', 'shortlists', 'rankedlist', 'interviews'
  title text not null,
  source_url text not null unique,      -- the keralapsc.gov.in page/node link (or pdf url if no node page) - used to dedupe
  pdf_url text,                         -- direct PDF download link, when available
  category_number text,                 -- e.g. "CAT.NO : 130/2026" when present
  published_on date,                    -- date as shown on the PSC site, when parseable
  scraped_at timestamptz not null default now(),
  telegram_posted boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists psc_updates_source_idx on psc_updates (source, scraped_at desc);
create index if not exists psc_updates_scraped_idx on psc_updates (scraped_at desc);

alter table psc_updates enable row level security;

drop policy if exists "public read psc updates" on psc_updates;
create policy "public read psc updates"
on psc_updates for select to anon
using (true);

-- Only the service role (used by the cron route) writes here, so there is
-- deliberately no insert/update policy for anon or authenticated users.
-- The admin dashboard reads through the authenticated policy below.
drop policy if exists "admins read psc updates" on psc_updates;
create policy "admins read psc updates"
on psc_updates for select to authenticated
using (true);

-- =========================================================
-- 9. QUIZ CATEGORY / DIFFICULTY / TIMER
-- =========================================================
alter table quizzes add column if not exists category_id uuid references categories(id) on delete set null;
alter table quizzes add column if not exists difficulty text not null default 'medium';
alter table quizzes add column if not exists time_limit_seconds integer; -- null = untimed

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'quizzes_difficulty_check'
  ) then
    alter table quizzes add constraint quizzes_difficulty_check
      check (difficulty in ('easy', 'medium', 'hard'));
  end if;
end $$;

create index if not exists quizzes_category_idx on quizzes (category_id);

-- =========================================================
-- 10. POST REVISION HISTORY (editor workflow: undo/restore)
-- =========================================================
-- One row is inserted here automatically every time an existing post is
-- updated (a snapshot of its state right BEFORE the new changes are
-- applied), so editors can see and restore earlier versions. Older rows
-- beyond the most recent 20 per post are pruned automatically by the app
-- after each save, so this table doesn't grow without bound.
create table if not exists post_revisions (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references posts(id) on delete cascade,
  title text not null,
  excerpt text,
  content_html text not null default '',
  content_markdown text,
  editor_mode text not null default 'richtext',
  cover_image text,
  category_id uuid references categories(id) on delete set null,
  tags text[] default '{}',
  meta_title text,
  meta_description text,
  created_at timestamptz not null default now()
);

create index if not exists post_revisions_post_idx on post_revisions (post_id, created_at desc);

alter table post_revisions enable row level security;

-- Revisions are only ever written/read by logged-in admins — no public
-- access at all (unlike posts/categories, there's no anon select policy).
drop policy if exists "admins manage post revisions" on post_revisions;
create policy "admins manage post revisions"
on post_revisions for all to authenticated
using (true) with check (true);

-- =========================================================
-- 14. MOCK TEST MODE (extends quizzes)
-- =========================================================
-- A mock test is a quiz with is_mock = true: exam-style runner with a
-- question palette, countdown timer, negative marking, per-question
-- review and a ranked leaderboard (score desc, fastest first).
alter table quizzes add column if not exists is_mock boolean not null default false;
alter table quizzes add column if not exists negative_marking numeric not null default 0;
alter table quizzes add column if not exists instructions text;

alter table quiz_attempts add column if not exists correct_count int not null default 0;
alter table quiz_attempts add column if not exists wrong_count int not null default 0;
alter table quiz_attempts add column if not exists skipped_count int not null default 0;
alter table quiz_attempts add column if not exists time_taken_seconds int;
alter table quiz_attempts add column if not exists answers jsonb;

-- Fractional scores (negative marking) need numeric instead of int.
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_name = 'quiz_attempts'
      and column_name = 'score'
      and data_type = 'integer'
  ) then
    alter table quiz_attempts alter column score type numeric using score::numeric;
  end if;
end $$;

create index if not exists quizzes_is_mock_idx on quizzes (is_mock, status);
create index if not exists quiz_attempts_mock_rank_idx
  on quiz_attempts (quiz_id, score desc, time_taken_seconds asc nulls last);

-- =========================================================

-- =========================================================
-- 15. PYQ PAPER MODE (extends quizzes)
-- =========================================================
-- A PYQ paper is a quiz with is_pyq = true: a previous-year Kerala PSC
-- question paper, playable in the same exam-style runner as mock tests
-- (palette, timer, negative marking, ranked leaderboard). exam_name/year
-- identify the paper, e.g. "LDC" / 2024.
alter table quizzes add column if not exists is_pyq boolean not null default false;
alter table quizzes add column if not exists exam_name text;
alter table quizzes add column if not exists exam_year int;
-- Optional PDF of the original question paper, hosted on Backblaze B2
-- (private bucket; uploaded from the admin quiz form in PYQ mode via a
-- presigned URL, downloaded via /api/pyq/download/[slug]).
alter table quizzes add column if not exists pdf_key text;

create index if not exists quizzes_is_pyq_idx on quizzes (is_pyq, status);
create index if not exists quizzes_exam_year_idx on quizzes (exam_year desc);

-- NOTE: After running this, create your admin login user
-- from Supabase Dashboard -> Authentication -> Users -> Add User
-- (email + password). Only users created there can log in to /admin.
-- =========================================================

-- =========================================================
-- 16. USAGE / RETENTION HELPERS (admin usage page + cron)
-- =========================================================
-- Total database size in bytes (free tier: 500 MB). Called from the
-- admin usage page via the anon key — security definer so it can read
-- pg_database_size without exposing anything else.
create or replace function get_database_size()
returns bigint
language sql
security definer
set search_path = public
as $$
  select pg_database_size(current_database());
$$;
grant execute on function get_database_size() to anon, authenticated;

-- Delete page_views older than retention_days (clamped 30-365).
-- Run daily from the psc-scrape cron so the table can't grow forever.
create or replace function prune_page_views(retention_days int default 90)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  deleted int;
begin
  retention_days := greatest(30, least(365, retention_days));
  delete from page_views
  where created_at < now() - (retention_days || ' days')::interval;
  get diagnostics deleted = row_count;
  return deleted;
end;
$$;
grant execute on function prune_page_views(int) to anon, authenticated;

-- Lifetime page-view storage (2026-11-13). page_views only keeps recent
-- rows; rollup_page_views() aggregates rows older than the retention
-- window into page_view_daily (one row per UTC day + path, never pruned)
-- and deletes exactly those raw rows, in one transaction — so a prune can
-- never run without the rollup. The hourly psc-scrape worker calls
-- rollup_page_views(); prune_page_views() above is kept defined for safety.
-- Lifetime total = sum(page_view_daily.views) + count(page_views).
-- One-off backfill of all existing raw rows lives in
-- supabase/migrations/20261113_page_view_daily.sql (run in the SQL Editor).
create table if not exists page_view_daily (
  day date not null,
  path text not null,
  views int not null default 0,
  primary key (day, path)
);

alter table page_view_daily enable row level security;
-- No policies: reads go through the service-role client only, exactly like
-- page_views (anon has no SELECT). Service role bypasses RLS.

create index if not exists page_view_daily_day_idx on page_view_daily (day desc);

create or replace function rollup_page_views(retention_days int default 90)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  deleted int;
begin
  retention_days := greatest(30, least(365, retention_days));
  insert into page_view_daily (day, path, views)
  select created_at::date, path, count(*)
  from page_views
  where created_at < now() - (retention_days || ' days')::interval
  group by created_at::date, path
  on conflict (day, path)
  do update set views = page_view_daily.views + excluded.views;
  delete from page_views
  where created_at < now() - (retention_days || ' days')::interval;
  get diagnostics deleted = row_count;
  return deleted;
end;
$$;
grant execute on function rollup_page_views(int) to anon, authenticated;

-- Admin stats aggregation in Postgres (2026-12-16; migration
-- supabase/migrations/20261216_stats_rpc.sql). src/lib/stats.ts calls
-- these through the service-role client and falls back to fetching
-- raw page_views rows while they don't exist. Raw + rollup are
-- disjoint, so unioning is exact; day bucketing is UTC.
create or replace function public.stats_visits_by_day(p_since date)
returns table (day date, visits bigint)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if to_regclass('public.page_view_daily') is null then
    return query
      select (pv.created_at at time zone 'utc')::date, count(*)::bigint
      from public.page_views pv
      where pv.created_at >= p_since::timestamp at time zone 'utc'
      group by 1;
  else
    return query
      select u.day, sum(u.visits)::bigint
      from (
        select (pv.created_at at time zone 'utc')::date as day,
               count(*)::bigint as visits
        from public.page_views pv
        where pv.created_at >= p_since::timestamp at time zone 'utc'
        group by 1
        union all
        select d.day, d.views::bigint
        from public.page_view_daily d
        where d.day >= p_since
      ) u
      group by u.day;
  end if;
end;
$$;

create or replace function public.stats_top_pages(p_since date, p_limit int)
returns table (path text, views bigint)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if to_regclass('public.page_view_daily') is null then
    return query
      select pv.path, count(*)::bigint
      from public.page_views pv
      where pv.created_at >= p_since::timestamp at time zone 'utc'
      group by pv.path
      order by 2 desc
      limit greatest(p_limit, 0);
  else
    return query
      select u.path, sum(u.views)::bigint
      from (
        select pv.path, count(*)::bigint as views
        from public.page_views pv
        where pv.created_at >= p_since::timestamp at time zone 'utc'
        group by pv.path
        union all
        select d.path, d.views::bigint
        from public.page_view_daily d
        where d.day >= p_since
      ) u
      group by u.path
      order by 2 desc
      limit greatest(p_limit, 0);
  end if;
end;
$$;

-- Sum of the daily rollup since p_since; null while the rollup table
-- doesn't exist yet (stats.ts shows its migration warning then).
create or replace function public.stats_rollup_total(p_since date)
returns bigint
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  total bigint;
begin
  if to_regclass('public.page_view_daily') is null then
    return null;
  end if;
  select coalesce(sum(d.views), 0)::bigint into total
  from public.page_view_daily d
  where d.day >= p_since;
  return total;
end;
$$;

-- Service-role only: these read page_views, which anon must not see.
revoke execute on function public.stats_visits_by_day(date) from public, anon, authenticated;
revoke execute on function public.stats_top_pages(date, int) from public, anon, authenticated;
revoke execute on function public.stats_rollup_total(date) from public, anon, authenticated;
grant execute on function public.stats_visits_by_day(date) to service_role;
grant execute on function public.stats_top_pages(date, int) to service_role;
grant execute on function public.stats_rollup_total(date) to service_role;
