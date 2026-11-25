import { Router } from 'express';
import healthRoutes from './health.routes';
import authRoutes from './auth.routes';
import productRoutes from './product.routes';
import categoryRoutes from './category.routes';
import brandRoutes from './brand.routes';
import adminCmsRoutes from './adminCms.routes';
import publicCmsRoutes from './publicCms.routes';
import {
  cartRouter,
  couponRouter,
  orderRouter,
  returnRouter,
  paymentRouter,
  shippingRouter,
  notificationRouter,
} from './order.routes';
import {
  adminOrderRouter,
  adminReturnRouter,
  adminRefundRouter,
  adminCouponRouter,
} from './adminOrder.routes';
import docsRoutes from './docs.routes';
import {
  adminPermissionRouter,
  adminRoleRouter,
  adminUserRouter,
  adminCustomerRouter,
} from './staff.routes';
import {
  adminDealRouter,
  adminLookRouter,
  adminBlogRouter,
  adminTestimonialRouter,
  adminInstagramRouter,
  adminReviewRouter,
  adminNewsletterRouter,
  dealRouter,
  lookRouter,
  blogRouter,
  testimonialRouter,
  instagramRouter,
  productReviewRouter,
  reviewRouter,
  newsletterRouter,
} from './content.routes';

const router = Router();

router.use('/health', healthRoutes);
router.use('/auth', authRoutes);
router.use('/products/:idOrSlug/reviews', productReviewRouter);
router.use('/products', productRoutes);
router.use('/categories', categoryRoutes);
router.use('/brands', brandRoutes);

// Orders & commerce
router.use('/cart', cartRouter);
router.use('/coupons', couponRouter);
router.use('/orders', orderRouter);
router.use('/returns', returnRouter);
router.use('/payments', paymentRouter);
router.use('/shipping', shippingRouter);
router.use('/notifications', notificationRouter);
router.use('/admin/orders', adminOrderRouter);
router.use('/admin/returns', adminReturnRouter);
router.use('/admin/refunds', adminRefundRouter);
router.use('/admin/coupons', adminCouponRouter);
router.use('/docs', docsRoutes);

// Storefront content
router.use('/deals', dealRouter);
router.use('/looks', lookRouter);
router.use('/blog', blogRouter);
router.use('/testimonials', testimonialRouter);
router.use('/instagram-posts', instagramRouter);
router.use('/reviews', reviewRouter);
router.use('/newsletter', newsletterRouter);
router.use('/admin/deals', adminDealRouter);
router.use('/admin/looks', adminLookRouter);
router.use('/admin/blog', adminBlogRouter);
router.use('/admin/testimonials', adminTestimonialRouter);
router.use('/admin/instagram-posts', adminInstagramRouter);
router.use('/admin/reviews', adminReviewRouter);
router.use('/admin/newsletter', adminNewsletterRouter);

// Staff, roles & permissions
router.use('/admin/permissions', adminPermissionRouter);
router.use('/admin/roles', adminRoleRouter);
router.use('/admin/users', adminUserRouter);
router.use('/admin/customers', adminCustomerRouter);

// CMS
router.use('/admin', adminCmsRoutes);
router.use('/', publicCmsRoutes);

export default router;
