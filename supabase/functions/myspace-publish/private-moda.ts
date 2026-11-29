// Manual Telegram publication of private Moda drafts. The owner opens a server-built
// preview, may edit the title and advice, and confirms that exact text. Prices, shops
// and links always come from the checked manifest. Photos are sent only when every
// item has an approved photo-rights record for its exact product URL.
import {TelegramRejected, telegramRejection, visibleCaption} from './core.ts';

export const PRIVATE_MODA_ID = /^\d{4}-\d{2}-\d{2}-gcc-[a-f0-9]{16,64}$/;
export const PRIVATE_MODA_ACTIONS = ['private_moda_preview', 'private_moda_publish', 'private_moda_reject'];
const CATEGORIES = new Set(['clothing', 'bags', 'shoes', 'jewelry', 'accessories']);
const SHA = /^[a-f0-9]{64}$/;
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f]/;
const PHOTO_CAPTION = 1024, TEXT_MESSAGE = 4096;
const escape = (value: string) => value.replace(/[&<>"']/g, c =>
  ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]!));
const plain = (html: string) => visibleCaption(html).replace(/\s+/g, ' ').trim();

type Item = {name: string; shop: string; price: number; url: string; photo_sha256: string};
export type Manifest = {id: string; title: string; text: string; category: string; cover_sha256: string; items: Item[]};
type Rights = {photo_sha256: string; product_url: string; decision: string; reviewed_on: string;
  reason: string; evidence: unknown};
export type Context = {
  db: (path: string) => Promise<any>;
  rpc: (name: string, payload: unknown) => Promise<any>;
  hash: (value: string) => Promise<string>;
  object: (path: string) => Promise<Response>;
  credentials: () => Promise<{token: string; channel: string}>;
  telegram: (url: string, init: RequestInit) => Promise<Response>;
  enabled: boolean;
  today: () => string;
};
class Refused extends Error {
  code: string;
  status: number;
  constructor(code: string, status = 409) { super(code); this.code = code; this.status = status; }
}

export function money(value: number) {
  const fixed = Math.round(value * 100) / 100;
  const [whole, cents] = fixed.toFixed(2).split('.');
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + (cents === '00' ? '' : ',' + cents) + ' ₽';
}

export function validManifest(id: string, raw: string): Manifest {
  if (!raw || new TextEncoder().encode(raw).length > 100_000) throw new Refused('draft_unavailable', 404);
  let m: any;
  try { m = JSON.parse(raw); } catch { throw new Refused('draft_held_or_invalid'); }
  const ok = m && m.schema_version === 1 && m.mode === 'private_preview' && m.id === id &&
    m.rights_verified === false && m.publication_allowed === false && CATEGORIES.has(m.category) &&
    typeof m.title === 'string' && m.title.trim() === m.title && m.title.length >= 1 && m.title.length <= 75 &&
    !CONTROL.test(m.title) && SHA.test(m.cover_sha256) && SHA.test(m.source_archive_sha256) &&
    typeof m.text === 'string' && m.text.length <= 12_000 && m.hold !== true && m.type !== 'test' &&
    !/ТЕСТ СВЯЗИ/i.test(m.text) && Array.isArray(m.items) && m.items.length === 3;
  if (!ok) throw new Refused('draft_held_or_invalid');
  const urls = new Set<string>(), photos = new Set<string>([m.cover_sha256]);
  for (const item of m.items) {
    if (!item || typeof item.name !== 'string' || !item.name.trim() || item.name.length > 300 || CONTROL.test(item.name) ||
        typeof item.shop !== 'string' || !item.shop.trim() || item.shop.length > 100 || CONTROL.test(item.shop) ||
        typeof item.price !== 'number' || !Number.isFinite(item.price) || item.price <= 0 || item.price > 10_000_000 ||
        typeof item.url !== 'string' || item.url.length > 2048 || !SHA.test(item.photo_sha256) ||
        photos.has(item.photo_sha256)) throw new Refused('draft_held_or_invalid');
    let source: URL;
    try { source = new URL(item.url); } catch { throw new Refused('draft_held_or_invalid'); }
    if (source.protocol !== 'https:' || source.username || source.password || /[\x00-\x20\x7f]/.test(item.url) ||
        urls.has(source.href)) throw new Refused('draft_held_or_invalid');
    urls.add(source.href);
    photos.add(item.photo_sha256);
  }
  return m as Manifest;
}

