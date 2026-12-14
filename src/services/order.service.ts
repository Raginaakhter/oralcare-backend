import crypto from 'crypto';
import { QueryFilter, Types } from 'mongoose';
import { Order, IOrder } from '../models/order.model';
import { OrderStatusHistory } from '../models/orderStatusHistory.model';
import { Payment } from '../models/payment.model';
import { Shipment } from '../models/shipment.model';
import { Cart } from '../models/cart.model';
import { User } from '../models/user.model';
import {
  OrderStatus,
  ORDER_STATUSES,
  CUSTOMER_CANCELLABLE_STATUSES,
  CANCEL_REQUESTABLE_STATUSES,
  PAYMENT_METHODS,
} from '../config/order.config';
import { recordPromotionUsage } from './promotionEngine.service';
import { getCheckoutSettings, getCodSettings } from './settings.service';
import { listShippingMethods, ShippingMethodView } from './shippingMethods.service';
import { alertStaff, alertNewOrder, alertLowStock } from './staffAlert.service';
import { ENV } from '../config/env';
import { AppError } from '../utils/AppError';
import { runInTransaction, transactionsSupported } from '../utils/transaction';
import { generateOrderNumber, generatePaymentTransactionId, roundMoney } from '../utils/orderNumbers';
import { pageParams, paginated, Paginated } from '../utils/query';
import { reserveStock, releaseStock, StockLine } from './inventory.service';
import { reserveCouponUsage, releaseCouponUsage } from './coupon.service';
import { buildQuote, LineInput, OrderQuote } from './pricing.service';
import { cartToLineInputs, getOrCreateCart, buildCartView, CartView } from './cart.service';
import { changeOrderStatus, Actor } from './orderStatus.service';
import { notifyOrderPlaced } from './notification.service';
import type {
  AddressInput,
  CheckoutInput,
  PlaceOrderInput,
} from '../schemas/order.schemas';
import { CART_MAX_QTY } from '../models/cart.model';

// ---------------------------------------------------------------------------
// Serialisation
// ---------------------------------------------------------------------------

const INTERNAL_FIELDS = ['idempotencyKey', 'stockReserved', 'stockRestored', 'couponReleased', 'promotionsReleased'];

/** Strips staff-only data (internal notes, bookkeeping flags). */
export const toCustomerOrder = (order: IOrder): Record<string, unknown> => {
  const o = order.toJSON() as Record<string, unknown>;
  for (const f of INTERNAL_FIELDS) delete o[f];
  o.notes = (order.notes ?? [])
    .filter((n) => n.visibility === 'customer')
    .map((n) => ({ _id: n._id, note: n.note, createdAt: n.createdAt }));
  if (o.courier) {
    const c = { ...(o.courier as Record<string, unknown>) };
    delete c.assignedBy;
    o.courier = c;
  }
  return o;
};

// ---------------------------------------------------------------------------
// Placement
// ---------------------------------------------------------------------------

export interface PlaceOrderRequest extends PlaceOrderInput {
  source: 'cart' | 'buy_now';
  items?: LineInput[];
  /** Server-side unit prices (pre-order conversion), keyed by priceKey(). */
  priceOverrides?: Record<string, number>;
  /** Skip flash sales, offers and combos (pre-order conversion). */
  noPromotions?: boolean;
  preOrderId?: string;
}

const DEDUPE_WINDOW_MS = 30_000;

/** Clock for duplicate detection; tests replace `now` instead of freezing global time. */
export const dedupeClock = { now: (): number => Date.now() };

/**
 * Keys for an order without a client Idempotency-Key: a hash of the payload
 * plus a 30s time bucket. `current` is stored on the new order (the unique
 * index blocks simultaneous duplicates); lookups also check `previous`, so a
 * double-click that straddles a bucket boundary is still caught. Identical
 * orders are therefore merged when placed 30-60s apart or closer.
 */
