import { Router } from 'express';
import { requireAuth } from '../middlewares/auth';
import { requirePermission } from '../middlewares/permissions';
import { validateBody } from '../middlewares/validate';
import * as c from '../controllers/adminOrder.controller';
import {
  updateStatusSchema,
  confirmOrderSchema,
  updateOrderInfoSchema,
  updateShippingInfoSchema,
  assignCourierSchema,
  trackingSchema,
  shipmentEventSchema,
  orderNoteSchema,
  reviewCancellationSchema,
  cancelOrderSchema,
  updateReturnStatusSchema,
  createRefundSchema,
  updateRefundStatusSchema,
  createCouponSchema,
  updateCouponSchema,
} from '../schemas/order.schemas';

const read = [requireAuth, requirePermission('orders:read')] as const;
const manage = [requireAuth, requirePermission('orders:manage')] as const;

// ---------------------------------------------------------------- /admin/orders
export const adminOrderRouter = Router();
adminOrderRouter.get('/', ...read, c.listOrders);
adminOrderRouter.get('/analytics', ...read, c.analytics);
adminOrderRouter.get('/cancellation-requests', ...read, c.cancellationRequests);
adminOrderRouter.post('/expire-unpaid', ...manage, c.expireUnpaid);
adminOrderRouter.get('/number/:orderNumber', ...read, c.getByNumber);
adminOrderRouter.get('/:id', ...read, c.getOrder);
adminOrderRouter.patch('/:id', ...manage, validateBody(updateOrderInfoSchema), c.updateInfo);
adminOrderRouter.delete('/:id', requireAuth, requirePermission('orders:delete'), c.deleteOrder);
adminOrderRouter.patch('/:id/confirm', ...manage, validateBody(confirmOrderSchema), c.confirm);
adminOrderRouter.patch('/:id/status', ...manage, validateBody(updateStatusSchema), c.updateStatus);
adminOrderRouter.patch('/:id/shipping', ...manage, validateBody(updateShippingInfoSchema), c.updateShippingInfo);
adminOrderRouter.post('/:id/courier', ...manage, validateBody(assignCourierSchema), c.assignCourier);
adminOrderRouter.patch('/:id/tracking', ...manage, validateBody(trackingSchema), c.updateTracking);
adminOrderRouter.get('/:id/shipment', ...read, c.getShipment);
adminOrderRouter.post('/:id/shipment/events', ...manage, validateBody(shipmentEventSchema), c.addShipmentEvent);
adminOrderRouter.post('/:id/shipment/sync', ...manage, c.syncShipment);
adminOrderRouter.patch('/:id/cancel', ...manage, validateBody(cancelOrderSchema), c.cancelOrder);
adminOrderRouter.patch('/:id/cancellation-request', ...manage, validateBody(reviewCancellationSchema), c.reviewCancellation);
adminOrderRouter.post('/:id/notes', ...manage, validateBody(orderNoteSchema), c.addNote);

// ---------------------------------------------------------------- /admin/returns
const returnsPerm = [requireAuth, requirePermission('returns:manage')] as const;
export const adminReturnRouter = Router();
adminReturnRouter.get('/', ...returnsPerm, c.listReturns);
adminReturnRouter.get('/:id', ...returnsPerm, c.getReturn);
adminReturnRouter.patch('/:id/status', ...returnsPerm, validateBody(updateReturnStatusSchema), c.updateReturnStatus);

// ---------------------------------------------------------------- /admin/refunds
const refundsPerm = [requireAuth, requirePermission('refunds:manage')] as const;
export const adminRefundRouter = Router();
adminRefundRouter.post('/', ...refundsPerm, validateBody(createRefundSchema), c.createRefund);
adminRefundRouter.get('/', ...refundsPerm, c.listRefunds);
adminRefundRouter.get('/:id', ...refundsPerm, c.getRefund);
adminRefundRouter.patch('/:id/status', ...refundsPerm, validateBody(updateRefundStatusSchema), c.updateRefundStatus);

// ---------------------------------------------------------------- /admin/coupons
const couponsPerm = [requireAuth, requirePermission('coupons:manage')] as const;
export const adminCouponRouter = Router();
adminCouponRouter.post('/', ...couponsPerm, validateBody(createCouponSchema), c.createCoupon);
adminCouponRouter.get('/', ...couponsPerm, c.listCoupons);
adminCouponRouter.get('/:id', ...couponsPerm, c.getCoupon);
adminCouponRouter.patch('/:id', ...couponsPerm, validateBody(updateCouponSchema), c.updateCoupon);
adminCouponRouter.delete('/:id', ...couponsPerm, c.deleteCoupon);
