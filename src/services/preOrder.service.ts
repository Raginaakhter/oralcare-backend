import { QueryFilter, Types } from 'mongoose';
import {
  PreOrderProduct,
  IPreOrderProduct,
  PreOrder,
  IPreOrder,
  PreOrderStatus,
} from '../models/preOrder.models';
import { Product } from '../models/product.model';
import { User } from '../models/user.model';
import { Order } from '../models/order.model';
import { AppError } from '../utils/AppError';
import { escapeRegex } from '../utils/escapeRegex';
import { generatePreOrderNumber, roundMoney } from '../utils/orderNumbers';
import { pageParams, paginated, Paginated } from '../utils/query';
import { placeOrder } from './order.service';
import { priceKey } from './pricing.service';
import { notify } from './notification.service';
import { alertStaff } from './staffAlert.service';
import type { CreatePreOrderInput } from '../schemas/promotion.schemas';
import type { PaymentMethod } from '../config/order.config';

const oid = (id: string) => new Types.ObjectId(id);
const PRODUCT_FIELDS = 'productName slug sku thumbnail images regularPrice salePrice stockQuantity variations productType isActive isPublished isDeleted';

// ---------------------------------------------------------------------------
// Pre-order products (admin)
// ---------------------------------------------------------------------------

export const listPreOrderProducts = async (q: { isOpen?: boolean; search?: string; page?: number; limit?: number }) => {
  const { page, pageSize, skip } = pageParams(q.page, q.limit);
  const filter: QueryFilter<IPreOrderProduct> = {};
  if (q.isOpen !== undefined) filter.isOpen = q.isOpen;
  if (q.search) {
    const ids = await Product.find({ productName: new RegExp(escapeRegex(q.search), 'i') }).select('_id').limit(500);
    filter.product = { $in: ids.map((p) => p._id) };
  }
  const [items, total] = await Promise.all([
    PreOrderProduct.find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize).populate('product', PRODUCT_FIELDS),
    PreOrderProduct.countDocuments(filter),
  ]);
  return paginated(items.map(preOrderProductView), total, page, pageSize);
};

const preOrderProductView = (p: IPreOrderProduct) => {
  const o = p.toJSON() as Record<string, unknown>;
  return { ...o, remaining: p.limit > 0 ? Math.max(0, p.limit - p.booked) : null };
};

export const createPreOrderProduct = async (
  input: { product: string; variationId?: string | null } & Record<string, unknown>,
  actorId: string
) => {
  const product = await Product.findOne({ _id: input.product, isDeleted: false }).select('variations');
  if (!product) throw new AppError('Product not found', 404);
  if (input.variationId && !product.variations.some((v) => v._id?.toString() === input.variationId)) {
    throw new AppError('Variation not found', 404);
  }
  try {
    const doc = await PreOrderProduct.create({ ...input, variationId: input.variationId ?? null, createdBy: actorId, updatedBy: actorId });
    await doc.populate('product', PRODUCT_FIELDS);
    return preOrderProductView(doc);
  } catch (err) {
    if ((err as { code?: number }).code === 11000) {
      throw new AppError('This product is already set up for pre-order', 409);
    }
    throw err;
  }
};

export const updatePreOrderProduct = async (id: string, input: Record<string, unknown>, actorId: string) => {
  const doc = await PreOrderProduct.findById(id);
  if (!doc) throw new AppError('Pre-order product not found', 404);
  for (const [k, v] of Object.entries(input)) {
    if (v !== undefined) (doc as unknown as Record<string, unknown>)[k] = v === null ? undefined : v;
  }
  if (doc.limit > 0 && doc.limit < doc.booked) {
    throw new AppError(`Limit cannot be below the ${doc.booked} units already booked`, 400);
  }
  doc.updatedBy = oid(actorId);
  await doc.save();
  await doc.populate('product', PRODUCT_FIELDS);
  return preOrderProductView(doc);
};

/** Storefront: products customers can pre-order (GET /pre-order-products). */
export const openPreOrderProducts = async () => {
  const docs = await PreOrderProduct.find({ isOpen: true })
    .sort({ expectedDate: 1 })
    .select('-createdBy -updatedBy')
    .populate({ path: 'product', match: { isDeleted: false }, select: 'productName slug thumbnail images regularPrice salePrice' });
  return docs
    .filter((d) => d.product && (d.limit === 0 || d.booked < d.limit))
    .map(preOrderProductView);
};

// ---------------------------------------------------------------------------
// Bookings
// ---------------------------------------------------------------------------

