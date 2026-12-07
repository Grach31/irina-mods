export const SHA256 = /^[a-f0-9]{64}$/;

export function approvedDigest(approvals: string | undefined, id: string) {
 try {
  const data = JSON.parse(approvals || '{}');
  const digest = data && Object.hasOwn(data, id) ? data[id] : undefined;
  if (typeof digest === 'string' && SHA256.test(digest)) return digest;
 } catch {
  // Invalid approval configuration fails closed.
 }
}

export async function hashObject(raw: Uint8Array) {
 const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(raw).buffer);
 return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function boundedObject(response: Response, limit: number, unavailable = 'editorial_unavailable') {
 if (!response.ok || !response.body) throw Error(unavailable);
 const reader = response.body.getReader();
 const chunks: Uint8Array[] = [];
 let size = 0;
 try {
  for (;;) {
   const {done, value} = await reader.read();
   if (done) break;
   size += value.length;
   if (size > limit) throw Error('media_size_invalid');
   chunks.push(value);
  }
 } finally {
  await reader.cancel().catch(() => {});
 }
 if (!size) throw Error(unavailable);
 const bytes = new Uint8Array(size);
 let offset = 0;
 for (const chunk of chunks) {
  bytes.set(chunk, offset);
  offset += chunk.length;
 }
 return bytes;
}
