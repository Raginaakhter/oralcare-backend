import { Router, Request, Response, NextFunction } from 'express';
import multer from 'multer';
import { requireAuth } from '../middlewares/auth';
import { optionalAuth } from '../middlewares/optionalAuth';
import { validateBody } from '../middlewares/validate';
import { orderPlacementLimiter, paymentCallbackLimiter } from '../middlewares/rateLimit';
import { makeUploader } from '../middlewares/upload';
import { AppError } from '../utils/AppError';
import * as order from '../controllers/order.controller';
import * as support from '../controllers/orderSupport.controller';
import {
  addCartItemSchema,
  updateCartItemSchema,
  placeOrderSchema,
  buyNowSchema,
  checkoutSchema,
  cancelOrderSchema,
  createReturnSchema,
  refundRequestSchema,
  validateCouponSchema,
  initializePaymentSchema,
  verifyPaymentSchema,
  calculateShippingSchema,
} from '../schemas/order.schemas';

// ---------------------------------------------------------------- /cart
export const cartRouter = Router();
cartRouter.use(requireAuth);
cartRouter.get('/', order.getCart);
cartRouter.post('/items', validateBody(addCartItemSchema), order.addCartItem);
cartRouter.patch('/items/:itemId', validateBody(updateCartItemSchema), order.updateCartItem);
cartRouter.delete('/items/:itemId', order.removeCartItem);
cartRouter.delete('/', order.clearCart);

// ---------------------------------------------------------------- /coupons
export const couponRouter = Router();
couponRouter.post('/validate', requireAuth, validateBody(validateCouponSchema), order.validateCoupon);

// ---------------------------------------------------------------- /orders
export const orderRouter = Router();
// Public (phone-verified) or owner tracking.
orderRouter.get('/track/:orderNumber', optionalAuth, order.trackOrder);

orderRouter.use(requireAuth);
orderRouter.post('/checkout', validateBody(checkoutSchema), order.checkout);
orderRouter.post('/', orderPlacementLimiter, validateBody(placeOrderSchema), order.placeOrder);
orderRouter.post('/buy-now', orderPlacementLimiter, validateBody(buyNowSchema), order.buyNow);
orderRouter.get('/my-orders', order.myOrders);
orderRouter.get('/my-orders/summary', order.myOrderStats);
orderRouter.get('/number/:orderNumber', order.getMyOrderByNumber);
orderRouter.get('/:id', order.getMyOrder);
orderRouter.get('/:id/status-history', order.statusHistory);
orderRouter.get('/:id/invoice', order.invoice);
orderRouter.get('/:id/summary', order.summary);
orderRouter.patch('/:id/cancel', validateBody(cancelOrderSchema), order.cancel);
orderRouter.post('/:id/cancel-request', validateBody(cancelOrderSchema), order.cancelRequest);
orderRouter.post('/:id/reorder', order.reorder);
orderRouter.post('/:id/return', validateBody(createReturnSchema), order.createReturn);

// ---------------------------------------------------------------- /returns
const returnUploader = makeUploader('return').single('file');
const handleUpload = (req: Request, res: Response, next: NextFunction): void => {
  returnUploader(req, res, (err?: unknown) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      return next(new AppError(err.code === 'LIMIT_FILE_SIZE' ? 'File too large (max 5MB)' : err.message, 400));
    }
    next(err instanceof AppError ? err : new AppError('Upload failed', 400));
  });
};

export const returnRouter = Router();
returnRouter.use(requireAuth);
returnRouter.post('/images', handleUpload, support.uploadReturnImage);
returnRouter.get('/my-returns', support.myReturns);
returnRouter.get('/:id', support.getReturn);
returnRouter.patch('/:id/cancel', support.cancelReturn);
returnRouter.post('/:id/refund-request', validateBody(refundRequestSchema), support.requestRefund);

// ---------------------------------------------------------------- /payments
export const paymentRouter = Router();
// Gateway-facing: authenticated by signature / gateway validation, not JWT.
paymentRouter.post('/callback/:provider/:kind', paymentCallbackLimiter, support.paymentCallback);
paymentRouter.get('/callback/:provider/:kind', paymentCallbackLimiter, support.paymentCallback);
paymentRouter.get('/mock/checkout/:transactionId', support.mockCheckout);

paymentRouter.post('/initialize', requireAuth, validateBody(initializePaymentSchema), support.initializePayment);
paymentRouter.post('/verify', requireAuth, validateBody(verifyPaymentSchema), support.verifyPayment);
paymentRouter.get('/:orderId', requireAuth, support.paymentDetails);
paymentRouter.get('/:orderId/status', requireAuth, support.paymentStatus);
paymentRouter.get('/:orderId/transactions', requireAuth, support.paymentTransactions);

// ---------------------------------------------------------------- /shipping
export const shippingRouter = Router();
shippingRouter.get('/methods', support.shippingMethods);
shippingRouter.post('/calculate', requireAuth, validateBody(calculateShippingSchema), support.calculateShipping);

// ---------------------------------------------------------------- /notifications
export const notificationRouter = Router();
notificationRouter.use(requireAuth);
notificationRouter.get('/', support.listNotifications);
notificationRouter.patch('/read-all', support.markAllNotificationsRead);
notificationRouter.patch('/:id/read', support.markNotificationRead);
