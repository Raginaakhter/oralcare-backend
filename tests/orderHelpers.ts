import request from 'supertest';
import crypto from 'crypto';
import app from '../src/app';
import { User, UserRole } from '../src/models/user.model';
import { Category } from '../src/models/category.model';
import { Product, IProduct } from '../src/models/product.model';
import { Coupon } from '../src/models/coupon.model';
import { Order } from '../src/models/order.model';
import { OrderStatusHistory } from '../src/models/orderStatusHistory.model';
import { Payment } from '../src/models/payment.model';
import { PaymentTransaction } from '../src/models/paymentTransaction.model';
import { Shipment } from '../src/models/shipment.model';
import { OrderReturn } from '../src/models/orderReturn.model';
import { Refund } from '../src/models/refund.model';
import { Cart } from '../src/models/cart.model';
import { Notification } from '../src/models/notification.model';
import { Counter } from '../src/models/counter.model';
import { InventoryHistory } from '../src/models/inventoryHistory.model';
import { signAccessToken } from '../src/utils/tokens';

export const ORDER_MODELS = [
  User, Category, Product, Coupon, Order, OrderStatusHistory, Payment, PaymentTransaction,
  Shipment, OrderReturn, Refund, Cart, Notification, Counter, InventoryHistory,
];

/** Builds indexes (unique idempotency key, etc.) before tests rely on them. */
export const initOrderModels = async (): Promise<void> => {
  await Promise.all(ORDER_MODELS.map((m) => (m as unknown as { init: () => Promise<unknown> }).init()));
};

export const clearOrderModels = async (): Promise<void> => {
  await Promise.all(ORDER_MODELS.map((m) => (m as unknown as { deleteMany: (f: object) => Promise<unknown> }).deleteMany({})));
};

export interface TestUser {
  id: string;
  token: string;
  auth: { Authorization: string };
}

export const seedUser = async (role: UserRole = 'user'): Promise<TestUser> => {
  const user = await User.create({
    fullName: `${role} ${crypto.randomBytes(3).toString('hex')}`,
    email: `${role}.${crypto.randomBytes(6).toString('hex')}@example.com`,
    password: 'not-used-hash',
    role,
    isEmailVerified: true,
  });
  const token = signAccessToken(user._id.toString(), role);
  return { id: user._id.toString(), token, auth: { Authorization: `Bearer ${token}` } };
};

/** Whatever Product.create() accepts for one document (deep-partial, castable values). */
type ProductSeed = Parameters<typeof Product.create>[0];

export const seedProduct = async (overrides: ProductSeed = {}): Promise<IProduct> => {
  const suffix = crypto.randomBytes(4).toString('hex');
  const category =
    (await Category.findOne()) ?? (await Category.create({ name: 'Toothbrushes', slug: `toothbrushes-${suffix}` }));
  return Product.create({
    productName: `Soft Toothbrush ${suffix}`,
    slug: `soft-toothbrush-${suffix}`,
    sku: `TB-${suffix}`,
    description: 'Soft bristle toothbrush',
    regularPrice: 10,
    salePrice: 8,
    stockQuantity: 20,
    category: category._id,
    isActive: true,
    isPublished: true,
    ...overrides,
  });
};

export const ADDRESS = {
  fullName: 'Rahim Uddin',
  phone: '01712-345678',
  addressLine1: 'House 12, Road 5, Dhanmondi',
  city: 'Dhaka',
};

export const orderBody = (overrides: Record<string, unknown> = {}) => ({
  shippingAddress: ADDRESS,
  shippingMethod: 'inside_dhaka',
  paymentMethod: 'cod',
  ...overrides,
});

export const addToCart = async (u: TestUser, productId: string, quantity = 1) => {
  const res = await request(app).post('/api/v1/cart/items').set(u.auth).send({ productId, quantity });
  if (res.status !== 201) throw new Error(`addToCart failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res;
};

let keySeq = 0;
export const uniqueKey = () => `test-key-${Date.now()}-${++keySeq}`;

export const buyNow = (u: TestUser, productId: string, quantity = 1, overrides: Record<string, unknown> = {}, key = uniqueKey()) =>
  request(app)
    .post('/api/v1/orders/buy-now')
    .set(u.auth)
    .set('Idempotency-Key', key)
    .send(orderBody({ productId, quantity, ...overrides }));

export const setStatus = (admin: TestUser, orderId: string, status: string, extra: Record<string, unknown> = {}) =>
  request(app).patch(`/api/v1/admin/orders/${orderId}/status`).set(admin.auth).send({ status, ...extra });

/** Drives a COD order from pending to delivered through the admin API. */
export const deliverOrder = async (admin: TestUser, orderId: string): Promise<void> => {
  const steps: Array<() => request.Test> = [
    () => request(app).patch(`/api/v1/admin/orders/${orderId}/confirm`).set(admin.auth).send({}),
    () => setStatus(admin, orderId, 'processing'),
    () => request(app).post(`/api/v1/admin/orders/${orderId}/courier`).set(admin.auth).send({ provider: 'in_house', trackingNumber: 'TRK-1' }),
    () => setStatus(admin, orderId, 'delivered'),
  ];
  for (const step of steps) {
    const res = await step();
    if (res.status >= 300) throw new Error(`deliverOrder step failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
};

export const stockOf = async (productId: unknown): Promise<number> =>
  (await Product.findById(productId).lean())!.stockQuantity;
