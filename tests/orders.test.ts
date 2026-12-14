import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import request from 'supertest';
import app from '../src/app';
import { connectDB, disconnectDB } from '../src/config/db';
import { Order } from '../src/models/order.model';
import { Payment } from '../src/models/payment.model';
import { Coupon } from '../src/models/coupon.model';
import { Cart } from '../src/models/cart.model';
import { Notification } from '../src/models/notification.model';
import { Refund } from '../src/models/refund.model';
import { InventoryHistory } from '../src/models/inventoryHistory.model';
import { OrderStatusHistory } from '../src/models/orderStatusHistory.model';
import { Product } from '../src/models/product.model';
import { buildMockPayload } from '../src/services/payments/mock.gateway';
import { dedupeClock } from '../src/services/order.service';
import { _resetNotificationMailboxForTests, sentNotificationEmails } from '../src/services/mailer.service';
import {
  initOrderModels,
  clearOrderModels,
  seedUser,
  seedProduct,
  orderBody,
  addToCart,
  buyNow,
  setStatus,
  deliverOrder,
  stockOf,
  uniqueKey,
  ADDRESS,
  TestUser,
} from './orderHelpers';

const api = '/api/v1';

beforeAll(async () => {
  await connectDB();
  await initOrderModels();
});
afterAll(async () => {
  await disconnectDB();
});
beforeEach(async () => {
  await clearOrderModels();
  _resetNotificationMailboxForTests();
});

describe('Cart & order placement', () => {
  it('places a COD order from the cart with server-side totals, reserves stock and clears the cart', async () => {
    const customer = await seedUser();
    const product = await seedProduct({ stockQuantity: 10 });
    await addToCart(customer, product._id.toString(), 2);

    const res = await request(app)
      .post(`${api}/orders`)
      // Client-supplied prices must be ignored (stripped by validation).
      .set(customer.auth)
      .send({ ...orderBody(), grandTotal: 1, subtotal: 1 });

    expect(res.status).toBe(201);
    const o = res.body.data;
    expect(o.orderNumber).toMatch(/^OC-\d{6}-\d{4}$/);
    expect(o.status).toBe('pending');
    expect(o.subtotal).toBe(16); // salePrice 8 × 2
    expect(o.shippingCharge).toBe(60);
    expect(o.grandTotal).toBe(76);
    expect(o.items[0].productName).toBe(product.productName);
    expect(o.shippingAddress.phone).toBe('01712345678');
    expect(o.idempotencyKey).toBeUndefined();

    expect(await stockOf(product._id)).toBe(8);
    expect((await Cart.findOne({ user: customer.id }))!.items).toHaveLength(0);
    expect(await Payment.countDocuments({ order: o._id, method: 'cod', status: 'unpaid' })).toBe(1);
    expect(await InventoryHistory.countDocuments({ orderId: o._id, type: 'sale', change: -2 })).toBe(1);
    expect(await OrderStatusHistory.countDocuments({ order: o._id, toStatus: 'pending' })).toBe(1);
    expect(await Notification.countDocuments({ user: customer.id, type: 'order_placed' })).toBe(1);
    expect(sentNotificationEmails.some((e) => e.subject.includes('Order placed'))).toBe(true);
  });

  it('rejects an empty cart', async () => {
    const customer = await seedUser();
    const res = await request(app).post(`${api}/orders`).set(customer.auth).send(orderBody());
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Cart is empty');
  });

  it('rejects invalid products (unknown id, malformed id, unpublished)', async () => {
    const customer = await seedUser();
    const unknown = await buyNow(customer, '674000000000000000000000');
    expect(unknown.status).toBe(400);
    expect(unknown.body.details[0].code).toBe('not_found');

    const malformed = await buyNow(customer, 'not-an-id');
    expect(malformed.status).toBe(400);
    expect(malformed.body.message).toBe('Validation failed');

    const hidden = await seedProduct({ isPublished: false });
    const unpublished = await buyNow(customer, hidden._id.toString());
    expect(unpublished.status).toBe(400);
    expect(unpublished.body.details[0].code).toBe('unavailable');
  });

  it('rejects insufficient stock without touching inventory', async () => {
    const customer = await seedUser();
    const product = await seedProduct({ stockQuantity: 2 });
    const res = await buyNow(customer, product._id.toString(), 3);
    expect(res.status).toBe(409);
    expect(res.body.details[0]).toMatchObject({ code: 'insufficient_stock', availableStock: 2 });
    expect(await stockOf(product._id)).toBe(2);
    expect(await Order.countDocuments()).toBe(0);
  });

  it('handles variable products: requires a variation and decrements variation stock', async () => {
    const customer = await seedUser();
    const product = await seedProduct({
      productType: 'variable',
      variations: [{ sku: 'TB-L', attributes: { size: 'L' }, price: 12, stockQuantity: 3 }],
    });
    const variationId = product.variations[0]._id!.toString();

    const missing = await buyNow(customer, product._id.toString(), 1);
    expect(missing.status).toBe(400);
    expect(missing.body.details[0].code).toBe('variation_required');

    const ok = await buyNow(customer, product._id.toString(), 2, { variationId });
    expect(ok.status).toBe(201);
    expect(ok.body.data.items[0]).toMatchObject({ unitPrice: 12, sku: 'TB-L', variationAttributes: { size: 'L' } });
    const fresh = await Product.findById(product._id);
    expect(fresh!.variations[0].stockQuantity).toBe(1);
  });

  it('checkout preview reports issues and totals without writing anything', async () => {
    const customer = await seedUser();
    const product = await seedProduct({ stockQuantity: 1 });
    await addToCart(customer, product._id.toString(), 1);
    await Product.updateOne({ _id: product._id }, { stockQuantity: 0 });

    const res = await request(app).post(`${api}/orders/checkout`).set(customer.auth).send({ source: 'cart', shippingMethod: 'outside_dhaka' });
    expect(res.status).toBe(200);
    expect(res.body.data.canPlaceOrder).toBe(false);
    expect(res.body.data.issues[0].code).toBe('insufficient_stock');
    expect(res.body.data.shippingMethods.length).toBeGreaterThan(0);
    expect(await Order.countDocuments()).toBe(0);
  });
});