const fingerprintKeys = (
  userId: string,
  req: PlaceOrderRequest,
  items: LineInput[]
): { current: string; previous: string } => {
  const bucket = Math.floor(dedupeClock.now() / DEDUPE_WINDOW_MS);
  const body = JSON.stringify({
    userId,
    source: req.source,
    items: [...items].sort((a, b) => a.productId.localeCompare(b.productId)),
    shippingAddress: req.shippingAddress,
    shippingMethod: req.shippingMethod,
    paymentMethod: req.paymentMethod,
    couponCode: req.couponCode?.toUpperCase(),
  });
  const hash = crypto.createHash('sha256').update(body).digest('hex');
  return { current: `auto:${hash}:${bucket}`, previous: `auto:${hash}:${bucket - 1}` };
};

const isDuplicateIdempotencyError = (err: unknown): boolean => {
  const e = err as { code?: number; keyPattern?: Record<string, unknown> };
  return e?.code === 11000 && !!e.keyPattern && 'idempotencyKey' in e.keyPattern;
};

const normalizeAddress = (a: AddressInput): AddressInput => ({
  ...a,
  phone: a.phone.replace(/[\s-]/g, ''),
});

/**
 * Places an order from the cart or as a direct "buy now".
 *
 * Guarantees:
 *  - prices / totals computed server-side from current product data
 *  - stock reserved atomically (no overselling under concurrency)
 *  - order, stock, coupon usage, payment record and cart clear commit together
 *  - duplicate submissions (Idempotency-Key header, or identical payload within 30s)
 *    return the original order instead of creating a second one
 */