/** Customer books a pre-order (POST /pre-orders). Reserves capacity atomically. */
export const createPreOrder = async (userId: string, input: CreatePreOrderInput): Promise<IPreOrder> => {
  const [user, ppDoc] = await Promise.all([
    User.findById(userId).select('fullName email'),
    PreOrderProduct.findById(input.preOrderProductId).populate('product', 'productName isDeleted'),
  ]);
  if (!user) throw new AppError('User not found', 401);
  const product = ppDoc?.product as unknown as { _id: Types.ObjectId; productName: string; isDeleted: boolean } | undefined;
  if (!ppDoc || !ppDoc.isOpen || !product || product.isDeleted) {
    throw new AppError('This product is not open for pre-order', 404);
  }
  if (ppDoc.maxPerCustomer > 0) {
    const mine = await PreOrder.aggregate<{ qty: number }>([
      { $match: { customer: oid(userId), preOrderProduct: ppDoc._id, status: { $in: ['awaiting_stock', 'ready'] } } },
      { $group: { _id: null, qty: { $sum: '$quantity' } } },
    ]);
    if ((mine[0]?.qty ?? 0) + input.quantity > ppDoc.maxPerCustomer) {
      throw new AppError(`You can pre-order at most ${ppDoc.maxPerCustomer} of this product`, 409);
    }
  }

  // Claim capacity: succeeds only while the booking fits under the limit.
  const claimed = await PreOrderProduct.findOneAndUpdate(
    {
      _id: ppDoc._id,
      isOpen: true,
      $or: [{ limit: 0 }, { $expr: { $lte: [{ $add: ['$booked', input.quantity] }, '$limit'] } }],
    },
    { $inc: { booked: input.quantity } },
    { returnDocument: 'after' }
  );
  if (!claimed) {
    const left = ppDoc.limit > 0 ? Math.max(0, ppDoc.limit - ppDoc.booked) : null;
    throw new AppError(left ? `Only ${left} unit(s) left to pre-order` : 'Pre-order is full', 409, { remaining: left });
  }

  try {
    const address = { ...input.shippingAddress, phone: input.shippingAddress.phone.replace(/[\s-]/g, '') };
    const preOrder = await PreOrder.create({
      preOrderNumber: await generatePreOrderNumber(),
      preOrderProduct: ppDoc._id,
      product: product._id,
      variationId: ppDoc.variationId ?? null,
      productName: product.productName,
      customer: user._id,
      customerName: address.fullName || user.fullName,
      customerEmail: user.email,
      phone: address.phone,
      quantity: input.quantity,
      unitPrice: ppDoc.price,
      deposit: roundMoney(ppDoc.deposit * input.quantity),
      expectedDate: ppDoc.expectedDate ?? null,
      shippingAddress: address,
      shippingMethod: input.shippingMethod,
      paymentMethod: input.paymentMethod,
      customerNote: input.customerNote,
      status: 'awaiting_stock',
      history: [{ status: 'awaiting_stock', note: 'Pre-order placed', by: user._id, at: new Date() }],
    });
    await notify({
      userId: user._id,
      email: user.email,
      type: 'pre_order_placed',
      title: 'Pre-order received',
      message: `Your pre-order ${preOrder.preOrderNumber} for ${input.quantity} × ${product.productName} is confirmed. We'll let you know as soon as it's in stock.`,
      data: { preOrderId: preOrder._id.toString(), preOrderNumber: preOrder.preOrderNumber },
    });
    await alertStaff('new_pre_order', {
      kind: 'order',
      title: `New pre-order ${preOrder.preOrderNumber}`,
      body: `${preOrder.customerName} pre-ordered ${input.quantity} × ${product.productName}.`,
      href: `/admin-dashboard/pre-orders?id=${preOrder._id}`,
      data: { preOrderId: preOrder._id.toString() },
    });
    return preOrder;
  } catch (err) {
    await PreOrderProduct.updateOne({ _id: ppDoc._id }, { $inc: { booked: -input.quantity } });
    throw err;
  }
};

export const listMyPreOrders = async (userId: string, q: { page?: number; limit?: number }) => {
  const { page, pageSize, skip } = pageParams(q.page, q.limit, 50);
  const filter = { customer: oid(userId) };
  const [items, total] = await Promise.all([
    PreOrder.find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize).select('-history'),
    PreOrder.countDocuments(filter),
  ]);
  return paginated(items, total, page, pageSize);
};

export const listPreOrders = async (q: {
  status?: PreOrderStatus[];
  preOrderProduct?: string;
  search?: string;
  page?: number;
  limit?: number;
}): Promise<Paginated<IPreOrder> & { counts: Record<string, number> }> => {
  const { page, pageSize, skip } = pageParams(q.page, q.limit);
  const base: QueryFilter<IPreOrder> = {};
  if (q.preOrderProduct) base.preOrderProduct = oid(q.preOrderProduct);
  if (q.search) {
    const re = new RegExp(escapeRegex(q.search), 'i');
    base.$or = [{ preOrderNumber: re }, { customerName: re }, { customerEmail: re }, { phone: re }, { productName: re }, { orderNumber: re }];
  }
  const filter = q.status?.length ? { ...base, status: { $in: q.status } } : base;
  const [items, total, byStatus] = await Promise.all([
    PreOrder.find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize),
    PreOrder.countDocuments(filter),
    PreOrder.aggregate<{ _id: string; count: number; quantity: number }>([
      { $match: base },
      { $group: { _id: '$status', count: { $sum: 1 }, quantity: { $sum: '$quantity' } } },
    ]),
  ]);
  return {
    ...paginated(items, total, page, pageSize),
    counts: Object.fromEntries(byStatus.map((r) => [r._id, r.count])),
  };
};

