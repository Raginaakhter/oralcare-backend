import { Request, Response } from 'express';
import { asyncHandler } from '../utils/asyncHandler';
import { AppError } from '../utils/AppError';
import { asString, asPositiveInt, asEnumList, requireObjectIdParam } from '../utils/query';
import { ORDER_STATUSES } from '../config/order.config';
import { can } from '../middlewares/permissions';
import * as orders from '../services/order.service';
import * as returns from '../services/return.service';
import * as cart from '../services/cart.service';
import { buildQuote } from '../services/pricing.service';

const uid = (req: Request): string => req.user!.id;

const idempotencyKey = (req: Request): string | undefined => {
  const raw = req.get('Idempotency-Key');
  if (raw === undefined) return undefined;
  const key = raw.trim();
  if (!/^[A-Za-z0-9_\-:.]{8,100}$/.test(key)) {
    throw new AppError('Idempotency-Key must be 8-100 characters [A-Za-z0-9_-:.]', 400);
  }
  return key;
};

const placed = (res: Response, result: { order: Parameters<typeof orders.toCustomerOrder>[0]; duplicate: boolean }) =>
  res.status(result.duplicate ? 200 : 201).json({
    success: true,
    message: result.duplicate ? 'Duplicate submission: returning the existing order' : 'Order placed',
    duplicate: result.duplicate,
    data: orders.toCustomerOrder(result.order),
  });

// ---- Cart ----
export const getCart = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await cart.getCart(uid(req)) });
});
export const addCartItem = asyncHandler(async (req, res) => {
  res.status(201).json({ success: true, message: 'Added to cart', data: await cart.addCartItem(uid(req), req.body) });
});
export const updateCartItem = asyncHandler(async (req, res) => {
  const itemId = requireObjectIdParam(req.params.itemId, 'cart item id');
  res.json({ success: true, message: 'Cart updated', data: await cart.updateCartItem(uid(req), itemId, req.body.quantity) });
});
export const removeCartItem = asyncHandler(async (req, res) => {
  const itemId = requireObjectIdParam(req.params.itemId, 'cart item id');
  res.json({ success: true, message: 'Item removed', data: await cart.removeCartItem(uid(req), itemId) });
});
export const clearCart = asyncHandler(async (req, res) => {
  await cart.clearCart(uid(req));
  res.json({ success: true, message: 'Cart cleared' });
});

// ---- Coupon validation (customer) ----
export const validateCoupon = asyncHandler(async (req, res) => {
  const { code, source, items } = req.body;
  const lineInputs = source === 'cart' ? cart.cartToLineInputs((await cart.getOrCreateCart(uid(req)))) : items ?? [];
  if (!lineInputs.length) throw new AppError(source === 'cart' ? 'Cart is empty' : 'items are required', 400);
  const quote = await buildQuote({ userId: uid(req), items: lineInputs, couponCode: code, strict: false });
  if (quote.couponError || !quote.coupon) throw new AppError(quote.couponError ?? 'Invalid coupon', 400);
  res.json({
    success: true,
    message: 'Coupon applied',
    data: {
      code: quote.coupon.code,
      discountAmount: quote.couponDiscount,
      subtotal: quote.subtotal,
      // Includes automatic offers / combos as well as the coupon.
      totalAfterDiscount: quote.subtotal - quote.discount,
    },
  });
});

// ---- Orders ----
export const checkout = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await orders.checkout(uid(req), req.body) });
});

export const placeOrder = asyncHandler(async (req, res) => {
  placed(res, await orders.placeOrder(uid(req), { ...req.body, source: 'cart' }, idempotencyKey(req)));
});

export const buyNow = asyncHandler(async (req, res) => {
  const { productId, variationId, quantity, ...rest } = req.body;
  placed(
    res,
    await orders.placeOrder(
      uid(req),
      { ...rest, source: 'buy_now', items: [{ productId, variationId: variationId ?? null, quantity }] },
      idempotencyKey(req)
    )
  );
});

export const myOrders = asyncHandler(async (req, res) => {
  const data = await orders.listMyOrders(uid(req), {
    status: asEnumList(req.query.status, ORDER_STATUSES, 'status'),
    page: asPositiveInt(req.query.page, 1),
    limit: asPositiveInt(req.query.limit, 10),
  });
  res.json({ success: true, data });
});

export const myOrderStats = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await orders.getMyOrderStats(uid(req)) });
});

export const getMyOrder = asyncHandler(async (req, res) => {
  const order = await orders.findOwnOrder(uid(req), requireObjectIdParam(req.params.id, 'order id'));
  res.json({ success: true, data: orders.toCustomerOrder(order) });
});

export const getMyOrderByNumber = asyncHandler(async (req, res) => {
  const num = asString(req.params.orderNumber);
  if (!num) throw new AppError('Order number required', 400);
  res.json({ success: true, data: orders.toCustomerOrder(await orders.findOwnOrderByNumber(uid(req), num)) });
});

export const trackOrder = asyncHandler(async (req, res) => {
  const num = asString(req.params.orderNumber);
  if (!num) throw new AppError('Order number required', 400);
  const data = await orders.trackOrder(num, {
    userId: req.user?.id,
    isStaff: can(req, 'orders:read'),
    phone: asString(req.query.phone),
  });
  res.json({ success: true, data });
});

export const statusHistory = asyncHandler(async (req, res) => {
  const order = await orders.findOwnOrder(uid(req), requireObjectIdParam(req.params.id, 'order id'));
  res.json({ success: true, data: await orders.getStatusHistory(order._id, 'customer') });
});

export const invoice = asyncHandler(async (req, res) => {
  const order = await orders.findOwnOrder(uid(req), requireObjectIdParam(req.params.id, 'order id'));
  const inv = await orders.buildInvoice(order);
  if (req.query.format === 'html') {
    res.type('html').send(orders.renderInvoiceHtml(inv));
    return;
  }
  res.json({ success: true, data: inv });
});

export const summary = asyncHandler(async (req, res) => {
  const order = await orders.findOwnOrder(uid(req), requireObjectIdParam(req.params.id, 'order id'));
  res.json({ success: true, data: orders.getOrderSummary(order) });
});

export const cancel = asyncHandler(async (req, res) => {
  const order = await orders.cancelMyOrder(uid(req), requireObjectIdParam(req.params.id, 'order id'), req.body.reason);
  res.json({ success: true, message: 'Order cancelled', data: orders.toCustomerOrder(order) });
});

export const cancelRequest = asyncHandler(async (req, res) => {
  const order = await orders.requestCancellation(uid(req), requireObjectIdParam(req.params.id, 'order id'), req.body.reason);
  res.status(201).json({ success: true, message: 'Cancellation request submitted', data: orders.toCustomerOrder(order) });
});

export const reorder = asyncHandler(async (req, res) => {
  const data = await orders.reorder(uid(req), requireObjectIdParam(req.params.id, 'order id'));
  res.json({
    success: true,
    message: data.skipped.length ? 'Some items could not be added to your cart' : 'Items added to your cart',
    data,
  });
});

export const createReturn = asyncHandler(async (req, res) => {
  const ret = await returns.createReturn(uid(req), requireObjectIdParam(req.params.id, 'order id'), req.body);
  res.status(201).json({ success: true, message: 'Return request submitted', data: ret });
});
