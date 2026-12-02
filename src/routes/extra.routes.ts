/**
 * Routes for the dashboard pages added after the first release: support,
 * payments & invoices, promotions, pre-orders, expenses, reports, abandoned
 * carts, shipments, delivery charges, notifications, media, pages & FAQ,
 * settings and the activity log — plus their storefront counterparts.
 */
import { Router } from 'express';
import { requireAuth } from '../middlewares/auth';
import { optionalAuth } from '../middlewares/optionalAuth';
import { requirePermission, requireAnyPermission } from '../middlewares/permissions';
import { validateBody } from '../middlewares/validate';
import { contactLimiter, preOrderLimiter } from '../middlewares/rateLimit';
import * as fin from '../controllers/finance.controller';
import * as promo from '../controllers/promotion.controller';
import * as ops from '../controllers/operations.controller';
import * as a from '../schemas/admin.schemas';
import * as p from '../schemas/promotion.schemas';
import { shippingSettingsSchema } from '../schemas/settings.schemas';

const perm = (...perms: Parameters<typeof requirePermission>) => [requireAuth, requirePermission(...perms)] as const;
const anyPerm = (...perms: Parameters<typeof requireAnyPermission>) =>
  [requireAuth, requireAnyPermission(...perms)] as const;

// =============================================================== Admin

/** /admin/contact-messages */
export const adminContactRouter = Router();
adminContactRouter.use(...perm('support:manage'));
adminContactRouter.get('/', ops.listContactMessages);
adminContactRouter.get('/:id', ops.getContactMessage);
adminContactRouter.post('/:id/replies', validateBody(a.contactReplySchema), ops.replyContactMessage);
adminContactRouter.patch('/:id', validateBody(a.updateContactMessageSchema), ops.updateContactMessage);

/** /admin/payments */
export const adminPaymentRouter = Router();
adminPaymentRouter.use(...perm('payments:read'));
adminPaymentRouter.get('/', fin.listPayments);
adminPaymentRouter.get('/summary', fin.paymentSummary);

/** /admin/invoices */
export const adminInvoiceRouter = Router();
adminInvoiceRouter.use(...perm('orders:read'));
adminInvoiceRouter.get('/', fin.listInvoices);
adminInvoiceRouter.get('/:id/pdf', fin.invoicePdf);

/** /admin/combos */
export const adminComboRouter = Router();
adminComboRouter.use(...perm('promotions:manage'));
adminComboRouter.get('/', promo.listCombos);
adminComboRouter.post('/', validateBody(p.createComboSchema), promo.createCombo);
adminComboRouter.get('/:id', promo.getCombo);
adminComboRouter.patch('/:id', validateBody(p.updateComboSchema), promo.updateCombo);
adminComboRouter.delete('/:id', promo.deleteCombo);

/** /admin/offers */
export const adminOfferRouter = Router();
adminOfferRouter.use(...perm('promotions:manage'));
adminOfferRouter.get('/', promo.listOffers);
adminOfferRouter.post('/', validateBody(p.createOfferSchema), promo.createOffer);
adminOfferRouter.get('/:id', promo.getOffer);
adminOfferRouter.patch('/:id', validateBody(p.updateOfferSchema), promo.updateOffer);
adminOfferRouter.delete('/:id', promo.deleteOffer);

/** /admin/flash-sales */
export const adminFlashSaleRouter = Router();
adminFlashSaleRouter.use(...perm('promotions:manage'));
adminFlashSaleRouter.get('/', promo.listFlashSales);
adminFlashSaleRouter.post('/', validateBody(p.createFlashSaleSchema), promo.createFlashSale);
adminFlashSaleRouter.get('/:id', promo.getFlashSale);
adminFlashSaleRouter.patch('/:id', validateBody(p.updateFlashSaleSchema), promo.updateFlashSale);
adminFlashSaleRouter.delete('/:id', promo.deleteFlashSale);

/** /admin/pre-order-products */
export const adminPreOrderProductRouter = Router();
adminPreOrderProductRouter.use(...anyPerm('catalog:manage', 'orders:manage'));
adminPreOrderProductRouter.get('/', promo.listPreOrderProducts);
adminPreOrderProductRouter.post('/', validateBody(p.createPreOrderProductSchema), promo.createPreOrderProduct);
adminPreOrderProductRouter.patch('/:id', validateBody(p.updatePreOrderProductSchema), promo.updatePreOrderProduct);

/** /admin/pre-orders */
export const adminPreOrderRouter = Router();
adminPreOrderRouter.get('/', ...perm('orders:read'), promo.listPreOrders);
adminPreOrderRouter.patch('/:id/status', ...perm('orders:manage'), validateBody(p.updatePreOrderStatusSchema), promo.updatePreOrderStatus);
adminPreOrderRouter.post('/:id/convert', ...perm('orders:manage'), validateBody(p.convertPreOrderSchema), promo.convertPreOrder);

/** /admin/expenses */
export const adminExpenseRouter = Router();
adminExpenseRouter.use(...perm('expenses:manage'));
adminExpenseRouter.get('/', fin.listExpenses);
adminExpenseRouter.get('/summary', fin.expenseSummary);
adminExpenseRouter.post('/', validateBody(a.createExpenseSchema), fin.createExpense);
adminExpenseRouter.get('/:id', fin.getExpense);
adminExpenseRouter.patch('/:id', validateBody(a.updateExpenseSchema), fin.updateExpense);
adminExpenseRouter.delete('/:id', fin.deleteExpense);