export const placeOrder = async (
  userId: string,
  req: PlaceOrderRequest,
  clientIdempotencyKey?: string
): Promise<{ order: IOrder; duplicate: boolean }> => {
  const user = await User.findById(userId).select('fullName email');
  if (!user) throw new AppError('User not found', 401);

  let previewItems: LineInput[] = req.items ?? [];
  if (req.source === 'cart') {
    const cart = await Cart.findOne({ user: userId });
    previewItems = cart ? cartToLineInputs(cart) : [];
  }

  let idempotencyKey: string;
  let existing: IOrder | null;
  if (clientIdempotencyKey) {
    idempotencyKey = `client:${clientIdempotencyKey}`;
    existing = await Order.findOne({ customer: userId, idempotencyKey });
  } else {
    const keys = fingerprintKeys(userId, req, previewItems);
    idempotencyKey = keys.current;
    existing = await Order.findOne({
      customer: userId,
      idempotencyKey: { $in: [keys.current, keys.previous] },
    });
  }
  if (existing) return { order: existing, duplicate: true };

  if (req.source === 'cart' && previewItems.length === 0) {
    throw new AppError('Cart is empty', 400);
  }

  const orderNumber = await generateOrderNumber();
  const txSupported = await transactionsSupported();
  const shippingAddress = normalizeAddress(req.shippingAddress);
  const billingAddress = req.billingAddress ? normalizeAddress(req.billingAddress) : shippingAddress;

  const placed: { quote: OrderQuote | null } = { quote: null };
  // Tracked for manual rollback on standalone Mongo (no transactions).
  let reserved: StockLine[] = [];
  let couponReserved: Types.ObjectId | null = null;
  const orderId = new Types.ObjectId();

  let order: IOrder;
  try {
    order = await runInTransaction(async (session) => {
      reserved = [];
      couponReserved = null;

      let items: LineInput[];
      const cart =
        req.source === 'cart' ? await Cart.findOne({ user: userId }).session(session) : null;
      if (req.source === 'cart') {
        if (!cart || cart.items.length === 0) throw new AppError('Cart is empty', 400);
        items = cartToLineInputs(cart);
      } else {
        items = req.items ?? [];
      }

      const quote = await buildQuote({
        userId,
        items,
        couponCode: req.couponCode,
        shippingMethod: req.shippingMethod,
        paymentMethod: req.paymentMethod,
        district: shippingAddress.district || shippingAddress.city,
        priceOverrides: req.priceOverrides,
        noPromotions: req.noPromotions,
        session,
        strict: true,
      });
      if (!quote.shipping) throw new AppError('Shipping method is required', 400);
      placed.quote = quote;

      const stockLines: StockLine[] = quote.lines.map((l) => ({
        product: l.productId,
        variationId: l.variationId,
        quantity: l.quantity,
        productName: l.productName,
      }));
      await reserveStock(stockLines, { session, orderId, actorId: userId, reason: `Order ${orderNumber}` });
      reserved = stockLines;

      if (quote.coupon) {
        await reserveCouponUsage(quote.coupon.couponId, session);
        couponReserved = quote.coupon.couponId;
      }

      await recordPromotionUsage(
        {
          appliedOffers: quote.appliedOffers,
          appliedCombos: quote.appliedCombos,
          flashLines: quote.lines
            .filter((l) => l.flashSaleId)
            .map((l) => ({ flashSaleId: l.flashSaleId!, quantity: l.quantity, lineTotal: l.lineTotal })),
        },
        session
      );

      const [created] = await Order.create(
        [
          {
            _id: orderId,
            orderNumber,
            customer: userId,
            customerName: user.fullName,
            customerEmail: user.email,
            items: quote.lines.map((l) => ({
              product: l.productId,
              variationId: l.variationId,
              productName: l.productName,
              sku: l.sku,
              slug: l.slug,
              thumbnail: l.thumbnail,
              variationAttributes: l.variationAttributes,
              unitPrice: l.unitPrice,
              regularPrice: l.regularPrice,
              quantity: l.quantity,
              lineTotal: l.lineTotal,
              unitCost: l.unitCost,
              flashSale: l.flashSaleId ?? null,
              isGift: !!l.isGift,
            })),
            currency: quote.currency,
            subtotal: quote.subtotal,
            discount: quote.discount,
            couponDiscount: quote.couponDiscount,
            offerDiscount: quote.offerDiscount,
            comboDiscount: quote.comboDiscount,
            appliedOffers: quote.appliedOffers,
            appliedCombos: quote.appliedCombos,
            shippingCharge: quote.shipping.charge,
            shippingBreakdown: {
              baseCharge: quote.shipping.baseCharge,
              weightCharge: quote.shipping.weightCharge,
              codCharge: quote.shipping.codCharge,
              weightKg: quote.shipping.weightKg,
              districtOverride: quote.shipping.districtOverride,
              freeShippingApplied: quote.shipping.freeShippingApplied,
            },
            vat: quote.vat,
            grandTotal: quote.grandTotal,
            coupon: quote.coupon,
            preOrder: req.preOrderId ?? null,
            shippingAddress,
            billingAddress,
            shippingMethod: {
              code: quote.shipping.method,
              name: quote.shipping.name,
              charge: quote.shipping.charge,
              estimatedDays: quote.shipping.estimatedDays,
            },
            paymentMethod: req.paymentMethod,
            paymentStatus: 'unpaid',
            status: 'pending',
            customerNote: req.customerNote,
            source: req.source,
            idempotencyKey,
            stockReserved: true,
          },
        ],
        { session }
      );

      await OrderStatusHistory.create(
        [
          {
            order: orderId,
            fromStatus: null,
            toStatus: 'pending',
            note: 'Order placed',
            customerNote: 'Order placed',
            changedBy: userId,
            changedByRole: 'user',
          },
        ],
        { session }
      );

      if (req.paymentMethod === 'cod') {
        await Payment.create(
          [
            {
              order: orderId,
              customer: userId,
              method: 'cod',
              provider: 'cod',
              amount: quote.grandTotal,
              currency: quote.currency,
              status: 'unpaid',
              transactionId: generatePaymentTransactionId(),
            },
          ],
          { session }
        );
      }

      if (cart) {
        // A cart that was reminded about and then bought counts as recovered.
        if ((cart.abandonment?.remindersSent ?? 0) > 0) {
          cart.recovered = { at: new Date(), order: orderId, value: quote.grandTotal };
          cart.abandonment = { remindersSent: 0, lastRemindedAt: null };
        }
        cart.items.splice(0, cart.items.length);
        await cart.save({ session });
      }
      return created;
    });
  } catch (err) {
    if (!txSupported) {
      // Best-effort compensation when transactions are unavailable.
      if (reserved.length) {
        await releaseStock(reserved, {
          session: null,
          orderId,
          type: 'cancellation',
          reason: `Rollback: order ${orderNumber} failed`,
        }).catch((e) => console.error('[placeOrder] stock rollback failed', e));
      }
      if (couponReserved) await releaseCouponUsage(couponReserved, null).catch(() => undefined);
    }
    if (isDuplicateIdempotencyError(err)) {
      const dup = await Order.findOne({ customer: userId, idempotencyKey });
      if (dup) return { order: dup, duplicate: true };
    }
    throw err;
  }

  await notifyOrderPlaced(order);
  await alertNewOrder(order);
  if (placed.quote) {
    await alertLowStock(
      placed.quote.lines.map((l) => ({
        productId: l.productId,
        productName: l.productName,
        before: l.availableStock,
        after: l.availableStock - l.quantity,
        threshold: l.lowStockThreshold,
      }))
    );
  }
  return { order, duplicate: false };
};

