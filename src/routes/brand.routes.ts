import { Router } from 'express';
import {
  createBrand,
  getBrands,
  getBrand,
  updateBrand,
  removeBrand,
} from '../controllers/brand.controller';
import { validateBody } from '../middlewares/validate';
import { requireAuth } from '../middlewares/auth';
import { requirePermission } from '../middlewares/permissions';
import { optionalAuth } from '../middlewares/optionalAuth';
import { createBrandSchema, updateBrandSchema } from '../schemas/product.schemas';

const router = Router();

const admin = [requireAuth, requirePermission('catalog:manage')] as const;

router.get('/', optionalAuth, getBrands);
router.get('/:idOrSlug', optionalAuth, getBrand);
router.post('/', ...admin, validateBody(createBrandSchema), createBrand);
router.put('/:id', ...admin, validateBody(updateBrandSchema), updateBrand);
router.delete('/:id', ...admin, removeBrand);

export default router;
