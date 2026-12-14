import { QueryFilter, PipelineStage, Types } from 'mongoose';
import { Order, IOrder } from '../models/order.model';
import { Payment } from '../models/payment.model';
import { Refund } from '../models/refund.model';
import { OrderReturn } from '../models/orderReturn.model';
import { OrderStatusHistory } from '../models/orderStatusHistory.model';
import { PaymentTransaction } from '../models/paymentTransaction.model';
import { Shipment } from '../models/shipment.model';
import { Notification } from '../models/notification.model';
import {
  OrderStatus,
  PaymentStatus,
  PaymentMethod,
  ORDER_STATUSES,
  PRE_SHIPMENT_STATUSES,
  STAFF_FORBIDDEN_TARGETS,
  NON_REVENUE_STATUSES,
  CANCEL_REQUESTABLE_STATUSES,
} from '../config/order.config';
import { ENV } from '../config/env';
import { AppError } from '../utils/AppError';
import { escapeRegex } from '../utils/escapeRegex';
import { runInTransaction } from '../utils/transaction';
import { roundMoney } from '../utils/orderNumbers';
import { pageParams, paginated, Paginated } from '../utils/query';
import { changeOrderStatus, transitionOrder, Actor } from './orderStatus.service';
import { getStatusHistory } from './order.service';
import { getShipment } from './shipping.service';
import { quoteShipping, itemsWeightKg, computeVat, vatSettingsOf, totalWithVat } from './pricing.service';
import { notify, notifyOrderStatus } from './notification.service';
import type { AddressInput } from '../schemas/order.schemas';

export interface AdminOrderQuery {
  search?: string;
  orderNumber?: string;
  customerName?: string;
  phone?: string;
  email?: string;
  status?: OrderStatus[];
  paymentStatus?: PaymentStatus[];
  paymentMethod?: PaymentMethod;
  product?: string;
  customer?: string;
  from?: Date;
  to?: Date;
  hasCancellationRequest?: boolean;
  sort?: string;
  page?: number;
  limit?: number;
}

const SORTS: Record<string, Record<string, 1 | -1>> = {
  newest: { createdAt: -1 },
  oldest: { createdAt: 1 },
  'total-desc': { grandTotal: -1, createdAt: -1 },
  'total-asc': { grandTotal: 1, createdAt: -1 },
  status: { status: 1, createdAt: -1 },
};

const buildFilter = (q: AdminOrderQuery): QueryFilter<IOrder> => {
  const f: QueryFilter<IOrder> = {};
  const and: QueryFilter<IOrder>[] = [];
  const re = (s: string) => new RegExp(escapeRegex(s), 'i');

  if (q.search) {
    const r = re(q.search);
    and.push({
      $or: [
        { orderNumber: r },
        { customerName: r },
        { customerEmail: r },
        { 'shippingAddress.fullName': r },
        { 'shippingAddress.phone': r },
        { 'courier.trackingNumber': r },
      ],
    });
  }
  if (q.orderNumber) f.orderNumber = re(q.orderNumber);
  if (q.customerName) and.push({ $or: [{ customerName: re(q.customerName) }, { 'shippingAddress.fullName': re(q.customerName) }] });
  if (q.phone) f['shippingAddress.phone'] = re(q.phone.replace(/[\s-]/g, ''));
  if (q.email) and.push({ $or: [{ customerEmail: re(q.email) }, { 'shippingAddress.email': re(q.email) }] });
  if (q.status?.length) f.status = { $in: q.status };
  if (q.paymentStatus?.length) f.paymentStatus = { $in: q.paymentStatus };
  if (q.paymentMethod) f.paymentMethod = q.paymentMethod;
  if (q.product) f['items.product'] = new Types.ObjectId(q.product);
  if (q.customer) f.customer = new Types.ObjectId(q.customer);
  if (q.from || q.to) {
    f.createdAt = {};
    if (q.from) (f.createdAt as Record<string, Date>).$gte = q.from;
    if (q.to) (f.createdAt as Record<string, Date>).$lte = q.to;
  }
  if (q.hasCancellationRequest === true) f['cancellationRequest.status'] = 'pending';
  if (and.length) f.$and = and;
  return f;
};

