import { Types } from 'mongoose';
import { Order, IOrder } from '../models/order.model';
import { Payment, IPayment } from '../models/payment.model';
import { PaymentTransaction, IPaymentTransaction } from '../models/paymentTransaction.model';
import { Refund } from '../models/refund.model';
import { ENV } from '../config/env';
import { AppError } from '../utils/AppError';
import { runInTransaction } from '../utils/transaction';
import { generatePaymentTransactionId, roundMoney } from '../utils/orderNumbers';
import { getActiveGateway, getGatewayByName } from './payments';
import { createAutoRefund, SYSTEM_ACTOR } from './orderStatus.service';
import { alertStaff } from './staffAlert.service';
import { notify } from './notification.service';

const REUSE_PENDING_ATTEMPT_MS = 30 * 60_000;

/** Loads an order the viewer may see: its owner, or staff. */
export const findOrderForViewer = async (
  orderId: string,
  viewer: { userId: string; isStaff: boolean }
): Promise<IOrder> => {
  const order = await Order.findById(orderId);
  if (!order || (!viewer.isStaff && order.customer.toString() !== viewer.userId)) {
    throw new AppError('Order not found', 404);
  }
  return order;
};

const logTransaction = (doc: Partial<IPaymentTransaction>): Promise<unknown> =>
  PaymentTransaction.create(doc).catch((e) => console.error('[payment] log failed', e));

/**
 * Starts (or resumes) an online payment attempt and returns the gateway redirect URL.
 * Idempotent: a recent pending attempt is reused instead of creating another.
 */
export const initializePayment = async (
  userId: string,
  orderId: string
): Promise<{ payment: IPayment; redirectUrl: string; reused: boolean }> => {
  const order = await findOrderForViewer(orderId, { userId, isStaff: false });
  if (order.paymentMethod !== 'online') {
    throw new AppError('This order is Cash on Delivery; no online payment needed', 409);
  }
  if (order.status !== 'pending') {
    throw new AppError(`Cannot pay for an order in "${order.status}" status`, 409);
  }
  if (order.paymentStatus === 'paid') throw new AppError('Order is already paid', 409);

  const gateway = getActiveGateway();

  const recent = await Payment.findOne({
    order: order._id,
    provider: gateway.name,
    status: 'pending',
    createdAt: { $gt: new Date(Date.now() - REUSE_PENDING_ATTEMPT_MS) },
  }).sort({ createdAt: -1 });
  if (recent?.redirectUrl && roundMoney(recent.amount) === roundMoney(order.grandTotal)) {
    return { payment: recent, redirectUrl: recent.redirectUrl, reused: true };
  }

  const payment = await Payment.create({
    order: order._id,
    customer: order.customer,
    method: 'online',
    provider: gateway.name,
    amount: order.grandTotal,
    currency: order.currency,
    status: 'pending',
    transactionId: generatePaymentTransactionId(),
  });

  const base = `${ENV.API_PUBLIC_URL}/api/v1/payments/callback/${gateway.name}`;
  try {
    const init = await gateway.initialize({
      payment,
      order,
      urls: {
        success: `${base}/success`,
        failure: `${base}/failure`,
        cancel: `${base}/cancel`,
        ipn: `${base}/ipn`,
      },
    });
    payment.gatewaySessionId = init.sessionId;
    payment.redirectUrl = init.redirectUrl;
    await payment.save();
    await Order.updateOne(
      { _id: order._id, paymentStatus: { $in: ['unpaid', 'failed'] } },
      { $set: { paymentStatus: 'pending' } }
    );
    await logTransaction({
      payment: payment._id,
      order: order._id,
      type: 'initiate',
      status: 'pending',
      amount: payment.amount,
      provider: gateway.name,
      reference: payment.transactionId,
      rawPayload: init.raw,
      performedBy: new Types.ObjectId(userId),
    });
    return { payment, redirectUrl: init.redirectUrl, reused: false };
  } catch (err) {
    payment.status = 'failed';
    payment.failedAt = new Date();
    payment.failureReason = 'Gateway initialisation failed';
    await payment.save();
    throw err instanceof AppError ? err : new AppError('Payment gateway unavailable', 502);
  }
};

export interface ProcessResult {
  payment: IPayment;
  outcome: 'paid' | 'failed' | 'pending' | 'already_processed';
}

/**
 * Single entry point for gateway callbacks (IPN), browser redirects and
 * manual verification. Verifies the payload with the gateway, then applies
 * the result exactly once (status-conditional updates make replays no-ops).
 */
