/**
 * S3-compatible object storage for PYQ question-paper PDFs.
 * Pointed at Backblaze B2 (10 GB free tier, no credit card required).
 *
 * The bucket is PRIVATE — Backblaze demands a card on file for public
 * buckets, so both directions go through presigned URLs minted here:
 *  - uploads: `createPyqUploadUrl()` — the admin's browser PUTs the file
 *    straight to B2, so the bytes never pass through Vercel (the 4.5 MB
 *    serverless request-body limit doesn't apply).
 *  - downloads: `createPyqDownloadUrl()` — the site redirects visitors to a
 *    short-lived signed GET URL, so Vercel bandwidth isn't consumed.
 *
 * What gets stored on the quiz row (`pdf_key`) is the B2 object key, e.g.
 * `pyq/some-slug/1727220000000-paper.pdf` — never a public URL.
 *
 * The B2 credentials are baked into this file as defaults (env vars with the
 * same names take precedence when set), so no Vercel dashboard setup is needed.
 *
 * NOTE: this repo is public, so these values are visible to anyone on GitHub.
 * The key is scoped to the pyq-pdfs bucket only (read+write). If it is ever
 * abused, delete/rotate it in the Backblaze B2 dashboard under App Keys and
 * update the values below.
 */
import { S3Client, PutObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const MAX_PDF_BYTES = 50 * 1024 * 1024; // 50 MB per paper

const S3_ENDPOINT =
  process.env.S3_ENDPOINT || "https://s3.us-east-005.backblazeb2.com";
const S3_ACCESS_KEY_ID =
  process.env.S3_ACCESS_KEY_ID || "005312e7843b5d50000000001";
const S3_SECRET_ACCESS_KEY =
  process.env.S3_SECRET_ACCESS_KEY || "K005YX0SIuMDjOciPxRjo9N5ugamhQI";
const S3_BUCKET_NAME = process.env.S3_BUCKET_NAME || "pyq-pdfs";

export function isPdfStorageConfigured(): boolean {
  return Boolean(
    S3_ENDPOINT && S3_ACCESS_KEY_ID && S3_SECRET_ACCESS_KEY && S3_BUCKET_NAME
  );
}

/** B2 needs the real region for SigV4 — parse it from the endpoint host. */
function s3Region(endpoint: string): string {
  const m = /s3\.([^.]+)\.backblazeb2\.com/i.exec(endpoint);
  if (!m) {
    throw new Error(
      `Cannot determine S3 region from S3_ENDPOINT "${endpoint}". Expected a Backblaze B2 endpoint like https://s3.us-east-005.backblazeb2.com.`
    );
  }
  return m[1];
}

function s3Client(): S3Client {
  return new S3Client({
    region: s3Region(S3_ENDPOINT),
    endpoint: S3_ENDPOINT,
    credentials: {
      accessKeyId: S3_ACCESS_KEY_ID,
      secretAccessKey: S3_SECRET_ACCESS_KEY,
    },
    forcePathStyle: true,
  });
}

export interface PyqUploadGrant {
  uploadUrl: string;
  key: string;
}

/**
 * Mint a short-lived presigned PUT URL for a PYQ paper PDF.
 * The browser PUTs the file directly to object storage; the returned
 * key is what gets saved on the quiz row (`pdf_key`).
 */
export async function createPyqUploadUrl(
  quizSlug: string,
  filename: string,
  sizeBytes: number
): Promise<PyqUploadGrant> {
  if (!isPdfStorageConfigured()) {
    throw new Error("PDF storage is not configured.");
  }
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0 || sizeBytes > MAX_PDF_BYTES) {
    throw new Error("PDF must be between 1 byte and 50 MB.");
  }
  const bucket = S3_BUCKET_NAME;
  const slugPart = (quizSlug || "paper").toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 60) || "paper";
  const safeName =
    filename.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80) || "paper.pdf";
  const key = `pyq/${slugPart}/${Date.now()}-${safeName}`;

  const uploadUrl = await getSignedUrl(
    s3Client(),
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      ContentType: "application/pdf",
    }),
    { expiresIn: 600 } // 10 minutes to complete the upload
  );

  return { uploadUrl, key };
}


/**
 * Mint a short-lived presigned PUT URL for an exam-hub document PDF
 * (notification or question paper). Stored under
 * `exams/<exam-slug>/<kind>/<timestamp>-<name>.pdf` in the same private
 * B2 bucket as PYQ PDFs; downloads go through
 * /api/exams/download/[slug]/[kind].
 */
export async function createExamDocUploadUrl(
  examSlug: string,
  kind: "notification" | "paper",
  filename: string,
  sizeBytes: number
): Promise<PyqUploadGrant> {
  if (!isPdfStorageConfigured()) {
    throw new Error("PDF storage is not configured.");
  }
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0 || sizeBytes > MAX_PDF_BYTES) {
    throw new Error("PDF must be between 1 byte and 50 MB.");
  }
  const slugPart =
    (examSlug || "exam").toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 60) ||
    "exam";
  const safeName =
    filename.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80) || "document.pdf";
  const key = `exams/${slugPart}/${kind}/${Date.now()}-${safeName}`;

  const uploadUrl = await getSignedUrl(
    s3Client(),
    new PutObjectCommand({
      Bucket: S3_BUCKET_NAME,
      Key: key,
      ContentType: "application/pdf",
    }),
    { expiresIn: 600 } // 10 minutes to complete the upload
  );

  return { uploadUrl, key };
}

/**
 * Mint a short-lived presigned GET URL for a stored PDF key.
 * Served with Content-Disposition: attachment so browsers download it
 * instead of rendering it. Used by the /api/pyq/download/[slug] route —
 * never expose this to the client directly; always redirect through it.
 */