function factLines(m: Manifest) {
  const lines = m.items.map(item =>
    `• <a href="${escape(item.url)}">${escape(item.name)} — ${escape(item.shop)}</a> — ${money(item.price)}`);
  const total = m.items.reduce((sum, item) => sum + Math.round(item.price * 100), 0) / 100;
  return [...lines, '', `<b>Итого ${money(total)}</b>`];
}

// The approved layout: bold title, empty line, advice, empty line, product lines,
// empty line, bold total. The stored product part must match the item data exactly.
export function editorialParts(m: Manifest) {
  const lines = m.text.split('\n');
  const [title, blank, advice, gap] = lines;
  const facts = lines.slice(4);
  const expected = factLines(m);
  const hrefs = (text: string) => [...text.matchAll(/href="([^"]*)"/g)].map(x => visibleCaption(x[1]));
  if (!/^<b>[^<]+<\/b>$/.test(title || '') || plain(title) !== m.title || blank !== '' || !advice?.trim() ||
      gap !== '' || facts.length !== expected.length ||
      facts.some((line, i) => plain(line) !== plain(expected[i])) ||
      JSON.stringify(hrefs(facts.join('\n'))) !== JSON.stringify(m.items.map(item => item.url))) {
    throw new Refused('draft_held_or_invalid');
  }
  return {title: m.title, advice: visibleCaption(advice).trim()};
}

function editedText(value: unknown, fallback: string, min: number, max: number, lines: number) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string') throw new Refused('editorial_text_invalid');
  const text = value.replace(/\r\n?/g, '\n').split('\n').map(x => x.trim()).filter(Boolean).join('\n');
  if (text.length < min || text.length > max || CONTROL.test(text) || text.split('\n').length > lines) {
    throw new Refused('editorial_text_invalid');
  }
  return text;
}

export function compose(m: Manifest, edit: {title?: unknown; advice?: unknown} = {}) {
  const original = editorialParts(m);
  const title = editedText(edit.title, original.title, 2, 75, 1);
  const advice = editedText(edit.advice, original.advice, 20, 1500, 8);
  const html = [`<b>${escape(title)}</b>`, '', escape(advice), '', ...factLines(m)].join('\n');
  return {title, advice, html, length: visibleCaption(html).length,
    edited: title !== original.title || advice !== original.advice};
}

function rightsAllow(row: Rights | undefined, item: Item, today: string) {
  if (!row || row.decision !== 'allowed' || row.product_url !== item.url || typeof row.reviewed_on !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(row.reviewed_on) || row.reviewed_on > today ||
      typeof row.reason !== 'string' || row.reason.trim().length < 20 || !Array.isArray(row.evidence)) return false;
  const host = new URL(item.url).hostname.replace(/^www\./, '');
  return row.evidence.some(link => {
    try {
      const u = new URL(String(link));
      return u.protocol === 'https:' && u.hostname.replace(/^www\./, '') === host;
    } catch { return false; }
  });
}

export async function photoRights(m: Manifest, ctx: Context) {
  const keys = m.items.map(item => item.photo_sha256);
  let rows: Rights[] = [];
  try {
    rows = await ctx.db('myspace_moda_photo_rights?photo_sha256=in.(' + keys.join(',') +
      ')&select=photo_sha256,product_url,decision,reviewed_on,reason,evidence');
  } catch {
    // An unreadable or not yet created rights table never grants photos: text only.
    rows = [];
  }
  const byKey = new Map((Array.isArray(rows) ? rows : []).map(row => [row.photo_sha256, row]));
  const today = ctx.today();
  const unverified = m.items.filter(item => !rightsAllow(byKey.get(item.photo_sha256), item, today))
    .map(item => ({name: item.name, shop: item.shop, url: item.url}));
  // The cover is a collage of the item photos, so it inherits their combined rights.
  return {allowed: unverified.length === 0, unverified,
    photos: unverified.length ? [] : [m.cover_sha256, ...keys]};
}

