-- Admin stats aggregation in Postgres (2026-12-16).
--
-- src/lib/stats.ts calls these three functions through the service-role
-- client. Until this file is run in the Supabase SQL Editor the calls
-- fail and stats.ts falls back to fetching raw page_views rows and
-- aggregating in JS — tens of thousands of rows per admin page load,
-- which blew the Workers subrequest/CPU budget and intermittently
-- 500'd the Statistics page. Once applied, each admin stats query is
-- a single aggregated round trip.
--
-- Raw page_views + page_view_daily rollup are disjoint by construction
-- (the rollup deletes exactly the raw rows it aggregates), so unioning
-- them is exact. Day bucketing is UTC, matching stats.ts. Each
-- function also works while page_view_daily doesn't exist yet
-- (raw-only), so this file is safe to run before or after
-- 20261113_page_view_daily.sql.
--
-- Idempotent: safe to re-run.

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

-- Sum of the daily rollup since p_since. Returns null while the
-- rollup table doesn't exist yet — stats.ts uses that to keep showing
-- its "run the page_view_daily migration" warning.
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

-- Service-role only: these read page_views, which anon must not see
-- (page_views SELECT is granted only to authenticated; the admin
-- pages read through the service-role client).
revoke execute on function public.stats_visits_by_day(date) from public, anon, authenticated;
revoke execute on function public.stats_top_pages(date, int) from public, anon, authenticated;
revoke execute on function public.stats_rollup_total(date) from public, anon, authenticated;
grant execute on function public.stats_visits_by_day(date) to service_role;
grant execute on function public.stats_top_pages(date, int) to service_role;
grant execute on function public.stats_rollup_total(date) to service_role;

-- Make PostgREST pick up the new functions immediately.
notify pgrst, 'reload schema';
