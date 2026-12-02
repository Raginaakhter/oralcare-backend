import { Request } from 'express';
import { asyncHandler } from '../utils/asyncHandler';
import { AppError } from '../utils/AppError';
import { asPositiveInt, asBool, requireObjectIdParam } from '../utils/query';
import { can } from '../middlewares/permissions';
import { ENV, isProd } from '../config/env';
import { Payment } from '../models/payment.model';
import * as payments from '../services/payment.service';
import * as shipping from '../services/shipping.service';
import * as returns from '../services/return.service';
import * as notifications from '../services/notification.service';
import { recordUpload } from '../services/mediaAsset.service';
import { buildMockPayload } from '../services/payments/mock.gateway';

const uid = (req: Request): string => req.user!.id;
const viewer = (req: Request) => ({
  userId: req.user!.id,
  isStaff: can(req, 'payments:read'),
});

// ---- Payments ----
export const initializePayment = asyncHandler(async (req, res) => {
  const r = await payments.initializePayment(uid(req), req.body.orderId);
  res.status(r.reused ? 200 : 201).json({
    success: true,
    message: r.reused ? 'Resuming existing payment session' : 'Payment initialised',
    data: {
      paymentId: r.payment._id,
      transactionId: r.payment.transactionId,
      amount: r.payment.amount,
      currency: r.payment.currency,
      provider: r.payment.provider,
      redirectUrl: r.redirectUrl,
    },
  });
});

export const verifyPayment = asyncHandler(async (req, res) => {
  // Ensure the payment being verified belongs to the caller.
  const tx = String(req.body.payload?.transactionId ?? '');
  const p = await Payment.findOne({ transactionId: tx }).select('customer');
  if (!p || (p.customer.toString() !== uid(req) && !can(req, 'payments:read'))) {
    throw new AppError('Payment not found', 404);
  }
  const r = await payments.processGatewayResult(req.body.provider, req.body.payload, 'verify', uid(req));
  res.json({
    success: true,
    message: `Payment ${r.outcome.replace('_', ' ')}`,
    data: { outcome: r.outcome, status: r.payment.status, transactionId: r.payment.transactionId },
  });
});

/** Gateway server-to-server callback / browser return. Authenticated by the gateway's verify(). */
export const paymentCallback = asyncHandler(async (req, res) => {
  const provider = String(req.params.provider);
  const kind = String(req.params.kind);
  if (!['success', 'failure', 'cancel', 'ipn'].includes(kind)) throw new AppError('Not found', 404);
  const payload = { ...req.query, ...req.body } as Record<string, unknown>;
  const r = await payments.processGatewayResult(provider, payload, 'callback');
  res.json({ success: true, data: { outcome: r.outcome, status: r.payment.status, transactionId: r.payment.transactionId } });
});

/** Dev-only stand-in for a hosted payment page: returns signed payloads to POST back. */
export const mockCheckout = asyncHandler(async (req, res) => {
  if (isProd || ENV.PAYMENT_GATEWAY !== 'mock') throw new AppError('Not found', 404);
  const p = await Payment.findOne({ transactionId: String(req.params.transactionId), provider: 'mock' });
  if (!p) throw new AppError('Payment not found', 404);
  const cb = `${ENV.API_PUBLIC_URL}/api/v1/payments/callback/mock`;
  res.json({
    success: true,
    message: 'Mock gateway: POST one of these payloads to simulate the result',
    data: {
      transactionId: p.transactionId,
      amount: p.amount,
      success: { url: `${cb}/success`, body: buildMockPayload(p.transactionId, 'success', p.amount) },
      failure: { url: `${cb}/failure`, body: buildMockPayload(p.transactionId, 'failed', p.amount) },
    },
  });
});

export const paymentDetails = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await payments.getPaymentDetails(requireObjectIdParam(req.params.orderId, 'order id'), viewer(req)) });
});
export const paymentStatus = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await payments.getPaymentStatus(requireObjectIdParam(req.params.orderId, 'order id'), viewer(req)) });
});
export const paymentTransactions = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await payments.listPaymentTransactions(requireObjectIdParam(req.params.orderId, 'order id'), viewer(req)) });
});

// ---- Shipping ----
export const shippingMethods = asyncHandler(async (_req, res) => {
  res.json({ success: true, data: await shipping.listShippingMethods() });
});
export const calculateShipping = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await shipping.calculateShipping(uid(req), req.body) });
});

// ---- Customer returns ----
export const myReturns = asyncHandler(async (req, res) => {
  res.json({
    success: true,
    data: await returns.listMyReturns(uid(req), {
      page: asPositiveInt(req.query.page, 1),
      limit: asPositiveInt(req.query.limit, 10),
    }),
  });
});
export const getReturn = asyncHandler(async (req, res) => {
  const r = await returns.getReturnForViewer(requireObjectIdParam(req.params.id, 'return id'), {
    userId: uid(req),
    isStaff: can(req, 'returns:manage'),
  });
  res.json({ success: true, data: r });
});
export const cancelReturn = asyncHandler(async (req, res) => {
  const r = await returns.cancelMyReturn(uid(req), requireObjectIdParam(req.params.id, 'return id'));
  res.json({ success: true, message: 'Return request cancelled', data: r });
});
export const requestRefund = asyncHandler(async (req, res) => {
  const r = await returns.requestRefundForReturn(uid(req), requireObjectIdParam(req.params.id, 'return id'), req.body);
  res.json({ success: true, message: 'Refund requested', data: r });
});
export const uploadReturnImage = asyncHandler(async (req, res) => {
  if (!req.file) throw new AppError('No file uploaded (field name must be "file")', 400);
  const asset = await recordUpload(req.file, 'return', uid(req));
  res.status(201).json({ success: true, message: 'Upload complete', data: { id: asset._id, url: asset.url } });
});

// ---- Notifications ----
export const listNotifications = asyncHandler(async (req, res) => {
  res.json({
    success: true,
    data: await notifications.listNotifications(uid(req), {
      page: asPositiveInt(req.query.page, 1),
      limit: asPositiveInt(req.query.limit, 20),
      unreadOnly: asBool(req.query.unreadOnly),
    }),
  });
});
export const markNotificationRead = asyncHandler(async (req, res) => {
  const n = await notifications.markNotificationRead(uid(req), requireObjectIdParam(req.params.id, 'notification id'));
  res.json({ success: true, data: n });
});
export const markAllNotificationsRead = asyncHandler(async (req, res) => {
  const count = await notifications.markAllNotificationsRead(uid(req));
  res.json({ success: true, message: `${count} notification(s) marked as read` });
});
