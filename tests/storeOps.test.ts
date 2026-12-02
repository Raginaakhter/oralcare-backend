import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import app from '../src/app';
import { connectDB, disconnectDB } from '../src/config/db';
import { Order } from '../src/models/order.model';
import { Cart } from '../src/models/cart.model';
import { User } from '../src/models/user.model';
import { Session } from '../src/models/session.model';
import { Notification } from '../src/models/notification.model';
import { Setting } from '../src/models/setting.model';
import { Offer, Combo, FlashSale } from '../src/models/promotion.models';
import { PreOrder, PreOrderProduct } from '../src/models/preOrder.models';
import { Expense } from '../src/models/expense.model';
import { ContactMessage } from '../src/models/contactMessage.model';
import { Page, Faq } from '../src/models/page.models';
import { ActivityLog } from '../src/models/activityLog.model';
import { MediaAsset } from '../src/models/mediaAsset.model';
import {
  AdminNotification,
  NotificationRecipient,
  EmailTemplate,
  Broadcast,
} from '../src/models/staffNotification.models';
import { _clearSettingsCache, getSectionInternal } from '../src/services/settings.service';
import { _clearTemplateCache } from '../src/services/emailTemplate.service';
import { _clearPageCache } from '../src/services/page.service';
import { sendDailySummaryIfDue } from '../src/services/staffAlert.service';
import { sentEmails, _resetSentEmailsForTests } from '../src/services/mailer.service';
import { hashPassword } from '../src/utils/password';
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
} from './orderHelpers';

const api = '/api/v1';
const EXTRA_MODELS = [
  Setting, Offer, Combo, FlashSale, PreOrder, PreOrderProduct, Expense, ContactMessage, Page, Faq,
  ActivityLog, MediaAsset, AdminNotification, NotificationRecipient, EmailTemplate, Broadcast, Session,
];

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
  _clearTemplateCache();
  _clearPageCache();
  _resetSentEmailsForTests();
  admin = await seedUser('admin');
  customer = await seedUser('user');
});

const placeCod = async (productId: string, quantity = 1, extra: Record<string, unknown> = {}) => {
  const res = await buyNow(customer, productId, quantity, extra);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data;
};

const eventually = async <T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 3000): Promise<T> => {
  const end = Date.now() + ms;
  let v = await fn();
  while (!ok(v) && Date.now() < end) {
    await new Promise((r) => setTimeout(r, 50));
    v = await fn();
  }
  return v;
};

// ---------------------------------------------------------------------------

describe('Contact messages', () => {
  it('stores a storefront message, alerts staff and lets staff reply', async () => {
    const sent = await request(app).post(`${api}/contact-messages`).send({
      name: 'Karim',
      email: 'karim@example.com',
      subject: 'Where is my parcel?',
      message: 'I ordered three days ago and have no update.',
    });
    expect(sent.status).toBe(201);
    expect(sent.body.data.ticketNumber).toMatch(/^CM-/);

    const list = await request(app).get(`${api}/admin/contact-messages?status=open`).set(admin.auth);
    expect(list.status).toBe(200);
    expect(list.body.data.items).toHaveLength(1);
    expect(list.body.data.counts.open).toBe(1);
    const id = list.body.data.items[0]._id;

    expect(await AdminNotification.countDocuments({ event: 'contact_message' })).toBe(1);

    const reply = await request(app)
      .post(`${api}/admin/contact-messages/${id}/replies`)
      .set(admin.auth)
      .send({ message: 'It ships today.' });
    expect(reply.status).toBe(201);
    expect(reply.body.data.status).toBe('pending');
    expect(reply.body.data.messages).toHaveLength(2);
    expect(sentEmails.some((e) => e.to === 'karim@example.com' && e.text.includes('It ships today.'))).toBe(true);

    const patched = await request(app)
      .patch(`${api}/admin/contact-messages/${id}`)
      .set(admin.auth)
      .send({ status: 'resolved', priority: 'high' });
    expect(patched.body.data).toMatchObject({ status: 'resolved', priority: 'high' });

    const one = await request(app).get(`${api}/admin/contact-messages/${id}`).set(admin.auth);
    expect(one.body.data.messages[1]).toMatchObject({ from: 'staff', emailed: true });
  });

  it('keeps customers out of the inbox', async () => {
    const res = await request(app).get(`${api}/admin/contact-messages`).set(customer.auth);
    expect(res.status).toBe(403);
  });
});