describe('Coupons', () => {
  it('applies a valid coupon, counts usage, and rejects invalid / exhausted coupons', async () => {
    const admin = await seedUser('admin');
    const customer = await seedUser();
    const product = await seedProduct({ salePrice: undefined, regularPrice: 100 });

    const create = await request(app)
      .post(`${api}/admin/coupons`)
      .set(admin.auth)
      .send({ code: 'save10', discountType: 'percentage', discountValue: 10, usageLimitPerUser: 1 });
    expect(create.status).toBe(201);
    expect(create.body.data.code).toBe('SAVE10');

    const bad = await buyNow(customer, product._id.toString(), 1, { couponCode: 'NOPE' });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toMatch(/Invalid coupon/);

    const ok = await buyNow(customer, product._id.toString(), 2, { couponCode: 'save10' });
    expect(ok.status).toBe(201);
    expect(ok.body.data.discount).toBe(20);
    expect(ok.body.data.grandTotal).toBe(240); // 200 - 20 + 60
    expect((await Coupon.findOne({ code: 'SAVE10' }))!.usedCount).toBe(1);

    const again = await buyNow(customer, product._id.toString(), 1, { couponCode: 'SAVE10' });
    expect(again.status).toBe(400);
    expect(again.body.message).toMatch(/already used/);

    await Coupon.create({ code: 'OLD', discountType: 'fixed', discountValue: 5, expiresAt: new Date(Date.now() - 1000) });
    const expired = await buyNow(customer, product._id.toString(), 1, { couponCode: 'OLD' });
    expect(expired.status).toBe(400);
    expect(expired.body.message).toMatch(/expired/);
  });

  it('only admins manage coupons', async () => {
    const manager = await seedUser('manager');
    const res = await request(app).post(`${api}/admin/coupons`).set(manager.auth).send({ code: 'X1X', discountType: 'fixed', discountValue: 1 });
    expect(res.status).toBe(403);
  });
});

