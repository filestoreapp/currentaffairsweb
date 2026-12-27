import Link from "next/link";
import { createPublicClient } from "@/lib/supabase/public";
import { createAdminClient } from "@/lib/supabase/admin";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  Image as ImageIcon,
  Database,
  Globe,
  AlertTriangle,
  TrendingUp,
  Download,
  Eye,
  Server,
} from "lucide-react";
import {
  getLifetimeVisits,
  getLifetimeTopPages,
  getVisitsInLastDays,
} from "@/lib/stats";
import {
  getPyqDownloadStats,
  isPyqDownloadsConfigured,
} from "@/lib/pyq-downloads";

export const dynamic = "force-dynamic";

const IMAGE_REPO = "filestoreapp/images";
const DB_FREE_MB = 500;

function fmtBytes(bytes: number | null): string {
  if (bytes == null) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const mb = bytes / 1024 / 1024;
  return mb < 1024 ? `${mb.toFixed(1)} MB` : `${(mb / 1024).toFixed(2)} GB`;
}

function Bar({ pct, tone }: { pct: number; tone: string }) {
  const clamped = Math.max(0, Math.min(100, pct));
  return (
    <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-slate-200">
      <div className={`h-full rounded-full ${tone}`} style={{ width: `${clamped}%` }} />
    </div>
  );
}

function StatCard({
  icon,
  label,
  value,
  sub,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  sub: string;
}) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4">
      <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
        {icon}
        {label}
      </div>
      <p className="mt-2 text-2xl font-extrabold tabular-nums">{value}</p>
      <p className="mt-0.5 text-xs text-slate-500">{sub}</p>
    </div>
  );
}

async function getImageRepoUsage() {
  try {
    const res = await fetch(`https://api.github.com/repos/${IMAGE_REPO}`, {
      headers: { Accept: "application/vnd.github+json" },
      next: { revalidate: 300 },
    });
    if (res.status === 404) return { missing: true as const };
    if (!res.ok) return { error: true as const };
    const data = await res.json();
    // GitHub reports repo size in KB.
    return { kb: data.size as number, missing: false as const };
  } catch {
    return { error: true as const };
  }
}

async function getDbUsage() {
  // page_views SELECT is granted only to `authenticated` (see supabase/schema.sql),
  // so the anon client silently counts 0 rows for signed-out viewers. Read
  // through the service-role client so the numbers are truthful regardless of
  // sign-in; without SUPABASE_SERVICE_ROLE_KEY fall back to the public client
  // and report page_views as unknown ("—") rather than a misleading 0.
  let supabase: SupabaseClient;
  let canReadPageViews = true;
  try {
    supabase = createAdminClient();
  } catch {
    supabase = createPublicClient();
    canReadPageViews = false;
  }
  let sizeBytes: number | null = null;
  let rpcMissing = false;
  try {
    const { data, error } = await supabase.rpc("get_database_size");
    if (error) rpcMissing = true;
    else sizeBytes = data as number;
  } catch {
    rpcMissing = true;
  }

  const counts: Record<string, number | null> = {};
  for (const table of ["posts", "page_views", "quiz_attempts", "quizzes"]) {
    try {
      if (table === "page_views" && !canReadPageViews) {
        counts[table] = null;
        continue;
      }
      const { count } = await supabase
        .from(table)
        .select("*", { count: "exact", head: true });
      counts[table] = count;
    } catch {
      counts[table] = null;
    }
  }
  return { sizeBytes, rpcMissing, counts };
}

async function getTraffic() {
  // Visits in the last 30 days, merged from the daily rollup + raw rows
  // (see src/lib/stats.ts). Null when neither source is readable.
  try {
    return await getVisitsInLastDays(30);
  } catch {
    return null;
  }
}

async function getDownloads() {
  if (!isPyqDownloadsConfigured()) return null;
  try {
    return await getPyqDownloadStats();
  } catch {
    return null;
  }
}