export async function createPyqDownloadUrl(
  key: string,
  expiresInSeconds = 3600
): Promise<string> {
  if (!isPdfStorageConfigured()) {
    throw new Error("PDF storage is not configured.");
  }
  if (!key || key.includes("..") || key.startsWith("/")) {
    throw new Error("Invalid PDF key.");
  }
  const filename = key.split("/").pop() || "paper.pdf";
  return getSignedUrl(
    s3Client(),
    new GetObjectCommand({
      Bucket: S3_BUCKET_NAME,
      Key: key,
      ResponseContentDisposition: `attachment; filename="${filename}"`,
    }),
    { expiresIn: expiresInSeconds }
  );
}

// Cloudflare Worker that serves cached PDFs (see ~/workspace/pyq-worker/worker.js).
// B2 -> Cloudflare egress is free under the Backblaze–Cloudflare Bandwidth
// Alliance, so routing downloads through the Worker keeps them off B2's
// 1 GB/day free download cap. Defaults to the Worker's custom domain
// (deployed and verified live 2026-11-16); set PYQ_WORKER_ORIGIN to
// override it, or to "" to disable the Worker and fall back to the
// presigned B2 URL.
const PYQ_WORKER_ORIGIN: string | null =
  process.env.PYQ_WORKER_ORIGIN ?? "https://files.psccurrentaffairs.online";

/**
 * Rewrite a presigned B2 download URL to go through the Cloudflare Worker.
 * Returns null when the Worker is not configured (caller falls back to the
 * presigned URL) or the URL is not one we minted. The Worker expects the
 * object key as the path (no bucket prefix) and the signature query intact;
 * it forwards both to B2 and caches the response by path.
 */
export function toWorkerDownloadUrl(presignedUrl: string): string | null {
  if (!PYQ_WORKER_ORIGIN) return null;
  let u: URL;
  try {
    u = new URL(presignedUrl);
  } catch {
    return null;
  }
  if (u.origin !== new URL(S3_ENDPOINT).origin) return null;
  const prefix = `/${S3_BUCKET_NAME}/`;
  if (!u.pathname.startsWith(prefix)) return null;
  const key = u.pathname.slice(prefix.length);
  if (!key) return null;
  const worker = new URL(PYQ_WORKER_ORIGIN);
  const base = worker.pathname.replace(/\/+$/, "");
  return `${worker.origin}${base}/${key}${u.search}`;
}

/**
 * Serve a PDF from a local disk cache (Oracle server only).
 *
 * Enabled only when PYQ_DISK_CACHE=1, which is set solely on the Oracle
 * Node server — everywhere else (Vercel / Cloudflare Workers rollback)
 * this returns null and callers keep the existing redirect behavior.
 * On a cache miss the file is fetched once from B2 via a presigned URL
 * and stored under PYQ_CACHE_DIR (default /home/ubuntu/pyq-cache), so
 * repeat downloads touch neither B2 (Class B transaction cap) nor the
 * files.psccurrentaffairs.online Worker (free-tier CPU limit).
 * Returns null on any failure so the caller can fall back to redirect.
 *
 * Every successful serve here (cache hit AND miss) is counted in Neon
 * via logPyqDownload — fire-and-forget, never blocks the download.
 * Fallback redirects (returning null) are deliberately NOT counted:
 * only PDFs actually served from this server are.
 */
function countServedDownload(key: string): void {
  // Dynamic import keeps the Neon driver out of bundles that only need
  // presigning (e.g. the Cloudflare Workers rollback build).
  void import("./pyq-downloads")
    .then((m) => m.logPyqDownload(key))
    .catch(() => {});
}
export async function servePyqPdf(key: string): Promise<Response | null> {
  if (process.env.PYQ_DISK_CACHE !== "1") return null;
  if (!key || key.includes("..") || key.startsWith("/") || key.includes("\\")) {
    return null;
  }
  const segments = key.split("/").filter((s) => s.length > 0 && s !== ".");
  if (segments.length === 0) return null;
  const filename = segments[segments.length - 1] || "paper.pdf";
  const headers = (size: number): Record<string, string> => ({
    "content-type": "application/pdf",
    "content-disposition": `attachment; filename="${filename.replace(/"/g, "")}"`,
    "content-length": String(size),
    "cache-control": "public, max-age=86400",
  });
  try {
    // Dynamic imports: node:fs etc. must not break the Workers bundle.
    const fs = await import("node:fs");
    const fsp = await import("node:fs/promises");
    const path = await import("node:path");
    const { Readable } = await import("node:stream");
    const cacheDir = process.env.PYQ_CACHE_DIR || "/home/ubuntu/pyq-cache";
    const filePath = path.join(cacheDir, ...segments);
    if (!filePath.startsWith(path.resolve(cacheDir) + path.sep)) return null;

    try {
      const stat = await fsp.stat(filePath);
      if (stat.isFile() && stat.size > 0) {
        const stream = Readable.toWeb(
          fs.createReadStream(filePath)
        ) as ReadableStream;
        countServedDownload(key);
        return new Response(stream, { headers: headers(stat.size) });
      }
    } catch {
      // Cache miss — fall through to the B2 fetch below.
    }

    const url = await createPyqDownloadUrl(key);
    const res = await fetch(url);
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0 || buf.length > MAX_PDF_BYTES) return null;
    await fsp.mkdir(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
    await fsp.writeFile(tmpPath, buf);
    await fsp.rename(tmpPath, filePath);
    countServedDownload(key);
    return new Response(new Uint8Array(buf), { headers: headers(buf.length) });
  } catch {
    return null;
  }
}