describe('Duplicate & concurrent submissions', () => {
  it('returns the original order for a repeated Idempotency-Key', async () => {
    const customer = await seedUser();
    const product = await seedProduct({ stockQuantity: 5 });
    const key = uniqueKey();

    const first = await buyNow(customer, product._id.toString(), 1, {}, key);
    const second = await buyNow(customer, product._id.toString(), 1, {}, key);
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.duplicate).toBe(true);
    expect(second.body.data._id).toBe(first.body.data._id);
    expect(await Order.countDocuments()).toBe(1);
    expect(await stockOf(product._id)).toBe(4);
  });

  it('de-duplicates identical submissions without a key', async () => {
    const customer = await seedUser();
    const product = await seedProduct({ stockQuantity: 5 });
    const body = orderBody({ productId: product._id.toString(), quantity: 1 });
    const a = await request(app).post(`${api}/orders/buy-now`).set(customer.auth).send(body);
    const b = await request(app).post(`${api}/orders/buy-now`).set(customer.auth).send(body);
    expect(a.status).toBe(201);
    expect(b.body.duplicate).toBe(true);
    expect(await Order.countDocuments()).toBe(1);
  });

  it('de-duplicates a double-click that straddles a time-bucket boundary', async () => {
    const customer = await seedUser();
    const product = await seedProduct({ stockQuantity: 5 });
    const body = orderBody({ productId: product._id.toString(), quantity: 1 });
    const boundary = Math.ceil(Date.now() / 30_000) * 30_000;
    const clock = vi.spyOn(dedupeClock, 'now');
    try {
      clock.mockReturnValue(boundary - 1);
      const a = await request(app).post(`${api}/orders/buy-now`).set(customer.auth).send(body);
      clock.mockReturnValue(boundary + 1);
      const b = await request(app).post(`${api}/orders/buy-now`).set(customer.auth).send(body);
      expect(a.status).toBe(201);
      expect(b.status).toBe(200);
      expect(b.body.duplicate).toBe(true);
    } finally {
      clock.mockRestore();
    }
    expect(await Order.countDocuments()).toBe(1);
    expect(await stockOf(product._id)).toBe(4);
  });

  it('never oversells under concurrent orders', async () => {
    const product = await seedProduct({ stockQuantity: 3 });
    const customers = await Promise.all(Array.from({ length: 6 }, () => seedUser()));

    const results = await Promise.all(customers.map((c) => buyNow(c, product._id.toString(), 1)));
    const statuses = results.map((r) => r.status).sort();

    expect(statuses.filter((s) => s === 201)).toHaveLength(3);
    expect(statuses.filter((s) => s === 409)).toHaveLength(3);
    expect(await stockOf(product._id)).toBe(0);
    expect(await Order.countDocuments()).toBe(3);
  });
});

describe('Online payments', () => {
  const placeOnline = async (customer: TestUser) => {
    const product = await seedProduct({ stockQuantity: 5 });
    const res = await buyNow(customer, product._id.toString(), 1, { paymentMethod: 'online' });
    expect(res.status).toBe(201);
    return { order: res.body.data, product };
  };

  it('handles failure, retry, success, replays and tampered callbacks', async () => {
    const customer = await seedUser();
    const { order } = await placeOnline(customer);

    const init = await request(app).post(`${api}/payments/initialize`).set(customer.auth).send({ orderId: order._id });
    expect(init.status).toBe(201);
    expect(init.body.data.redirectUrl).toContain('/payments/mock/checkout/');
    const tx = init.body.data.transactionId;

    // Reuses the open attempt.
    const again = await request(app).post(`${api}/payments/initialize`).set(customer.auth).send({ orderId: order._id });
    expect(again.status).toBe(200);
    expect(again.body.data.transactionId).toBe(tx);

    const tampered = { ...buildMockPayload(tx, 'success', order.grandTotal), signature: 'deadbeef' };
    expect((await request(app).post(`${api}/payments/callback/mock/success`).send(tampered)).status).toBe(400);

    const fail = await request(app).post(`${api}/payments/callback/mock/failure`).send(buildMockPayload(tx, 'failed', order.grandTotal));
    expect(fail.body.data.outcome).toBe('failed');
    expect((await Order.findById(order._id))!.paymentStatus).toBe('failed');
    expect((await Order.findById(order._id))!.status).toBe('pending');

    // Retry creates a new attempt, which succeeds via the customer-side verify endpoint.
    const retry = await request(app).post(`${api}/payments/initialize`).set(customer.auth).send({ orderId: order._id });
    expect(retry.status).toBe(201);
    const tx2 = retry.body.data.transactionId;
    expect(tx2).not.toBe(tx);
    const ok = await request(app)
      .post(`${api}/payments/verify`)
      .set(customer.auth)
      .send({ provider: 'mock', payload: buildMockPayload(tx2, 'success', order.grandTotal) });
    expect(ok.status).toBe(200);
    expect(ok.body.data.outcome).toBe('paid');

    // IPN replay is a no-op.
    const replay = await request(app).post(`${api}/payments/callback/mock/ipn`).send(buildMockPayload(tx2, 'success', order.grandTotal));
    expect(replay.body.data.outcome).toBe('already_processed');

    const details = await request(app).get(`${api}/payments/${order._id}`).set(customer.auth);
    expect(details.body.data.paymentStatus).toBe('paid');
    expect(details.body.data.payments).toHaveLength(2);
    const txs = await request(app).get(`${api}/payments/${order._id}/transactions`).set(customer.auth);
    expect(txs.body.data.map((t: { type: string }) => t.type)).toEqual(
      expect.arrayContaining(['initiate', 'callback', 'payment_failed', 'verify', 'payment_success'])
    );
    expect(await Notification.countDocuments({ type: 'payment_failed' })).toBe(1);
    expect(await Notification.countDocuments({ type: 'payment_received' })).toBe(1);
  });

  it('rejects amount mismatches and blocks confirming unpaid online orders', async () => {
    const admin = await seedUser('admin');
    const customer = await seedUser();
    const { order } = await placeOnline(customer);

    const confirm = await request(app).patch(`${api}/admin/orders/${order._id}/confirm`).set(admin.auth).send({});
    expect(confirm.status).toBe(409);

    const init = await request(app).post(`${api}/payments/initialize`).set(customer.auth).send({ orderId: order._id });
    const res = await request(app)
      .post(`${api}/payments/callback/mock/success`)
      .send(buildMockPayload(init.body.data.transactionId, 'success', 1));
    expect(res.body.data.outcome).toBe('failed');
    expect((await Payment.findOne({ transactionId: init.body.data.transactionId }))!.failureReason).toMatch(/Amount mismatch/);
  });

  it('creates a pending refund when a paid order is cancelled, and fails stale unpaid orders', async () => {
    const admin = await seedUser('admin');
    const customer = await seedUser();
    const { order, product } = await placeOnline(customer);
    const init = await request(app).post(`${api}/payments/initialize`).set(customer.auth).send({ orderId: order._id });
    await request(app).post(`${api}/payments/callback/mock/success`).send(buildMockPayload(init.body.data.transactionId, 'success', order.grandTotal));

    const cancel = await request(app).patch(`${api}/orders/${order._id}/cancel`).set(customer.auth).send({ reason: 'Changed my mind' });
    expect(cancel.status).toBe(200);
    expect(await stockOf(product._id)).toBe(5);
    const refund = await Refund.findOne({ order: order._id });
    expect(refund).toMatchObject({ status: 'pending', amount: order.grandTotal, method: 'original_payment' });

    // Stale unpaid online order gets expired and its stock released.
    const { order: stale, product: p2 } = await placeOnline(customer);
    // createdAt is immutable through Mongoose; backdate via the raw collection.
    await Order.collection.updateOne(
      { _id: new (await import('mongoose')).Types.ObjectId(String(stale._id)) },
      { $set: { createdAt: new Date(Date.now() - 2 * 3600_000) } }
    );
    const exp = await request(app).post(`${api}/admin/orders/expire-unpaid?olderThanMinutes=60`).set(admin.auth);
    expect(exp.body.data.expired).toBe(1);
    expect((await Order.findById(stale._id))!.status).toBe('failed');
    expect(await stockOf(p2._id)).toBe(5);
  });
});

