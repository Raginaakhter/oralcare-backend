import crypto from 'crypto';
import path from 'path';
import fs from 'fs';
import multer, { FileFilterCallback } from 'multer';
import { Request, Response, NextFunction } from 'express';
import { AppError } from '../utils/AppError';
import { ENV, isTest } from '../config/env';

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/svg+xml',
]);

const EXT_BY_MIME: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/svg+xml': '.svg',
};

const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5MB

/**
 * Fixed upload folder: UPLOAD_DIR if set, else <backend folder>/uploads.
 * Never based on process.cwd(), which changes with the folder the server is
 * started from (pm2/systemd), and that made uploads land in the wrong place.
 */
const BACKEND_ROOT = path.resolve(__dirname, '..', '..'); // src/middlewares or dist/middlewares → backend root
const UPLOAD_ROOT = path.resolve(ENV.UPLOAD_DIR || path.join(BACKEND_ROOT, 'uploads'));
const CATEGORIES = ['banner', 'footer', 'product', 'return', 'content'] as const;
export type UploadCategory = (typeof CATEGORIES)[number];

/** Best effort: a folder owned by another user can't be chmod-ed, which must not stop the server. */
const chmodQuiet = (p: string, mode: number): void => {
  try {
    fs.chmodSync(p, mode);
  } catch {
    /* ignore */
  }
};

// World-readable (755 folders / 644 files) so nginx can also serve them directly.
for (const c of CATEGORIES) {
  const dir = path.join(UPLOAD_ROOT, c);
  fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
  chmodQuiet(dir, 0o755);
}
chmodQuiet(UPLOAD_ROOT, 0o755);
if (!isTest) console.log(`[uploads] storing files in ${UPLOAD_ROOT}`);

export const uploadRoot = UPLOAD_ROOT;

export const safeDeleteUpload = async (relPath: string): Promise<boolean> => {
  // Resolve, then confirm the result is still inside UPLOAD_ROOT.
  const abs = path.resolve(UPLOAD_ROOT, relPath);
  if (!abs.startsWith(UPLOAD_ROOT + path.sep) && abs !== UPLOAD_ROOT) {
    throw new AppError('Invalid file path', 400);
  }
  try {
    await fs.promises.unlink(abs);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
};

const buildStorage = (category: UploadCategory) =>
  multer.diskStorage({
    destination: (_req, _file, cb) => {
      cb(null, path.join(UPLOAD_ROOT, category));
    },
    filename: (_req, file, cb) => {
      const ext = EXT_BY_MIME[file.mimetype] ?? path.extname(file.originalname);
      const name = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ext}`;
      cb(null, name);
    },
  });

const fileFilter = (
  _req: Request,
  file: Express.Multer.File,
  cb: FileFilterCallback
): void => {
  if (!ALLOWED_MIME_TYPES.has(file.mimetype)) {
    cb(new AppError(`Unsupported image type: ${file.mimetype}`, 400));
    return;
  }
  cb(null, true);
};

export const makeUploader = (category: UploadCategory, maxFiles = 1) =>
  multer({
    storage: buildStorage(category),
    limits: { fileSize: MAX_FILE_SIZE, files: maxFiles },
    fileFilter,
  });

/** Runs a multer middleware and turns its errors into 400 AppErrors. */
export const handleMulter =
  (uploader: (req: Request, res: Response, cb: (err?: unknown) => void) => void) =>
  (req: Request, res: Response, next: NextFunction): void => {
    uploader(req, res, (err?: unknown) => {
      if (!err) {
        for (const f of uploadedFiles(req)) chmodQuiet(f.path, 0o644);
        return next();
      }
      if (err instanceof multer.MulterError) {
        const message =
          err.code === 'LIMIT_FILE_SIZE'
            ? 'File too large (max 5MB)'
            : err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE'
              ? `Too many files or unexpected field "${err.field ?? ''}"`
              : err.message;
        return next(new AppError(message, 400));
      }
      if (err instanceof AppError) return next(err);
      next(new AppError('Upload failed', 400));
    });
  };

/** Files multer saved for this request, whatever field they came in on. */
export const uploadedFiles = (req: Request): Express.Multer.File[] => {
  const f = req.files;
  if (!f) return req.file ? [req.file] : [];
  return Array.isArray(f) ? f : Object.values(f).flat();
};

export const buildPublicUrl = (
  category: UploadCategory,
  filename: string
): string => `/uploads/${category}/${filename}`;

export const relativePathFor = (
  category: UploadCategory,
  filename: string
): string => path.join(category, filename);