// ---------------------------------------------------------------------------

describe('Settings & delivery charges', () => {
  it('saves sections, masks secrets and keeps them when sent back masked', async () => {
    const put = await request(app)
      .put(`${api}/admin/settings/payments`)
      .set(admin.auth)
      .send({ gateways: { bkash: { enabled: true, credentials: { appKey: 'key-1234567890', appSecret: 'super-secret-value' } } } });
    expect(put.status).toBe(200);
    expect(put.body.data.gateways.bkash.credentials.appSecret).toMatch(/^••••••••/);
    expect(put.body.data.gateways.bkash.credentials.appSecret).not.toContain('super');

    // Re-saving the form with the masked value must not wipe the secret.
    await request(app)
      .put(`${api}/admin/settings/payments`)
      .set(admin.auth)
      .send({ gateways: { bkash: { sandbox: false, credentials: { appSecret: put.body.data.gateways.bkash.credentials.appSecret } } } });
    const internal = await getSectionInternal<{ gateways: { bkash: { credentials: Record<string, string>; sandbox: boolean } } }>('payments');
    expect(internal.gateways.bkash.credentials.appSecret).toBe('super-secret-value');
    expect(internal.gateways.bkash.sandbox).toBe(false);
    const raw = await Setting.findOne({ key: 'payments' }).lean();
    expect(JSON.stringify(raw)).not.toContain('super-secret-value');

    const all = await request(app).get(`${api}/admin/settings`).set(admin.auth);
    expect(Object.keys(all.body.data)).toEqual(
      expect.arrayContaining(['general', 'payments', 'checkout', 'notifications', 'seo', 'integrations', 'maintenance'])
    );

    expect((await request(app).put(`${api}/admin/settings/nope`).set(admin.auth).send({})).status).toBe(404);
    expect((await request(app).put(`${api}/admin/settings/general`).set(admin.auth).send({ supportEmail: 'bad' })).status).toBe(400);

    await request(app).put(`${api}/admin/settings/maintenance`).set(admin.auth).send({ enabled: true });
    const pub = await request(app).get(`${api}/settings/public`);
    expect(pub.body.data.maintenance.enabled).toBe(true);
    expect(JSON.stringify(pub.body.data)).not.toContain('super-secret-value');
  });

  it('prices delivery by zone, weight, district and COD from the saved settings', async () => {
    const p = await seedProduct({ salePrice: undefined, regularPrice: 500, weight: 2 });
    const save = await request(app)
      .put(`${api}/admin/shipping/settings`)
      .set(admin.auth)
      .send({
        zones: [{ code: 'inside_dhaka', charge: 70, perKg: 20 }],
        includedWeightKg: 1,
        codChargePercent: 1,
        districtOverrides: [{ district: 'Gazipur', charge: 100 }],
      });
    expect(save.status).toBe(200);

    const methods = await request(app).get(`${api}/shipping/methods`);
    expect(methods.body.data.methods.find((m: { code: string }) => m.code === 'inside_dhaka').charge).toBe(70);

    // 2 kg (1 kg extra × 20) + 70 base + 1% COD of 500 = 95
    const order = await placeCod(p._id.toString());
    expect(order.shippingCharge).toBe(95);
    expect(order.shippingBreakdown).toMatchObject({ baseCharge: 70, weightCharge: 20, codCharge: 5 });
    expect(order.grandTotal).toBe(595);

    const gazipur = await placeCod(p._id.toString(), 1, {
      shippingAddress: { ...orderBody().shippingAddress, district: 'Gazipur' },
      paymentMethod: 'cod',
    });
    expect(gazipur.shippingBreakdown.baseCharge).toBe(100);

    await request(app).put(`${api}/admin/shipping/settings`).set(admin.auth).send({ freeShippingThreshold: 400 });
    const free = await placeCod(p._id.toString(), 1, { shippingMethod: 'outside_dhaka' });
    expect(free.shippingCharge).toBe(0);

    const off = await request(app)
      .put(`${api}/admin/shipping/settings`)
      .set(admin.auth)
      .send({ zones: [{ code: 'inside_dhaka', isActive: false }, { code: 'outside_dhaka', isActive: false }, { code: 'express_dhaka', isActive: false }] });
    expect(off.status).toBe(400);
  });
});

