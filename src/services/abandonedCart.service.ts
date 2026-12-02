import { PipelineStage, Types } from 'mongoose';
import { Cart } from '../models/cart.model';
import { Product } from '../models/product.model';
import { Order } from '../models/order.model';
import { ENV } from '../config/env';
import { AppError } from '../utils/AppError';
import { escapeRegex } from '../utils/escapeRegex';
import { roundMoney } from '../utils/orderNumbers';
import { pageParams, paginated } from '../utils/query';
import { sendEmail, renderEmailLayout } from './mailer.service';
import { notify } from './notification.service';

export const CART_STATES = ['open', 'reminded', 'recovered', 'lost'] as const;
export type CartState = (typeof CART_STATES)[number];

/** Carts untouched this long are written off as lost. */
const LOST_AFTER_DAYS = 7;
/** Minimum gap between two reminders for the same cart. */
const REMIND_COOLDOWN_HOURS = 12;

const idleCutoff = () => new Date(Date.now() - ENV.ABANDONED_CART_MINUTES * 60_000);
const lostCutoff = () => new Date(Date.now() - LOST_AFTER_DAYS * 86_400_000);

const stateMatch = (state: CartState): Record<string, unknown> => {
  const active = { 'items.0': { $exists: true }, updatedAt: { $lte: idleCutoff() } };
  switch (state) {
    case 'recovered':
      return { 'items.0': { $exists: false }, 'recovered.at': { $ne: null } };
    case 'lost':
      return { ...active, updatedAt: { $lte: lostCutoff() } };
    case 'reminded':
      return { ...active, updatedAt: { $lte: idleCutoff(), $gt: lostCutoff() }, 'abandonment.remindersSent': { $gt: 0 } };
    default:
      return {
        ...active,
        updatedAt: { $lte: idleCutoff(), $gt: lostCutoff() },
        $or: [{ 'abandonment.remindersSent': { $in: [0, null] } }, { abandonment: null }],
      };
  }
};

const stateOf = (c: { items: unknown[]; updatedAt: Date; abandonment?: { remindersSent?: number } | null; recovered?: { at?: Date } | null }): CartState => {
  if (!c.items.length) return 'recovered';
  if (c.updatedAt <= lostCutoff()) return 'lost';
  return (c.abandonment?.remindersSent ?? 0) > 0 ? 'reminded' : 'open';
};

const effective = (p: { salePrice?: number | null; regularPrice: number }) =>
  typeof p.salePrice === 'number' && p.salePrice > 0 ? p.salePrice : p.regularPrice;

interface RawCart {
  _id: Types.ObjectId;
  user: Types.ObjectId;
  items: { product: Types.ObjectId; variationId?: Types.ObjectId | null; quantity: number; addedAt: Date }[];
  abandonment?: { remindersSent: number; lastRemindedAt?: Date | null } | null;
  recovered?: { at: Date; order: Types.ObjectId; value: number } | null;
  updatedAt: Date;
  createdAt: Date;
  u: { _id: Types.ObjectId; fullName: string; email: string; phone?: string }[];
}

/** Cart lines with current product names and prices. */
const withItems = async (carts: RawCart[]) => {
  const productIds = [...new Set(carts.flatMap((c) => c.items.map((i) => i.product.toString())))];
  const orderIds = carts.map((c) => c.recovered?.order).filter(Boolean) as Types.ObjectId[];
  const [products, orders] = await Promise.all([
    Product.find({ _id: { $in: productIds } }).select('productName slug thumbnail regularPrice salePrice variations').lean(),
    Order.find({ _id: { $in: orderIds } }).select('orderNumber grandTotal items.productName items.quantity items.unitPrice').lean(),
  ]);
  const pById = new Map(products.map((p) => [p._id.toString(), p]));
  const oById = new Map(orders.map((o) => [o._id.toString(), o]));
  return carts.map((c) => {
    const user = c.u[0];
    const recoveredOrder = c.recovered?.order ? oById.get(c.recovered.order.toString()) : undefined;
    const items = c.items.length
      ? c.items.map((i) => {
          const p = pById.get(i.product.toString());
          let price = p ? effective(p) : 0;
          if (p && i.variationId) {
            const v = p.variations?.find((x) => x._id?.toString() === i.variationId!.toString());
            if (v?.price && v.price > 0) price = v.price;
          }
          return {
            productId: i.product,
            variationId: i.variationId ?? null,
            name: p?.productName ?? 'Removed product',
            slug: p?.slug,
            thumbnail: p?.thumbnail,
            qty: i.quantity,
            price,
          };
        })
      : (recoveredOrder?.items ?? []).map((i) => ({ name: i.productName, qty: i.quantity, price: i.unitPrice }));
    return {
      id: c._id,
      customerId: c.user,
      customer: user?.fullName ?? 'Deleted user',
      contact: user?.email ?? null,
      phone: user?.phone ?? null,
      items,
      value: roundMoney(items.reduce((s, x) => s + x.qty * x.price, 0)),
      lastActive: c.updatedAt,
      state: stateOf(c),
      reminders: c.abandonment?.remindersSent ?? 0,
      lastRemindedAt: c.abandonment?.lastRemindedAt ?? null,
      recovered: c.recovered?.at
        ? { at: c.recovered.at, orderId: c.recovered.order, orderNumber: recoveredOrder?.orderNumber ?? null, value: c.recovered.value }
        : null,
    };
  });
};