const STATUS_MESSAGES: Partial<Record<PreOrderStatus, { type: 'pre_order_ready' | 'pre_order_cancelled'; title: string; text: (p: IPreOrder) => string }>> = {
  ready: {
    type: 'pre_order_ready',
    title: 'Your pre-order is in stock',
    text: (p) => `Good news! ${p.productName} for pre-order ${p.preOrderNumber} is in stock. We'll confirm your order shortly.`,
  },
  cancelled: {
    type: 'pre_order_cancelled',
    title: 'Pre-order cancelled',
    text: (p) => `Your pre-order ${p.preOrderNumber} for ${p.productName} has been cancelled.`,
  },
};

export const updatePreOrderStatus = async (
  id: string,
  input: { status: 'awaiting_stock' | 'ready' | 'cancelled'; note?: string; notifyCustomer: boolean },
  actorId: string
): Promise<IPreOrder> => {
  const current = await PreOrder.findById(id);
  if (!current) throw new AppError('Pre-order not found', 404);
  if (['converted', 'converting', 'cancelled'].includes(current.status)) {
    throw new AppError(`A ${current.status} pre-order cannot be changed`, 409);
  }
  if (current.status === input.status) return current;

  const updated = await PreOrder.findOneAndUpdate(
    { _id: id, status: current.status },
    {
      $set: { status: input.status },
      $push: { history: { status: input.status, note: input.note, by: oid(actorId), at: new Date() } },
    },
    { returnDocument: 'after' }
  );
  if (!updated) throw new AppError('Pre-order changed, please retry', 409);
  if (input.status === 'cancelled') {
    await PreOrderProduct.updateOne({ _id: updated.preOrderProduct }, { $inc: { booked: -updated.quantity } });
  }
  const msg = STATUS_MESSAGES[input.status];
  if (msg && input.notifyCustomer) {
    await notify({
      userId: updated.customer,
      email: updated.customerEmail,
      type: msg.type,
      title: msg.title,
      message: `${msg.text(updated)}${input.note ? ` ${input.note}` : ''}`,
      data: { preOrderId: updated._id.toString(), preOrderNumber: updated.preOrderNumber },
    });
  }
  return updated;
};

/**
 * Turns a pre-order into a real order at the pre-order price (stock must be
 * available now). Safe to retry: the same pre-order always maps to one order.
 */
export const convertPreOrder = async (
  id: string,
  input: { paymentMethod?: PaymentMethod; shippingMethod?: string; note?: string },
  actorId: string
): Promise<{ preOrder: IPreOrder; order: unknown }> => {
  const claimed = await PreOrder.findOneAndUpdate(
    { _id: id, status: { $in: ['awaiting_stock', 'ready'] } },
    { $set: { status: 'converting' } },
    { returnDocument: 'before' }
  );
  if (!claimed) {
    const existing = await PreOrder.findById(id);
    if (!existing) throw new AppError('Pre-order not found', 404);
    if (existing.status === 'converted' && existing.order) {
      return { preOrder: existing, order: await Order.findById(existing.order) };
    }
    throw new AppError(`A ${existing.status} pre-order cannot be converted`, 409);
  }

  try {
    const variationId = claimed.variationId ? claimed.variationId.toString() : null;
    const { order } = await placeOrder(
      claimed.customer.toString(),
      {
        source: 'buy_now',
        items: [{ productId: claimed.product.toString(), variationId, quantity: claimed.quantity }],
        shippingAddress: claimed.shippingAddress,
        shippingMethod: input.shippingMethod ?? claimed.shippingMethod,
        paymentMethod: input.paymentMethod ?? claimed.paymentMethod,
        customerNote: claimed.customerNote,
        priceOverrides: { [priceKey(claimed.product.toString(), variationId)]: claimed.unitPrice },
        noPromotions: true,
        preOrderId: claimed._id.toString(),
      },
      `pre-order:${claimed._id}`
    );
    order.notes.push({
      note: `Created from pre-order ${claimed.preOrderNumber}${claimed.deposit ? ` (deposit ${claimed.deposit})` : ''}${input.note ? ` — ${input.note}` : ''}`,
      visibility: 'internal',
      author: oid(actorId),
      authorRole: 'system',
      createdAt: new Date(),
    });
    await order.save();

    const preOrder = await PreOrder.findByIdAndUpdate(
      id,
      {
        $set: { status: 'converted', order: order._id, orderNumber: order.orderNumber },
        $push: { history: { status: 'converted', note: `Order ${order.orderNumber}`, by: oid(actorId), at: new Date() } },
      },
      { returnDocument: 'after' }
    );
    await notify({
      userId: claimed.customer,
      type: 'pre_order_converted',
      title: 'Pre-order is now an order',
      message: `Your pre-order ${claimed.preOrderNumber} is now order ${order.orderNumber}.`,
      orderId: order._id,
      data: { preOrderId: claimed._id.toString(), orderNumber: order.orderNumber },
    });
    return { preOrder: preOrder!, order };
  } catch (err) {
    await PreOrder.updateOne({ _id: id, status: 'converting' }, { $set: { status: claimed.status } });
    throw err;
  }
};