// ---------------------------------------------------------------------------

describe('Offers, combos and flash sales', () => {
  it('applies the best automatic offer at checkout and counts its use', async () => {
    const p = await seedProduct({ salePrice: undefined, regularPrice: 100 });
    const created = await request(app)
      .post(`${api}/admin/offers`)
      .set(admin.auth)
      .send({ title: '10% off everything', type: 'percent', value: 10 });
    expect(created.status).toBe(201);
    expect(created.body.data.state).toBe('running');
    await request(app).post(`${api}/admin/offers`).set(admin.auth).send({ title: '৳5 off', type: 'flat', value: 5 });

    const active = await request(app).get(`${api}/offers/active`);
    expect(active.body.data).toHaveLength(2);

    await addToCart(customer, p._id.toString(), 2);
    const cart = await request(app).get(`${api}/cart`).set(customer.auth);
    expect(cart.body.data.summary.offerDiscount).toBe(20);

    const order = await placeCod(p._id.toString(), 2);
    expect(order.offerDiscount).toBe(20);
    expect(order.discount).toBe(20);
    expect(order.appliedOffers[0].title).toBe('10% off everything');
    expect((await Offer.findById(created.body.data._id))!.usageCount).toBe(1);

    const bad = await request(app).post(`${api}/admin/offers`).set(admin.auth).send({ title: 'Bad', type: 'percent', value: 150 });
    expect(bad.status).toBe(400);

    const patched = await request(app)
      .patch(`${api}/admin/offers/${created.body.data._id}`)
      .set(admin.auth)
      .send({ isActive: false });
    expect(patched.body.data.state).toBe('draft');
    expect((await request(app).delete(`${api}/admin/offers/${created.body.data._id}`).set(admin.auth)).status).toBe(200);
  });

  it('gives the combo price when every combo item is in the order', async () => {
    const a = await seedProduct({ salePrice: undefined, regularPrice: 100 });
    const b = await seedProduct({ salePrice: undefined, regularPrice: 60 });
    const combo = await request(app)
      .post(`${api}/admin/combos`)
      .set(admin.auth)
      .send({ name: 'Brush + paste', items: [{ product: a._id, quantity: 1 }, { product: b._id, quantity: 1 }], price: 130, stock: 5 });
    expect(combo.status).toBe(201);
    expect(combo.body.data.savings).toBe(30);

    const store = await request(app).get(`${api}/combos`);
    expect(store.body.data).toHaveLength(1);

    await addToCart(customer, a._id.toString(), 1);
    await addToCart(customer, b._id.toString(), 1);
    const res = await request(app).post(`${api}/orders`).set(customer.auth).set('Idempotency-Key', uniqueKey()).send(orderBody());
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.data.comboDiscount).toBe(30);
    expect(res.body.data.subtotal - res.body.data.discount).toBe(130);
    expect((await Combo.findById(combo.body.data._id))!.sold).toBe(1);
  });

  it('sells flash-sale products at the sale price until the unit cap is reached', async () => {
    const p = await seedProduct({ salePrice: undefined, regularPrice: 200, stockQuantity: 50 });
    const sale = await request(app)
      .post(`${api}/admin/flash-sales`)
      .set(admin.auth)
      .send({
        name: '11.11',
        discountPercent: 25,
        products: [p._id],
        startsAt: new Date(Date.now() - 60_000).toISOString(),
        endsAt: new Date(Date.now() + 3_600_000).toISOString(),
        stockCap: 3,
      });
    expect(sale.status).toBe(201);
    expect(sale.body.data.state).toBe('live');

    const live = await request(app).get(`${api}/flash-sales/active`);
    expect(live.body.data[0].products[0].flashPrice).toBe(150);

    const first = await placeCod(p._id.toString(), 2);
    expect(first.items[0].unitPrice).toBe(150);
    // Only 1 unit left at the sale price, so 2 more are charged normally.
    const second = await placeCod(p._id.toString(), 2);
    expect(second.items[0].unitPrice).toBe(200);

    const after = await FlashSale.findById(sale.body.data._id);
    expect(after!.sold).toBe(2);
    expect(after!.revenue).toBe(300);
  });
});

