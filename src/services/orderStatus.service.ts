import { ClientSession, Types } from 'mongoose';
import { Order, IOrder } from '../models/order.model';
import { OrderStatusHistory } from '../models/orderStatusHistory.model';
import { Payment } from '../models/payment.model';
import { PaymentTransaction } from '../models/paymentTransaction.model';
import { Refund } from '../models/refund.model';
import { Shipment } from '../models/shipment.model';
import type { UserRole } from '../models/user.model';
import {
  OrderStatus,
  canTransition,
  ORDER_STATUS_TRANSITIONS,
  PRE_SHIPMENT_STATUSES,
  REQUIRES_COURIER,
  ORDER_TO_SHIPMENT_STATUS,
  OPEN_REFUND_STATUSES,
} from '../config/order.config';
import { AppError } from '../utils/AppError';
import { runInTransaction } from '../utils/transaction';
import { generateRefundNumber, roundMoney } from '../utils/orderNumbers';
import { releaseStock } from './inventory.service';
import { releaseCouponUsage } from './coupon.service';
import { releasePromotionUsage } from './promotionEngine.service';
import { notifyOrderStatus } from './notification.service';

export interface Actor {
  id: string | null;
  role: UserRole | 'system';
}

export const SYSTEM_ACTOR: Actor = { id: null, role: 'system' };

export interface TransitionOptions {
  note?: string;
  customerNote?: string;
  cancellationReason?: string;
  /** Set when the caller records its own shipment event. */
  skipShipmentEvent?: boolean;
}

const oid = (id: string | null): Types.ObjectId | null => (id ? new Types.ObjectId(id) : null);

/**
 * Creates a pending refund for whatever is still refundable on the order's
 * captured payment. Used when a paid order is cancelled / fails / comes back undelivered.
 */
export const createAutoRefund = async (
  order: Pick<IOrder, '_id' | 'customer'>,
  reason: string,
  actor: Actor,
  session: ClientSession | null
): Promise<void> => {
  const payment = await Payment.findOne({
    order: order._id,
    status: { $in: ['paid', 'partially_refunded'] },
  })
    .sort({ paidAt: -1 })
    .session(session);
  if (!payment) return;

  const open = await Refund.find({
    payment: payment._id,
    status: { $in: OPEN_REFUND_STATUSES },
  }).session(session);
  const openAmount = open.reduce((s, r) => s + r.amount, 0);
  const refundable = roundMoney(payment.amount - payment.refundedAmount - openAmount);
  if (refundable <= 0) return;

  await Refund.create(
    [
      {
        refundNumber: await generateRefundNumber(),
        order: order._id,
        payment: payment._id,
        customer: order.customer,
        amount: refundable,
        method: 'original_payment',
        status: 'pending',
        reason,
        history: [{ status: 'pending', note: reason, by: oid(actor.id), role: actor.role, at: new Date() }],
      },
    ],
    { session }
  );
};

/**
 * Validates and applies a status transition plus all its side effects.
 * Must be called inside runInTransaction (session may be null on standalone Mongo).
 */
