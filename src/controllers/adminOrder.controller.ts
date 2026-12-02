import { Request } from 'express';
import { asyncHandler } from '../utils/asyncHandler';
import { AppError } from '../utils/AppError';
import {
  asString,
  asPositiveInt,
  asBool,
  asDate,
  asEnumList,
  isObjectId,
  requireObjectIdParam,
} from '../utils/query';
import {
  ORDER_STATUSES,
  PAYMENT_STATUSES,
  PAYMENT_METHODS,
  RETURN_STATUSES,
  REFUND_STATUSES,
  PaymentMethod,
} from '../config/order.config';
import { ENV } from '../config/env';
import type { Actor } from '../services/orderStatus.service';
import { expireUnpaidOnlineOrders } from '../services/orderStatus.service';
import * as admin from '../services/adminOrder.service';
import * as shipping from '../services/shipping.service';
import * as returns from '../services/return.service';
import * as refunds from '../services/refund.service';
import * as coupons from '../services/coupon.service';

const actor = (req: Request): Actor => ({ id: req.user!.id, role: req.user!.role });
const orderId = (req: Request) => requireObjectIdParam(req.params.id, 'order id');

// ---- Orders ----
export const listOrders = asyncHandler(async (req, res) => {
  const q = req.query;
  const product = asString(q.product);
  if (product && !isObjectId(product)) throw new AppError('Invalid product id', 400);
  const customer = asString(q.customer);
  if (customer && !isObjectId(customer)) throw new AppError('Invalid customer id', 400);
  const paymentMethod = asString(q.paymentMethod);
  if (paymentMethod && !PAYMENT_METHODS.includes(paymentMethod as PaymentMethod)) {
    throw new AppError('Invalid paymentMethod', 400);
  }
  const data = await admin.listOrders({
    search: asString(q.search),
    orderNumber: asString(q.orderNumber),
    customerName: asString(q.customerName),
    phone: asString(q.phone),
    email: asString(q.email),
    status: asEnumList(q.status, ORDER_STATUSES, 'status'),
    paymentStatus: asEnumList(q.paymentStatus, PAYMENT_STATUSES, 'paymentStatus'),
    paymentMethod: paymentMethod as PaymentMethod | undefined,
    product,
    customer,
    from: asDate(q.from, 'from'),
    to: asDate(q.to, 'to'),
    hasCancellationRequest: asBool(q.hasCancellationRequest),
    sort: asString(q.sort),
    page: asPositiveInt(q.page, 1),
    limit: asPositiveInt(q.limit, 20),
  });
  res.json({ success: true, data });
});

export const analytics = asyncHandler(async (req, res) => {
  res.json({
    success: true,
    data: await admin.getOrderAnalytics({ from: asDate(req.query.from, 'from'), to: asDate(req.query.to, 'to') }),
  });
});

export const cancellationRequests = asyncHandler(async (req, res) => {
  res.json({
    success: true,
    data: await admin.listCancellationRequests({
      page: asPositiveInt(req.query.page, 1),
      limit: asPositiveInt(req.query.limit, 20),
    }),
  });
});

export const getByNumber = asyncHandler(async (req, res) => {
  const num = asString(req.params.orderNumber);
  if (!num) throw new AppError('Order number required', 400);
  res.json({ success: true, data: await admin.getOrderByNumberForStaff(num) });
});

export const getOrder = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await admin.getOrderDetails(orderId(req)) });
});

export const confirm = asyncHandler(async (req, res) => {
  const order = await admin.confirmOrder(orderId(req), actor(req), req.body?.note);
  res.json({ success: true, message: 'Order confirmed', data: order });
});

export const updateStatus = asyncHandler(async (req, res) => {
  const order = await admin.staffUpdateStatus(orderId(req), req.body.status, actor(req), {
    note: req.body.note,
    customerNote: req.body.customerNote,
  });
  res.json({ success: true, message: `Order status updated to "${order.status}"`, data: order });
});

export const updateInfo = asyncHandler(async (req, res) => {
  res.json({ success: true, message: 'Order updated', data: await admin.updateOrderInfo(orderId(req), req.body, actor(req)) });
});

export const updateShippingInfo = asyncHandler(async (req, res) => {
  res.json({
    success: true,
    message: 'Shipping information updated',
    data: await admin.updateShippingInfo(orderId(req), req.body, actor(req)),
  });
});

export const assignCourier = asyncHandler(async (req, res) => {
  const data = await shipping.assignCourier(orderId(req), req.body, actor(req));
  res.json({ success: true, message: 'Courier assigned', data });
});

export const updateTracking = asyncHandler(async (req, res) => {
  const data = await shipping.updateTracking(orderId(req), req.body, actor(req));
  res.json({ success: true, message: 'Tracking updated', data });
});

export const getShipment = asyncHandler(async (req, res) => {
  const s = await shipping.getShipment(orderId(req));
  if (!s) throw new AppError('No shipment for this order', 404);
  res.json({ success: true, data: s });
});