export const listOrders = async (q: AdminOrderQuery): Promise<Paginated<IOrder>> => {
  const { page, pageSize, skip } = pageParams(q.page, q.limit);
  const filter = buildFilter(q);
  const sort = SORTS[q.sort ?? 'newest'] ?? SORTS.newest;
  const [items, total] = await Promise.all([
    Order.find(filter)
      .sort(sort)
      .skip(skip)
      .limit(pageSize)
      .select('-notes -idempotencyKey'),
    Order.countDocuments(filter),
  ]);
  return paginated(items, total, page, pageSize);
};

export const getOrderDetails = async (id: string): Promise<Record<string, unknown>> => {
  const order = await Order.findById(id)
    .populate('customer', 'fullName email role createdAt')
    .populate('notes.author', 'fullName role');
  if (!order) throw new AppError('Order not found', 404);
  const [history, payments, shipment, returns, refunds] = await Promise.all([
    getStatusHistory(order._id, 'staff'),
    Payment.find({ order: order._id }).sort({ createdAt: -1 }),
    getShipment(order._id.toString()),
    OrderReturn.find({ order: order._id }).sort({ createdAt: -1 }),
    Refund.find({ order: order._id }).sort({ createdAt: -1 }),
  ]);
  return { order, statusHistory: history, payments, shipment, returns, refunds };
};

export const getOrderByNumberForStaff = async (orderNumber: string): Promise<Record<string, unknown>> => {
  const o = await Order.findOne({ orderNumber: orderNumber.toUpperCase() }).select('_id');
  if (!o) throw new AppError('Order not found', 404);
  return getOrderDetails(o._id.toString());
};

/** Staff status change: blocks targets that must go through their own flow. */
export const staffUpdateStatus = async (
  id: string,
  to: OrderStatus,
  actor: Actor,
  opts: { note?: string; customerNote?: string }
): Promise<IOrder> => {
  if (STAFF_FORBIDDEN_TARGETS.includes(to)) {
    throw new AppError(`"${to}" is set automatically by the refunds flow`, 400);
  }
  return changeOrderStatus(id, to, actor, {
    ...opts,
    cancellationReason: to === 'cancelled' ? opts.note : undefined,
  });
};

export const confirmOrder = (id: string, actor: Actor, note?: string): Promise<IOrder> =>
  changeOrderStatus(id, 'confirmed', actor, { note: note ?? 'Order confirmed' });

export const cancelOrderByStaff = (id: string, actor: Actor, reason: string): Promise<IOrder> =>
  changeOrderStatus(id, 'cancelled', actor, {
    note: `Cancelled by staff: ${reason}`,
    cancellationReason: reason,
    customerNote: reason,
  });

export const updateOrderInfo = async (
  id: string,
  input: { billingAddress?: AddressInput; customerNote?: string | null },
  actor: Actor
): Promise<IOrder> => {
  const order = await Order.findById(id);
  if (!order) throw new AppError('Order not found', 404);
  if (['cancelled', 'failed', 'refunded'].includes(order.status)) {
    throw new AppError(`Cannot edit a "${order.status}" order`, 409);
  }
  const changed: string[] = [];
  if (input.billingAddress) {
    order.billingAddress = { ...input.billingAddress, phone: input.billingAddress.phone.replace(/[\s-]/g, '') };
    changed.push('billing address');
  }
  if (input.customerNote !== undefined) {
    order.customerNote = input.customerNote ?? undefined;
    changed.push('customer note');
  }
  order.notes.push({
    note: `Order information updated: ${changed.join(', ')}`,
    visibility: 'internal',
    author: actor.id ? new Types.ObjectId(actor.id) : undefined,
    authorRole: actor.role,
    createdAt: new Date(),
  });
  await order.save();
  return order;
};

/**
 * Shipping address / method. Only before shipment; changing the method
 * re-prices shipping, so it is blocked once a payment has been captured.
 */