export const transitionOrder = async (
  order: IOrder,
  to: OrderStatus,
  actor: Actor,
  session: ClientSession | null,
  opts: TransitionOptions = {}
): Promise<IOrder> => {
  const from = order.status;
  if (from === to) throw new AppError(`Order is already "${to}"`, 409);
  if (!canTransition(from, to)) {
    throw new AppError(`Cannot change order status from "${from}" to "${to}"`, 409, {
      allowed: ORDER_STATUS_TRANSITIONS[from],
    });
  }
  if (REQUIRES_COURIER.includes(to) && !order.courier?.provider) {
    throw new AppError('Assign a courier before marking the order as shipped', 409);
  }
  if (to === 'confirmed' && order.paymentMethod === 'online' && order.paymentStatus !== 'paid') {
    throw new AppError('Online-payment orders can only be confirmed after payment is received', 409);
  }

  const now = new Date();
  const set: Record<string, unknown> = { status: to };
  if (to === 'confirmed') set.confirmedAt = now;
  if (to === 'shipped') set.shippedAt = now;
  if (to === 'delivered') set.deliveredAt = now;
  if (to === 'cancelled') {
    set.cancelledAt = now;
    set.cancellation = {
      reason: opts.cancellationReason ?? opts.note,
      cancelledBy: oid(actor.id),
      cancelledByRole: actor.role,
      cancelledAt: now,
    };
  }

  const isRto = to === 'returned' && (from === 'shipped' || from === 'out_for_delivery');
  const isAbort = (to === 'cancelled' || to === 'failed') && PRE_SHIPMENT_STATUSES.includes(from);
  const restoreStock = order.stockReserved && !order.stockRestored && (isAbort || isRto);
  const releaseCoupon =
    (to === 'cancelled' || to === 'failed') && !!order.coupon?.couponId && !order.couponReleased;
  const releasePromotions =
    (isAbort || isRto) &&
    !order.promotionsReleased &&
    ((order.appliedOffers?.length ?? 0) > 0 ||
      (order.appliedCombos?.length ?? 0) > 0 ||
      order.items.some((i) => !!i.flashSale));
  const collectCod =
    to === 'delivered' && order.paymentMethod === 'cod' && order.paymentStatus === 'unpaid';
  const hasCapturedPayment = ['paid', 'partially_refunded'].includes(order.paymentStatus);

  if (restoreStock) set.stockRestored = true;
  if (releaseCoupon) set.couponReleased = true;
  if (releasePromotions) set.promotionsReleased = true;
  if (collectCod) set.paymentStatus = 'paid';
  if ((isAbort || isRto) && !hasCapturedPayment && order.paymentStatus === 'pending') {
    set.paymentStatus = 'failed';
  }

  // Claim the transition first: the status filter makes concurrent changes lose cleanly.
  const updated = await Order.findOneAndUpdate(
    { _id: order._id, status: from },
    { $set: set },
    { new: true, session }
  );
  if (!updated) throw new AppError('Order was modified concurrently, please retry', 409);

  if (restoreStock) {
    await releaseStock(
      order.items.map((i) => ({ product: i.product, variationId: i.variationId, quantity: i.quantity })),
      {
        session,
        orderId: order._id,
        actorId: actor.id,
        type: isRto ? 'return' : 'cancellation',
        reason: `Order ${order.orderNumber} ${to}`,
      }
    );
  }
  if (releaseCoupon) await releaseCouponUsage(order.coupon!.couponId, session);
  if (releasePromotions) await releasePromotionUsage(order, session);

  if (collectCod) {
    const payment = await Payment.findOneAndUpdate(
      { order: order._id, method: 'cod', status: 'unpaid' },
      { $set: { status: 'paid', paidAt: now } },
      { new: true, session }
    );
    await PaymentTransaction.create(
      [
        {
          payment: payment?._id ?? null,
          order: order._id,
          type: 'cod_collected',
          status: 'paid',
          amount: order.grandTotal,
          provider: 'cod',
          message: 'Cash collected on delivery',
          performedBy: oid(actor.id),
        },
      ],
      { session }
    );
  }

  if (isAbort || isRto) {
    if (hasCapturedPayment) {
      await createAutoRefund(order, `Order ${to}${isRto ? ' (returned undelivered)' : ''}`, actor, session);
    } else {
      // Open attempts (online) and uncollected cash (COD) will never be paid now.
      await Payment.updateMany(
        { order: order._id, status: { $in: ['pending', 'unpaid'] } },
        { $set: { status: 'failed', failedAt: now, failureReason: `Order ${to}` } },
        { session: session ?? undefined }
      );
    }
  }

  await OrderStatusHistory.create(
    [
      {
        order: order._id,
        fromStatus: from,
        toStatus: to,
        note: opts.note,
        customerNote: opts.customerNote,
        changedBy: oid(actor.id),
        changedByRole: actor.role,
      },
    ],
    { session }
  );

  const shipmentStatus = ORDER_TO_SHIPMENT_STATUS[to];
  if (shipmentStatus && !opts.skipShipmentEvent) {
    await Shipment.updateOne(
      { order: order._id },
      {
        $set: { status: shipmentStatus },
        $push: {
          events: {
            status: shipmentStatus,
            description: `Order marked as ${to.replace(/_/g, ' ')}`,
            source: 'system',
            createdBy: oid(actor.id),
            createdAt: now,
          },
        },
      },
      { session: session ?? undefined }
    );
  }

  return updated;
};

/** Transactional wrapper + customer notification after commit. */
export const changeOrderStatus = async (
  orderId: string,
  to: OrderStatus,
  actor: Actor,
  opts: TransitionOptions & { customerId?: string } = {}
): Promise<IOrder> => {
  const order = await runInTransaction(async (session) => {
    const o = await Order.findById(orderId).session(session);
    if (!o || (opts.customerId && o.customer.toString() !== opts.customerId)) {
      throw new AppError('Order not found', 404);
    }
    return transitionOrder(o, to, actor, session, opts);
  });
  await notifyOrderStatus(order, to, opts.customerNote);
  return order;
};

/**
 * Fails online-payment orders that were never paid within the timeout,
 * releasing their reserved stock and coupon usage.
 */
export const expireUnpaidOnlineOrders = async (olderThanMinutes: number): Promise<number> => {
  const cutoff = new Date(Date.now() - olderThanMinutes * 60_000);
  const stale = await Order.find({
    paymentMethod: 'online',
    status: 'pending',
    paymentStatus: { $in: ['unpaid', 'pending', 'failed'] },
    createdAt: { $lt: cutoff },
  })
    .select('_id')
    .limit(200);

  let expired = 0;
  for (const { _id } of stale) {
    try {
      await changeOrderStatus(_id.toString(), 'failed', SYSTEM_ACTOR, {
        note: `Payment not completed within ${olderThanMinutes} minutes`,
      });
      expired++;
    } catch (err) {
      // A payment may have landed in the meantime; skip that order.
      if (!(err instanceof AppError)) console.error('[expireUnpaidOnlineOrders]', err);
    }
  }
  return expired;
};