// ---------------------------------------------------------------------------
// Checkout preview
// ---------------------------------------------------------------------------

export const checkout = async (
  userId: string,
  input: CheckoutInput
): Promise<
  OrderQuote & { canPlaceOrder: boolean; shippingMethods: ShippingMethodView[]; paymentMethods: readonly string[] }
> => {
  let items: LineInput[] = input.items ?? [];
  if (input.source === 'cart') {
    const cart = await Cart.findOne({ user: userId });
    items = cart ? cartToLineInputs(cart) : [];
  }
  const quote = await buildQuote({
    userId,
    items,
    couponCode: input.couponCode,
    shippingMethod: input.shippingMethod,
    paymentMethod: input.paymentMethod,
    district: input.district,
    strict: false,
  });
  const [{ methods }, cod] = await Promise.all([listShippingMethods(), getCodSettings()]);
  const paymentMethods = (ENV.PAYMENT_GATEWAY === 'none' ? ['cod'] : [...PAYMENT_METHODS]).filter(
    (m) => m !== 'cod' || cod.enabled
  );
  return {
    ...quote,
    canPlaceOrder:
      quote.lines.length > 0 &&
      quote.issues.length === 0 &&
      !quote.couponError &&
      !!quote.shipping &&
      !quote.shippingError &&
      !quote.paymentError &&
      quote.meetsMinimumOrder,
    shippingMethods: methods,
    paymentMethods,
  };
};

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export const listMyOrders = async (
  userId: string,
  q: { status?: OrderStatus[]; page?: number; limit?: number }
): Promise<Paginated<Record<string, unknown>>> => {
  const { page, pageSize, skip } = pageParams(q.page, q.limit, 50);
  const filter: QueryFilter<IOrder> = { customer: userId };
  if (q.status?.length) filter.status = { $in: q.status };
  const [items, total] = await Promise.all([
    Order.find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize),
    Order.countDocuments(filter),
  ]);
  return paginated(items.map(toCustomerOrder), total, page, pageSize);
};

export const findOwnOrder = async (userId: string, id: string): Promise<IOrder> => {
  const order = await Order.findOne({ _id: id, customer: userId });
  if (!order) throw new AppError('Order not found', 404);
  return order;
};

export const findOwnOrderByNumber = async (userId: string, orderNumber: string): Promise<IOrder> => {
  const order = await Order.findOne({ orderNumber: orderNumber.toUpperCase(), customer: userId });
  if (!order) throw new AppError('Order not found', 404);
  return order;
};

export const getStatusHistory = async (
  orderId: Types.ObjectId | string,
  view: 'customer' | 'staff'
): Promise<unknown[]> => {
  const q = OrderStatusHistory.find({ order: orderId }).sort({ createdAt: 1 });
  if (view === 'staff') return q.populate('changedBy', 'fullName email role');
  const rows = await q;
  return rows.map((r) => ({
    status: r.toStatus,
    fromStatus: r.fromStatus,
    note: r.customerNote,
    at: r.createdAt,
  }));
};

export const getOrderSummary = (order: IOrder): Record<string, unknown> => ({
  id: order._id,
  orderNumber: order.orderNumber,
  status: order.status,
  paymentMethod: order.paymentMethod,
  paymentStatus: order.paymentStatus,
  itemCount: order.items.length,
  totalQuantity: order.items.reduce((s, i) => s + i.quantity, 0),
  currency: order.currency,
  subtotal: order.subtotal,
  discount: order.discount,
  couponCode: order.coupon?.code ?? null,
  shippingCharge: order.shippingCharge,
  grandTotal: order.grandTotal,
  shippingMethod: order.shippingMethod?.name,
  trackingNumber: order.courier?.trackingNumber ?? null,
  placedAt: order.placedAt,
  deliveredAt: order.deliveredAt ?? null,
});