export const updateShippingInfo = async (
  id: string,
  input: { shippingAddress?: AddressInput; shippingMethod?: string },
  actor: Actor
): Promise<IOrder> =>
  runInTransaction(async (session) => {
    const order = await Order.findById(id).session(session);
    if (!order) throw new AppError('Order not found', 404);
    if (!PRE_SHIPMENT_STATUSES.includes(order.status)) {
      throw new AppError('Shipping information can only be changed before the order ships', 409);
    }
    const changed: string[] = [];
    const districtOf = (a: AddressInput | IOrder['shippingAddress']) =>
      (a.district || a.city || '').trim().toLowerCase();
    const prevDistrict = districtOf(order.shippingAddress);
    if (input.shippingAddress) {
      order.shippingAddress = { ...input.shippingAddress, phone: input.shippingAddress.phone.replace(/[\s-]/g, '') };
      changed.push('shipping address');
    }
    const methodChanged = !!input.shippingMethod && input.shippingMethod !== order.shippingMethod.code;
    const canReprice = ['unpaid', 'failed'].includes(order.paymentStatus);
    if (methodChanged && !canReprice) {
      throw new AppError('Shipping method cannot be changed after payment', 409);
    }
    // A new district can have its own delivery charge; re-price while nothing has been paid.
    const districtChanged = canReprice && districtOf(order.shippingAddress) !== prevDistrict;
    let q: Awaited<ReturnType<typeof quoteShipping>> | null = null;
    if (methodChanged || districtChanged) {
      try {
        q = await quoteShipping({
          methodCode: methodChanged ? input.shippingMethod! : order.shippingMethod.code,
          discountedSubtotal: order.subtotal - order.discount,
          weightKg: await itemsWeightKg(order.items),
          district: order.shippingAddress.district || order.shippingAddress.city,
          paymentMethod: order.paymentMethod,
          freeShippingOffer: order.appliedOffers?.some((o) => o.type === 'free_shipping'),
        });
      } catch (err) {
        // Address-only edit on a method that has since been switched off: keep the old charge.
        if (methodChanged) throw err;
      }
    }
    if (q) {
      const before = order.shippingCharge;
      order.shippingMethod = { code: q.method, name: q.name, charge: q.charge, estimatedDays: q.estimatedDays };
      order.shippingCharge = q.charge;
      order.shippingBreakdown = {
        baseCharge: q.baseCharge,
        weightCharge: q.weightCharge,
        codCharge: q.codCharge,
        weightKg: q.weightKg,
        districtOverride: q.districtOverride,
        freeShippingApplied: q.freeShippingApplied,
      };
      // Keep the VAT rate the order was placed with.
      const vat = computeVat(order.subtotal - order.discount + q.charge, vatSettingsOf(order.vat));
      if (order.vat) order.vat = vat;
      order.grandTotal = totalWithVat(order.subtotal - order.discount, q.charge, vat);
      await Payment.updateMany(
        { order: order._id, method: 'cod', status: 'unpaid' },
        { $set: { amount: order.grandTotal } },
        { session: session ?? undefined }
      );
      // An online attempt opened for the old total must not be paid any more.
      await Payment.updateMany(
        { order: order._id, method: 'online', status: 'pending' },
        { $set: { status: 'failed', failedAt: new Date(), failureReason: 'Order total changed' } },
        { session: session ?? undefined }
      );
      if (methodChanged) changed.push(`shipping method → ${q.name}`);
      if (before !== q.charge) changed.push(`delivery charge ${before} → ${q.charge}`);
    }
    if (changed.length) {
      order.notes.push({
        note: `Shipping information updated: ${changed.join(', ')}`,
        visibility: 'internal',
        author: actor.id ? new Types.ObjectId(actor.id) : undefined,
        authorRole: actor.role,
        createdAt: new Date(),
      });
      await order.save({ session });
    }
    return order;
  });

/** Orders that may be deleted: they never became a sale and their stock / coupon were already given back. */
export const DELETABLE_ORDER_STATUSES: readonly OrderStatus[] = ['cancelled', 'failed'];

/**
 * Permanently deletes a cancelled or failed order with its status history,
 * payment records and shipment. Orders with money on record (a captured
 * payment, a refund or a return) are kept for the accounts.
 */