// ---------------------------------------------------------------------------

describe('Pre-orders', () => {
  it('books, limits, and converts a pre-order into an order at the pre-order price', async () => {
    const p = await seedProduct({ salePrice: undefined, regularPrice: 500, stockQuantity: 0 });
    const pp = await request(app)
      .post(`${api}/admin/pre-order-products`)
      .set(admin.auth)
      .send({ product: p._id, price: 450, deposit: 100, limit: 3 });
    expect(pp.status).toBe(201);

    const open = await request(app).get(`${api}/pre-order-products`);
    expect(open.body.data).toHaveLength(1);

    const book = (qty: number) =>
      request(app)
        .post(`${api}/pre-orders`)
        .set(customer.auth)
        .send({ preOrderProductId: pp.body.data._id, quantity: qty, shippingAddress: orderBody().shippingAddress, shippingMethod: 'inside_dhaka' });
    const ok = await book(2);
    expect(ok.status).toBe(201);
    expect(ok.body.data).toMatchObject({ status: 'awaiting_stock', unitPrice: 450, deposit: 200 });
    expect((await book(2)).status).toBe(409);

    const list = await request(app).get(`${api}/admin/pre-orders?status=awaiting_stock`).set(admin.auth);
    expect(list.body.data.items).toHaveLength(1);
    const id = list.body.data.items[0]._id;

    // Stock arrives.
    await p.updateOne({ $set: { stockQuantity: 10 } });
    const ready = await request(app).patch(`${api}/admin/pre-orders/${id}/status`).set(admin.auth).send({ status: 'ready' });
    expect(ready.body.data.status).toBe('ready');

    const conv = await request(app).post(`${api}/admin/pre-orders/${id}/convert`).set(admin.auth).send({});
    expect(conv.status, JSON.stringify(conv.body)).toBe(201);
    expect(conv.body.data.order.items[0].unitPrice).toBe(450);
    expect(conv.body.data.preOrder.status).toBe('converted');

    const again = await request(app).post(`${api}/admin/pre-orders/${id}/convert`).set(admin.auth).send({});
    expect(again.body.data.order._id).toBe(conv.body.data.order._id);
    expect(await Order.countDocuments()).toBe(1);

    const mine = await request(app).get(`${api}/pre-orders`).set(customer.auth);
    expect(mine.body.data.items[0].orderNumber).toBe(conv.body.data.order.orderNumber);
  });
});

// ---------------------------------------------------------------------------