describe('Admin order lifecycle', () => {
  it('walks an order to delivered with validated transitions, courier, tracking and COD collection', async () => {
    const admin = await seedUser('admin');
    const customer = await seedUser();
    const product = await seedProduct();
    const placed = await buyNow(customer, product._id.toString(), 1);
    const id = placed.body.data._id;

    expect((await setStatus(admin, id, 'delivered')).status).toBe(409); // pending → delivered illegal
    expect((await setStatus(admin, id, 'shipped')).status).toBe(400); // removed status
    expect((await setStatus(admin, id, 'refunded')).status).toBe(400); // refunds flow only

    expect((await request(app).patch(`${api}/admin/orders/${id}/confirm`).set(admin.auth).send({ note: 'Phone verified' })).status).toBe(200);
    expect((await setStatus(admin, id, 'processing')).status).toBe(200);

    const courier = await request(app).post(`${api}/admin/orders/${id}/courier`).set(admin.auth).send({ provider: 'steadfast', courierName: 'Steadfast' });
    expect(courier.status).toBe(200);
    const tracking = await request(app).patch(`${api}/admin/orders/${id}/tracking`).set(admin.auth).send({ trackingNumber: 'SF123456' });
    expect(tracking.status).toBe(200);

    // Courier progress lives on the shipment; the order stays "processing".
    const pickup = await request(app).post(`${api}/admin/orders/${id}/shipment/events`).set(admin.auth).send({ status: 'picked_up' });
    expect(pickup.status).toBe(201);
    expect(pickup.body.data.orderStatusChanged).toBeNull();
    expect(pickup.body.data.order.status).toBe('processing');
    expect(pickup.body.data.order.shippedAt).toBeTruthy();
    const ofd = await request(app).post(`${api}/admin/orders/${id}/shipment/events`).set(admin.auth).send({ status: 'out_for_delivery', location: 'Dhanmondi hub' });
    expect(ofd.status).toBe(201);
    expect(ofd.body.data.orderStatusChanged).toBeNull();
    expect((await setStatus(admin, id, 'delivered')).status).toBe(200);

    const details = await request(app).get(`${api}/admin/orders/${id}`).set(admin.auth);
    expect(details.body.data.order.status).toBe('delivered');
    expect(details.body.data.order.paymentStatus).toBe('paid'); // COD collected
    expect(details.body.data.payments[0].status).toBe('paid');
    expect(details.body.data.statusHistory.map((h: { toStatus: string }) => h.toStatus)).toEqual([
      'pending', 'confirmed', 'processing', 'delivered',
    ]);
    expect(details.body.data.statusHistory[1].changedBy.email).toBeDefined();
    expect(details.body.data.shipment.events.length).toBeGreaterThanOrEqual(4);

    expect((await setStatus(admin, id, 'processing')).status).toBe(409);

    // order_shipped is sent once, on courier pickup (out_for_delivery does not repeat it).
    for (const t of ['order_confirmed', 'order_processing', 'order_shipped', 'order_delivered'] as const) {
      expect(await Notification.countDocuments({ user: customer.id, type: t })).toBe(1);
    }

    const track = await request(app).get(`${api}/orders/track/${placed.body.data.orderNumber}?phone=+8801712345678`);
    expect(track.status).toBe(200);
    expect(track.body.data.shipment.trackingNumber).toBe('SF123456');
    expect(track.body.data.timeline.map((t: { status: string }) => t.status)).toContain('delivered');
  });

  it('supports notes, info/shipping updates, search, filters and analytics', async () => {
    const manager = await seedUser('manager');
    const customer = await seedUser();
    const product = await seedProduct({ stockQuantity: 50 });
    const a = await buyNow(customer, product._id.toString(), 1);
    await buyNow(customer, product._id.toString(), 2, { shippingAddress: { ...ADDRESS, fullName: 'Karim Mia', phone: '01811111111' } });
    const id = a.body.data._id;

    const internal = await request(app).post(`${api}/admin/orders/${id}/notes`).set(manager.auth).send({ note: 'Fragile', visibility: 'internal' });
    expect(internal.status).toBe(201);
    await request(app).post(`${api}/admin/orders/${id}/notes`).set(manager.auth).send({ note: 'Packed with care', visibility: 'customer' });
    const mine = await request(app).get(`${api}/orders/${id}`).set(customer.auth);
    expect(mine.body.data.notes.map((n: { note: string }) => n.note)).toEqual(['Packed with care']);
    expect(await Notification.countDocuments({ type: 'order_note' })).toBe(1);

    const ship = await request(app).patch(`${api}/admin/orders/${id}/shipping`).set(manager.auth).send({ shippingMethod: 'outside_dhaka' });
    expect(ship.status).toBe(200);
    expect(ship.body.data.grandTotal).toBe(8 + 120);
    expect((await Payment.findOne({ order: id }))!.amount).toBe(128);

    const info = await request(app).patch(`${api}/admin/orders/${id}`).set(manager.auth).send({ customerNote: 'Call before delivery' });
    expect(info.status).toBe(200);

    const byName = await request(app).get(`${api}/admin/orders?customerName=karim`).set(manager.auth);
    expect(byName.body.data.total).toBe(1);
    const byPhone = await request(app).get(`${api}/admin/orders?search=01811`).set(manager.auth);
    expect(byPhone.body.data.total).toBe(1);
    const byNumber = await request(app).get(`${api}/admin/orders?orderNumber=${a.body.data.orderNumber}`).set(manager.auth);
    expect(byNumber.body.data.items[0]._id).toBe(id);
    const byProduct = await request(app).get(`${api}/admin/orders?product=${product._id}&status=pending&paymentStatus=unpaid&sort=total-desc&limit=1`).set(manager.auth);
    expect(byProduct.body.data).toMatchObject({ total: 2, pageSize: 1, totalPages: 2 });
    const range = await request(app).get(`${api}/admin/orders?from=2000-01-01&to=2000-01-02`).set(manager.auth);
    expect(range.body.data.total).toBe(0);
    const badStatus = await request(app).get(`${api}/admin/orders?status=bogus`).set(manager.auth);
    expect(badStatus.status).toBe(400);

    const stats = await request(app).get(`${api}/admin/orders/analytics`).set(manager.auth);
    expect(stats.status).toBe(200);
    expect(stats.body.data.totals.orders).toBe(2);
    expect(stats.body.data.byStatus.pending).toBe(2);
    expect(stats.body.data.topProducts[0].quantity).toBe(3);
  });
});

