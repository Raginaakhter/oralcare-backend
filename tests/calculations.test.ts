import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import app from '../src/app';
import { connectDB, disconnectDB } from '../src/config/db';
import { Payment } from '../src/models/payment.model';
import { Order } from '../src/models/order.model';
import { OrderStatusHistory } from '../src/models/orderStatusHistory.model';
import { Setting } from '../src/models/setting.model';
import { Offer, Combo, FlashSale } from '../src/models/promotion.models';
import { AdminNotification, NotificationRecipient } from '../src/models/staffNotification.models';
import { ActivityLog } from '../src/models/activityLog.model';
import { _clearSettingsCache } from '../src/services/settings.service';
import {
  initOrderModels,
  clearOrderModels,
  seedUser,
  seedProduct,
  orderBody,
  addToCart,
  buyNow,
  deliverOrder,
  uniqueKey,
  TestUser,
  ADDRESS,
} from './orderHelpers';

/**
 * Cross-checks of money calculations: VAT, promotion counters on
 * cancellation, flash sales on variations, delivery re-pricing and
 * cost of goods after returns.
 */

const api = '/api/v1';
const EXTRA_MODELS = [Setting, Offer, Combo, FlashSale, AdminNotification, NotificationRecipient, ActivityLog];
const money = (n: number) => Math.round(n * 100) / 100;

let admin: TestUser;
let customer: TestUser;

beforeAll(async () => {
  await connectDB();
  await initOrderModels();
  await Promise.all(EXTRA_MODELS.map((m) => (m as unknown as { init: () => Promise<unknown> }).init()));
});
afterAll(async () => {
  await disconnectDB();
});
beforeEach(async () => {
  await clearOrderModels();
  await Promise.all(EXTRA_MODELS.map((m) => (m as unknown as { deleteMany: (f: object) => Promise<unknown> }).deleteMany({})));
  _clearSettingsCache();
  admin = await seedUser('admin');
  customer = await seedUser('user');
});

const placeCod = async (productId: string, quantity = 1, extra: Record<string, unknown> = {}) => {
  const res = await buyNow(customer, productId, quantity, extra);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data;
};

const setVat = (rate: number, pricesIncludeVat: boolean) =>
  request(app).put(`${api}/admin/settings/checkout`).set(admin.auth).send({ vat: { enabled: true, rate, pricesIncludeVat } });

describe('VAT', () => {
  it('adds VAT on top when prices exclude it, and reports what was charged', async () => {
    expect((await setVat(10, false)).status).toBe(200);
    const p = await seedProduct({ salePrice: undefined, regularPrice: 100 });
    const o = await placeCod(p._id.toString());

    const ship = o.shippingCharge as number;
    const vat = money((100 + ship) * 0.1);
    expect(o.vat).toEqual({ rate: 10, included: false, amount: vat });
    expect(o.grandTotal).toBe(money(100 + ship + vat));
    expect((await Payment.findOne({ order: o._id }))!.amount).toBe(o.grandTotal);

    const tax = await request(app).get(`${api}/admin/reports/tax`).set(admin.auth);
    expect(tax.body.data.totals.vatCollected).toBe(vat);
    expect(tax.body.data.totals.netSales).toBe(money(o.grandTotal - vat));

    const pl = await request(app).get(`${api}/admin/reports/profit-loss`).set(admin.auth);
    // VAT charged on top is not income.
    expect(pl.body.data.statement.totalRevenue).toBe(money(100 + ship));

    const invoices = await request(app).get(`${api}/admin/invoices`).set(admin.auth);
    expect(invoices.body.data.items[0].vat.amount).toBe(vat);
  });

  it('keeps the total unchanged when prices include VAT and shows the VAT inside it', async () => {
    await setVat(10, true);
    const p = await seedProduct({ salePrice: undefined, regularPrice: 100 });
    const o = await placeCod(p._id.toString());
    const ship = o.shippingCharge as number;
    expect(o.grandTotal).toBe(money(100 + ship));
    expect(o.vat).toEqual({ rate: 10, included: true, amount: money(((100 + ship) * 10) / 110) });

    const pl = await request(app).get(`${api}/admin/reports/profit-loss`).set(admin.auth);
    expect(pl.body.data.statement.vatIncludedInPrices).toBe(o.vat.amount);
    expect(pl.body.data.statement.totalRevenue).toBe(money(100 + ship - o.vat.amount));
  });
});

