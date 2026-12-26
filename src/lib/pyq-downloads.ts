import { neon } from "@neondatabase/serverless";

/**
 * PYQ PDF download counter.
 *
 * One row per PDF actually served from the Oracle disk cache
 * (servePyqPdf in pdf-storage.ts — cache hit and cache miss both count;
 * fallback redirects to B2/the files Worker are NOT counted, since those
 * bytes never pass through this server).
 *
 * Rows live in the separate free Neon Postgres project (NEON_DATABASE_URL,
 * same database as the short links) — never in the site's Supabase.
 * The table is created lazily on first use, once per process.
 */

export function isPyqDownloadsConfigured(): boolean {
  return Boolean(process.env.NEON_DATABASE_URL);
}

function getSql() {
  const url = process.env.NEON_DATABASE_URL;
  if (!url) throw new Error("NEON_DATABASE_URL is not configured.");
  return neon(url);
}

let tableReady: Promise<void> | null = null;

function ensureTable(): Promise<void> {
  if (!tableReady) {
    const sql = getSql();
    tableReady = (async () => {
      await sql`CREATE TABLE IF NOT EXISTS pyq_downloads (
        id bigserial PRIMARY KEY,
        pdf_key text NOT NULL,
        downloaded_at timestamptz NOT NULL DEFAULT now()
      )`;
      await sql`CREATE INDEX IF NOT EXISTS pyq_downloads_pdf_key_idx
        ON pyq_downloads (pdf_key)`;
      await sql`CREATE INDEX IF NOT EXISTS pyq_downloads_downloaded_at_idx
        ON pyq_downloads (downloaded_at)`;
    })().catch((err) => {
      // Let the next call retry table creation instead of caching failure.
      tableReady = null;
      throw err;
    });
  }
  return tableReady;
}

/**
 * Log one served download. Fire-and-forget: catches every error so a
 * logging failure can never block or fail the download itself.
 */
export function logPyqDownload(pdfKey: string): void {
  void (async () => {
    try {
      if (!isPyqDownloadsConfigured()) return;
      await ensureTable();
      const sql = getSql();
      await sql`INSERT INTO pyq_downloads (pdf_key) VALUES (${pdfKey})`;
    } catch {
      // Counting is best-effort only.
    }
  })();
}

export interface PyqDownloadStats {
  total: number;
  today: number;
  last7Days: number;
  topPapers: { pdfKey: string; downloads: number }[];
}

/** Totals for the admin page. Day boundaries are IST. */
export async function getPyqDownloadStats(): Promise<PyqDownloadStats> {
  await ensureTable();
  const sql = getSql();
  const [totals, top] = await Promise.all([
    sql`SELECT
      count(*)::int AS total,
      count(*) FILTER (
        WHERE (downloaded_at AT TIME ZONE 'Asia/Kolkata')::date
          = (now() AT TIME ZONE 'Asia/Kolkata')::date
      )::int AS today,
      count(*) FILTER (
        WHERE (downloaded_at AT TIME ZONE 'Asia/Kolkata')::date
          >= (now() AT TIME ZONE 'Asia/Kolkata')::date - 6
      )::int AS last7
      FROM pyq_downloads`,
    sql`SELECT pdf_key, count(*)::int AS downloads
      FROM pyq_downloads
      GROUP BY pdf_key
      ORDER BY downloads DESC, pdf_key ASC
      LIMIT 20`,
  ]);
  const row = totals[0] ?? { total: 0, today: 0, last7: 0 };
  return {
    total: Number(row.total) || 0,
    today: Number(row.today) || 0,
    last7Days: Number(row.last7) || 0,
    topPapers: top.map((r) => ({
      pdfKey: String(r.pdf_key),
      downloads: Number(r.downloads) || 0,
    })),
  };
}