describe('Expenses, profit & loss and reports', () => {
  it('records expenses and builds the P&L with cost of goods', async () => {
    const p = await seedProduct({ salePrice: undefined, regularPrice: 100, costPrice: 40 });
    const order = await placeCod(p._id.toString(), 3);
    await deliverOrder(admin, order._id);

    const today = new Date().toISOString();
    const e1 = await request(app).post(`${api}/admin/expenses`).set(admin.auth).send({ date: today, title: 'Rent', category: 'rent', amount: 50 });
    expect(e1.status).toBe(201);
    await request(app).post(`${api}/admin/expenses`).set(admin.auth).send({ date: today, title: 'Stock', category: 'purchase', amount: 999 });

    const list = await request(app).get(`${api}/admin/expenses`).set(admin.auth);
    expect(list.body.data.totalAmount).toBe(1049);
    const upd = await request(app).patch(`${api}/admin/expenses/${e1.body.data._id}`).set(admin.auth).send({ amount: 60 });
    expect(upd.body.data.amount).toBe(60);

    const sum = await request(app).get(`${api}/admin/expenses/summary`).set(admin.auth);
    expect(sum.body.data).toMatchObject({ total: 1059, operatingTotal: 60, inventoryPurchases: 999 });

    const pl = await request(app).get(`${api}/admin/reports/profit-loss`).set(admin.auth);
    expect(pl.status).toBe(200);
    const s = pl.body.data.statement;
    expect(s.productSales).toBe(300);
    expect(s.costOfGoodsSold).toBe(120);
    expect(s.totalExpenses).toBe(60);
    expect(s.netProfit).toBe(s.totalRevenue - 120 - 60);
    expect(pl.body.data.inventoryPurchases).toBe(999);

    expect((await request(app).delete(`${api}/admin/expenses/${e1.body.data._id}`).set(admin.auth)).status).toBe(200);
  });

  it('serves customer, VAT and inventory reports and exports CSV / Excel', async () => {
    const p = await seedProduct({ salePrice: undefined, regularPrice: 115, costPrice: 50, stockQuantity: 10 });
    await request(app).put(`${api}/admin/settings/checkout`).set(admin.auth).send({ vat: { enabled: true, rate: 15, pricesIncludeVat: true } });
    await placeCod(p._id.toString(), 1);

    const customers = await request(app).get(`${api}/admin/reports/customers`).set(admin.auth);
    expect(customers.body.data.totals.buyers).toBe(1);
    expect(customers.body.data.topBuyers[0].type).toBe('new');
    expect(customers.body.data._allBuyers).toBeUndefined();

    const tax = await request(app).get(`${api}/admin/reports/tax`).set(admin.auth);
    expect(tax.body.data.vatRate).toBe(15);
    expect(tax.body.data.totals.vatCollected).toBeGreaterThan(0);

    const inv = await request(app).get(`${api}/admin/reports/inventory-value`).set(admin.auth);
    expect(inv.body.data.totals.costValue).toBe(9 * 50);

    const csv = await request(app).get(`${api}/admin/reports/inventory/export?format=csv`).set(admin.auth);
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text).toContain('Stock value (cost)');

    const xlsx = await request(app)
      .get(`${api}/admin/reports/profit-loss/export?format=xlsx`)
      .set(admin.auth)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(xlsx.status).toBe(200);
    expect((xlsx.body as Buffer).subarray(0, 2).toString()).toBe('PK');

    expect((await request(app).get(`${api}/admin/reports/nope/export`).set(admin.auth)).status).toBe(404);
  });
});

// ---------------------------------------------------------------------------