export const deleteOrder = async (id: string): Promise<{ id: string; orderNumber: string }> =>
  runInTransaction(async (session) => {
    const order = await Order.findById(id).session(session);
    if (!order) throw new AppError('Order not found', 404);
    if (!DELETABLE_ORDER_STATUSES.includes(order.status)) {
      throw new AppError(
        `Only cancelled or failed orders can be deleted. This order is "${order.status}" — cancel it first.`,
        409
      );
    }
    if (['paid', 'partially_refunded', 'refunded'].includes(order.paymentStatus)) {
      throw new AppError('This order has a payment on record, so it is kept for your accounts', 409);
    }
    if (order.stockReserved && !order.stockRestored) {
      throw new AppError('The stock for this order has not been put back yet, so it cannot be deleted', 409);
    }
    // Sequential: operations sharing a transaction session must not run in parallel.
    const refunds = await Refund.countDocuments({ order: order._id }).session(session);
    const returns = await OrderReturn.countDocuments({ order: order._id }).session(session);
    const paid = await Payment.countDocuments({
      order: order._id,
      status: { $in: ['paid', 'partially_refunded', 'refunded'] },
    }).session(session);
    if (refunds || returns || paid) {
      throw new AppError('This order has payments, refunds or returns on record, so it is kept for your accounts', 409);
    }

    const opts = { session: session ?? undefined };
    // Sequential: operations sharing a transaction session must not run in parallel.
    await OrderStatusHistory.deleteMany({ order: order._id }, opts);
    await Payment.deleteMany({ order: order._id }, opts);
    await PaymentTransaction.deleteMany({ order: order._id }, opts);
    await Shipment.deleteMany({ order: order._id }, opts);
    await Notification.deleteMany({ order: order._id }, opts);
    await Order.deleteOne({ _id: order._id }, opts);
    return { id: order._id.toString(), orderNumber: order.orderNumber };
  });

export const addOrderNote = async (
  id: string,
  input: { note: string; visibility: 'internal' | 'customer' },
  actor: Actor
): Promise<IOrder> => {
  const order = await Order.findByIdAndUpdate(
    id,
    {
      $push: {
        notes: {
          note: input.note,
          visibility: input.visibility,
          author: actor.id ? new Types.ObjectId(actor.id) : undefined,
          authorRole: actor.role,
          createdAt: new Date(),
        },
      },
    },
    { returnDocument: 'after' }
  );
  if (!order) throw new AppError('Order not found', 404);
  if (input.visibility === 'customer') {
    await notify({
      userId: order.customer,
      email: order.customerEmail,
      type: 'order_note',
      title: `Update on order ${order.orderNumber}`,
      message: input.note,
      orderId: order._id,
    });
  }
  return order;
};

export const listCancellationRequests = (q: { page?: number; limit?: number }) =>
  listOrders({ ...q, hasCancellationRequest: true, sort: 'oldest' });

export const reviewCancellationRequest = async (
  id: string,
  input: { action: 'approve' | 'reject'; note?: string },
  actor: Actor
): Promise<IOrder> => {
  const now = new Date();
  const result = await runInTransaction(async (session) => {
    const order = await Order.findOne({ _id: id, 'cancellationRequest.status': 'pending' }).session(session);
    if (!order) throw new AppError('No pending cancellation request for this order', 404);
    const reviewed = {
      ...order.cancellationRequest!,
      status: input.action === 'approve' ? 'approved' : 'rejected',
      reviewedBy: actor.id ? new Types.ObjectId(actor.id) : undefined,
      reviewedAt: now,
      reviewNote: input.note,
    };
    await Order.updateOne({ _id: order._id }, { $set: { cancellationRequest: reviewed } }, { session: session ?? undefined });
    if (input.action === 'reject') {
      return Order.findById(order._id).session(session) as Promise<IOrder>;
    }
    if (!CANCEL_REQUESTABLE_STATUSES.includes(order.status) && !PRE_SHIPMENT_STATUSES.includes(order.status)) {
      throw new AppError(`Order is already "${order.status}" and can no longer be cancelled`, 409);
    }
    return transitionOrder(order, 'cancelled', actor, session, {
      note: `Cancellation request approved${input.note ? `: ${input.note}` : ''}`,
      cancellationReason: order.cancellationRequest!.reason,
      customerNote: input.note,
    });
  });

  if (input.action === 'approve') {
    await notifyOrderStatus(result, 'cancelled', input.note);
  } else {
    await notify({
      userId: result.customer,
      email: result.customerEmail,
      type: 'cancellation_rejected',
      title: 'Cancellation request declined',
      message: `Your cancellation request for order ${result.orderNumber} was declined.${input.note ? ` ${input.note}` : ''}`,
      orderId: result._id,
    });
  }
  return result;
};

