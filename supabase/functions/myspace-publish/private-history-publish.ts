import {approvedDigest, boundedObject, hashObject, SHA256} from './private-editorial-source.ts';

const ID = /^[a-z0-9][a-z0-9-]{2,95}$/;
const publicLicenses = new Set([
 'https://creativecommons.org/publicdomain/zero/1.0/',
 'https://creativecommons.org/publicdomain/mark/1.0/',
]);
function need(ok: unknown, code = 'editorial_unavailable'): asserts ok {
 if (!ok) throw Error(code);
}
function text(value: unknown, limit: number): value is string {
 return typeof value === 'string' && !!value.trim() && value.length <= limit && !/[\x00-\x1f\x7f]/.test(value);
}
function source(value: unknown) {
 need(text(value, 2048) && value.startsWith('https://') && !/[\x20\\]/.test(value), 'history_source_required');
 const url = URL.parse(value);
 need(url?.protocol === 'https:' && !url.username && !url.password && !url.port, 'history_source_required');
 return url.href;
}

export async function approvedPrivateHistory(
 id: string, revision: unknown, approvals: string | undefined, object: (path: string) => Promise<Response>,
) {
 need(ID.test(id));
 need(typeof revision === 'string' && SHA256.test(revision), 'editorial_changed');
 const root = 'history/' + id + '/';
 const raw = await boundedObject(await object(root + 'manifest.json'), 100000);
 need(await hashObject(raw) === revision, 'editorial_changed');
 const manifest = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(raw));
 need(manifest?.schema_version === 1 && manifest.mode === 'private_history' && manifest.id === id &&
  manifest.publication_allowed === false && manifest.publication_status === 'unpublished');
 need(manifest.rights_verified === true && !Object.hasOwn(manifest, 'private_use_basis') &&
  publicLicenses.has(manifest.license), 'history_public_rights_required');
 // Version 1 binds one original. Additional display images have no verified Storage binding.
 need(Array.isArray(manifest.photos) && manifest.photos.length === 1 && manifest.photos[0], 'editorial_photo_required');
 const photo = manifest.photos[0];
 need(photo.license === manifest.license, 'history_public_rights_required');
 const sourceUrl = source(manifest.source_url);
 const photoSource = source(photo.source_url);
 source(photo.url);
 need(text(manifest.archive, 300) && text(manifest.archive_id, 100), 'history_source_required');
 need(text(manifest.credit, 300) && text(photo.credit, 300) && text(photo.caption, 500), 'history_attribution_required');
 need(approvedDigest(approvals, id) === revision, 'history_publication_approval_required');

 const {original_sha256: sha, original_bytes: size, original_object: key, original_width: width, original_height: height} = manifest;
 need(typeof sha === 'string' && SHA256.test(sha) && key === root + sha + '.jpg', 'editorial_changed');
 need(Number.isInteger(size) && size >= 100 && size <= 5000000, 'media_size_invalid');
 need(Number.isInteger(width) && Number.isInteger(height) && Math.min(width, height) > 0 &&
  width + height <= 10000 && Math.max(width, height) <= 20 * Math.min(width, height), 'history_photo_dimensions');
 need(text(manifest.title, 300) && [manifest.period, manifest.description, manifest.then, manifest.now].every(value => text(value, 12000)) &&
  Number.isInteger(manifest.year) && manifest.year >= 1 && manifest.year <= 9999, 'editorial_text_invalid');
 const sources = [];
 if (sourceUrl !== photoSource || manifest.source_credit || manifest.source_license) {
  sources.push({url: sourceUrl, credit: manifest.source_credit, license: manifest.source_license});
 }
 if (manifest.supporting_source_url) {
  sources.push({url: source(manifest.supporting_source_url), credit: manifest.supporting_source_credit, license: manifest.supporting_source_license});
 } else {
  need(!manifest.supporting_source_credit && !manifest.supporting_source_license, 'history_source_required');
 }
 for (const row of sources) {
  if (row.license != null) {
   row.license = source(row.license);
   need(text(row.credit, 300), 'history_attribution_required');
  } else if (row.credit != null) {
   need(text(row.credit, 300), 'history_attribution_required');
  }
 }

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
   photos: [{url, caption: photo.caption, credit: photo.credit, source_url: photoSource, license: photo.license}],
   sources, history_revision: revision,
  },
  mediaFetcher: async (input: URL | RequestInfo) => String(input) === url
   ? new Response(bytes.buffer, {headers: {'Content-Type': 'image/jpeg'}})
   : new Response(null, {status: 404}),
 };
}