async function loadDraft(b: any, ctx: Context) {
  const id = String(b.id || ''), revision = String(b.revision || '');
  if (!PRIVATE_MODA_ID.test(id) || !SHA.test(revision)) throw new Refused('revision_required');
  const response = await ctx.object('drafts/' + id + '/manifest.json');
  if (!response.ok) throw new Refused('draft_unavailable', 404);
  const raw = await response.text();
  if (await ctx.hash(raw) !== revision) throw new Refused('draft_changed');
  return {id, revision, manifest: validManifest(id, raw)};
}

async function statusOf(id: string, ctx: Context) {
  const rows = await ctx.db('myspace_publications?draft_id=eq.' + id + '&select=status,telegram_message_ids,error_code');
  const row = rows?.[0];
  return {status: String(row?.status || 'draft'), message_ids: Array.isArray(row?.telegram_message_ids) ? row.telegram_message_ids : [],
    error_code: row?.error_code || null};
}

async function plan(b: any, ctx: Context) {
  const draft = await loadDraft(b, ctx);
  const text = compose(draft.manifest, {title: b.title, advice: b.advice});
  const rights = await photoRights(draft.manifest, ctx);
  const mode = b.mode === 'text_only' || !rights.allowed ? 'text_only' : 'photos';
  const limit = mode === 'photos' ? PHOTO_CAPTION : TEXT_MESSAGE;
  const confirm = await ctx.hash(['private-moda-v1', draft.id, draft.revision, mode, text.html].join('\n'));
  return {draft, text, rights, mode, limit, confirm};
}

async function checkedPhotos(id: string, keys: string[], ctx: Context) {
  const photos: {bytes: Uint8Array; name: string}[] = [];
  for (const key of keys) {
    let response: Response;
    try { response = await ctx.object('drafts/' + id + '/' + key + '.jpg'); } catch { throw new Refused('media_download_failed', 502); }
    if (!response.ok) throw new Refused('media_download_failed', 502);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length < 100 || bytes.length > 10_000_000) throw new Refused('media_size_invalid');
    if (bytes[0] !== 255 || bytes[1] !== 216 || bytes[2] !== 255) throw new Refused('media_format_invalid');
    const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
      .map(n => n.toString(16).padStart(2, '0')).join('');
    if (digest !== key) throw new Refused('draft_changed');
    photos.push({bytes, name: 'photo' + photos.length + '.jpg'});
  }
  return photos;
}

async function preview(b: any, ctx: Context) {
  const p = await plan(b, ctx);
  const state = await statusOf(p.draft.id, ctx);
  return {
    id: p.draft.id, revision: p.draft.revision, category: p.draft.manifest.category,
    title: p.text.title, advice: p.text.advice, edited: p.text.edited, html: p.text.html,
    length: p.text.length, limit: p.limit, too_long: p.text.length > p.limit,
    mode: p.mode, photos_allowed: p.rights.allowed, photo_count: p.rights.photos.length,
    unverified: p.rights.unverified, publication_enabled: ctx.enabled, confirm: p.confirm, ...state,
  };
}