// ---------------------------------------------------------------------------
// Analytics
// ---------------------------------------------------------------------------

export const getOrderAnalytics = async (q: { from?: Date; to?: Date }) => {
  const to = q.to ?? new Date();
  const from = q.from ?? new Date(to.getTime() - 30 * 86_400_000);
  const match: PipelineStage.Match = { $match: { createdAt: { $gte: from, $lte: to } } };
  const revenueMatch = { status: { $nin: NON_REVENUE_STATUSES as OrderStatus[] } };

  const [facet] = await Order.aggregate([
    match,
    {
      $facet: {
        totals: [
          {
            $group: {
              _id: null,
              orders: { $sum: 1 },
              grossRevenue: {
                $sum: { $cond: [{ $in: ['$status', NON_REVENUE_STATUSES] }, 0, '$grandTotal'] },
              },
              paidRevenue: {
                $sum: { $cond: [{ $in: ['$paymentStatus', ['paid', 'partially_refunded']] }, '$grandTotal', 0] },
              },
              discounts: { $sum: { $cond: [{ $in: ['$status', NON_REVENUE_STATUSES] }, 0, '$discount'] } },
              shipping: { $sum: { $cond: [{ $in: ['$status', NON_REVENUE_STATUSES] }, 0, '$shippingCharge'] } },
            },
          },
        ],
        byStatus: [{ $group: { _id: '$status', count: { $sum: 1 } } }],
        byPaymentStatus: [{ $group: { _id: '$paymentStatus', count: { $sum: 1 } } }],
        byPaymentMethod: [{ $group: { _id: '$paymentMethod', count: { $sum: 1 }, total: { $sum: '$grandTotal' } } }],
        daily: [
          { $match: revenueMatch },
          {
            $group: {
              _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'Asia/Dhaka' } },
              orders: { $sum: 1 },
              revenue: { $sum: '$grandTotal' },
            },
          },
          { $sort: { _id: 1 } },
        ],
        topProducts: [
          { $match: revenueMatch },
          { $unwind: '$items' },
          {
            $group: {
              _id: '$items.product',
              productName: { $last: '$items.productName' },
              quantity: { $sum: '$items.quantity' },
              revenue: { $sum: '$items.lineTotal' },
            },
          },
          { $sort: { quantity: -1 } },
          { $limit: 10 },
        ],
      },
    },
  ]);

  const t = facet.totals[0] ?? { orders: 0, grossRevenue: 0, paidRevenue: 0, discounts: 0, shipping: 0 };
  const byStatus = Object.fromEntries(ORDER_STATUSES.map((s) => [s, 0]));
  for (const r of facet.byStatus) byStatus[r._id] = r.count;
  const revenueOrders = t.orders - (byStatus.cancelled ?? 0) - (byStatus.failed ?? 0);
  const pendingCancellationRequests = await Order.countDocuments({ 'cancellationRequest.status': 'pending' });

  return {
    range: { from, to },
    currency: ENV.CURRENCY,
    totals: {
      orders: t.orders,
      grossRevenue: roundMoney(t.grossRevenue),
      paidRevenue: roundMoney(t.paidRevenue),
      averageOrderValue: revenueOrders > 0 ? roundMoney(t.grossRevenue / revenueOrders) : 0,
      discounts: roundMoney(t.discounts),
      shippingCollected: roundMoney(t.shipping),
    },
    byStatus,
    byPaymentStatus: Object.fromEntries(facet.byPaymentStatus.map((r: { _id: string; count: number }) => [r._id, r.count])),
    byPaymentMethod: facet.byPaymentMethod.map((r: { _id: string; count: number; total: number }) => ({
      method: r._id,
      orders: r.count,
      total: roundMoney(r.total),
    })),
    daily: facet.daily.map((d: { _id: string; orders: number; revenue: number }) => ({
      date: d._id,
      orders: d.orders,
      revenue: roundMoney(d.revenue),
    })),
    topProducts: facet.topProducts.map((p: { _id: Types.ObjectId; productName: string; quantity: number; revenue: number }) => ({
      productId: p._id,
      productName: p.productName,
      quantity: p.quantity,
      revenue: roundMoney(p.revenue),
    })),
    pendingCancellationRequests,
  };
};
