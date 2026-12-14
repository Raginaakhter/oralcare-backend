import { Types } from 'mongoose';
import {
  AdminNotification,
  IAdminNotification,
  AdminNotificationKind,
  NotificationRecipient,
  StaffEvent,
  ADMIN_NOTIFICATION_KINDS,
} from '../models/staffNotification.models';
import { Order, IOrder } from '../models/order.model';
import { Setting } from '../models/setting.model';
import { User } from '../models/user.model';
import { Product } from '../models/product.model';
import { ENV } from '../config/env';
import { AppError } from '../utils/AppError';
import { pageParams, paginated, Paginated } from '../utils/query';
import { sendEmail, renderEmailLayout } from './mailer.service';
import { renderStoredTemplate } from './emailTemplate.service';
import { getSectionInternal } from './settings.service';

export interface StaffAlertInput {
  kind: AdminNotificationKind;
  title: string;
  body: string;
  href?: string;
  data?: Record<string, unknown>;
  /** Email wording for recipients; defaults to title/body. */
  email?: { subject: string; text: string };
}

/**
 * Records a dashboard alert for all staff and emails every active recipient
 * subscribed to `event`. Never throws — alerts must not break the action that
 * triggered them. Call after the database work has committed.
 *
 * The emails go out in the background so the customer's request (placing an
 * order, sending a message) does not wait for them; pass awaitEmails to wait.
 */
export const alertStaff = async (
  event: StaffEvent,
  input: StaffAlertInput,
  opts: { awaitEmails?: boolean } = {}
): Promise<void> => {
  try {
    await AdminNotification.create({
      kind: input.kind,
      event,
      title: input.title,
      body: input.body,
      href: input.href,
      data: input.data,
    });
  } catch (err) {
    console.error('[alertStaff] failed to record alert', event, err);
  }
  const sending = emailRecipients(event, input.email ?? { subject: input.title, text: input.body }).catch((err) =>
    console.error('[alertStaff] failed to email recipients', event, err)
  );
  if (opts.awaitEmails) await sending;
};

const emailRecipients = async (event: StaffEvent, msg: { subject: string; text: string }): Promise<void> => {
  const recipients = await NotificationRecipient.find({ events: event, isActive: true }).select('email').lean();
  const to = new Set(recipients.map((r) => r.email));
  // The "Send new-order alerts to" address from Settings → Email & SMS.
  if (event === 'new_order') {
    const n = await getSectionInternal<{ staff?: { newOrderAlertEmail?: string } }>('notifications');
    if (n.staff?.newOrderAlertEmail) to.add(n.staff.newOrderAlertEmail.toLowerCase());
  }
  if (event === 'low_stock') {
    const n = await getSectionInternal<{ staff?: { lowStockAlerts?: boolean } }>('notifications');
    if (n.staff?.lowStockAlerts === false) return;
  }
  const subject = `${ENV.STORE_NAME}: ${msg.subject}`;
  for (const email of to) {
    await sendEmail({ to: email, subject, text: msg.text, html: renderEmailLayout(msg.subject, msg.text) });
  }
};

// ---------------------------------------------------------------------------
// Ready-made alerts
// ---------------------------------------------------------------------------

export const alertNewOrder = async (order: IOrder): Promise<void> => {
  const total = `${order.currency} ${order.grandTotal.toFixed(2)}`;
  const href = `/admin-dashboard/orders/${order._id}`;
  const email = await renderStoredTemplate(
    'admin_new_order',
    {
      customer_name: order.customerName,
      order_number: order.orderNumber,
      order_total: total,
      payment_method: order.paymentMethod === 'cod' ? 'Cash on delivery' : 'Online payment',
      tracking_code: '',
      admin_link: `${ENV.CLIENT_URL}${href}`,
      store_name: ENV.STORE_NAME,
    },
    { useDefault: true }
  ).catch(() => null);
  await alertStaff('new_order', {
    kind: 'order',
    title: `New order ${order.orderNumber}`,
    body: `${order.customerName} placed an order for ${total} (${order.paymentMethod.toUpperCase()}).`,
    href,
    data: { orderId: order._id.toString(), orderNumber: order.orderNumber, grandTotal: order.grandTotal },
    ...(email ? { email } : {}),
  });
};

/** Alerts for products that just reached their low-stock threshold or ran out. */
export const alertLowStock = async (
  lines: { productId: string; productName: string; before: number; after: number; threshold: number }[]
): Promise<void> => {
  for (const l of lines) {
    const crossed = l.before > l.threshold && l.after <= l.threshold;
    const ranOut = l.before > 0 && l.after <= 0;
    if (!crossed && !ranOut) continue;
    await alertStaff('low_stock', {
      kind: 'stock',
      title: l.after <= 0 ? `Out of stock: ${l.productName}` : `Low stock: ${l.productName}`,
      body:
        l.after <= 0
          ? `${l.productName} is now out of stock.`
          : `${l.productName} has ${l.after} unit(s) left (reorder point ${l.threshold}).`,
      href: `/admin-dashboard/products/${l.productId}`,
      data: { productId: l.productId, stock: l.after },
    });
  }
};

// ---------------------------------------------------------------------------
// Dashboard inbox (GET /admin/notifications ...)
// ---------------------------------------------------------------------------