describe('Cancellation', () => {
  it('lets customers cancel early orders and restores stock + coupon usage', async () => {
    const customer = await seedUser();
    const product = await seedProduct({ stockQuantity: 5 });
    await Coupon.create({ code: 'FIVE', discountType: 'fixed', discountValue: 5, usageLimit: 1 });
    const placed = await buyNow(customer, product._id.toString(), 2, { couponCode: 'FIVE' });
    expect(placed.status).toBe(201);
    expect((await Coupon.findOne({ code: 'FIVE' }))!.usedCount).toBe(1);

    const res = await request(app).patch(`${api}/orders/${placed.body.data._id}/cancel`).set(customer.auth).send({ reason: 'Ordered by mistake' });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('cancelled');
    expect(await stockOf(product._id)).toBe(5);
    expect((await Coupon.findOne({ code: 'FIVE' }))!.usedCount).toBe(0);
    expect(await InventoryHistory.countDocuments({ orderId: placed.body.data._id, type: 'cancellation' })).toBe(1);

    const twice = await request(app).patch(`${api}/orders/${placed.body.data._id}/cancel`).set(customer.auth).send({ reason: 'again' });
    expect(twice.status).toBe(409);
  });

  it('requires a cancellation request once processing, which staff can approve or reject', async () => {
    const admin = await seedUser('admin');
    const customer = await seedUser();
    const product = await seedProduct({ stockQuantity: 5 });
    const id = (await buyNow(customer, product._id.toString(), 1)).body.data._id;
    await request(app).patch(`${api}/admin/orders/${id}/confirm`).set(admin.auth).send({});
    await setStatus(admin, id, 'processing');

    const direct = await request(app).patch(`${api}/orders/${id}/cancel`).set(customer.auth).send({ reason: 'Too slow' });
    expect(direct.status).toBe(409);

    const req1 = await request(app).post(`${api}/orders/${id}/cancel-request`).set(customer.auth).send({ reason: 'Too slow' });
    expect(req1.status).toBe(201);
    const dup = await request(app).post(`${api}/orders/${id}/cancel-request`).set(customer.auth).send({ reason: 'Too slow' });
    expect(dup.status).toBe(409);

    const list = await request(app).get(`${api}/admin/orders/cancellation-requests`).set(admin.auth);
    expect(list.body.data.total).toBe(1);

    const reject = await request(app).patch(`${api}/admin/orders/${id}/cancellation-request`).set(admin.auth).send({ action: 'reject', note: 'Already packed' });
    expect(reject.status).toBe(200);
    expect(reject.body.data.status).toBe('processing');
    expect(await Notification.countDocuments({ type: 'cancellation_rejected' })).toBe(1);

    await request(app).post(`${api}/orders/${id}/cancel-request`).set(customer.auth).send({ reason: 'Please cancel' });
    const approve = await request(app).patch(`${api}/admin/orders/${id}/cancellation-request`).set(admin.auth).send({ action: 'approve' });
    expect(approve.status).toBe(200);
    expect(approve.body.data.status).toBe('cancelled');
    expect(await stockOf(product._id)).toBe(5);
  });
});

