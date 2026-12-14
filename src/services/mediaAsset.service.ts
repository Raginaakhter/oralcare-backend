import { QueryFilter, Types } from 'mongoose';
import { escapeRegex } from '../utils/escapeRegex';
import { pageParams, paginated, Paginated } from '../utils/query';
import { MediaAsset, IMediaAsset, MediaCategory } from '../models/mediaAsset.model';
import { AppError } from '../utils/AppError';
import { safeDeleteUpload, UploadCategory } from '../middlewares/upload';
import {
  cloudinaryConfigured,
  destroyFromCloudinary,
  publicIdForUpload,
  uploadFileToCloudinary,
} from './cloudinary.service';

export interface SavedUpload {
  filename: string;
  url: string;
  path: string;
  mimeType: string;
  size: number;
}

/** `path` prefix for assets stored on Cloudinary (the rest is the public id). */
const CLOUD_PREFIX = 'cloudinary:';

/**
 * Records a file multer just saved. With Cloudinary configured the file is moved
 * there (and removed from local disk), so the stored URL is the permanent
 * https://res.cloudinary.com/... address; otherwise it stays in UPLOAD_DIR and is
 * served from /uploads/...
 */
export const recordUpload = async (
  file: Express.Multer.File,
  category: UploadCategory,
  actorId?: string
): Promise<IMediaAsset> => {
  const relPath = `${category}/${file.filename}`;
  let url = `/uploads/${relPath}`;
  let storedPath = relPath;
  if (cloudinaryConfigured()) {
    try {
      const up = await uploadFileToCloudinary(file.path, publicIdForUpload(relPath), file.mimetype);
      url = up.secureUrl;
      storedPath = `${CLOUD_PREFIX}${up.publicId}`;
    } finally {
      await safeDeleteUpload(relPath).catch(() => false);
    }
  }
  return MediaAsset.create({
    filename: file.filename,
    url,
    path: storedPath,
    mimeType: file.mimetype,
    size: file.size,
    category: category as MediaCategory,
    uploadedBy: actorId ? new Types.ObjectId(actorId) : undefined,
  });
};

/** Removes the stored file: Cloudinary asset, local file, or (legacy) both copies. */
const removeStoredFile = async (storedPath: string): Promise<void> => {
  if (storedPath.startsWith(CLOUD_PREFIX)) {
    await destroyFromCloudinary(storedPath.slice(CLOUD_PREFIX.length));
    return;
  }
  await safeDeleteUpload(storedPath);
  // Legacy local uploads were copied to Cloudinary by scripts/migrateUploadsToCloudinary.ts.
  if (cloudinaryConfigured()) await destroyFromCloudinary(publicIdForUpload(storedPath)).catch(() => false);
};

/** Dashboard folder names → stored upload categories. */
const FOLDER_ALIASES: Record<string, MediaCategory[]> = {
  products: ['product'],
  categories: ['product'],
  brands: ['product'],
  banners: ['banner'],
  blog: ['content'],
  content: ['content'],
  footer: ['footer'],
  returns: ['return'],
};

export const MEDIA_FOLDERS = ['banner', 'footer', 'product', 'return', 'content', 'other', ...Object.keys(FOLDER_ALIASES)];

/** Media library (GET /admin/media). */
export const listMediaAssets = async (q: {
  folder?: string;
  search?: string;
  type?: string;
  page?: number;
  limit?: number;
}): Promise<Paginated<Record<string, unknown>> & { counts: Record<string, number>; totalSize: number }> => {
  const { page, pageSize, skip } = pageParams(q.page, q.limit, 200);
  const filter: QueryFilter<IMediaAsset> = {};
  if (q.folder) {
    const cats = FOLDER_ALIASES[q.folder] ?? [q.folder as MediaCategory];
    if (!cats.every((c) => MEDIA_FOLDERS.includes(c))) {
      throw new AppError('Invalid folder', 400, { allowed: MEDIA_FOLDERS });
    }
    filter.category = { $in: cats };
  }
  if (q.type) filter.mimeType = new RegExp(`^${escapeRegex(q.type)}`, 'i');
  if (q.search) filter.filename = new RegExp(escapeRegex(q.search), 'i');
  const [items, total, byCategory] = await Promise.all([
    MediaAsset.find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize).populate('uploadedBy', 'fullName'),
    MediaAsset.countDocuments(filter),
    MediaAsset.aggregate<{ _id: string; count: number; size: number }>([
      { $group: { _id: '$category', count: { $sum: 1 }, size: { $sum: '$size' } } },
    ]),
  ]);
  return {
    ...paginated(
      items.map((a) => ({ ...a.toJSON<Record<string, unknown>>(), id: a._id.toString(), folder: a.category })),
      total,
      page,
      pageSize
    ),
    counts: Object.fromEntries(byCategory.map((c) => [c._id, c.count])),
    totalSize: byCategory.reduce((s, c) => s + c.size, 0),
  };
};

export const deleteMediaAsset = async (
  id: string,
  mayDelete: (category: MediaCategory) => boolean = () => true
): Promise<void> => {
  const asset = await MediaAsset.findById(id);
  if (!asset) throw new AppError('Media asset not found', 404);
  if (!mayDelete(asset.category)) throw new AppError('Forbidden', 403);
  await removeStoredFile(asset.path);
  await asset.deleteOne();
};

/**
 * Deletes the uploaded file behind a URL: a Cloudinary URL we stored, or a legacy
 * /uploads/product/x.jpg (also https://api.host/uploads/...). URLs that aren't our
 * uploads are ignored.
 */
export const deleteUploadByUrl = async (url: string | undefined): Promise<boolean> => {
  if (!url) return false;
  const m = url.match(/\/uploads\/([a-z]+\/[\w.-]+)$/i);
  const asset = await MediaAsset.findOne(m && !/res\.cloudinary\.com/i.test(url) ? { path: m[1] } : { url });
  if (!asset) return false;
  await removeStoredFile(asset.path);
  await asset.deleteOne();
  return true;
};