const toView = (n: IAdminNotification | (IAdminNotification & { readBy: Types.ObjectId[] }), userId: string) => {
  const o = (typeof (n as IAdminNotification).toJSON === 'function' ? (n as IAdminNotification).toJSON() : n) as Record<
    string,
    unknown
  >;
  const readBy = (n.readBy ?? []) as Types.ObjectId[];
  const { readBy: _r, ...rest } = o;
  return { ...rest, read: readBy.some((id) => id.toString() === userId) };
};

export const listAdminNotifications = async (
  userId: string,
  q: { kind?: AdminNotificationKind; unreadOnly?: boolean; page?: number; limit?: number }
): Promise<Paginated<unknown> & { unreadCount: number; unreadByKind: Record<string, number> }> => {
  const { page, pageSize, skip } = pageParams(q.page, q.limit, 100);
  const uid = new Types.ObjectId(userId);
  const filter: Record<string, unknown> = {};
  if (q.kind) filter.kind = q.kind;
  if (q.unreadOnly) filter.readBy = { $ne: uid };
  const [items, total, unread] = await Promise.all([
    AdminNotification.find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize),
    AdminNotification.countDocuments(filter),
    AdminNotification.aggregate<{ _id: string; count: number }>([
      { $match: { readBy: { $ne: uid } } },
      { $group: { _id: '$kind', count: { $sum: 1 } } },
    ]),
  ]);
  const unreadByKind = Object.fromEntries(ADMIN_NOTIFICATION_KINDS.map((k) => [k, 0]));
  for (const r of unread) unreadByKind[r._id] = r.count;
  return {
    ...paginated(
      items.map((n) => toView(n, userId)),
      total,
      page,
      pageSize
    ),
    unreadCount: unread.reduce((s, r) => s + r.count, 0),
    unreadByKind,
  };
};

export const markAdminNotificationRead = async (userId: string, id: string) => {
  const n = await AdminNotification.findByIdAndUpdate(
    id,
    { $addToSet: { readBy: new Types.ObjectId(userId) } },
    { returnDocument: 'after' }
  );
  if (!n) throw new AppError('Notification not found', 404);
  return toView(n, userId);
};

export const markAllAdminNotificationsRead = async (userId: string): Promise<number> => {
  const uid = new Types.ObjectId(userId);
  const res = await AdminNotification.updateMany({ readBy: { $ne: uid } }, { $addToSet: { readBy: uid } });
  return res.modifiedCount;
};

// ---------------------------------------------------------------------------
// Daily sales summary (sent once a day after DAILY_SUMMARY_HOUR, Asia/Dhaka)
// ---------------------------------------------------------------------------

const dhakaParts = (d = new Date()) => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Dhaka',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(d)
      .map((p) => [p.type, p.value])
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
};

/** Returns true when a summary was sent. Safe to call often and from several servers. */
export const sendDailySummaryIfDue = async (now = new Date()): Promise<boolean> => {
  const { date, hour } = dhakaParts(now);
  if (hour < Math.floor(ENV.DAILY_SUMMARY_HOUR)) return false;

  const [subscribed, notifSettings] = await Promise.all([
    NotificationRecipient.countDocuments({ events: 'daily_summary', isActive: true }),
    getSectionInternal<{ staff?: { dailySummary?: boolean } }>('notifications'),
  ]);
  if (!subscribed && !notifSettings.staff?.dailySummary) return false;

  // Claim today's run atomically so only one server sends it.
  try {
    const claimed = await Setting.findOneAndUpdate(
      { key: 'job:daily_summary', 'value.lastDate': { $ne: date } },
      { $set: { 'value.lastDate': date } },
      { upsert: true, returnDocument: 'after' }
    );
    if (!claimed) return false;
  } catch (err) {
    if ((err as { code?: number }).code === 11000) return false;
    throw err;
  }

  const start = new Date(`${date}T00:00:00+06:00`);
  const [stats] = await Order.aggregate<{ orders: number; revenue: number; cancelled: number }>([
    { $match: { createdAt: { $gte: start, $lte: now } } },
    {
      $group: {
        _id: null,
        orders: { $sum: 1 },
        revenue: { $sum: { $cond: [{ $in: ['$status', ['cancelled', 'failed']] }, 0, '$grandTotal'] } },
        cancelled: { $sum: { $cond: [{ $in: ['$status', ['cancelled', 'failed']] }, 1, 0] } },
      },
    },
  ]);
  const [pending, newCustomers, lowStock] = await Promise.all([
    Order.countDocuments({ status: 'pending' }),
    User.countDocuments({ role: 'user', createdAt: { $gte: start, $lte: now } }),
    Product.countDocuments({ isDeleted: false, $expr: { $lte: ['$stockQuantity', '$lowStockThreshold'] } }),
  ]);
  const s = stats ?? { orders: 0, revenue: 0, cancelled: 0 };
  const body = [
    `Sales summary for ${date}`,
    '',
    `Orders: ${s.orders} (${s.cancelled} cancelled/failed)`,
    `Revenue: ${ENV.CURRENCY} ${s.revenue.toFixed(2)}`,
    `New customers: ${newCustomers}`,
    `Orders waiting for confirmation: ${pending}`,
    `Products at or below their reorder point: ${lowStock}`,
    '',
    `Dashboard: ${ENV.CLIENT_URL}/admin-dashboard`,
  ].join('\n');
  await alertStaff('daily_summary', {
    kind: 'system',
    title: `Daily summary — ${date}`,
    body,
    href: '/admin-dashboard',
    data: { date, ...s, newCustomers, pending, lowStock },
  }, { awaitEmails: true });
  return true;
};