describe('Returns & refunds', () => {
  it('runs the full return → restock → refund flow and marks the order refunded', async () => {
    const admin = await seedUser('admin');
    const customer = await seedUser();
    const product = await seedProduct({ stockQuantity: 10 });
    const placed = await buyNow(customer, product._id.toString(), 3);
    const id = placed.body.data._id;
    const itemId = placed.body.data.items[0]._id;

    const early = await request(app).post(`${api}/orders/${id}/return`).set(customer.auth).send({ items: [{ orderItemId: itemId, quantity: 1 }], reason: 'damaged' });
    expect(early.status).toBe(409); // not delivered yet

    await deliverOrder(admin, id);
    expect(await stockOf(product._id)).toBe(7);

    const tooMany = await request(app).post(`${api}/orders/${id}/return`).set(customer.auth).send({ items: [{ orderItemId: itemId, quantity: 4 }], reason: 'damaged' });
    expect(tooMany.status).toBe(400);

    const ret = await request(app)
      .post(`${api}/orders/${id}/return`)
      .set(customer.auth)
      .send({ items: [{ orderItemId: itemId, quantity: 3 }], reason: 'damaged', description: 'Bristles fell out', images: ['/uploads/return/a.jpg'] });
    expect(ret.status).toBe(201);
    expect(ret.body.data.returnNumber).toMatch(/^RT-/);
    expect(ret.body.data.refundAmount).toBe(24);
    const rid = ret.body.data._id;

    const pref = await request(app).post(`${api}/returns/${rid}/refund-request`).set(customer.auth).send({ method: 'bkash', accountDetails: '01712345678' });
    expect(pref.body.data.refundRequested).toBe(true);

    const skip = await request(app).patch(`${api}/admin/returns/${rid}/status`).set(admin.auth).send({ status: 'completed' });
    expect(skip.status).toBe(409);
    expect((await request(app).patch(`${api}/admin/returns/${rid}/status`).set(admin.auth).send({ status: 'approved', note: 'OK' })).status).toBe(200);
    expect((await request(app).patch(`${api}/admin/returns/${rid}/status`).set(admin.auth).send({ status: 'received', restock: true })).status).toBe(200);
    expect(await stockOf(product._id)).toBe(10);
    const done = await request(app).patch(`${api}/admin/returns/${rid}/status`).set(admin.auth).send({ status: 'completed' });
    expect(done.status).toBe(200);
    expect((await Order.findById(id))!.status).toBe('returned');

    // Manager cannot issue refunds.
    const manager = await seedUser('manager');
    expect((await request(app).post(`${api}/admin/refunds`).set(manager.auth).send({ orderId: id, method: 'bkash', reason: 'Return' })).status).toBe(403);

    const tooBig = await request(app).post(`${api}/admin/refunds`).set(admin.auth).send({ orderId: id, returnId: rid, amount: 999, method: 'bkash', reason: 'Return' });
    expect(tooBig.status).toBe(400);

    const refund = await request(app).post(`${api}/admin/refunds`).set(admin.auth).send({ orderId: id, returnId: rid, method: 'bkash', reason: 'Damaged items returned' });
    expect(refund.status).toBe(201);
    expect(refund.body.data).toMatchObject({ amount: 24, status: 'pending' });
    const dupRefund = await request(app).post(`${api}/admin/refunds`).set(admin.auth).send({ orderId: id, returnId: rid, method: 'bkash', reason: 'again' });
    expect(dupRefund.status).toBe(409);

    const complete = await request(app).patch(`${api}/admin/refunds/${refund.body.data._id}/status`).set(admin.auth).send({ status: 'completed', transactionRef: 'BK-998877' });
    expect(complete.status).toBe(200);
    const replay = await request(app).patch(`${api}/admin/refunds/${refund.body.data._id}/status`).set(admin.auth).send({ status: 'completed' });
    expect(replay.status).toBe(409);

    let payment = await Payment.findOne({ order: id });
    expect(payment).toMatchObject({ status: 'partially_refunded', refundedAmount: 24 });

    // Refund the shipping remainder → fully refunded.
    const rest = await request(app).post(`${api}/admin/refunds`).set(admin.auth).send({ orderId: id, method: 'bkash', reason: 'Shipping refund', markCompleted: true });
    expect(rest.status).toBe(201);
    expect(rest.body.data).toMatchObject({ amount: 60, status: 'completed' });
    payment = await Payment.findOne({ order: id });
    expect(payment!.status).toBe('refunded');
    const order = await Order.findById(id);
    expect(order).toMatchObject({ status: 'refunded', paymentStatus: 'refunded' });

    expect(await Notification.countDocuments({ type: 'return_approved' })).toBe(1);
    expect(await Notification.countDocuments({ type: 'refund_processed' })).toBe(2);

    const list = await request(app).get(`${api}/admin/returns?status=completed`).set(admin.auth);
    expect(list.body.data.total).toBe(1);
  });

  it('rejects a return and allows refunds only on captured payments', async () => {
    const admin = await seedUser('admin');
    const customer = await seedUser();
    const product = await seedProduct();
    const placed = await buyNow(customer, product._id.toString(), 1);
    const id = placed.body.data._id;

    const noPayment = await request(app).post(`${api}/admin/refunds`).set(admin.auth).send({ orderId: id, method: 'cash', reason: 'Test' });
    expect(noPayment.status).toBe(409);

    await deliverOrder(admin, id);
    const ret = await request(app).post(`${api}/orders/${id}/return`).set(customer.auth).send({ items: [{ orderItemId: placed.body.data.items[0]._id, quantity: 1 }], reason: 'changed_mind' });
    const rej = await request(app).patch(`${api}/admin/returns/${ret.body.data._id}/status`).set(admin.auth).send({ status: 'rejected', note: 'Opened hygiene product' });
    expect(rej.status).toBe(200);
    expect(await Notification.countDocuments({ type: 'return_rejected' })).toBe(1);
  });
});

