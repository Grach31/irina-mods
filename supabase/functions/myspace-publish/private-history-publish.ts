import {boundedObject, hashObject, SHA256} from './private-editorial-source.ts';

const ID = /^[a-z0-9][a-z0-9-]{2,95}$/;
function need(ok: unknown, code = 'editorial_unavailable'): asserts ok {
 if (!ok) throw Error(code);
}
function text(value: unknown, limit: number): value is string {
 return typeof value === 'string' && !!value.trim() && value.length <= limit && !/[\x00-\x1f\x7f]/.test(value);
}
function source(value: unknown) {
 if (!text(value, 2048) || !value.startsWith('https://') || /[\x20\\]/.test(value)) return;
 const url = URL.parse(value);
 if (url?.protocol === 'https:' && !url.username && !url.password && !url.port) return url.href;
}
function metadata(value: unknown, limit: number) {
 if (value === null) return null;
 if (typeof value === 'string' && value.trim()) return value.slice(0, limit);
}

export async function loadPrivateHistoryManifest(
 id: string, revision: unknown, object: (path: string) => Promise<Response>,
) {
 need(ID.test(id));
 need(typeof revision === 'string' && SHA256.test(revision), 'editorial_changed');
 const root = 'history/' + id + '/';
 const raw = await boundedObject(await object(root + 'manifest.json'), 100000);
 need(await hashObject(raw) === revision, 'editorial_changed');
 const manifest = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(raw));
 need(manifest?.schema_version === 1 && manifest.mode === 'private_history' && manifest.id === id &&
  manifest.publication_allowed === false && manifest.publication_status === 'unpublished');
 const {original_sha256: sha, original_bytes: size, original_object: key, original_width: width, original_height: height} = manifest;
 need(typeof sha === 'string' && SHA256.test(sha) && key === root + sha + '.jpg', 'editorial_changed');
 need(Number.isInteger(size) && size >= 100 && size <= 5000000, 'media_size_invalid');
 need(Number.isInteger(width) && Number.isInteger(height) && Math.min(width, height) > 0 &&
  width + height <= 10000 && Math.max(width, height) <= 20 * Math.min(width, height), 'history_photo_dimensions');
 need(text(manifest.title, 300) && [manifest.period, manifest.description, manifest.then, manifest.now].every(value => text(value, 12000)) &&
  Number.isInteger(manifest.year) && manifest.year >= 1 && manifest.year <= 9999, 'editorial_text_invalid');
 return {manifest,revision,key,size,sha};
}

export async function loadPrivateHistory(
 id: string, revision: unknown, object: (path: string) => Promise<Response>,
) {
 const {manifest,key,size,sha} = await loadPrivateHistoryManifest(id,revision,object);
 // Version 1 binds one original. Use the first photo's metadata when present.
 const photo = Array.isArray(manifest.photos) ? manifest.photos[0] : undefined;
 const photoSource = source(photo?.source_url);
 const material = {url: source(manifest.source_url), credit: metadata(manifest.source_credit, 300),
  license: source(manifest.source_license) ?? metadata(manifest.source_license, 500)};
 const supporting = {url: source(manifest.supporting_source_url), credit: metadata(manifest.supporting_source_credit, 300),
  license: source(manifest.supporting_source_license) ?? metadata(manifest.supporting_source_license, 500)};
 const sources = [];
 if ((material.url && material.url !== photoSource) || material.credit || material.license) sources.push(material);
 if (supporting.url || supporting.credit || supporting.license) sources.push(supporting);

 const response = await object(key).catch(() => { throw Error('media_download_failed'); });
 const bytes = await boundedObject(response, size, 'media_download_failed');
 need(bytes.length === size && await hashObject(bytes) === sha, 'editorial_changed');
 need(bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255, 'media_format_invalid');
 // This identifier is resolved inside the server and through the owner's Blob in the UI.
 const url = 'https://myspace.invalid/history/' + sha + '.jpg';
 return {
  item: {
   id, title: manifest.title, year: manifest.year, period: manifest.period,
   description: manifest.description, then: manifest.then, now: manifest.now,
   photos: [{url, caption: metadata(photo?.caption, 500), credit: metadata(photo?.credit, 300) ?? metadata(manifest.credit, 300),
    source_url: photoSource, license: source(photo?.license) ?? metadata(photo?.license, 500) ?? metadata(manifest.license, 500)}],
   sources, history_revision: revision,
  },
  mediaFetcher: async (input: URL | RequestInfo) => String(input) === url
   ? new Response(bytes.buffer, {headers: {'Content-Type': 'image/jpeg'}})
   : new Response(null, {status: 404}),
 };
}