async function publish(b: any, ctx: Context) {
  if (!ctx.enabled) throw new Refused('private_moda_publication_disabled', 403);
  if (!['photos', 'text_only'].includes(b.mode) || typeof b.confirm !== 'string' || !SHA.test(b.confirm)) {
    throw new Refused('confirmation_required');
  }
  const p = await plan(b, ctx);
  // The owner confirmed one exact text and photo mode. Anything else needs a new preview.
  if (p.mode !== b.mode) throw new Refused(b.mode === 'photos' ? 'photo_rights_unconfirmed' : 'confirmation_required');
  if (p.confirm !== b.confirm) throw new Refused('editorial_changed');
  if (p.text.length > p.limit) throw new Refused('caption_too_long');
  const {token} = await ctx.credentials();
  if (!token) throw new Refused('telegram_configuration_required', 503);
  const channel = '@stamboi';
  // Read and verify every photo before claiming. Telegram receives bytes only.
  const photos = p.mode === 'photos' ? await checkedPhotos(p.draft.id, p.rights.photos, ctx) : [];
  const claimed = await ctx.rpc('ms_publication_decide', {p_id: p.draft.id, p_action: 'claim', p_revision: p.draft.revision});
  if (claimed?.error) return {status: 409, body: claimed};
  const attempt = claimed.attempt_id;
  const form = new FormData();
  form.set('chat_id', channel);
  let method: string;
  if (photos.length) {
    method = 'sendMediaGroup';
    form.set('media', JSON.stringify(photos.map((photo, i) => ({type: 'photo', media: 'attach://' + photo.name,
      ...(i === 0 ? {caption: p.text.html, parse_mode: 'HTML'} : {})}))));
    for (const photo of photos) form.set(photo.name, new Blob([photo.bytes], {type: 'image/jpeg'}), photo.name);
  } else {
    method = 'sendMessage';
    form.set('text', p.text.html);
    form.set('parse_mode', 'HTML');
    form.set('link_preview_options', JSON.stringify({is_disabled: true}));
  }
  let sent: any[];
  try {
    const r = await ctx.telegram('https://api.telegram.org/bot' + token + '/' + method,
      {method: 'POST', body: form, signal: AbortSignal.timeout(20000)});
    const answer = await r.json();
    if (answer.ok === false) {
      const e = new TelegramRejected(telegramRejection(Number(answer.error_code || r.status), String(answer.description || '')));
      Object.assign(e, {description: String(answer.description || '').replaceAll(token, '[redacted]')
        .replace(/https?:\/\/\S+/gi, '[url]').slice(0, 300)});
      throw e;
    }
    if (!r.ok || answer.ok !== true) throw Error('delivery_unconfirmed');
    sent = Array.isArray(answer.result) ? answer.result : [answer.result];
    if (sent.length !== Math.max(photos.length, 1) || sent.some(x => !Number.isSafeInteger(x?.message_id))) {
      throw Error('delivery_unconfirmed');
    }
  } catch (e) {
    // A definite Telegram refusal may be retried after a fix; anything else stays blocked.
    const definite = e instanceof TelegramRejected;
    const code = definite ? (e as Error).message : 'delivery_unconfirmed';
    try { await ctx.rpc('ms_publication_finish', {p_id: p.draft.id, p_attempt: attempt, p_status: definite ? 'failed' : 'uncertain', p_error: code}); } catch {}
    return {status: 502, body: {error: code, ...(definite ? {description: (e as any).description} : {})}};
  }
  const ids = sent.map(x => x.message_id);
  for (let i = 0; i < 3; i++) {
    try {
      if (await ctx.rpc('ms_publication_finish', {p_id: p.draft.id, p_attempt: attempt, p_status: 'published', p_ids: ids})) {
        return {status: 200, body: {ok: true, status: 'published', message_ids: ids, mode: p.mode,
          url: 'https://t.me/stamboi/' + ids[0]}};
      }
    } catch {}
    if (i < 2) await new Promise(r => setTimeout(r, 200 * (i + 1)));
  }
  try { await ctx.rpc('ms_publication_finish', {p_id: p.draft.id, p_attempt: attempt, p_status: 'uncertain', p_ids: ids, p_error: 'confirmation_store_failed'}); } catch {}
  return {status: 503, body: {error: 'delivery_unconfirmed'}};
}

async function reject(b: any, ctx: Context, owner: string) {
  const draft = await loadDraft(b, ctx);
  const result = await ctx.rpc('ms_publication_decide', {p_id: draft.id, p_action: 'reject', p_owner: Number(owner)});
  return {status: result?.error ? 409 : 200, body: result};
}

export async function handlePrivateModa(b: any, ctx: Context, owner: string): Promise<{status: number; body: unknown}> {
  try {
    if (b.action === 'private_moda_preview') return {status: 200, body: await preview(b, ctx)};
    if (b.action === 'private_moda_publish') return await publish(b, ctx);
    if (b.action === 'private_moda_reject') return await reject(b, ctx, owner);
    return {status: 400, body: {error: 'invalid_action'}};
  } catch (e) {
    if (e instanceof Refused) return {status: e.status, body: {error: e.code}};
    throw e;
  }
}
