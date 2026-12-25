import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Post } from "@/lib/types";

export async function getTopPosts(limit = 5) {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("posts")
    .select("*, category:categories(*)")
    .order("views", { ascending: false })
    .limit(limit);
  if (error) throw error;
  return (data ?? []) as unknown as Post[];
}

export async function getTotalPostViews() {
  const supabase = await createClient();
  // PostgREST caps a single query at 1000 rows; with >1000 posts visible
  // (published + scheduled + drafts for a signed-in admin) an unpaged
  // select silently summed only the first page. Page through all rows,
  // ordered by the unique slug so pages cannot overlap or skip.
  const PAGE = 1000;
  let total = 0;
  let from = 0;
  for (;;) {
    const { data, error } = await supabase
      .from("posts")
      .select("views")
      .order("slug", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw error;
    const batch = data ?? [];
    total += batch.reduce((sum, p) => sum + (p.views ?? 0), 0);
    if (batch.length < PAGE) break;
    from += PAGE;
  }
  return total;
}

async function fetchAllPageViews(since: string) {
  // PostgREST silently caps a single query at 1000 rows. The site passed that
  // long ago, so every unbounded page_views read must page through all rows.
  //
  // page_views SELECT is granted only to `authenticated` (see supabase/schema.sql),
  // so the cookie-aware anon client returns zero rows for signed-out viewers
  // and the stats page showed 0 visits even while traffic grew. Read through
  // the service-role client so the numbers are truthful regardless of sign-in.
  // If SUPABASE_SERVICE_ROLE_KEY is unset (local dev), fall back to the
  // session client: a signed-in admin still sees real numbers.
  let supabase: SupabaseClient;
  try {
    supabase = createAdminClient();
  } catch {
    supabase = await createClient();
  }
  const PAGE = 1000;
  const rows: { created_at: string; path: string }[] = [];
  let from = 0;
  for (;;) {
    const { data, error } = await supabase
      .from("page_views")
      .select("created_at, path")
      .gte("created_at", since)
      .order("created_at", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw error;
    const batch = data ?? [];
    rows.push(...batch);
    if (batch.length < PAGE) break;
    from += PAGE;
  }
  return rows;
}

// =========================================================
// POSTGRES AGGREGATION (stats_* RPCs)
// =========================================================
// Aggregation lives in Postgres via the stats_* functions
// (supabase/migrations/20261216_stats_rpc.sql): one round trip
// returning grouped rows instead of paging through every raw
// page_views row (~24-33k per admin page load — that blew the
// Workers subrequest/CPU budget and intermittently 500'd the
// Statistics page).
//
// Until that migration is run in the Supabase SQL Editor the
// functions don't exist, every helper below reports the RPC as
// unavailable, and callers fall back to the row-fetching path —
// so deploying this code before applying the SQL is safe. The
// functions are service-role only, so the RPC is only attempted
// with the admin client; without SUPABASE_SERVICE_ROLE_KEY
// (local dev) callers use the fallback exactly as before.

function adminClientOrNull(): SupabaseClient | null {
  try {
    return createAdminClient();
  } catch {
    return null;
  }
}

/** Visits per UTC day since `sinceDay` (YYYY-MM-DD), raw + rollup
 * merged in Postgres. Null when the RPC is unavailable. */
async function rpcVisitsByDay(
  sinceDay: string
): Promise<Map<string, number> | null> {
  const supabase = adminClientOrNull();
  if (!supabase) return null;
  const { data, error } = await supabase.rpc("stats_visits_by_day", {
    p_since: sinceDay,
  });
  if (error || !data) return null;
  const counts = new Map<string, number>();
  for (const row of data as { day: string; visits: number }[]) {
    counts.set(String(row.day).slice(0, 10), Number(row.visits));
  }
  return counts;
}

/** Top paths since `sinceDay` (YYYY-MM-DD), raw + rollup merged and
 * ranked in Postgres. Null when the RPC is unavailable. */
async function rpcTopPages(
  sinceDay: string,
  limit: number
): Promise<{ path: string; views: number }[] | null> {
  const supabase = adminClientOrNull();
  if (!supabase) return null;
  const { data, error } = await supabase.rpc("stats_top_pages", {
    p_since: sinceDay,
    p_limit: limit,
  });
  if (error || !data) return null;
  return (data as { path: string; views: number }[]).map((row) => ({
    path: row.path,
    views: Number(row.views),
  }));
}

/** Daily-rollup total since `sinceDay` (YYYY-MM-DD), summed in
 * Postgres. Undefined when the RPC is unavailable (caller falls
 * back to paging the rollup rows); null when the RPC ran but the
 * rollup table doesn't exist yet (migration pending). */
async function rpcRollupTotal(
  sinceDay: string
): Promise<number | null | undefined> {
  const supabase = adminClientOrNull();
  if (!supabase) return undefined;
  const { data, error } = await supabase.rpc("stats_rollup_total", {
    p_since: sinceDay,
  });
  if (error) return undefined;
  if (data === null) return null;
  return Number(data);
}

export async function getVisitsOverTime(days = 30) {
  const since = new Date();
  since.setDate(since.getDate() - (days - 1));
  since.setHours(0, 0, 0, 0);
  const sinceDay = since.toISOString().slice(0, 10);

  // Build a zero-filled map for the last N days, then count into it.
  const counts = new Map<string, number>();
  for (let i = 0; i < days; i++) {
    const d = new Date(since);
    d.setDate(d.getDate() + i);
    counts.set(d.toISOString().slice(0, 10), 0);
  }

  const byDay = await rpcVisitsByDay(sinceDay);
  if (byDay) {
    for (const [day, visits] of byDay) {
      if (counts.has(day)) counts.set(day, visits);
    }
  } else {
    const data = await fetchAllPageViews(since.toISOString());
    for (const row of data) {
      const day = row.created_at.slice(0, 10);
      if (counts.has(day)) counts.set(day, (counts.get(day) ?? 0) + 1);
    }
    // Merge the daily rollup (disjoint from raw rows — see getTopPages).
    const daily = await fetchDailyPageViews(sinceDay);
    for (const row of daily ?? []) {
      if (counts.has(row.day)) counts.set(row.day, (counts.get(row.day) ?? 0) + row.views);
    }
  }

  return Array.from(counts.entries()).map(([date, visits]) => ({
    date,
    visits,
  }));
}

/** Published/draft post counts, category count, and tracked PSC update count — the "Content overview" cards. */
export async function getContentCounts() {
  const supabase = await createClient();

  const [{ count: publishedPosts }, { count: draftPosts }, { count: categories }, { count: pscUpdates }] =
    await Promise.all([
      supabase.from("posts").select("*", { count: "exact", head: true }).eq("status", "published"),
      supabase.from("posts").select("*", { count: "exact", head: true }).eq("status", "draft"),
      supabase.from("categories").select("*", { count: "exact", head: true }),
      supabase.from("psc_updates").select("*", { count: "exact", head: true }),
    ]);

  return {
    publishedPosts: publishedPosts ?? 0,
    draftPosts: draftPosts ?? 0,
    categories: categories ?? 0,
    pscUpdates: pscUpdates ?? 0,
  };
}

/** Total views + post count for each category, for the "Views by Category" bars. */
export async function getViewsByCategory() {
  const supabase = await createClient();
  // Paged: an unpaged select is capped at 1000 rows by PostgREST and
  // would silently drop published posts once the site passes 1000.
  const PAGE = 1000;
  const data: { views: number | null; category: unknown }[] = [];
  let from = 0;
  for (;;) {
    const { data: batch, error } = await supabase
      .from("posts")
      .select("views, category:categories(name)")
      .eq("status", "published")
      .order("slug", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw error;
    const rows = batch ?? [];
    data.push(...rows);
    if (rows.length < PAGE) break;
    from += PAGE;
  }

  const byCategory = new Map<string, { views: number; posts: number }>();
  for (const row of data) {
    const categoryName = Array.isArray(row.category)
      ? (row.category[0] as { name?: string } | undefined)?.name
      : (row.category as { name?: string } | null)?.name;
    const name = categoryName ?? "Uncategorized";
    const existing = byCategory.get(name);
    if (existing) {
      existing.views += row.views ?? 0;
      existing.posts += 1;
    } else {
      byCategory.set(name, { views: row.views ?? 0, posts: 1 });
    }
  }

  return Array.from(byCategory.entries())
    .map(([name, v]) => ({ name, views: v.views, posts: v.posts }))
    .sort((a, b) => b.views - a.views);
}

/** Most-visited paths (from page_views) over the last `days` days, for the "Top Pages" list. */
export async function getTopPages(days = 30, limit = 8) {
  const since = new Date();
  since.setDate(since.getDate() - (days - 1));
  since.setHours(0, 0, 0, 0);
  const sinceDay = since.toISOString().slice(0, 10);

  const rpc = await rpcTopPages(sinceDay, limit);
  if (rpc) return rpc;

  const data = await fetchAllPageViews(since.toISOString());

  const counts = new Map<string, number>();
  for (const row of data) {
    counts.set(row.path, (counts.get(row.path) ?? 0) + 1);
  }
  // Merge the daily rollup: page_view_daily holds exactly the raw rows that
  // were rolled up and deleted, so the two sources are disjoint — summing is
  // exact. A missing table (migration pending) just means raw-only.
  const daily = await fetchDailyPageViews(sinceDay);
  for (const row of daily ?? []) {
    counts.set(row.path, (counts.get(row.path) ?? 0) + row.views);
  }

  return Array.from(counts.entries())
    .map(([path, views]) => ({ path, views }))
    .sort((a, b) => b.views - a.views)
    .slice(0, limit);
}

/** Day-by-day published-post count for the last `days` days — how active publishing has been. */
export async function getPostsPublishedOverTime(days = 30) {
  const supabase = await createClient();
  const since = new Date();
  since.setDate(since.getDate() - (days - 1));
  since.setHours(0, 0, 0, 0);

  const { data, error } = await supabase
    .from("posts")
    .select("published_at")
    .eq("status", "published")
    .gte("published_at", since.toISOString());
  if (error) throw error;

  const counts = new Map<string, number>();
  for (let i = 0; i < days; i++) {
    const d = new Date(since);
    d.setDate(d.getDate() + i);
    counts.set(d.toISOString().slice(0, 10), 0);
  }
  for (const row of data ?? []) {
    if (!row.published_at) continue;
    const day = row.published_at.slice(0, 10);
    if (counts.has(day)) counts.set(day, (counts.get(day) ?? 0) + 1);
  }

  return Array.from(counts.entries()).map(([date, posts]) => ({ date, posts }));
}

/** Average views per published post, and the split between posts with zero views vs. some traffic. */
export async function getEngagementSummary() {
  const supabase = await createClient();
  // Paged: an unpaged select is capped at 1000 rows by PostgREST and
  // would silently drop published posts once the site passes 1000.
  const PAGE = 1000;
  const rows: { views: number | null }[] = [];
  let from = 0;
  for (;;) {
    const { data, error } = await supabase
      .from("posts")
      .select("views")
      .eq("status", "published")
      .order("slug", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw error;
    const batch = data ?? [];
    rows.push(...batch);
    if (batch.length < PAGE) break;
    from += PAGE;
  }
  const totalViews = rows.reduce((sum, p) => sum + (p.views ?? 0), 0);
  const withViews = rows.filter((p) => (p.views ?? 0) > 0).length;

  return {
    avgViewsPerPost: rows.length ? Math.round(totalViews / rows.length) : 0,
    postsWithViews: withViews,
    postsWithNoViews: rows.length - withViews,
  };
}

// =========================================================
// LIFETIME VISITS (page_view_daily rollup)
// =========================================================
// page_views only keeps recent rows: the hourly rollup aggregates rows
// older than 90 days into page_view_daily (one row per UTC day + path)
// and deletes those raw rows. The two sources are disjoint by
// construction, so lifetime totals are exact sums of both.
// A null return from fetchDailyPageViews means the rollup table doesn't
// exist yet (migration pending) — callers fall back to raw rows.

/** Paged read of the daily rollup table. Null when unreadable (no service
 * key, or the table doesn't exist yet). */
async function fetchDailyPageViews(
  sinceDay?: string
): Promise<{ day: string; path: string; views: number }[] | null> {
  let supabase: SupabaseClient;
  try {
    supabase = createAdminClient();
  } catch {
    return null;
  }
  const PAGE = 1000;
  const rows: { day: string; path: string; views: number }[] = [];
  let from = 0;
  for (;;) {
    let q = supabase
      .from("page_view_daily")
      .select("day, path, views")
      .order("day", { ascending: true })
      .range(from, from + PAGE - 1);
    if (sinceDay) q = q.gte("day", sinceDay);
    const { data, error } = await q;
    if (error) return null;
    const batch = data ?? [];
    rows.push(...batch);
    if (batch.length < PAGE) break;
    from += PAGE;
  }
  return rows;
}

async function countRawPageViews(since?: string): Promise<number | null> {
  let supabase: SupabaseClient;
  try {
    supabase = createAdminClient();
  } catch {
    return null;
  }
  let q = supabase.from("page_views").select("*", { count: "exact", head: true });
  if (since) q = q.gte("created_at", since);
  const { count, error } = await q;
  if (error) return null;
  return count ?? 0;
}

/** Lifetime visits = daily rollup total + remaining raw rows.
 * `migrated` is false while the rollup table doesn't exist yet (the total
 * then falls back to the raw count, which is all the history retained). */
export async function getLifetimeVisits(): Promise<{
  total: number;
  migrated: boolean;
} | null> {
  const [rollupTotal, raw] = await Promise.all([
    rpcRollupTotal("1970-01-01"),
    countRawPageViews(),
  ]);
  if (rollupTotal !== undefined) {
    // RPC answered: null means the rollup table doesn't exist yet.
    if (rollupTotal === null && raw === null) return null;
    if (rollupTotal === null) return { total: raw ?? 0, migrated: false };
    return { total: rollupTotal + (raw ?? 0), migrated: true };
  }
  const daily = await fetchDailyPageViews();
  if (daily === null && raw === null) return null;
  if (daily === null) return { total: raw ?? 0, migrated: false };
  const dailyTotal = daily.reduce((sum, r) => sum + r.views, 0);
  return { total: dailyTotal + (raw ?? 0), migrated: true };
}

/** Lifetime top pages, merged from the daily rollup + raw rows. */
export async function getLifetimeTopPages(limit = 8): Promise<{
  pages: { path: string; views: number }[];
  migrated: boolean;
} | null> {
  const rpc = await rpcTopPages("1970-01-01", limit);
  if (rpc) {
    // The RPC unions the rollup when it exists; `migrated` is only
    // meaningful on the fallback path (the Usage page reads it from
    // getLifetimeVisits, not from here).
    return { pages: rpc, migrated: true };
  }
  const daily = await fetchDailyPageViews();
  let raw: { created_at: string; path: string }[];
  try {
    raw = await fetchAllPageViews("1970-01-01T00:00:00.000Z");
  } catch {
    return null;
  }
  const counts = new Map<string, number>();
  for (const row of daily ?? []) {
    counts.set(row.path, (counts.get(row.path) ?? 0) + row.views);
  }
  for (const row of raw) {
    counts.set(row.path, (counts.get(row.path) ?? 0) + 1);
  }
  const pages = Array.from(counts.entries())
    .map(([path, views]) => ({ path, views }))
    .sort((a, b) => b.views - a.views)
    .slice(0, limit);
  return { pages, migrated: daily !== null };
}

/** Visits in the last `days` days, merged from daily rollup + raw rows.
 * Falls back to raw-only while the rollup table doesn't exist yet (raw
 * then still holds the full retained history, so the number stays right).
 * Raw rows are counted with a head-count query, never fetched: pulling
 * tens of thousands of rows just to count them blew the Workers
 * subrequest/CPU budget on the Usage page, the fetch failed, and the
 * card silently showed the rollup-only sum — 0 for recent windows,
 * since the rollup only holds days older than 90 days. */
export async function getVisitsInLastDays(days = 30): Promise<number | null> {
  const since = new Date();
  since.setDate(since.getDate() - (days - 1));
  since.setHours(0, 0, 0, 0);
  const sinceIso = since.toISOString();
  const sinceDay = sinceIso.slice(0, 10);

  const [rollupTotal, rawCount] = await Promise.all([
    rpcRollupTotal(sinceDay),
    countRawPageViews(sinceIso),
  ]);
  if (rollupTotal !== undefined) {
    // RPC answered: null means the rollup table doesn't exist yet
    // (raw then still holds the full retained history).
    if (rollupTotal === null && rawCount === null) return null;
    return (rollupTotal ?? 0) + (rawCount ?? 0);
  }
  const daily = await fetchDailyPageViews(sinceDay);
  if (daily === null && rawCount === null) return null;
  const dailyTotal = daily
    ? daily.reduce((sum, r) => sum + r.views, 0)
    : 0;
  return dailyTotal + (rawCount ?? 0);
}
