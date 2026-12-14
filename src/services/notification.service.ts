import { Types } from 'mongoose';
import { Notification, INotification, NotificationType } from '../models/notification.model';
import type { IOrder } from '../models/order.model';
import type { OrderStatus } from '../config/order.config';
import { sendNotificationEmail } from './mailer.service';
import { AppError } from '../utils/AppError';
import { pageParams, paginated, Paginated } from '../utils/query';
import { ENV } from '../config/env';
import { getCustomerEventSettings } from './settings.service';
import { renderStoredTemplate, TemplateKey, TemplateVars } from './emailTemplate.service';

export interface NotifyInput {
  userId: Types.ObjectId | string;
  email?: string;
  type: NotificationType;
  title: string;
  message: string;
  orderId?: Types.ObjectId | string | null;
  data?: Record<string, unknown>;
  /** Email wording from an editable template (in-app text stays as is). */
  emailContent?: { subject: string; text: string } | null;
}

/**
 * Persists an in-app notification and sends an email (unless the store turned
 * that customer email off under Settings → Email & SMS).
 * Never throws: notification failures must not break order flows.
 * Call AFTER the transaction commits.
 */
export const notify = async (input: NotifyInput): Promise<void> => {
  try {
    await Notification.create({
      user: input.userId,
      type: input.type,
      title: input.title,
      message: input.message,
      order: input.orderId ?? null,
      data: input.data,
    });
    if (input.email) {
      const events = await getCustomerEventSettings();
      if (events[input.type] === false) return;
      await sendNotificationEmail({
        to: input.email,
        subject: input.emailContent?.subject ?? `${ENV.STORE_NAME}: ${input.title}`,
        text: input.emailContent?.text ?? input.message,
      });
    }
  } catch (err) {
    console.error('[notify] failed to deliver notification', input.type, err);
  }
};

type OrderForEmail = Pick<IOrder, '_id' | 'customer' | 'customerEmail' | 'orderNumber' | 'courier'> &
  Partial<Pick<IOrder, 'customerName' | 'grandTotal' | 'paymentMethod' | 'currency'>>;

const orderVars = (order: OrderForEmail): TemplateVars => ({
  customer_name: order.customerName ?? '',
  order_number: order.orderNumber,
  order_total:
    typeof order.grandTotal === 'number' ? `${order.currency ?? ENV.CURRENCY} ${order.grandTotal.toFixed(2)}` : '',
  payment_method: order.paymentMethod === 'cod' ? 'Cash on delivery' : order.paymentMethod ? 'Online payment' : '',
  tracking_code: order.courier?.trackingNumber ?? '',
  admin_link: `${ENV.CLIENT_URL}/admin-dashboard/orders/${order._id}`,
  store_name: ENV.STORE_NAME,
});

/** Template-based email for an order event, when that template exists. */
const orderEmail = async (key: TemplateKey | undefined, order: OrderForEmail, extra?: string) => {
  if (!key) return null;
  const r = await renderStoredTemplate(key, orderVars(order)).catch(() => null);
  return r ? { subject: r.subject, text: extra ? `${r.text}\n\n${extra}` : r.text } : null;
};

const STATUS_TEMPLATES: Partial<
  Record<OrderStatus, { type: NotificationType; title: string; body: (n: string) => string }>
> = {
  confirmed: { type: 'order_confirmed', title: 'Order confirmed', body: (n) => `Your order ${n} has been confirmed.` },
  processing: { type: 'order_processing', title: 'Order processing', body: (n) => `We are preparing your order ${n}.` },
  delivered: { type: 'order_delivered', title: 'Order delivered', body: (n) => `Your order ${n} has been delivered. Thank you for shopping with us!` },
  cancelled: { type: 'order_cancelled', title: 'Order cancelled', body: (n) => `Your order ${n} has been cancelled.` },
  failed: { type: 'order_failed', title: 'Order failed', body: (n) => `Your order ${n} could not be completed.` },
  returned: { type: 'order_returned', title: 'Order returned', body: (n) => `Your order ${n} has been marked as returned.` },
  refunded: { type: 'order_refunded', title: 'Order refunded', body: (n) => `Your order ${n} has been fully refunded.` },
};

export const notifyOrderPlaced = async (order: IOrder): Promise<void> =>
  notify({
    userId: order.customer,
    email: order.customerEmail,
    type: 'order_placed',
    title: 'Order placed',
    message: `Thank you! Your order ${order.orderNumber} (total ${order.currency} ${order.grandTotal.toFixed(2)}) has been placed.`,
    orderId: order._id,
    data: { orderNumber: order.orderNumber, grandTotal: order.grandTotal },
    emailContent: await orderEmail('order_placed', order),
  });

const STATUS_TEMPLATE_KEYS: Partial<Record<OrderStatus, TemplateKey>> = {
  confirmed: 'order_confirmed',
  delivered: 'order_delivered',
  cancelled: 'order_cancelled',
};

/**
 * Sent once, when the courier first picks the parcel up. There is no "shipped"
 * order status (the order stays "processing" until delivered).
 */
export const notifyOrderShipped = async (order: OrderForEmail): Promise<void> => {
  let message = `Your order ${order.orderNumber} has been handed to the courier.`;
  if (order.courier?.trackingNumber) message += ` Tracking number: ${order.courier.trackingNumber}.`;
  await notify({
    userId: order.customer,
    email: order.customerEmail,
    type: 'order_shipped',
    title: 'Order on its way',
    message,
    orderId: order._id,
    data: { orderNumber: order.orderNumber },
    emailContent: await orderEmail('order_shipped', order),
  });
};

export const notifyOrderStatus = async (
  order: OrderForEmail,
  status: OrderStatus,
  customerNote?: string
): Promise<void> => {
  const tpl = STATUS_TEMPLATES[status];
  if (!tpl) return;
  let message = tpl.body(order.orderNumber);
  if (customerNote) message += ` ${customerNote}`;
  await notify({
    userId: order.customer,
    email: order.customerEmail,
    type: tpl.type,
    title: tpl.title,
    message,
    orderId: order._id,
    data: { orderNumber: order.orderNumber, status },
    emailContent: await orderEmail(STATUS_TEMPLATE_KEYS[status], order, customerNote),
  });
};

// ---- Customer inbox ----

export const listNotifications = async (
  userId: string,
  opts: { page?: number; limit?: number; unreadOnly?: boolean }
): Promise<Paginated<INotification> & { unreadCount: number }> => {
  const { page, pageSize, skip } = pageParams(opts.page, opts.limit, 100);
  const filter: Record<string, unknown> = { user: userId };
  if (opts.unreadOnly) filter.isRead = false;
  const [items, total, unreadCount] = await Promise.all([
    Notification.find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize),
    Notification.countDocuments(filter),
    Notification.countDocuments({ user: userId, isRead: false }),
  ]);
  return { ...paginated(items, total, page, pageSize), unreadCount };
};

export const markNotificationRead = async (
  userId: string,
  id: string
): Promise<INotification> => {
  const n = await Notification.findOneAndUpdate(
    { _id: id, user: userId },
    { $set: { isRead: true, readAt: new Date() } },
    { returnDocument: 'after' }
  );
  if (!n) throw new AppError('Notification not found', 404);
  return n;
};

export const markAllNotificationsRead = async (userId: string): Promise<number> => {
  const res = await Notification.updateMany(
    { user: userId, isRead: false },
    { $set: { isRead: true, readAt: new Date() } }
  );
  return res.modifiedCount;
};