export const getMyOrderStats = async (userId: string): Promise<Record<string, unknown>> => {
  const rows = await Order.aggregate<{ _id: OrderStatus; count: number; total: number }>([
    { $match: { customer: new Types.ObjectId(userId) } },
    { $group: { _id: '$status', count: { $sum: 1 }, total: { $sum: '$grandTotal' } } },
  ]);
  const byStatus = Object.fromEntries(ORDER_STATUSES.map((s) => [s, 0])) as Record<OrderStatus, number>;
  let totalOrders = 0;
  let totalSpent = 0;
  for (const r of rows) {
    byStatus[r._id] = r.count;
    totalOrders += r.count;
    if (r._id !== 'cancelled' && r._id !== 'failed') totalSpent += r.total;
  }
  return { totalOrders, totalSpent: roundMoney(totalSpent), currency: ENV.CURRENCY, byStatus };
};

// ---------------------------------------------------------------------------
// Cancellation
// ---------------------------------------------------------------------------

export const cancelMyOrder = async (userId: string, id: string, reason: string): Promise<IOrder> => {
  const order = await findOwnOrder(userId, id);
  if (!CUSTOMER_CANCELLABLE_STATUSES.includes(order.status)) {
    if (CANCEL_REQUESTABLE_STATUSES.includes(order.status)) {
      throw new AppError(
        'This order is already being prepared. Submit a cancellation request instead.',
        409
      );
    }
    throw new AppError(`Orders in "${order.status}" status cannot be cancelled`, 409);
  }
  const actor: Actor = { id: userId, role: 'user' };
  return changeOrderStatus(id, 'cancelled', actor, {
    customerId: userId,
    cancellationReason: reason,
    note: `Cancelled by customer: ${reason}`,
    customerNote: 'Cancelled at your request.',
  });
};

export const requestCancellation = async (
  userId: string,
  id: string,
  reason: string
): Promise<IOrder> => {
  const order = await findOwnOrder(userId, id);
  if (CUSTOMER_CANCELLABLE_STATUSES.includes(order.status)) {
    throw new AppError('This order can be cancelled directly.', 409);
  }
  if (!CANCEL_REQUESTABLE_STATUSES.includes(order.status)) {
    throw new AppError(`Cancellation cannot be requested for "${order.status}" orders`, 409);
  }
  if (!(await getCheckoutSettings()).allowCancellationRequests) {
    throw new AppError('Cancellation requests are turned off. Please contact support.', 409);
  }
  const updated = await Order.findOneAndUpdate(
    {
      _id: id,
      customer: userId,
      status: { $in: CANCEL_REQUESTABLE_STATUSES },
      'cancellationRequest.status': { $ne: 'pending' },
    },
    { $set: { cancellationRequest: { status: 'pending', reason, requestedAt: new Date() } } },
    { returnDocument: 'after' }
  );
  if (!updated) throw new AppError('A cancellation request is already pending', 409);
  await alertStaff('cancel_request', {
    kind: 'order',
    title: `Cancellation requested: ${updated.orderNumber}`,
    body: `${updated.customerName} asked to cancel order ${updated.orderNumber}. Reason: ${reason}`,
    href: `/admin-dashboard/orders/${updated._id}`,
    data: { orderId: updated._id.toString(), orderNumber: updated.orderNumber },
  });
  return updated;
};

// ---------------------------------------------------------------------------
// Reorder
// ---------------------------------------------------------------------------

