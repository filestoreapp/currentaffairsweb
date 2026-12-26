import {
  getPyqDownloadStats,
  isPyqDownloadsConfigured,
} from "@/lib/pyq-downloads";

export const dynamic = "force-dynamic";

/**
 * Admin: PYQ PDF download counts.
 * One row is logged per PDF served from the Oracle disk cache (cache hit
 * and miss); fallback redirects are not counted. Counts come from the
 * separate Neon database. Signed-in admin session is enforced by the
 * admin middleware, which redirects signed-out visitors to /admin/login.
 */
export default async function PyqDownloadsAdminPage() {
  const configured = isPyqDownloadsConfigured();
  const stats = configured
    ? await getPyqDownloadStats().catch(() => null)
    : null;

  return (
    <div>
      <h1 className="text-3xl font-extrabold tracking-tight">
        PYQ Downloads
      </h1>
      <p className="mt-2 text-sm text-slate-600">
        Question-paper PDFs served from the Oracle server disk cache. Each
        download is counted in the separate Neon database. Dates are IST.
      </p>

      {!configured && (
        <p className="mt-4 rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Not configured yet: NEON_DATABASE_URL is not set on this server.
        </p>
      )}
      {configured && !stats && (
        <p className="mt-4 rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Counts unavailable — could not load download counts from Neon.
        </p>
      )}

      {stats && (
        <>
          <div className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-3">
            {[
              { label: "Total downloads", value: stats.total },
              { label: "Downloads today", value: stats.today },
              { label: "Last 7 days", value: stats.last7Days },
            ].map((c) => (
              <div
                key={c.label}
                className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
              >
                <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                  {c.label}
                </p>
                <p className="mt-1 text-3xl font-extrabold">
                  {c.value.toLocaleString("en-IN")}
                </p>
              </div>
            ))}
          </div>

          <section className="mt-6 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
            <h2 className="text-sm font-bold">Top 20 papers</h2>
            {stats.topPapers.length === 0 ? (
              <p className="mt-2 text-sm text-slate-500">
                No downloads counted yet.
              </p>
            ) : (
              <ol className="mt-2 space-y-2">
                {stats.topPapers.map((p, i) => (
                  <li
                    key={p.pdfKey}
                    className="flex items-baseline justify-between gap-3 text-sm"
                  >
                    <span className="min-w-0 break-all text-slate-700">
                      {i + 1}. {p.pdfKey}
                    </span>
                    <span className="shrink-0 font-bold">
                      {p.downloads.toLocaleString("en-IN")}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </>
      )}
    </div>
  );
}