describe('Cancelling an order', () => {
  it('gives back flash-sale units, offer usage and fails the uncollected COD payment', async () => {
    const flashItem = await seedProduct({ salePrice: undefined, regularPrice: 200, stockQuantity: 50 });
    const other = await seedProduct({ salePrice: undefined, regularPrice: 100, stockQuantity: 50 });
    const sale = await request(app)
      .post(`${api}/admin/flash-sales`)
      .set(admin.auth)
      .send({
        name: 'Weekend',
        discountPercent: 25,
        products: [flashItem._id],
        startsAt: new Date(Date.now() - 60_000).toISOString(),
        endsAt: new Date(Date.now() + 3_600_000).toISOString(),
        stockCap: 2,
      });
    expect(sale.status).toBe(201);
    const offer = await request(app).post(`${api}/admin/offers`).set(admin.auth).send({ title: '10% off', type: 'percent', value: 10 });
    expect(offer.status).toBe(201);

    await addToCart(customer, flashItem._id.toString(), 2);
    await addToCart(customer, other._id.toString(), 1);
    const placed = await request(app).post(`${api}/orders`).set(customer.auth).set('Idempotency-Key', uniqueKey()).send(orderBody());
    expect(placed.status, JSON.stringify(placed.body)).toBe(201);
    const o = placed.body.data;
    // Flash items are not discounted again: the offer only covers the other product.
    expect(o.subtotal).toBe(2 * 150 + 100);
    expect(o.offerDiscount).toBe(10);
    expect(o.promotionsReleased).toBeUndefined();
    expect((await FlashSale.findById(sale.body.data._id))!.sold).toBe(2);
    expect((await Offer.findById(offer.body.data._id))!.usageCount).toBe(1);

    const cancel = await request(app).patch(`${api}/admin/orders/${o._id}/cancel`).set(admin.auth).send({ reason: 'Customer changed mind' });
    expect(cancel.status, JSON.stringify(cancel.body)).toBe(200);

    const fs = await FlashSale.findById(sale.body.data._id);
    expect({ sold: fs!.sold, revenue: fs!.revenue, orderCount: fs!.orderCount }).toEqual({ sold: 0, revenue: 0, orderCount: 0 });
    const of = await Offer.findById(offer.body.data._id);
    expect({ usageCount: of!.usageCount, totalDiscount: of!.totalDiscount }).toEqual({ usageCount: 0, totalDiscount: 0 });
    expect((await Payment.findOne({ order: o._id }))!.status).toBe('failed');

    // The sale price is available again.
    const again = await placeCod(flashItem._id.toString(), 2);
    expect(again.items[0].unitPrice).toBe(150);

    const summary = await request(app).get(`${api}/admin/payments/summary`).set(admin.auth);
    expect(summary.body.data.totals.pending).toBe(again.grandTotal);
    expect(summary.body.data.totals.successRate).toBeNull();
  });
});

describe('Flash sale on a variation', () => {
  it('works out the sale price from the variation price', async () => {
    const p = await seedProduct({
      productType: 'variable',
      salePrice: undefined,
      regularPrice: 100,
      variations: [{ sku: 'V-S', attributes: { size: 'S' }, price: 60, stockQuantity: 5 }],
    });
    const vid = p.variations[0]._id!.toString();
    const sale = await request(app)
      .post(`${api}/admin/flash-sales`)
      .set(admin.auth)
      .send({
        name: 'Variation sale',
        discountPercent: 20,
        products: [p._id],
        startsAt: new Date(Date.now() - 60_000).toISOString(),
        endsAt: new Date(Date.now() + 3_600_000).toISOString(),
      });
    expect(sale.status).toBe(201);
    const o = await placeCod(p._id.toString(), 1, { variationId: vid });
    expect(o.items[0].unitPrice).toBe(48);
  });
});