export const reorder = async (
  userId: string,
  id: string
): Promise<{ cart: CartView; added: unknown[]; skipped: unknown[] }> => {
  const order = await findOwnOrder(userId, id);
  const quote = await buildQuote({
    userId,
    items: order.items.map((i) => ({
      productId: i.product.toString(),
      variationId: i.variationId?.toString() ?? null,
      quantity: i.quantity,
    })),
    strict: false,
  });

  const cart = await getOrCreateCart(userId);
  const added: unknown[] = [];
  const skipped: unknown[] = quote.issues
    .filter((i) => i.code !== 'insufficient_stock' || !i.availableStock)
    .map((i) => ({ productId: i.productId, variationId: i.variationId, reason: i.message }));

  // Lines with partial stock are added with what's available.
  const partial = quote.issues
    .filter((i) => i.code === 'insufficient_stock' && (i.availableStock ?? 0) > 0)
    .map((i) => ({ productId: i.productId, variationId: i.variationId, quantity: i.availableStock! }));
  const toAdd = [
    ...quote.lines.map((l) => ({ productId: l.productId, variationId: l.variationId, quantity: l.quantity })),
    ...partial,
  ];

  for (const line of toAdd) {
    const existing = cart.items.find(
      (i) =>
        i.product.toString() === line.productId &&
        (i.variationId?.toString() ?? null) === (line.variationId ?? null)
    );
    if (existing) existing.quantity = Math.min(CART_MAX_QTY, existing.quantity + line.quantity);
    else
      cart.items.push({
        product: new Types.ObjectId(line.productId),
        variationId: line.variationId ? new Types.ObjectId(line.variationId) : null,
        quantity: Math.min(CART_MAX_QTY, line.quantity),
        addedAt: new Date(),
      });
    added.push(line);
  }
  await cart.save();
  return { cart: await buildCartView(userId, cart), added, skipped };
};

// ---------------------------------------------------------------------------
// Tracking
// ---------------------------------------------------------------------------

const phoneTail = (p: string): string => p.replace(/\D/g, '').slice(-10);

/**
 * Owners/staff get full tracking. Anyone else must supply the shipping phone
 * number (order numbers are sequential, so they are not secret).
 */
export const trackOrder = async (
  orderNumber: string,
  viewer: { userId?: string; isStaff?: boolean; phone?: string }
): Promise<Record<string, unknown>> => {
  const order = await Order.findOne({ orderNumber: orderNumber.toUpperCase() });
  const notFound = new AppError('Order not found', 404);
  if (!order) throw notFound;

  const isOwner = viewer.userId && order.customer.toString() === viewer.userId;
  if (!isOwner && !viewer.isStaff) {
    if (!viewer.phone || phoneTail(viewer.phone) !== phoneTail(order.shippingAddress.phone)) {
      throw notFound;
    }
  }

  const [timeline, shipment] = await Promise.all([
    getStatusHistory(order._id, 'customer'),
    Shipment.findOne({ order: order._id }),
  ]);
  const est = order.shippingMethod?.estimatedDays;
  const base = order.shippedAt ?? order.confirmedAt ?? order.placedAt;
  return {
    orderNumber: order.orderNumber,
    status: order.status,
    paymentStatus: order.paymentStatus,
    placedAt: order.placedAt,
    deliveredAt: order.deliveredAt ?? null,
    estimatedDelivery:
      est && !['delivered', 'cancelled', 'failed', 'returned', 'refunded'].includes(order.status)
        ? {
            from: new Date(base.getTime() + est.min * 86_400_000),
            to: new Date(base.getTime() + est.max * 86_400_000),
          }
        : null,
    timeline,
    shipment: shipment
      ? {
          provider: shipment.provider,
          courierName: shipment.courierName,
          trackingNumber: shipment.trackingNumber,
          trackingUrl: shipment.trackingUrl,
          status: shipment.status,
          events: shipment.events.map((e) => ({
            status: e.status,
            description: e.description,
            location: e.location,
            at: e.createdAt,
          })),
        }
      : null,
  };
};

// ---------------------------------------------------------------------------
// Invoice
// ---------------------------------------------------------------------------