export const listAbandonedCarts = async (q: { state?: CartState; search?: string; page?: number; limit?: number }) => {
  const { page, pageSize, skip } = pageParams(q.page, q.limit);
  const states: CartState[] = q.state ? [q.state] : ['open', 'reminded', 'lost', 'recovered'];
  const match: PipelineStage.Match = { $match: { $or: states.map(stateMatch) } };
  const lookup: PipelineStage[] = [
    { $lookup: { from: 'users', localField: 'user', foreignField: '_id', as: 'u', pipeline: [{ $project: { fullName: 1, email: 1, phone: 1 } }] } },
  ];
  const search: PipelineStage[] = q.search
    ? [
        {
          $match: {
            $or: [
              { 'u.fullName': new RegExp(escapeRegex(q.search), 'i') },
              { 'u.email': new RegExp(escapeRegex(q.search), 'i') },
              { 'u.phone': new RegExp(escapeRegex(q.search), 'i') },
            ],
          },
        },
      ]
    : [];

  const [res] = await Cart.aggregate<{ items: RawCart[]; total: { n: number }[] }>([
    match,
    ...lookup,
    ...search,
    { $sort: { updatedAt: -1 } },
    { $facet: { items: [{ $skip: skip }, { $limit: pageSize }], total: [{ $count: 'n' }] } },
  ]);
  const counts = Object.fromEntries(
    await Promise.all(CART_STATES.map(async (s) => [s, await Cart.countDocuments(stateMatch(s))] as const))
  );
  // Value of carts still waiting, and of carts won back.
  const recoveredValue = await Cart.aggregate<{ v: number }>([
    { $match: stateMatch('recovered') },
    { $group: { _id: null, v: { $sum: '$recovered.value' } } },
  ]);
  return {
    ...paginated(await withItems(res.items), res.total[0]?.n ?? 0, page, pageSize),
    counts,
    recoveredValue: roundMoney(recoveredValue[0]?.v ?? 0),
    idleMinutes: ENV.ABANDONED_CART_MINUTES,
  };
};

/** Emails the customer about their cart (POST /admin/abandoned-carts/:id/remind). */
export const remindAbandonedCart = async (id: string, input: { message?: string }) => {
  const [raw] = await Cart.aggregate<RawCart>([
    { $match: { _id: new Types.ObjectId(id) } },
    { $lookup: { from: 'users', localField: 'user', foreignField: '_id', as: 'u', pipeline: [{ $project: { fullName: 1, email: 1, phone: 1 } }] } },
  ]);
  if (!raw) throw new AppError('Cart not found', 404);
  if (!raw.items.length) throw new AppError('This cart is empty', 409);
  const user = raw.u[0];
  if (!user?.email) throw new AppError('The customer has no email address', 409);
  const last = raw.abandonment?.lastRemindedAt;
  if (last && Date.now() - new Date(last).getTime() < REMIND_COOLDOWN_HOURS * 3_600_000) {
    throw new AppError(`A reminder was already sent in the last ${REMIND_COOLDOWN_HOURS} hours`, 429);
  }

  const [view] = await withItems([raw]);
  const lines = view.items.map((i) => `• ${i.qty} × ${i.name} — ${ENV.CURRENCY} ${(i.qty * i.price).toFixed(2)}`).join('\n');
  const subject = `You left something in your cart`;
  const text = `Hi ${user.fullName},\n\n${input.message ?? 'Your cart is still waiting for you:'}\n\n${lines}\n\nTotal: ${ENV.CURRENCY} ${view.value.toFixed(2)}\n\nComplete your order: ${ENV.CLIENT_URL}/cart`;
  const delivered = await sendEmail({ to: user.email, subject: `${ENV.STORE_NAME}: ${subject}`, text, html: renderEmailLayout(subject, text) });
  if (!delivered) throw new AppError('The reminder email could not be sent', 502);
  await notify({
    userId: raw.user,
    type: 'cart_reminder',
    title: subject,
    message: `${view.items.length} item(s) are waiting in your cart.`,
  });

  // Keep updatedAt (= the customer's last activity) untouched.
  await Cart.updateOne(
    { _id: raw._id },
    { $inc: { 'abandonment.remindersSent': 1 }, $set: { 'abandonment.lastRemindedAt': new Date() } },
    { timestamps: false }
  );
  return { ...view, reminders: view.reminders + 1, lastRemindedAt: new Date(), state: view.state === 'lost' ? 'lost' : 'reminded' };
};
