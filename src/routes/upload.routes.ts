import { Router } from 'express';
import { requireAuth } from '../middlewares/auth';
import { requirePermission, requireAnyPermission } from '../middlewares/permissions';
import { makeUploader, handleMulter } from '../middlewares/upload';
import { uploadFor, deleteUploadCtrl } from '../controllers/upload.controller';

const router = Router();
const contentAdmin = [requireAuth, requirePermission('content:manage')] as const;
const catalogAdmin = [requireAuth, requirePermission('catalog:manage')] as const;

const single = (category: Parameters<typeof makeUploader>[0]) =>
  handleMulter(makeUploader(category).single('file'));

router.post('/banner', ...contentAdmin, single('banner'), uploadFor('banner'));
router.post('/footer', ...contentAdmin, single('footer'), uploadFor('footer'));
// Blog covers, deal / look / testimonial / Instagram images, expense receipts.
router.post(
  '/content',
  requireAuth,
  requireAnyPermission('content:manage', 'expenses:manage'),
  single('content'),
  uploadFor('content')
);
// Product, variation, category and brand images (e.g. before the product exists).
router.post('/product', ...catalogAdmin, single('product'), uploadFor('product'));
router.delete('/:imageId', requireAuth, deleteUploadCtrl);

export default router;