export default async function UsagePage() {
  const [images, db, visits30d, lifetime, lifetimeTop, downloads] =
    await Promise.all([
      getImageRepoUsage(),
      getDbUsage(),
      getTraffic(),
      getLifetimeVisits().catch(() => null),
      getLifetimeTopPages(8).catch(() => null),
      getDownloads(),
    ]);

  const imageMb = "kb" in images && images.kb != null ? images.kb / 1024 : null;
  // GitHub soft-recommends keeping repos under ~1 GB; shard by year if close.
  const imagePct = imageMb != null ? (imageMb / 1024) * 100 : 0;
  const dbMb = db.sizeBytes != null ? db.sizeBytes / 1024 / 1024 : null;
  const dbPct = dbMb != null ? (dbMb / DB_FREE_MB) * 100 : 0;

  return (
    <div>
      <h1 className="text-2xl font-extrabold tracking-tight">Usage</h1>
      <p className="mt-1 text-sm text-slate-500">
        Traffic, downloads and free-tier quotas at a glance.
      </p>

      {/* Summary strip */}
      <div className="mt-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard
          icon={<Eye size={14} className="text-sky-600" />}
          label="Visits · 30 days"
          value={visits30d == null ? "—" : visits30d.toLocaleString("en-IN")}
          sub="last 30 days"
        />
        <StatCard
          icon={<TrendingUp size={14} className="text-indigo-600" />}
          label="Lifetime visits"
          value={
            lifetime == null ? "—" : lifetime.total.toLocaleString("en-IN")
          }
          sub="since tracking began"
        />
        <StatCard
          icon={<Database size={14} className="text-emerald-600" />}
          label="Database"
          value={dbMb != null ? `${dbPct.toFixed(0)}%` : "—"}
          sub={
            dbMb != null
              ? `${dbMb.toFixed(1)} MB of ${DB_FREE_MB} MB free`
              : "size unavailable"
          }
        />
        <StatCard
          icon={<ImageIcon size={14} className="text-indigo-600" />}
          label="Images"
          value={imageMb != null ? `${imageMb.toFixed(1)} MB` : "—"}
          sub="GitHub repo via jsDelivr"
        />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        {/* Downloads */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5">
          <div className="flex items-center gap-2">
            <Download size={18} className="text-violet-600" />
            <h2 className="font-bold">PYQ downloads</h2>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            PDFs served from the Oracle disk cache — Backblaze is origin
            only, so repeat downloads never touch its daily cap.
          </p>
          {downloads == null ? (
            <p className="mt-4 text-sm text-slate-500">
              Download counter unavailable right now (Neon not configured or
              unreachable).
            </p>
          ) : (
            <>
              <p className="mt-4 text-3xl font-extrabold tabular-nums">
                {downloads.total.toLocaleString("en-IN")}
              </p>
              <p className="mt-1.5 text-xs text-slate-500">
                total downloads counted ·{" "}
                {downloads.today.toLocaleString("en-IN")} today ·{" "}
                {downloads.last7Days.toLocaleString("en-IN")} in the last 7
                days
              </p>
              {downloads.topPapers.length > 0 && (
                <dl className="mt-4 space-y-1.5 border-t border-slate-100 pt-4 text-sm">
                  {downloads.topPapers.slice(0, 5).map(({ pdfKey, downloads: n }) => (
                    <div key={pdfKey} className="flex justify-between gap-4">
                      <dt className="min-w-0 truncate font-mono text-xs text-slate-500">
                        {pdfKey}
                      </dt>
                      <dd className="shrink-0 font-semibold tabular-nums">
                        {n.toLocaleString("en-IN")}
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
            </>
          )}
          <p className="mt-3 text-xs text-slate-400">
            Counting started 26 Dec 2026; only PDFs served from Oracle are
            counted. Full list in{" "}
            <Link
              href="/admin/pyq-downloads"
              className="font-medium text-indigo-600 hover:underline"
            >
              PYQ Downloads
            </Link>
            .
          </p>
        </div>

        {/* Lifetime visits — daily rollup + remaining raw rows, never pruned */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5">
          <div className="flex items-center gap-2">
            <TrendingUp size={18} className="text-indigo-600" />
            <h2 className="font-bold">Lifetime visits</h2>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            All visits since tracking began — daily totals in page_view_daily
            plus the raw rows not yet rolled up.
          </p>
          <p className="mt-4 text-3xl font-extrabold tabular-nums">
            {lifetime == null ? "—" : lifetime.total.toLocaleString("en-IN")}
          </p>
          <p className="mt-1.5 text-xs text-slate-500">
            {lifetime == null
              ? "Couldn't read visit data right now."
              : lifetime.migrated
                ? "Stored for life — the hourly rollup keeps every visit."
                : "Raw rows only so far — run the migration to lock in lifetime storage."}
          </p>
          {lifetimeTop != null && lifetimeTop.pages.length > 0 && (
            <dl className="mt-4 space-y-1.5 border-t border-slate-100 pt-4 text-sm">
              {lifetimeTop.pages.map(({ path, views }) => (
                <div key={path} className="flex justify-between gap-4">
                  <dt className="min-w-0 truncate font-mono text-xs text-slate-500">
                    {path}
                  </dt>
                  <dd className="shrink-0 font-semibold tabular-nums">
                    {views.toLocaleString("en-IN")}
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        {/* Hosting */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5">
          <div className="flex items-center gap-2">
            <Globe size={18} className="text-sky-600" />
            <h2 className="font-bold">Hosting</h2>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Oracle Cloud Always Free — Cloudflare DNS + cache in front
          </p>
          <p className="mt-4 flex items-center gap-2 text-lg font-extrabold">
            <Server size={18} className="text-sky-600" />
            1 GB micro · 24×7
          </p>
          <p className="mt-1.5 text-xs leading-relaxed text-slate-500">
            Single free server (moved 25 Dec 2026). Cloudflare edge cache
            (1 hour) absorbs most visits, so the small server stays idle
            most of the time.
          </p>
          <p className="mt-3 text-xs leading-relaxed text-slate-400">
            Upgrade pending: free 12 GB A1 server auto-retrying (capacity
            permitting); Pay-As-You-Go retry planned 5 Jan 2027. The site
            moves over once the bigger server lands — no cost either way
            within Always Free limits.
          </p>
        </div>

        {/* Database */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5">
          <div className="flex items-center gap-2">
            <Database size={18} className="text-emerald-600" />
            <h2 className="font-bold">Database</h2>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Supabase Postgres — {DB_FREE_MB} MB free
          </p>
          {db.rpcMissing ? (
            <div className="mt-4 rounded-xl bg-amber-50 p-3 text-sm text-amber-800">
              <p className="flex items-center gap-1.5 font-semibold">
                <AlertTriangle size={15} /> Migration pending
              </p>
              <p className="mt-1">
                Run the latest <span className="font-mono">supabase/schema.sql</span>{" "}
                in the Supabase SQL Editor to enable size reporting.
              </p>
            </div>
          ) : (
            <>
              <p className="mt-4 text-3xl font-extrabold">
                {dbMb != null ? `${dbMb.toFixed(1)} MB` : "—"}
              </p>
              <Bar
                pct={dbPct}
                tone={dbPct > 80 ? "bg-red-500" : "bg-emerald-500"}
              />
              <p className="mt-1.5 text-xs text-slate-500">
                of {DB_FREE_MB} MB free tier
              </p>
            </>
          )}
          <div className="mt-4 rounded-xl bg-amber-50 p-3 text-xs leading-relaxed text-amber-800">
            <p className="flex items-center gap-1.5 font-semibold">
              <AlertTriangle size={13} /> Egress over free quota
            </p>
            <p className="mt-1">
              Last known 25 Dec 2026: 5.77 / 5 GB egress (115%) — cycle
              resets 8 Jan 2027. Edge caching since the Oracle move should
              bring this down; check the Supabase dashboard for the live
              figure.
            </p>
          </div>
          <dl className="mt-4 space-y-1.5 text-sm">
            {[
              ["Posts", db.counts.posts],
              ["Quizzes & mocks", db.counts.quizzes],
              ["Quiz attempts", db.counts.quiz_attempts],
              ["Page views (raw rows)", db.counts.page_views],
            ].map(([label, n]) => (
              <div key={label as string} className="flex justify-between">
                <dt className="text-slate-500">{label}</dt>
                <dd className="font-semibold tabular-nums">
                  {n == null ? "—" : n.toLocaleString("en-IN")}
                </dd>
              </div>
            ))}
          </dl>
          {lifetime != null && !lifetime.migrated ? (
            <p className="mt-3 flex items-start gap-1.5 text-xs leading-relaxed text-amber-700">
              <AlertTriangle size={13} className="mt-0.5 shrink-0" />
              Lifetime storage pending — run{" "}
              <span className="font-mono">
                supabase/migrations/20261113_page_view_daily.sql
              </span>{" "}
              in the Supabase SQL Editor to start keeping lifetime totals.
            </p>
          ) : (
            <p className="mt-3 text-xs text-slate-400">
              Raw rows older than 90 days are rolled up into daily totals by
              the hourly cron — lifetime visits are never lost.
            </p>
          )}
        </div>

        {/* Images */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5">
          <div className="flex items-center gap-2">
            <ImageIcon size={18} className="text-indigo-600" />
            <h2 className="font-bold">Images</h2>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            GitHub repo <span className="font-mono">{IMAGE_REPO}</span> via
            jsDelivr CDN
          </p>
          {"missing" in images && images.missing ? (
            <div className="mt-4 rounded-xl bg-amber-50 p-3 text-sm text-amber-800">
              <p className="flex items-center gap-1.5 font-semibold">
                <AlertTriangle size={15} /> Repo not created yet
              </p>
              <p className="mt-1">
                Create a public repo named{" "}
                <span className="font-mono">images</span> on
                GitHub — new uploads will go there automatically.
              </p>
            </div>
          ) : "error" in images ? (
            <p className="mt-4 text-sm text-slate-500">
              Couldn&apos;t reach the GitHub API right now.
            </p>
          ) : (
            <>
              <p className="mt-4 text-3xl font-extrabold">
                {imageMb != null ? `${imageMb.toFixed(1)} MB` : "—"}
              </p>
              <Bar pct={imagePct} tone="bg-indigo-500" />
              <p className="mt-1.5 text-xs text-slate-500">
                of ~1 GB soft limit per repo
                {imagePct > 80 && " — consider sharding into a second repo"}
              </p>
            </>
          )}
          <p className="mt-3 text-xs text-slate-400">
            Uploads are compressed to WebP (max 1600px) before storing.
          </p>
        </div>
      </div>
    </div>
  );
}