describe('Editing the shipping address', () => {
  it('re-prices delivery for a district with its own charge', async () => {
    await request(app)
      .put(`${api}/admin/shipping/settings`)
      .set(admin.auth)
      .send({ zones: [{ code: 'inside_dhaka', charge: 70, perKg: 0 }], codChargePercent: 0, districtOverrides: [{ district: 'Gazipur', charge: 100 }] });
    const p = await seedProduct({ salePrice: undefined, regularPrice: 500 });
    const o = await placeCod(p._id.toString());
    expect(o.shippingCharge).toBe(70);

    const res = await request(app)
      .patch(`${api}/admin/orders/${o._id}/shipping`)
      .set(admin.auth)
      .send({ shippingAddress: { ...ADDRESS, district: 'Gazipur' } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.shippingCharge).toBe(100);
    expect(res.body.data.grandTotal).toBe(600);
    expect((await Payment.findOne({ order: o._id }))!.amount).toBe(600);
  });
});

describe('Deleting an order', () => {
  it('deletes only cancelled orders with no money on record, and only with orders:delete', async () => {
    const p = await seedProduct({ stockQuantity: 10 });
    const o = await placeCod(p._id.toString());
    const del = () => request(app).delete(`${api}/admin/orders/${o._id}`).set(admin.auth);

    expect((await del()).status).toBe(409);

    await request(app).patch(`${api}/admin/orders/${o._id}/cancel`).set(admin.auth).send({ reason: 'Test order' });
    const manager = await seedUser('manager');
    expect((await request(app).delete(`${api}/admin/orders/${o._id}`).set(manager.auth)).status).toBe(403);

    const ok = await del();
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.data.orderNumber).toBe(o.orderNumber);
    expect(await Order.countDocuments({ _id: o._id })).toBe(0);
    expect(await Payment.countDocuments({ order: o._id })).toBe(0);
    expect(await OrderStatusHistory.countDocuments({ order: o._id })).toBe(0);
    expect((await del()).status).toBe(404);
  });

  it('keeps a delivered (paid) order', async () => {
    const p = await seedProduct({ stockQuantity: 10 });
    const o = await placeCod(p._id.toString());
    await deliverOrder(admin, o._id);
    expect((await request(app).delete(`${api}/admin/orders/${o._id}`).set(admin.auth)).status).toBe(409);
  });
});

describe('Cost of goods after a return', () => {
  it('takes restocked items out of cost of goods sold', async () => {
    const p = await seedProduct({ salePrice: undefined, regularPrice: 100, costPrice: 40, stockQuantity: 10 });
    const o = await placeCod(p._id.toString(), 3);
    await deliverOrder(admin, o._id);

    const ret = await request(app)
      .post(`${api}/orders/${o._id}/return`)
      .set(customer.auth)
      .send({ items: [{ orderItemId: o.items[0]._id, quantity: 1 }], reason: 'changed_mind' });
    expect(ret.status, JSON.stringify(ret.body)).toBe(201);
    const rid = ret.body.data._id;
    expect((await request(app).patch(`${api}/admin/returns/${rid}/status`).set(admin.auth).send({ status: 'approved' })).status).toBe(200);
    expect((await request(app).patch(`${api}/admin/returns/${rid}/status`).set(admin.auth).send({ status: 'received', restock: true })).status).toBe(200);

    const pl = await request(app).get(`${api}/admin/reports/profit-loss`).set(admin.auth);
    expect(pl.body.data.statement.costOfGoodsSold).toBe(80);
    expect(pl.body.data.costCoverage.unitsReturnedToStock).toBe(1);
  });
});
