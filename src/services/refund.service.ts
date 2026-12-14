import { QueryFilter, Types } from 'mongoose';
import { Order } from '../models/order.model';
import { Payment } from '../models/payment.model';
import { PaymentTransaction } from '../models/paymentTransaction.model';
import { Refund, IRefund } from '../models/refund.model';
import { OrderReturn } from '../models/orderReturn.model';
import {
  OPEN_REFUND_STATUSES,
  REFUND_STATUS_TRANSITIONS,
  RefundStatus,
  canTransition,
} from '../config/order.config';
import { AppError } from '../utils/AppError';
import { runInTransaction } from '../utils/transaction';
import { generateRefundNumber, roundMoney } from '../utils/orderNumbers';
import { escapeRegex } from '../utils/escapeRegex';
import { pageParams, paginated, Paginated } from '../utils/query';
import { transitionOrder, Actor } from './orderStatus.service';
import { notify, notifyOrderStatus } from './notification.service';
import type { CreateRefundInput, UpdateRefundStatusInput } from '../schemas/order.schemas';

const oid = (id: string | null) => (id ? new Types.ObjectId(id) : null);

/**
 * Applies a completed refund to the payment and order. Status-conditional
 * update on the refund guarantees money is only counted once.
 */
const completeRefund = async (
  refundId: Types.ObjectId,
  fromStatuses: RefundStatus[],
  actor: Actor,
  extra: { transactionRef?: string; note?: string }
): Promise<{ refund: IRefund; orderRefunded: boolean }> => {
  let orderRefunded = false;
  const refund = await runInTransaction(async (session) => {
    orderRefunded = false;
    const now = new Date();
    const r = await Refund.findOneAndUpdate(
      { _id: refundId, status: { $in: fromStatuses } },
      {
        $set: {
          status: 'completed',
          completedAt: now,
          processedBy: oid(actor.id),
          ...(extra.transactionRef ? { transactionRef: extra.transactionRef } : {}),
        },
        $push: { history: { status: 'completed', note: extra.note, by: oid(actor.id), role: actor.role, at: now } },
      },
      { returnDocument: 'after', session }
    );
    if (!r) throw new AppError('Refund already processed or not in a completable state', 409);

    const payment = await Payment.findById(r.payment).session(session);
    if (!payment) throw new AppError('Payment not found', 404);
    const refundedAmount = roundMoney(payment.refundedAmount + r.amount);
    if (refundedAmount > payment.amount + 0.001) {
      throw new AppError('Refund exceeds the captured payment amount', 409);
    }
    const paymentStatus = refundedAmount >= payment.amount ? 'refunded' : 'partially_refunded';
    await Payment.updateOne(
      { _id: payment._id },
      { $set: { refundedAmount, status: paymentStatus } },
      { session: session ?? undefined }
    );
    await PaymentTransaction.create(
      [
        {
          payment: payment._id,
          order: r.order,
          type: 'refund',
          status: 'completed',
          amount: r.amount,
          provider: payment.provider,
          reference: r.transactionRef ?? r.refundNumber,
          message: `Refund ${r.refundNumber} via ${r.method}`,
          performedBy: oid(actor.id),
        },
      ],
      { session }
    );

    const order = await Order.findById(r.order).session(session);
    if (order) {
      await Order.updateOne({ _id: order._id }, { $set: { paymentStatus } }, { session: session ?? undefined });
      order.paymentStatus = paymentStatus;
      if (paymentStatus === 'refunded' && canTransition(order.status, 'refunded')) {
        await transitionOrder(order, 'refunded', actor, session, {
          note: `Fully refunded (${r.refundNumber})`,
          skipShipmentEvent: true,
        });
        orderRefunded = true;
      }
    }
    return r;
  });

  const order = await Order.findById(refund.order).select('customer customerEmail orderNumber currency courier');
  if (order) {
    await notify({
      userId: order.customer,
      email: order.customerEmail,
      type: 'refund_processed',
      title: 'Refund processed',
      message: `A refund of ${order.currency} ${refund.amount.toFixed(2)} for order ${order.orderNumber} has been processed.`,
      orderId: order._id,
      data: { refundId: refund._id, refundNumber: refund.refundNumber, amount: refund.amount },
    });
    if (orderRefunded) await notifyOrderStatus(order, 'refunded');
  }
  return { refund, orderRefunded };
};

