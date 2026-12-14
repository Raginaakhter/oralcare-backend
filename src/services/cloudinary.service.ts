import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { ENV } from '../config/env';
import { AppError } from '../utils/AppError';

/**
 * Minimal signed Cloudinary client (upload + destroy) over its REST API, so no SDK
 * dependency is needed. Upload public ids mirror the local layout:
 *   <CLOUDINARY_FOLDER>/uploads/<category>/<file name without extension>
 * which means a legacy path /uploads/banner/x.jpg lives at
 *   https://res.cloudinary.com/<cloud>/image/upload/<folder>/uploads/banner/x.jpg
 */

export const cloudinaryConfigured = (): boolean =>
  !!(ENV.CLOUDINARY_CLOUD_NAME && ENV.CLOUDINARY_API_KEY && ENV.CLOUDINARY_API_SECRET);

/** "banner/x.jpg" → "<folder>/uploads/banner/x" */
export const publicIdForUpload = (relPath: string): string => {
  const clean = relPath.replace(/\\/g, '/').replace(/^\/+/, '').replace(/^uploads\//, '');
  const ext = path.posix.extname(clean);
  return `${ENV.CLOUDINARY_FOLDER}/uploads/${ext ? clean.slice(0, -ext.length) : clean}`;
};

const sign = (params: Record<string, string>): string => {
  const toSign = Object.keys(params)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('&');
  return crypto.createHash('sha1').update(toSign + ENV.CLOUDINARY_API_SECRET).digest('hex');
};

const endpoint = (action: 'upload' | 'destroy') =>
  `https://api.cloudinary.com/v1_1/${ENV.CLOUDINARY_CLOUD_NAME}/image/${action}`;

export interface CloudinaryUpload {
  publicId: string;
  secureUrl: string;
  bytes: number;
  /** false when an asset with this public id already existed (nothing was replaced). */
  created: boolean;
}

/**
 * Uploads a local file. Never overwrites an existing asset with the same public id.
 * timeoutMs: give up after this long (raise it for slow connections, e.g. bulk copies).
 */
export const uploadFileToCloudinary = async (
  filePath: string,
  publicId: string,
  mimeType = 'application/octet-stream',
  timeoutMs = 120_000
): Promise<CloudinaryUpload> => {
  if (!cloudinaryConfigured()) throw new AppError('Cloudinary is not configured', 500);
  const params: Record<string, string> = {
    overwrite: 'false',
    public_id: publicId,
    timestamp: String(Math.floor(Date.now() / 1000)),
  };
  const form = new FormData();
  const bytes = await fs.promises.readFile(filePath);
  form.append('file', new Blob([bytes], { type: mimeType }), path.basename(filePath));
  for (const [k, v] of Object.entries(params)) form.append(k, v);
  form.append('api_key', ENV.CLOUDINARY_API_KEY);
  form.append('signature', sign(params));

  const res = await fetch(endpoint('upload'), { method: 'POST', body: form, signal: AbortSignal.timeout(timeoutMs) });
  const body = (await res.json().catch(() => ({}))) as {
    secure_url?: string;
    public_id?: string;
    bytes?: number;
    existing?: boolean;
    error?: { message?: string };
  };
  if (!res.ok || !body.secure_url) {
    throw new AppError(`Image upload to Cloudinary failed: ${body.error?.message ?? res.status}`, 502);
  }
  return {
    publicId: body.public_id ?? publicId,
    secureUrl: body.secure_url,
    bytes: body.bytes ?? bytes.length,
    created: !body.existing,
  };
};

/** Deletes an asset. Resolves false when it did not exist. */
export const destroyFromCloudinary = async (publicId: string): Promise<boolean> => {
  if (!cloudinaryConfigured()) return false;
  const params: Record<string, string> = {
    invalidate: 'true',
    public_id: publicId,
    timestamp: String(Math.floor(Date.now() / 1000)),
  };
  const form = new FormData();
  for (const [k, v] of Object.entries(params)) form.append(k, v);
  form.append('api_key', ENV.CLOUDINARY_API_KEY);
  form.append('signature', sign(params));
  const res = await fetch(endpoint('destroy'), { method: 'POST', body: form, signal: AbortSignal.timeout(30_000) });
  const body = (await res.json().catch(() => ({}))) as { result?: string };
  if (!res.ok) throw new AppError(`Cloudinary delete failed (${res.status})`, 502);
  return body.result === 'ok';
};
