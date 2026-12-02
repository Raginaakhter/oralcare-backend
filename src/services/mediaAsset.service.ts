import { FilterQuery, Types } from 'mongoose';
import { escapeRegex } from '../utils/escapeRegex';
import { pageParams, paginated, Paginated } from '../utils/query';
import { MediaAsset, IMediaAsset, MediaCategory } from '../models/mediaAsset.model';
import { AppError } from '../utils/AppError';
import { safeDeleteUpload, UploadCategory } from '../middlewares/upload';

export interface SavedUpload {
  filename: string;
  url: string;
  path: string;
  mimeType: string;
  size: number;
}

export const recordUpload = async (
  file: Express.Multer.File,
  category: UploadCategory,
  actorId?: string
): Promise<IMediaAsset> => {
  const relPath = `${category}/${file.filename}`;
  return MediaAsset.create({
    filename: file.filename,
    url: `/uploads/${relPath}`,
    path: relPath,
    mimeType: file.mimetype,
    size: file.size,
    category: category as MediaCategory,
    uploadedBy: actorId ? new Types.ObjectId(actorId) : undefined,
  });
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
  const filter: FilterQuery<IMediaAsset> = {};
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
      items.map((a) => ({ ...(a.toJSON() as Record<string, unknown>), id: a._id.toString(), folder: a.category })),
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
  await safeDeleteUpload(asset.path);
  await asset.deleteOne();
};

/**
 * Deletes the uploaded file behind a URL such as /uploads/product/x.jpg (or
 * https://api.host/uploads/product/x.jpg). URLs that aren't our uploads are ignored.
 */
export const deleteUploadByUrl = async (url: string | undefined): Promise<boolean> => {
  const m = url?.match(/\/uploads\/([a-z]+\/[\w.-]+)$/i);
  if (!m) return false;
  const asset = await MediaAsset.findOne({ path: m[1] });
  if (!asset) return false;
  await safeDeleteUpload(asset.path);
  await asset.deleteOne();
  return true;
};