export const createRefund = async (input: CreateRefundInput, actor: Actor): Promise<IRefund> => {
  const order = await Order.findById(input.orderId);
  if (!order) throw new AppError('Order not found', 404);

  const payment = await Payment.findOne({
    order: order._id,
    status: { $in: ['paid', 'partially_refunded'] },
  }).sort({ paidAt: -1 });
  if (!payment) throw new AppError('This order has no captured payment to refund', 409);

  let amount = input.amount;
  if (input.returnId) {
    const ret = await OrderReturn.findOne({ _id: input.returnId, order: order._id });
    if (!ret) throw new AppError('Return not found for this order', 404);
    if (!['approved', 'received', 'completed'].includes(ret.status)) {
      throw new AppError('Refunds can only be issued for approved/received/completed returns', 409);
    }
    amount ??= ret.refundAmount;
    if (amount > ret.refundAmount + 0.001) {
      throw new AppError(`Amount exceeds the return's refundable value (${ret.refundAmount})`, 400);
    }
  }

  const open = await Refund.find({ payment: payment._id, status: { $in: OPEN_REFUND_STATUSES } });
  const refundable = roundMoney(
    payment.amount - payment.refundedAmount - open.reduce((s, r) => s + r.amount, 0)
  );
  amount ??= refundable;
  amount = roundMoney(amount);
  if (amount <= 0 || amount > refundable) {
    throw new AppError(`Refund amount must be between 0.01 and ${refundable}`, 400, { refundable });
  }

  let refund: IRefund;
  try {
    refund = await Refund.create({
      refundNumber: await generateRefundNumber(),
      order: order._id,
      payment: payment._id,
      orderReturn: input.returnId ?? null,
      customer: order.customer,
      amount,
      method: input.method,
      status: 'pending',
      reason: input.reason,
      transactionRef: input.transactionRef,
      history: [{ status: 'pending', note: input.reason, by: oid(actor.id), role: actor.role, at: new Date() }],
    });
  } catch (err) {
    if ((err as { code?: number }).code === 11000) {
      throw new AppError('A refund already exists for this return', 409);
    }
    throw err;
  }

  if (input.markCompleted) {
    return (await completeRefund(refund._id, ['pending'], actor, { transactionRef: input.transactionRef })).refund;
  }
  return refund;
};

export const updateRefundStatus = async (
  id: string,
  input: UpdateRefundStatusInput,
  actor: Actor
): Promise<IRefund> => {
  const current = await Refund.findById(id);
  if (!current) throw new AppError('Refund not found', 404);
  const to = input.status as RefundStatus;
  if (!REFUND_STATUS_TRANSITIONS[current.status].includes(to)) {
    throw new AppError(`Cannot change refund status from "${current.status}" to "${to}"`, 409, {
      allowed: REFUND_STATUS_TRANSITIONS[current.status],
    });
  }
  if (to === 'completed') {
    return (await completeRefund(current._id, [current.status], actor, input)).refund;
  }
  const updated = await Refund.findOneAndUpdate(
    { _id: id, status: current.status },
    {
      $set: { status: to, ...(input.transactionRef ? { transactionRef: input.transactionRef } : {}) },
      $push: { history: { status: to, note: input.note, by: oid(actor.id), role: actor.role, at: new Date() } },
    },
    { returnDocument: 'after' }
  );
  if (!updated) throw new AppError('Refund was modified concurrently, please retry', 409);
  return updated;
};

export const listRefunds = async (q: {
  status?: RefundStatus[];
  orderId?: string;
  search?: string;
  page?: number;
  limit?: number;
}): Promise<Paginated<IRefund>> => {
  const { page, pageSize, skip } = pageParams(q.page, q.limit);
  const filter: QueryFilter<IRefund> = {};
  if (q.status?.length) filter.status = { $in: q.status };
  if (q.orderId) filter.order = q.orderId;
  if (q.search) filter.refundNumber = new RegExp(escapeRegex(q.search), 'i');
  const [items, total] = await Promise.all([
    Refund.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(pageSize)
      .populate('order', 'orderNumber grandTotal status')
      .populate('customer', 'fullName email'),
    Refund.countDocuments(filter),
  ]);
  return paginated(items, total, page, pageSize);
};

export const getRefund = async (id: string): Promise<IRefund> => {
  const r = await Refund.findById(id)
    .populate('order', 'orderNumber grandTotal status paymentStatus')
    .populate('orderReturn', 'returnNumber status refundAmount')
    .populate('history.by', 'fullName role');
  if (!r) throw new AppError('Refund not found', 404);
  return r;
};