/** /admin/reports */
export const adminReportRouter = Router();
adminReportRouter.use(...perm('reports:read'));
adminReportRouter.get('/profit-loss', fin.profitLoss);
adminReportRouter.get('/customers', fin.customerReport);
adminReportRouter.get('/tax', fin.taxReport);
adminReportRouter.get('/inventory-value', fin.inventoryValue);
adminReportRouter.get('/:type/export', fin.exportReport);

/** /admin/abandoned-carts */
export const adminAbandonedCartRouter = Router();
adminAbandonedCartRouter.get('/', ...perm('customers:read'), ops.listAbandonedCarts);
adminAbandonedCartRouter.post(
  '/:id/remind',
  ...anyPerm('orders:manage', 'promotions:manage'),
  validateBody(a.remindCartSchema),
  ops.remindAbandonedCart
);

/** /admin/shipments */
export const adminShipmentRouter = Router();
adminShipmentRouter.get('/', ...perm('orders:read'), ops.listShipments);

/** /admin/shipping */
export const adminShippingRouter = Router();
adminShippingRouter.get('/settings', ...anyPerm('settings:manage', 'orders:manage'), ops.getShippingSettings);
adminShippingRouter.put('/settings', ...perm('settings:manage'), validateBody(shippingSettingsSchema), ops.updateShippingSettings);

/** /admin/notifications — every staff member has their own read state. */
export const adminNotificationRouter = Router();
adminNotificationRouter.use(...perm('dashboard:access'));
adminNotificationRouter.get('/', ops.listAdminNotifications);
adminNotificationRouter.patch('/read-all', ops.markAllAdminNotificationsRead);
adminNotificationRouter.patch('/:id/read', ops.markAdminNotificationRead);

/** /admin/broadcasts */
export const adminBroadcastRouter = Router();
adminBroadcastRouter.use(...perm('promotions:manage'));
adminBroadcastRouter.get('/', ops.listBroadcasts);
adminBroadcastRouter.post('/', validateBody(a.createBroadcastSchema), ops.createBroadcast);

/** /admin/notification-recipients */
export const adminRecipientRouter = Router();
adminRecipientRouter.use(...perm('settings:manage'));
adminRecipientRouter.get('/', ops.listRecipients);
adminRecipientRouter.post('/', validateBody(a.createRecipientSchema), ops.createRecipient);
adminRecipientRouter.patch('/:id', validateBody(a.updateRecipientSchema), ops.updateRecipient);
adminRecipientRouter.delete('/:id', ops.deleteRecipient);

/** /admin/email-templates */
export const adminEmailTemplateRouter = Router();
adminEmailTemplateRouter.use(...perm('settings:manage'));
adminEmailTemplateRouter.get('/', ops.listEmailTemplates);
adminEmailTemplateRouter.get('/:key', ops.getEmailTemplate);
adminEmailTemplateRouter.put('/:key', validateBody(a.saveEmailTemplateSchema), ops.saveEmailTemplate);
adminEmailTemplateRouter.post('/:key/test', validateBody(a.testEmailTemplateSchema), ops.testEmailTemplate);

/** /admin/media */
export const adminMediaRouter = Router();
adminMediaRouter.get('/', ...anyPerm('content:manage', 'catalog:manage'), ops.listMedia);

/** /admin/pages */
export const adminPageRouter = Router();
adminPageRouter.use(...perm('content:manage'));
adminPageRouter.get('/', ops.listPages);
adminPageRouter.get('/:slug', ops.getPageAdmin);
adminPageRouter.put('/:slug', validateBody(a.savePageSchema), ops.savePage);

/** /admin/faqs */
export const adminFaqRouter = Router();
adminFaqRouter.use(...perm('content:manage'));
adminFaqRouter.get('/', ops.listFaqs);
adminFaqRouter.post('/', validateBody(a.createFaqSchema), ops.createFaq);
adminFaqRouter.patch('/:id', validateBody(a.updateFaqSchema), ops.updateFaq);
adminFaqRouter.delete('/:id', ops.deleteFaq);

/** /admin/settings — each section is validated by its own schema in the service. */
export const adminSettingsRouter = Router();
adminSettingsRouter.use(...perm('settings:manage'));
adminSettingsRouter.get('/', ops.getSettings);
adminSettingsRouter.put('/:section', ops.updateSettingsSection);

/** /admin/activity-logs */
export const adminActivityRouter = Router();
adminActivityRouter.get('/', ...perm('activity:read'), ops.listActivity);

// =============================================================== Storefront

/** /contact-messages */
export const contactRouter = Router();
contactRouter.post('/', contactLimiter, optionalAuth, validateBody(a.createContactMessageSchema), ops.submitContactMessage);

/** /combos */
export const comboRouter = Router();
comboRouter.get('/', promo.publicCombos);

/** /offers */
export const offerRouter = Router();
offerRouter.get('/active', promo.activeOffers);

/** /flash-sales */
export const flashSaleRouter = Router();
flashSaleRouter.get('/active', promo.activeFlashSales);

/** /pre-orders */
export const preOrderRouter = Router();
preOrderRouter.post('/', requireAuth, preOrderLimiter, validateBody(p.createPreOrderSchema), promo.createPreOrder);
preOrderRouter.get('/', requireAuth, promo.myPreOrders);

/** /pre-order-products */
export const preOrderProductRouter = Router();
preOrderProductRouter.get('/', promo.openPreOrderProducts);

/** /pages */
export const pageRouter = Router();
pageRouter.get('/:slug', ops.publicPage);

/** /faqs */
export const faqRouter = Router();
faqRouter.get('/', ops.publicFaqs);

/** /settings */
export const settingsRouter = Router();
settingsRouter.get('/public', ops.publicSettings);