export const addShipmentEvent = asyncHandler(async (req, res) => {
  const data = await shipping.addShipmentEvent(orderId(req), req.body, actor(req));
  res.status(201).json({ success: true, message: 'Shipment updated', data });
});

export const syncShipment = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await shipping.syncShipmentFromCourier(orderId(req), actor(req)) });
});

export const cancelOrder = asyncHandler(async (req, res) => {
  const order = await admin.cancelOrderByStaff(orderId(req), actor(req), req.body.reason);
  res.json({ success: true, message: 'Order cancelled', data: order });
});

export const deleteOrder = asyncHandler(async (req, res) => {
  const deleted = await admin.deleteOrder(orderId(req));
  res.json({ success: true, message: `Order ${deleted.orderNumber} deleted`, data: deleted });
});

export const reviewCancellation = asyncHandler(async (req, res) => {
  const order = await admin.reviewCancellationRequest(orderId(req), req.body, actor(req));
  res.json({
    success: true,
    message: req.body.action === 'approve' ? 'Cancellation approved' : 'Cancellation rejected',
    data: order,
  });
});

export const addNote = asyncHandler(async (req, res) => {
  const order = await admin.addOrderNote(orderId(req), req.body, actor(req));
  res.status(201).json({ success: true, message: 'Note added', data: order.notes[order.notes.length - 1] });
});

export const expireUnpaid = asyncHandler(async (req, res) => {
  const minutes = asPositiveInt(req.query.olderThanMinutes, ENV.ONLINE_PAYMENT_TIMEOUT_MIN);
  const expired = await expireUnpaidOnlineOrders(minutes);
  res.json({ success: true, message: `${expired} unpaid online order(s) marked as failed`, data: { expired } });
});

// ---- Returns ----
export const listReturns = asyncHandler(async (req, res) => {
  res.json({
    success: true,
    data: await returns.listReturns({
      status: asEnumList(req.query.status, RETURN_STATUSES, 'status'),
      search: asString(req.query.search),
      refundRequested: asBool(req.query.refundRequested),
      page: asPositiveInt(req.query.page, 1),
      limit: asPositiveInt(req.query.limit, 20),
    }),
  });
});

export const getReturn = asyncHandler(async (req, res) => {
  const r = await returns.getReturnForViewer(requireObjectIdParam(req.params.id, 'return id'), {
    userId: req.user!.id,
    isStaff: true,
  });
  res.json({ success: true, data: r });
});

export const updateReturnStatus = asyncHandler(async (req, res) => {
  const r = await returns.updateReturnStatus(requireObjectIdParam(req.params.id, 'return id'), req.body, actor(req));
  res.json({ success: true, message: `Return ${r.status}`, data: r });
});

// ---- Refunds ----
export const createRefund = asyncHandler(async (req, res) => {
  const r = await refunds.createRefund(req.body, actor(req));
  res.status(201).json({ success: true, message: `Refund ${r.status}`, data: r });
});

export const listRefunds = asyncHandler(async (req, res) => {
  const oid = asString(req.query.orderId);
  if (oid && !isObjectId(oid)) throw new AppError('Invalid orderId', 400);
  res.json({
    success: true,
    data: await refunds.listRefunds({
      status: asEnumList(req.query.status, REFUND_STATUSES, 'status'),
      orderId: oid,
      search: asString(req.query.search),
      page: asPositiveInt(req.query.page, 1),
      limit: asPositiveInt(req.query.limit, 20),
    }),
  });
});

export const getRefund = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await refunds.getRefund(requireObjectIdParam(req.params.id, 'refund id')) });
});

export const updateRefundStatus = asyncHandler(async (req, res) => {
  const r = await refunds.updateRefundStatus(requireObjectIdParam(req.params.id, 'refund id'), req.body, actor(req));
  res.json({ success: true, message: `Refund ${r.status}`, data: r });
});

// ---- Coupons ----
export const createCoupon = asyncHandler(async (req, res) => {
  res.status(201).json({ success: true, message: 'Coupon created', data: await coupons.createCoupon(req.body, req.user!.id) });
});
export const listCoupons = asyncHandler(async (req, res) => {
  res.json({
    success: true,
    data: await coupons.listCoupons({
      search: asString(req.query.search),
      isActive: asBool(req.query.isActive),
      page: asPositiveInt(req.query.page, 1),
      limit: asPositiveInt(req.query.limit, 20),
    }),
  });
});
export const getCoupon = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await coupons.getCoupon(requireObjectIdParam(req.params.id, 'coupon id')) });
});
export const updateCoupon = asyncHandler(async (req, res) => {
  res.json({ success: true, message: 'Coupon updated', data: await coupons.updateCoupon(requireObjectIdParam(req.params.id, 'coupon id'), req.body) });
});
export const deleteCoupon = asyncHandler(async (req, res) => {
  const outcome = await coupons.deleteCoupon(requireObjectIdParam(req.params.id, 'coupon id'));
  res.json({
    success: true,
    message: outcome === 'deleted' ? 'Coupon deleted' : 'Coupon is used by orders, so it was deactivated instead',
  });
});
