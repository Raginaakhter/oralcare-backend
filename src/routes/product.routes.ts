import { Router, Request, Response, NextFunction } from 'express';
import { makeUploader, handleMulter } from '../middlewares/upload';
import {
  createProduct,
  getProducts,
  getProduct,
  updateProduct,
  deleteProduct,
  restore,
  addImage,
  removeImage,
  setThumbnail,
  updateStock,
  stockHistory,
  lowStock,
  outOfStock,
} from '../controllers/product.controller';
import { validateBody } from '../middlewares/validate';
import { requireAuth } from '../middlewares/auth';
import { requirePermission } from '../middlewares/permissions';
import { optionalAuth } from '../middlewares/optionalAuth';
import {
  createProductSchema,
  updateProductSchema,
  addProductImageSchema,
  setThumbnailSchema,
  stockUpdateSchema,
} from '../schemas/product.schemas';

const router = Router();

const admin = [requireAuth, requirePermission('catalog:manage')] as const;

router.get('/low-stock', ...admin, lowStock);
router.get('/out-of-stock', ...admin, outOfStock);

router.get('/', optionalAuth, getProducts);
router.get('/:idOrSlug', optionalAuth, getProduct);

router.post('/', ...admin, validateBody(createProductSchema), createProduct);
router.put('/:id', ...admin, validateBody(updateProductSchema), updateProduct);
router.delete('/:id', ...admin, deleteProduct);
router.patch('/:id/restore', ...admin, restore);

// JSON { url } or multipart upload ("file" / "files", up to 10 images from the device).
const productImageUpload = handleMulter(
  makeUploader('product', 10).fields([
    { name: 'file', maxCount: 1 },
    { name: 'files', maxCount: 10 },
  ])
);
const jsonImageBody = validateBody(addProductImageSchema);
router.post(
  '/:id/images',
  ...admin,
  (req: Request, res: Response, next: NextFunction) =>
    req.is('multipart/form-data') ? productImageUpload(req, res, next) : jsonImageBody(req, res, next),
  addImage
);
router.delete('/:id/images/:imageId', ...admin, removeImage);
router.patch(
  '/:id/thumbnail',
  ...admin,
  validateBody(setThumbnailSchema),
  setThumbnail
);

router.patch(
  '/:id/stock',
  ...admin,
  validateBody(stockUpdateSchema),
  updateStock
);
router.get('/:id/stock-history', ...admin, stockHistory);

export default router;