export const buildInvoice = async (order: IOrder): Promise<Record<string, unknown>> => {
  const payments = await Payment.find({ order: order._id, status: { $ne: 'failed' } })
    .sort({ createdAt: 1 })
    .select('method provider status amount refundedAmount paidAt transactionId');
  return {
    invoiceNumber: `INV-${order.orderNumber}`,
    orderNumber: order.orderNumber,
    issuedAt: order.placedAt,
    status: order.status,
    seller: {
      name: ENV.STORE_NAME,
      email: ENV.STORE_EMAIL || undefined,
      phone: ENV.STORE_PHONE || undefined,
      address: ENV.STORE_ADDRESS || undefined,
    },
    customer: { name: order.customerName, email: order.customerEmail },
    billingAddress: order.billingAddress,
    shippingAddress: order.shippingAddress,
    items: order.items.map((i) => ({
      productName: i.productName,
      sku: i.sku,
      variationAttributes: i.variationAttributes,
      unitPrice: i.unitPrice,
      quantity: i.quantity,
      lineTotal: i.lineTotal,
    })),
    currency: order.currency,
    subtotal: order.subtotal,
    discount: order.discount,
    couponCode: order.coupon?.code ?? null,
    shippingMethod: order.shippingMethod?.name,
    shippingCharge: order.shippingCharge,
    vat: order.vat ?? null,
    grandTotal: order.grandTotal,
    paymentMethod: order.paymentMethod,
    paymentStatus: order.paymentStatus,
    payments,
  };
};

const esc = (v: unknown): string =>
  String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Invoice label for the order's VAT, or null when there is none. */
export const vatLabel = (vat: unknown): string | null => {
  const v = vat as { rate?: number; included?: boolean; amount?: number } | null | undefined;
  if (!v || !v.rate || !v.amount) return null;
  return v.included ? `VAT ${v.rate}% (included)` : `VAT ${v.rate}%`;
};

const vatRow = (inv: Record<string, unknown>, money: (n: unknown) => string): string => {
  const label = vatLabel(inv.vat);
  return label
    ? `<tr><td class="r">${esc(label)}</td><td class="r">${money((inv.vat as { amount: number }).amount)}</td></tr>\n`
    : '';
};

/** Printable HTML rendering of buildInvoice() output. */
export const renderInvoiceHtml = (inv: Record<string, unknown>): string => {
  const items = inv.items as Array<Record<string, unknown>>;
  const ship = inv.shippingAddress as Record<string, unknown>;
  const seller = inv.seller as Record<string, unknown>;
  const cur = esc(inv.currency);
  const money = (n: unknown) => `${cur} ${Number(n).toFixed(2)}`;
  const rows = items
    .map(
      (i) =>
        `<tr><td>${esc(i.productName)}<br><small>${esc(i.sku)}</small></td><td>${esc(i.quantity)}</td><td>${money(i.unitPrice)}</td><td>${money(i.lineTotal)}</td></tr>`
    )
    .join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(inv.invoiceNumber)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:800px;margin:24px auto;color:#222}table{width:100%;border-collapse:collapse}td,th{padding:8px;border-bottom:1px solid #ddd;text-align:left}.r{text-align:right}h1{margin:0}</style></head><body>
<h1>${esc(seller.name)}</h1><p>${esc(seller.address)} ${esc(seller.phone)} ${esc(seller.email)}</p>
<h2>Invoice ${esc(inv.invoiceNumber)}</h2>
<p>Order: ${esc(inv.orderNumber)}<br>Date: ${esc(new Date(inv.issuedAt as string).toISOString().slice(0, 10))}<br>Payment: ${esc(inv.paymentMethod)} (${esc(inv.paymentStatus)})</p>
<p><strong>Ship to:</strong><br>${esc(ship.fullName)}, ${esc(ship.phone)}<br>${esc(ship.addressLine1)} ${esc(ship.addressLine2)}<br>${esc(ship.area)} ${esc(ship.city)} ${esc(ship.postalCode)}</p>
<table><thead><tr><th>Item</th><th>Qty</th><th>Unit</th><th>Total</th></tr></thead><tbody>${rows}</tbody></table>
<table><tr><td class="r">Subtotal</td><td class="r">${money(inv.subtotal)}</td></tr>
<tr><td class="r">Discount${inv.couponCode ? ` (${esc(inv.couponCode)})` : ''}</td><td class="r">-${money(inv.discount)}</td></tr>
<tr><td class="r">Shipping (${esc(inv.shippingMethod)})</td><td class="r">${money(inv.shippingCharge)}</td></tr>
${vatRow(inv, money)}<tr><td class="r"><strong>Grand total</strong></td><td class="r"><strong>${money(inv.grandTotal)}</strong></td></tr></table>
</body></html>`;
};
