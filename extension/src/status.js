/**
 * Update and safety status, published by zGenMedia at STATUS_URL.
 *
 * The file says which version is current, the oldest version that is still
 * safe to run, and whether running at all is advised right now (for example
 * after Higgsfield changes its site or starts acting against bulk downloads).
 * Reading it sends nothing about you or your library: it is a plain download
 * of a small public file.
 *
 * {
 *   "latest":  "2.2.0",          newest version
 *   "minimum": "2.2.0",          older versions are blocked until updated
 *   "level":   "ok" | "caution" | "stop",
 *   "message": "text shown to everyone when level is caution or stop",
 *   "careful": false,            true forces Careful mode on for everyone
 *   "updated": "2026-12-03",
 *   "download": "…zip", "page": "…website"
 * }
 */

export const STATUS_URL = 'https://zgenmedia.github.io/higgsfield-bulk-downloader/status.json';
export const SITE_URL = 'https://zgenmedia.github.io/higgsfield-bulk-downloader/';
const DOWNLOAD_URL = SITE_URL + 'downloads/higgsfield-bulk-downloader.zip';

export function currentVersion() {
  return chrome.runtime.getManifest().version;
}

/** -1 if a < b, 0 if equal, 1 if a > b. "2.10.0" > "2.9.3". */
export function compareVersions(a, b) {
  const pa = String(a || '0').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

/**
 * Fetch and interpret the status file.
 * → { ok: false, error } when it could not be read (never blocks a run), or
 *   { ok: true, level, message, careful, updateAvailable, mustUpdate,
 *     latest, current, download, page, updated }
 */
export async function checkStatus(timeoutMs = 8000) {
  const current = currentVersion();
  let raw;
  try {
    const resp = await fetch(`${STATUS_URL}?v=${encodeURIComponent(current)}&t=${Math.floor(Date.now() / 60000)}`, {
      cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(timeoutMs),
    });
    if (!resp.ok) return { ok: false, error: `HTTP ${resp.status}` };
    raw = await resp.json();
  } catch (e) {
    return { ok: false, error: e?.name === 'TimeoutError' ? 'timed out' : (e?.message || String(e)) };
  }
  const level = ['ok', 'caution', 'stop'].includes(raw?.level) ? raw.level : 'ok';
  const latest = typeof raw?.latest === 'string' ? raw.latest : current;
  const minimum = typeof raw?.minimum === 'string' ? raw.minimum : '0';
  return {
    ok: true,
    level,
    message: typeof raw?.message === 'string' ? raw.message.slice(0, 600) : '',
    careful: raw?.careful === true,
    latest,
    current,
    updateAvailable: compareVersions(latest, current) > 0,
    mustUpdate: compareVersions(current, minimum) < 0,
    download: safeUrl(raw?.download) || DOWNLOAD_URL,
    page: safeUrl(raw?.page) || SITE_URL,
    updated: typeof raw?.updated === 'string' ? raw.updated.slice(0, 40) : '',
  };
}

// Links in the status file may only point at zGenMedia's own pages.
function safeUrl(u) {
  try {
    const url = new URL(u);
    const okHost = url.hostname === 'zgenmedia.github.io' || url.hostname === 'github.com' || url.hostname === 'zgenmedia.com';
    if (url.protocol !== 'https:' || !okHost) return null;
    if (url.hostname === 'github.com' && !url.pathname.toLowerCase().startsWith('/zgenmedia/')) return null;
    return url.href;
  } catch { return null; }
}
