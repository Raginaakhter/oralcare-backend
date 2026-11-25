import { Types } from 'mongoose';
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
