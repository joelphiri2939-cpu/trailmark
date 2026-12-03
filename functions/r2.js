// Cloudflare R2 via its S3-compatible API. Keys live only in the Render environment.
import { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createHash } from 'node:crypto';
import { HttpError } from './errors.js';
const s3 = new S3Client({ region: 'auto', endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY } });
const Bucket = process.env.R2_BUCKET;
export const putUrl = (Key, ContentType, ContentLength) => getSignedUrl(s3, new PutObjectCommand({ Bucket, Key, ContentType, ContentLength }), { expiresIn: 900 });
export const getUrl = (Key, name) => getSignedUrl(s3, new GetObjectCommand({ Bucket, Key, ResponseContentDisposition: `attachment; filename="${name}"`, ResponseCacheControl: 'private, no-store' }), { expiresIn: 60 });
export const remove = Key => s3.send(new DeleteObjectCommand({ Bucket, Key }));
// Confirms the uploaded object matches what was authorised; deletes it if not.
export async function verify(Key, { size, type, sha256 }) {
  try {
    const h = await s3.send(new HeadObjectCommand({ Bucket, Key }));
    if (h.ContentLength !== size || h.ContentType !== type) throw new Error('mismatch');
    const o = await s3.send(new GetObjectCommand({ Bucket, Key })), hash = createHash('sha256');
    for await (const chunk of o.Body) hash.update(chunk);
    if (hash.digest('hex') !== sha256) throw new Error('checksum');
  } catch { await remove(Key).catch(() => {}); throw new HttpError('failed-precondition', 'Upload is missing or does not match what was authorised. Please retry.'); }
}