export const processGatewayResult = async (
  providerName: string,
  payload: Record<string, unknown>,
  source: 'callback' | 'verify',
  actorId?: string
): Promise<ProcessResult> => {
  const gateway = getGatewayByName(providerName);
  const result = await gateway.verify(payload);

  const payment = await Payment.findOne({ transactionId: result.transactionId, provider: gateway.name });
  if (!payment) throw new AppError('Payment not found', 404);

  await logTransaction({
    payment: payment._id,
    order: payment.order,
    type: source,
    status: result.status,
    amount: result.amount,
    provider: gateway.name,
    reference: result.gatewayTransactionId,
    rawPayload: result.raw,
    performedBy: actorId ? new Types.ObjectId(actorId) : null,
  });

  if (payment.status === 'paid' || payment.status === 'refunded' || payment.status === 'partially_refunded') {
    return { payment, outcome: 'already_processed' };
  }
  if (result.status === 'pending') return { payment, outcome: 'pending' };

  let status = result.status;
  let failureReason = result.failureReason;
  if (status === 'paid' && result.amount !== undefined && roundMoney(result.amount) !== roundMoney(payment.amount)) {
    status = 'failed';
    failureReason = `Amount mismatch: expected ${payment.amount}, got ${result.amount}`;
  }

  const now = new Date();
  const outcome = await runInTransaction(async (session) => {
    if (status === 'paid') {
      const updated = await Payment.findOneAndUpdate(
        { _id: payment._id, status: { $in: ['pending', 'failed'] } },
        {
          $set: {
            status: 'paid',
            paidAt: now,
            gatewayTransactionId: result.gatewayTransactionId,
            failureReason: undefined,
          },
        },
        { returnDocument: 'after', session }
      );
      if (!updated) return { doc: payment, outcome: 'already_processed' as const };

      const order = await Order.findById(payment.order).session(session);
      if (order) {
        await Order.updateOne({ _id: order._id }, { $set: { paymentStatus: 'paid' } }, { session: session ?? undefined });
        if (order.status === 'cancelled' || order.status === 'failed') {
          // Money arrived for a dead order: queue a refund instead of reviving it.
          await createAutoRefund(order, `Payment received after order was ${order.status}`, SYSTEM_ACTOR, session);
        }
      }
      await PaymentTransaction.create(
        [{ payment: payment._id, order: payment.order, type: 'payment_success', status: 'paid', amount: payment.amount, provider: gateway.name, reference: result.gatewayTransactionId }],
        { session }
      );
      return { doc: updated, outcome: 'paid' as const };
    }

    const updated = await Payment.findOneAndUpdate(
      { _id: payment._id, status: 'pending' },
      { $set: { status: 'failed', failedAt: now, failureReason } },
      { returnDocument: 'after', session }
    );
    if (!updated) return { doc: payment, outcome: 'already_processed' as const };
    await Order.updateOne(
      { _id: payment.order, paymentStatus: { $in: ['unpaid', 'pending'] } },
      { $set: { paymentStatus: 'failed' } },
      { session: session ?? undefined }
    );
    await PaymentTransaction.create(
      [{ payment: payment._id, order: payment.order, type: 'payment_failed', status: 'failed', amount: payment.amount, provider: gateway.name, message: failureReason }],
      { session }
    );
    return { doc: updated, outcome: 'failed' as const };
  });

  if (outcome.outcome === 'paid' || outcome.outcome === 'failed') {
    const order = await Order.findById(payment.order).select('customer customerEmail orderNumber currency');
    if (order) {
      await notify({
        userId: order.customer,
        email: order.customerEmail,
        type: outcome.outcome === 'paid' ? 'payment_received' : 'payment_failed',
        title: outcome.outcome === 'paid' ? 'Payment received' : 'Payment failed',
        message:
          outcome.outcome === 'paid'
            ? `We received ${order.currency} ${payment.amount.toFixed(2)} for order ${order.orderNumber}.`
            : `Payment for order ${order.orderNumber} failed. You can retry the payment from your order page.`,
        orderId: order._id,
      });
      if (outcome.outcome === 'failed') {
        await alertStaff('payment_failed', {
          kind: 'payment',
          title: `Payment failed: ${order.orderNumber}`,
          body: `Online payment of ${order.currency} ${payment.amount.toFixed(2)} for order ${order.orderNumber} did not complete.`,
          href: `/admin-dashboard/orders/${order._id}`,
          data: { orderId: order._id.toString(), paymentId: payment._id.toString() },
        });
      }
    }
  }
  return { payment: outcome.doc, outcome: outcome.outcome };
};

// ---- Queries ----

export const getPaymentDetails = async (
  orderId: string,
  viewer: { userId: string; isStaff: boolean }
): Promise<Record<string, unknown>> => {
  const order = await findOrderForViewer(orderId, viewer);
  const [payments, refunds] = await Promise.all([
    Payment.find({ order: order._id }).sort({ createdAt: -1 }),
    Refund.find({ order: order._id }).sort({ createdAt: -1 }).select('-history'),
  ]);
  const captured = payments.find((p) => ['paid', 'partially_refunded', 'refunded'].includes(p.status));
  return {
    orderId: order._id,
    orderNumber: order.orderNumber,
    paymentMethod: order.paymentMethod,
    paymentStatus: order.paymentStatus,
    amountDue: order.grandTotal,
    amountPaid: captured?.amount ?? 0,
    amountRefunded: captured?.refundedAmount ?? 0,
    currency: order.currency,
    payments,
    refunds,
  };
};

export const getPaymentStatus = async (
  orderId: string,
  viewer: { userId: string; isStaff: boolean }
): Promise<Record<string, unknown>> => {
  const order = await findOrderForViewer(orderId, viewer);
  const latest = await Payment.findOne({ order: order._id }).sort({ createdAt: -1 });
  return {
    orderId: order._id,
    orderNumber: order.orderNumber,
    paymentMethod: order.paymentMethod,
    paymentStatus: order.paymentStatus,
    latestAttempt: latest
      ? { transactionId: latest.transactionId, status: latest.status, amount: latest.amount, updatedAt: latest.updatedAt }
      : null,
  };
};

export const listPaymentTransactions = async (
  orderId: string,
  viewer: { userId: string; isStaff: boolean }
): Promise<IPaymentTransaction[]> => {
  const order = await findOrderForViewer(orderId, viewer);
  const q = PaymentTransaction.find({ order: order._id }).sort({ createdAt: 1 });
  return viewer.isStaff ? q.select('+rawPayload') : q;
};