describe('Access control & misc', () => {
  it('isolates customers and protects admin endpoints', async () => {
    const owner = await seedUser();
    const other = await seedUser();
    const product = await seedProduct();
    const placed = await buyNow(owner, product._id.toString(), 1);
    const id = placed.body.data._id;
    const num = placed.body.data.orderNumber;

    expect((await request(app).get(`${api}/orders/${id}`)).status).toBe(401);
    expect((await request(app).get(`${api}/orders/${id}`).set(other.auth)).status).toBe(404);
    expect((await request(app).get(`${api}/orders/number/${num}`).set(other.auth)).status).toBe(404);
    expect((await request(app).patch(`${api}/orders/${id}/cancel`).set(other.auth).send({ reason: 'hijack' })).status).toBe(404);
    expect((await request(app).get(`${api}/payments/${id}`).set(other.auth)).status).toBe(404);
    expect((await request(app).get(`${api}/admin/orders`).set(owner.auth)).status).toBe(403);
    expect((await setStatus(owner, id, 'confirmed')).status).toBe(403);
    expect((await request(app).get(`${api}/orders/${id}/x`).set(owner.auth)).status).toBe(404);
    expect((await request(app).get(`${api}/orders/not-an-id`).set(owner.auth)).status).toBe(400);

    // Guest tracking requires the matching phone.
    expect((await request(app).get(`${api}/orders/track/${num}`)).status).toBe(404);
    expect((await request(app).get(`${api}/orders/track/${num}?phone=01999999999`)).status).toBe(404);
    expect((await request(app).get(`${api}/orders/track/${num}?phone=01712345678`)).status).toBe(200);
  });

  it('serves my-orders, summary, history, invoice, reorder and notifications', async () => {
    const customer = await seedUser();
    const product = await seedProduct({ stockQuantity: 10 });
    const placed = await buyNow(customer, product._id.toString(), 2);
    const id = placed.body.data._id;

    const mine = await request(app).get(`${api}/orders/my-orders?status=pending`).set(customer.auth);
    expect(mine.body.data.total).toBe(1);
    const stats = await request(app).get(`${api}/orders/my-orders/summary`).set(customer.auth);
    expect(stats.body.data).toMatchObject({ totalOrders: 1, totalSpent: 76 });
    const summary = await request(app).get(`${api}/orders/${id}/summary`).set(customer.auth);
    expect(summary.body.data).toMatchObject({ totalQuantity: 2, grandTotal: 76 });
    const history = await request(app).get(`${api}/orders/${id}/status-history`).set(customer.auth);
    expect(history.body.data[0]).toMatchObject({ status: 'pending' });
    expect(history.body.data[0].changedBy).toBeUndefined();

    const inv = await request(app).get(`${api}/orders/${id}/invoice`).set(customer.auth);
    expect(inv.body.data.invoiceNumber).toBe(`INV-${placed.body.data.orderNumber}`);
    const html = await request(app).get(`${api}/orders/${id}/invoice?format=html`).set(customer.auth);
    expect(html.headers['content-type']).toMatch(/html/);
    expect(html.text).toContain(placed.body.data.orderNumber);

    const re = await request(app).post(`${api}/orders/${id}/reorder`).set(customer.auth);
    expect(re.status).toBe(200);
    expect(re.body.data.cart.items[0].quantity).toBe(2);

    const notes = await request(app).get(`${api}/notifications`).set(customer.auth);
    expect(notes.body.data.unreadCount).toBe(1);
    await request(app).patch(`${api}/notifications/read-all`).set(customer.auth);
    expect((await request(app).get(`${api}/notifications`).set(customer.auth)).body.data.unreadCount).toBe(0);

    const methods = await request(app).get(`${api}/shipping/methods`);
    expect(methods.body.data.methods.map((m: { code: string }) => m.code)).toContain('inside_dhaka');
    const calc = await request(app).post(`${api}/shipping/calculate`).set(customer.auth).send({ shippingMethod: 'outside_dhaka', source: 'cart' });
    expect(calc.body.data).toMatchObject({ subtotal: 16, grandTotal: 136 });
  });

  it('serves the OpenAPI document and Swagger UI', async () => {
    const spec = await request(app).get(`${api}/docs/openapi.json`);
    expect(spec.status).toBe(200);
    expect(spec.body.openapi).toBe('3.1.0');
    expect(Object.keys(spec.body.paths).length).toBeGreaterThan(50);
    expect(spec.body.paths['/orders'].post.requestBody.content['application/json'].schema.properties.shippingAddress).toBeDefined();
    const ui = await request(app).get(`${api}/docs/`);
    expect(ui.status).toBe(200);
    expect(ui.text).toContain('swagger-ui');
  });
});
