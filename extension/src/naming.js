/**
 * File names and prompt extraction. Pure functions, no browser APIs.
 *
 * Names are built from the asset's own date and id, never from its position
 * in the list. That makes them stable: a second run finds the files already
 * on disk and skips them, even after new work has been added to the library.
 */

const EXT_ALIASES = { jpeg: 'jpg', m4v: 'mp4', qt: 'mov' };
const VIDEO = new Set(['mp4', 'webm', 'mov']);
const AUDIO = new Set(['mp3', 'wav', 'm4a', 'ogg', 'flac']);
const IMAGE = new Set(['png', 'jpg', 'webp', 'gif', 'avif', 'svg']);
const OTHER = new Set(['glb', 'pdf', 'zip']);

const TYPE_TO_EXT = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif',
  'image/avif': 'avif', 'image/svg+xml': 'svg',
  'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov',
  'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/mp4': 'm4a',
  'audio/ogg': 'ogg', 'audio/flac': 'flac', 'model/gltf-binary': 'glb',
};

function known(ext) {
  return VIDEO.has(ext) || AUDIO.has(ext) || IMAGE.has(ext) || OTHER.has(ext);
}

/** File extension taken from the URL path, or null when it has none we know. */
export function extFromUrl(url) {
  try {
    const m = new URL(url).pathname.match(/\.([a-z0-9]{2,5})$/i);
    if (!m) return null;
    // Unknown types (a 3D file, say) keep the extension Higgsfield gave them.
    return EXT_ALIASES[m[1].toLowerCase()] ?? m[1].toLowerCase();
  } catch { return null; }
}

/** File extension from a Content-Type header, or null. */
export function extFromType(contentType) {
  const type = String(contentType || '').split(';')[0].trim().toLowerCase();
  return TYPE_TO_EXT[type] ?? null;
}

/** 'video' | 'audio' | 'image' | 'unknown' for an extension (null → unknown). */
export function kindOf(ext) {
  if (VIDEO.has(ext)) return 'video';
  if (AUDIO.has(ext)) return 'audio';
  if (IMAGE.has(ext)) return 'image';
  return 'unknown';
}

function slug(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function toDate(created) {
  if (created == null || created === '') return null;
  let d;
  if (typeof created === 'number' || /^\d+(\.\d+)?$/.test(String(created))) {
    const n = Number(created);
    d = new Date(n > 1e12 ? n : n * 1000); // seconds or milliseconds
  } else {
    d = new Date(created);
  }
  return isNaN(d) ? null : d;
}

const p2 = (n) => String(n).padStart(2, '0');

/**
 * Name parts for an asset.
 * → { stem: '2026-06-02_190615_seedream-v4-5_3ee05630', month: '2026-06' }
 * The stem sorts by creation time (UTC) and is the same on every run.
 */
export function nameFor(item) {
  const d = toDate(item.created_at);
  const id = String(item.id ?? '').replace(/[^a-z0-9]/gi, '').slice(0, 8).toLowerCase() || 'noid';
  const model = slug(item.job_set_type).slice(0, 28) || 'higgsfield';
  if (!d) return { stem: `undated_${model}_${id}`, month: 'undated' };
  const day = `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`;
  const time = `${p2(d.getUTCHours())}${p2(d.getUTCMinutes())}${p2(d.getUTCSeconds())}`;
  return { stem: `${day}_${time}_${model}_${id}`, month: day.slice(0, 7) };
}

// Keys that hold the text the person typed, best first.
const EXACT = ['prompt', 'text_prompt', 'user_prompt', 'input_prompt', 'original_prompt', 'positive_prompt'];
// Keys that mention "prompt" but are something else.
const NOT_THE_PROMPT = /negative|system|template|preset|_id$|_ids$|_url$|_type$|_tokens?$|strength|weight/i;
// Higgsfield's rewritten version of the prompt. Used only when the item has no
// typed prompt at all (some tools store nothing else).
const REWRITTEN = /enhanc|improv|expand|rewrit/i;

/**
 * Find the prompt inside an asset-detail response without assuming its exact
 * shape. Walks the object breadth-first, so a top-level "prompt" wins over a
 * nested one, and an exact "prompt" key wins over lookalikes.
 * Returns the trimmed prompt, or null when there is none.
 */
export function extractPrompt(detail) {
  if (!detail || typeof detail !== 'object') return null;
  let best = null; // { rank, depth, text }
  const queue = [[detail, 0]];
  let visited = 0;
  while (queue.length && visited < 4000) {
    const [node, depth] = queue.shift();
    visited++;
    const entries = Array.isArray(node) ? node.map((v, i) => [String(i), v]) : Object.entries(node);
    for (const [key, value] of entries) {
      if (typeof value === 'string') {
        const k = key.toLowerCase();
        if (!k.includes('prompt') || NOT_THE_PROMPT.test(k)) continue;
        const text = value.trim();
        if (!text) continue;
        const exact = EXACT.indexOf(k);
        const rank = exact >= 0 ? exact : REWRITTEN.test(k) ? 100 : EXACT.length;
        if (!best || rank < best.rank || (rank === best.rank && depth < best.depth)) {
          best = { rank, depth, text };
        }
      } else if (value && typeof value === 'object' && depth < 7) {
        queue.push([value, depth + 1]);
      }
    }
  }
  return best ? best.text : null;
}

/**
 * Key names only (no values) of a response, a few levels deep. Used once in
 * the log when prompts cannot be found, so the layout can be diagnosed
 * without exposing any content.
 */
export function outline(obj, depth = 5) {
  if (Array.isArray(obj)) return obj.length ? [outline(obj[0], depth - 1)] : [];
  if (!obj || typeof obj !== 'object') return typeof obj;
  if (depth <= 0) return '{…}';
  const out = {};
  for (const [k, v] of Object.entries(obj).slice(0, 40)) out[k] = outline(v, depth - 1);
  return out;
}
