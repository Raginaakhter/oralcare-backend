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
import * as x from './extra.routes';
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

// Support, finance, promotions, operations
router.use('/admin/contact-messages', x.adminContactRouter);
router.use('/admin/payments', x.adminPaymentRouter);
router.use('/admin/invoices', x.adminInvoiceRouter);
router.use('/admin/combos', x.adminComboRouter);
router.use('/admin/offers', x.adminOfferRouter);
router.use('/admin/flash-sales', x.adminFlashSaleRouter);
router.use('/admin/pre-order-products', x.adminPreOrderProductRouter);
router.use('/admin/pre-orders', x.adminPreOrderRouter);
router.use('/admin/expenses', x.adminExpenseRouter);
router.use('/admin/reports', x.adminReportRouter);
router.use('/admin/abandoned-carts', x.adminAbandonedCartRouter);
router.use('/admin/shipments', x.adminShipmentRouter);
router.use('/admin/shipping', x.adminShippingRouter);
router.use('/admin/notifications', x.adminNotificationRouter);
router.use('/admin/broadcasts', x.adminBroadcastRouter);
router.use('/admin/notification-recipients', x.adminRecipientRouter);
router.use('/admin/email-templates', x.adminEmailTemplateRouter);
router.use('/admin/media', x.adminMediaRouter);
router.use('/admin/pages', x.adminPageRouter);
router.use('/admin/faqs', x.adminFaqRouter);
router.use('/admin/settings', x.adminSettingsRouter);
router.use('/admin/activity-logs', x.adminActivityRouter);
router.use('/contact-messages', x.contactRouter);
router.use('/combos', x.comboRouter);
router.use('/offers', x.offerRouter);
router.use('/flash-sales', x.flashSaleRouter);
router.use('/pre-orders', x.preOrderRouter);
router.use('/pre-order-products', x.preOrderProductRouter);
router.use('/pages', x.pageRouter);
router.use('/faqs', x.faqRouter);
router.use('/settings', x.settingsRouter);

// CMS
router.use('/admin', adminCmsRoutes);
router.use('/', publicCmsRoutes);

export default router;