describe('Payments, invoices and shipments', () => {
  it('lists payments with filters, summarises them and renders invoice PDFs', async () => {
    const p = await seedProduct();
    const order = await placeCod(p._id.toString(), 1);
    await deliverOrder(admin, order._id);

    const list = await request(app).get(`${api}/admin/payments?method=cod&search=${order.orderNumber}`).set(admin.auth);
    expect(list.status).toBe(200);
    expect(list.body.data.items).toHaveLength(1);
    expect(list.body.data.items[0].order.orderNumber).toBe(order.orderNumber);
    expect((await request(app).get(`${api}/admin/payments?method=bitcoin`).set(admin.auth)).status).toBe(400);

    const summary = await request(app).get(`${api}/admin/payments/summary`).set(admin.auth);
    expect(summary.body.data.totals.transactions).toBe(1);

    const invoices = await request(app).get(`${api}/admin/invoices`).set(admin.auth);
    expect(invoices.body.data.items[0].invoiceNumber).toBe(`INV-${order.orderNumber}`);

    const pdf = await request(app)
      .get(`${api}/admin/invoices/${order._id}/pdf`)
      .set(admin.auth)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect((pdf.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');

    const shipments = await request(app).get(`${api}/admin/shipments`).set(admin.auth);
    expect(shipments.body.data.items).toHaveLength(1);
    expect(shipments.body.data.items[0]).toMatchObject({ orderNumber: order.orderNumber, status: 'delivered', city: 'Dhaka' });
  });
});

// ---------------------------------------------------------------------------

describe('Abandoned carts', () => {
  it('lists idle carts, sends a reminder and marks the cart recovered after purchase', async () => {
    const p = await seedProduct();
    await addToCart(customer, p._id.toString(), 2);
    await Cart.updateOne({ user: customer.id }, { $set: { updatedAt: new Date(Date.now() - 3 * 3_600_000) } }, { timestamps: false });

    const list = await request(app).get(`${api}/admin/abandoned-carts`).set(admin.auth);
    expect(list.body.data.items).toHaveLength(1);
    expect(list.body.data.items[0]).toMatchObject({ state: 'open', reminders: 0 });
    const id = list.body.data.items[0].id;

    const remind = await request(app).post(`${api}/admin/abandoned-carts/${id}/remind`).set(admin.auth).send({});
    expect(remind.status).toBe(200);
    expect(remind.body.data.state).toBe('reminded');
    expect((await request(app).post(`${api}/admin/abandoned-carts/${id}/remind`).set(admin.auth).send({})).status).toBe(429);

    const res = await request(app).post(`${api}/orders`).set(customer.auth).set('Idempotency-Key', uniqueKey()).send(orderBody());
    expect(res.status).toBe(201);
    const recovered = await request(app).get(`${api}/admin/abandoned-carts?state=recovered`).set(admin.auth);
    expect(recovered.body.data.items).toHaveLength(1);
    expect(recovered.body.data.items[0].recovered.orderNumber).toBe(res.body.data.orderNumber);
  });
});

// ---------------------------------------------------------------------------

describe('Notifications, recipients, templates and broadcasts', () => {
  it('alerts staff about new orders and tracks read state per staff member', async () => {
    await request(app).post(`${api}/admin/notification-recipients`).set(admin.auth).send({ email: 'ops@example.com', events: ['new_order'] });
    const p = await seedProduct();
    await placeCod(p._id.toString());

    const list = await request(app).get(`${api}/admin/notifications`).set(admin.auth);
    expect(list.body.data.unreadCount).toBeGreaterThanOrEqual(1);
    const n = list.body.data.items.find((x: { event: string }) => x.event === 'new_order');
    expect(n.read).toBe(false);
    // Staff emails are sent in the background.
    const mailed = await eventually(
      async () => sentEmails.some((e) => e.to === 'ops@example.com'),
      (v) => v
    );
    expect(mailed).toBe(true);

    const read = await request(app).patch(`${api}/admin/notifications/${n._id}/read`).set(admin.auth);
    expect(read.body.data.read).toBe(true);
    await request(app).patch(`${api}/admin/notifications/read-all`).set(admin.auth);
    const after = await request(app).get(`${api}/admin/notifications`).set(admin.auth);
    expect(after.body.data.unreadCount).toBe(0);

    // Another staff member still has them unread.
    const other = await seedUser('admin');
    const theirs = await request(app).get(`${api}/admin/notifications`).set(other.auth);
    expect(theirs.body.data.unreadCount).toBeGreaterThanOrEqual(1);
  });

  it('manages recipients and email templates, and sends a test email', async () => {
    const r = await request(app).post(`${api}/admin/notification-recipients`).set(admin.auth).send({ email: 'a@example.com', name: 'A' });
    expect(r.status).toBe(201);
    expect((await request(app).post(`${api}/admin/notification-recipients`).set(admin.auth).send({ email: 'a@example.com' })).status).toBe(409);
    const upd = await request(app)
      .patch(`${api}/admin/notification-recipients/${r.body.data._id}`)
      .set(admin.auth)
      .send({ events: ['low_stock', 'daily_summary'] });
    expect(upd.body.data.events).toEqual(['low_stock', 'daily_summary']);

    const def = await request(app).get(`${api}/admin/email-templates/order_shipped`).set(admin.auth);
    expect(def.body.data.isDefault).toBe(true);
    const saved = await request(app)
      .put(`${api}/admin/email-templates/order_shipped`)
      .set(admin.auth)
      .send({ subject: 'Shipped {{order_number}}', body: 'Hi {{customer_name}}, tracking {{tracking_code}}' });
    expect(saved.body.data.isDefault).toBe(false);

    const test = await request(app).post(`${api}/admin/email-templates/order_shipped/test`).set(admin.auth).send({ to: 'qa@example.com' });
    expect(test.status).toBe(200);
    const mail = sentEmails.find((e) => e.to === 'qa@example.com')!;
    expect(mail.subject).toContain('[TEST] Shipped');
    expect(mail.text).toContain('Rahim Uddin');
    expect((await request(app).get(`${api}/admin/email-templates/unknown`).set(admin.auth)).status).toBe(404);

    // Daily summary goes to the subscribed recipient once per day.
    const late = new Date();
    late.setUTCHours(17, 30, 0, 0); // 23:30 in Dhaka (UTC+6), past the 23:00 send hour
    const early = new Date(late.getTime() - 3 * 3_600_000); // 20:30 in Dhaka
    expect(await sendDailySummaryIfDue(early)).toBe(false);
    expect(await sendDailySummaryIfDue(late)).toBe(true);
    expect(await sendDailySummaryIfDue(late)).toBe(false);
    expect(sentEmails.some((e) => e.to === 'a@example.com' && e.subject.includes('Daily summary'))).toBe(true);

    expect((await request(app).delete(`${api}/admin/notification-recipients/${r.body.data._id}`).set(admin.auth)).status).toBe(200);
  });

  it('sends push broadcasts to customers and refuses SMS', async () => {
    const res = await request(app)
      .post(`${api}/admin/broadcasts`)
      .set(admin.auth)
      .send({ title: 'Eid sale', message: '20% off today', channel: 'push', audience: 'all_customers' });
    expect(res.status).toBe(201);
    expect(res.body.data.sent).toBe(1);
    expect(await Notification.countDocuments({ user: customer.id, type: 'broadcast' })).toBe(1);

    const list = await request(app).get(`${api}/admin/broadcasts`).set(admin.auth);
    expect(list.body.data.items[0]).toMatchObject({ channel: 'push', opened: 0 });

    const sms = await request(app)
      .post(`${api}/admin/broadcasts`)
      .set(admin.auth)
      .send({ title: 'x', message: 'yy', channel: 'sms', audience: 'all_customers' });
    expect(sms.status).toBe(400);
  });
});

// ---------------------------------------------------------------------------

describe('Media, pages & FAQ', () => {
  it('lists media by folder', async () => {
    await MediaAsset.create([
      { filename: 'a.jpg', url: '/uploads/product/a.jpg', path: 'product/a.jpg', mimeType: 'image/jpeg', size: 10, category: 'product' },
      { filename: 'b.jpg', url: '/uploads/banner/b.jpg', path: 'banner/b.jpg', mimeType: 'image/jpeg', size: 20, category: 'banner' },
    ]);
    const all = await request(app).get(`${api}/admin/media`).set(admin.auth);
    expect(all.body.data.total).toBe(2);
    const products = await request(app).get(`${api}/admin/media?folder=products`).set(admin.auth);
    expect(products.body.data.items).toHaveLength(1);
    expect(products.body.data.items[0].folder).toBe('product');
    expect((await request(app).get(`${api}/admin/media?folder=nope`).set(admin.auth)).status).toBe(400);
  });

  it('edits pages and FAQs and serves them to the storefront', async () => {
    const def = await request(app).get(`${api}/admin/pages/privacy-policy`).set(admin.auth);
    expect(def.body.data).toMatchObject({ title: 'Privacy Policy', isDefault: true });
    expect((await request(app).get(`${api}/pages/privacy-policy`)).status).toBe(404);

    await request(app)
      .put(`${api}/admin/pages/privacy-policy`)
      .set(admin.auth)
      .send({ title: 'Privacy Policy', body: '<p>We respect your privacy.</p>', metaTitle: 'Privacy' });
    const pub = await request(app).get(`${api}/pages/privacy-policy`);
    expect(pub.body.data.body).toContain('respect');

    const pages = await request(app).get(`${api}/admin/pages`).set(admin.auth);
    expect(pages.body.data.length).toBeGreaterThanOrEqual(7);

    const faq = await request(app).post(`${api}/admin/faqs`).set(admin.auth).send({ question: 'Do you ship?', answer: 'Yes.' });
    expect(faq.status).toBe(201);
    await request(app).post(`${api}/admin/faqs`).set(admin.auth).send({ question: 'Hidden?', answer: 'No.', isActive: false });
    expect((await request(app).get(`${api}/faqs`)).body.data).toHaveLength(1);
    await request(app).patch(`${api}/admin/faqs/${faq.body.data._id}`).set(admin.auth).send({ answer: 'Nationwide.' });
    expect((await request(app).get(`${api}/faqs`)).body.data[0].answer).toBe('Nationwide.');
    expect((await request(app).delete(`${api}/admin/faqs/${faq.body.data._id}`).set(admin.auth)).status).toBe(200);
  });
});

// ---------------------------------------------------------------------------

describe('Activity log', () => {
  it('records staff actions but not customer ones', async () => {
    await request(app).post(`${api}/admin/faqs`).set(admin.auth).send({ question: 'Logged?', answer: 'Yes.' });
    await request(app).post(`${api}/contact-messages`).set(customer.auth).send({
      name: 'Cust',
      email: 'c@example.com',
      subject: 'Hello there',
      message: 'Just saying hi to the team.',
    });
    const logs = await eventually(
      () => ActivityLog.find({ actor: { $in: [admin.id, customer.id] } }).lean(),
      (rows) => rows.length >= 1
    );
    await new Promise((r) => setTimeout(r, 300));
    const all = await ActivityLog.find({ actor: { $in: [admin.id, customer.id] } }).lean();
    expect(all).toHaveLength(1);
    expect(logs[0]).toMatchObject({ action: 'Created FAQ', area: 'content', target: 'Logged?' });

    const api_ = await request(app).get(`${api}/admin/activity-logs?area=content&actor=${admin.id}`).set(admin.auth);
    expect(api_.body.data.items).toHaveLength(1);
    expect((await request(app).get(`${api}/admin/activity-logs`).set(customer.auth)).status).toBe(403);
  });
});

// ---------------------------------------------------------------------------

describe('My profile', () => {
  it('updates the profile, changes the password and manages sessions', async () => {
    const email = 'staffer@example.com';
    await User.create({ fullName: 'Staff One', email, password: await hashPassword('OldPass123'), role: 'admin', isEmailVerified: true });
    const login = (password: string, ua: string) =>
      request(app).post(`${api}/auth/login`).set('User-Agent', ua).send({ email, password });
    const first = await login('OldPass123', 'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0 Safari/537.36');
    await login('OldPass123', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari/604.1');
    const auth = { Authorization: `Bearer ${first.body.data.accessToken}` };
    const cookie = first.headers['set-cookie'];

    const prof = await request(app).patch(`${api}/auth/me`).set(auth).send({ fullName: 'Staff Renamed', phone: '01711-000000' });
    expect(prof.body.data).toMatchObject({ fullName: 'Staff Renamed', phone: '01711000000' });
    expect((await request(app).patch(`${api}/auth/me`).set(auth).send({ email: 'new@example.com' })).status).toBe(400);

    const sessions = await request(app).get(`${api}/auth/sessions`).set(auth).set('Cookie', cookie);
    expect(sessions.body.data).toHaveLength(2);
    expect(sessions.body.data.filter((s: { current: boolean }) => s.current)).toHaveLength(1);
    expect(sessions.body.data.map((s: { device: string }) => s.device)).toEqual(expect.arrayContaining(['Chrome on Windows', 'Safari on iOS']));

    expect((await request(app).post(`${api}/auth/change-password`).set(auth).send({ currentPassword: 'wrong', newPassword: 'NewPass123' })).status).toBe(400);
    const changed = await request(app)
      .post(`${api}/auth/change-password`)
      .set(auth)
      .set('Cookie', cookie)
      .send({ currentPassword: 'OldPass123', newPassword: 'NewPass123' });
    expect(changed.status).toBe(200);
    expect(changed.body.data.signedOutSessions).toBe(1);
    expect((await login('NewPass123', 'test')).status).toBe(200);

    const left = await request(app).get(`${api}/auth/sessions`).set(auth).set('Cookie', cookie);
    const other = left.body.data.find((s: { current: boolean }) => !s.current);
    expect((await request(app).delete(`${api}/auth/sessions/${other.id}`).set(auth)).status).toBe(200);
    expect((await request(app).delete(`${api}/auth/sessions/${other.id}`).set(auth)).status).toBe(404);

    const logs = await eventually(
      () => ActivityLog.find({ actorEmail: email }).lean(),
      (rows) => rows.some((r) => r.action === 'Changed own password')
    );
    expect(logs.map((l) => l.action)).toEqual(expect.arrayContaining(['Signed in', 'Updated own profile', 'Changed own password']));
  });
});
