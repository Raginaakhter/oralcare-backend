import { Types } from 'mongoose';
import {
  Broadcast,
  IBroadcast,
  BroadcastAudience,
  BroadcastChannel,
  NotificationRecipient,
  INotificationRecipient,
} from '../models/staffNotification.models';
import { Notification } from '../models/notification.model';
import { User } from '../models/user.model';
import { Order } from '../models/order.model';
import { NewsletterSubscriber } from '../models/newsletterSubscriber.model';
import { CUSTOMER_ROLE } from '../config/permissions.config';
import { ENV } from '../config/env';
import { AppError } from '../utils/AppError';
import { pageParams, paginated, Paginated } from '../utils/query';
import { sendEmail, renderEmailLayout } from './mailer.service';

// ---------------------------------------------------------------------------
// Broadcasts
// ---------------------------------------------------------------------------

const RECENT_BUYER_DAYS = 90;

/** Customers (user id + email) in an audience. Newsletter subscribers have no user id. */
const resolveAudience = async (audience: BroadcastAudience): Promise<{ userId?: Types.ObjectId; email: string }[]> => {
  switch (audience) {
    case 'newsletter': {
      const subs = await NewsletterSubscriber.find({ status: 'subscribed' }).select('email').lean();
      return subs.map((s) => ({ email: s.email }));
    }
    case 'recent_buyers': {
      const ids = await Order.distinct('customer', {
        createdAt: { $gte: new Date(Date.now() - RECENT_BUYER_DAYS * 86_400_000) },
        status: { $nin: ['cancelled', 'failed'] },
      });
      const users = await User.find({ _id: { $in: ids }, role: CUSTOMER_ROLE }).select('email').lean();
      return users.map((u) => ({ userId: u._id, email: u.email }));
    }
    case 'no_orders': {
      const buyers = await Order.distinct('customer');
      const users = await User.find({ role: CUSTOMER_ROLE, _id: { $nin: buyers } }).select('email').lean();
      return users.map((u) => ({ userId: u._id, email: u.email }));
    }
    default: {
      const users = await User.find({ role: CUSTOMER_ROLE }).select('email').lean();
      return users.map((u) => ({ userId: u._id, email: u.email }));
    }
  }
};

const sendEmails = async (b: IBroadcast, targets: { email: string }[]): Promise<void> => {
  const text = `${b.message}${b.link ? `\n\n${b.link}` : ''}`;
  const subject = `${ENV.STORE_NAME}: ${b.title}`;
  let sent = 0;
  let failed = 0;
  for (const t of targets) {
    // eslint-disable-next-line no-await-in-loop
    const ok = await sendEmail({ to: t.email, subject, text, html: renderEmailLayout(b.title, text) });
    if (ok) sent += 1;
    else failed += 1;
    if ((sent + failed) % 50 === 0) {
      // eslint-disable-next-line no-await-in-loop
      await Broadcast.updateOne({ _id: b._id }, { $set: { sent, failed } });
    }
  }
  await Broadcast.updateOne(
    { _id: b._id },
    { $set: { sent, failed, status: sent === 0 && failed > 0 ? 'failed' : 'sent', sentAt: new Date() } }
  );
};

/**
 * Sends a message to customers. "push" creates in-app notifications at once;
 * "email" is sent in the background (progress shows in the list). SMS needs an
 * SMS provider integration, which this store does not have yet.
 */
export const createBroadcast = async (
  input: { title: string; message: string; link?: string; channel: BroadcastChannel; audience: BroadcastAudience },
  actorId: string
): Promise<IBroadcast> => {
  if (input.channel === 'sms') {
    throw new AppError('SMS sending is not available yet: no SMS provider is connected to the backend', 400);
  }
  const targets = await resolveAudience(input.audience);
  const unique = [...new Map(targets.map((t) => [t.email.toLowerCase(), t])).values()];
  const recipients = input.channel === 'push' ? unique.filter((t) => t.userId) : unique;
  if (!recipients.length) throw new AppError('Nobody is in this audience yet', 400);

  const b = await Broadcast.create({ ...input, recipients: recipients.length, createdBy: actorId });

  if (input.channel === 'push') {
    const docs = recipients.map((t) => ({
      user: t.userId,
      type: 'broadcast',
      title: input.title,
      message: input.message,
      data: { broadcastId: b._id.toString(), ...(input.link ? { link: input.link } : {}) },
    }));
    for (let i = 0; i < docs.length; i += 1000) {
      // eslint-disable-next-line no-await-in-loop
      await Notification.insertMany(docs.slice(i, i + 1000), { ordered: false });
    }
    b.sent = docs.length;
    b.status = 'sent';
    b.sentAt = new Date();
    await b.save();
    return b;
  }

  void sendEmails(b, recipients).catch(async (err) => {
    console.error('[broadcast] email send failed', err);
    await Broadcast.updateOne({ _id: b._id }, { $set: { status: 'failed' } }).catch(() => undefined);
  });
  return b;
};

export const listBroadcasts = async (q: { page?: number; limit?: number }): Promise<Paginated<Record<string, unknown>>> => {
  const { page, pageSize, skip } = pageParams(q.page, q.limit);
  const [items, total] = await Promise.all([
    Broadcast.find().sort({ createdAt: -1 }).skip(skip).limit(pageSize).populate('createdBy', 'fullName'),
    Broadcast.countDocuments(),
  ]);
  const pushIds = items.filter((b) => b.channel === 'push').map((b) => b._id.toString());
  const opened = pushIds.length
    ? await Notification.aggregate<{ _id: string; n: number }>([
        { $match: { type: 'broadcast', isRead: true, 'data.broadcastId': { $in: pushIds } } },
        { $group: { _id: '$data.broadcastId', n: { $sum: 1 } } },
      ])
    : [];
  const openedBy = new Map(opened.map((o) => [o._id, o.n]));
  return paginated(
    items.map((b) => ({
      ...b.toJSON<Record<string, unknown>>(),
      // Email opens are not tracked.
      opened: b.channel === 'push' ? openedBy.get(b._id.toString()) ?? 0 : null,
    })),
    total,
    page,
    pageSize
  );
};

// ---------------------------------------------------------------------------
// Notification email recipients
// ---------------------------------------------------------------------------

export const listRecipients = () => NotificationRecipient.find().sort({ createdAt: 1 });

export const createRecipient = async (input: Partial<INotificationRecipient>) => {
  try {
    return await NotificationRecipient.create(input);
  } catch (err) {
    if ((err as { code?: number }).code === 11000) throw new AppError('This email is already a recipient', 409);
    throw err;
  }
};

export const updateRecipient = async (id: string, input: Record<string, unknown>) => {
  const set: Record<string, unknown> = {};
  const unset: Record<string, 1> = {};
  for (const [k, v] of Object.entries(input)) {
    if (v === undefined) continue;
    if (v === null) unset[k] = 1;
    else set[k] = v;
  }
  try {
    const r = await NotificationRecipient.findByIdAndUpdate(
      id,
      { ...(Object.keys(set).length ? { $set: set } : {}), ...(Object.keys(unset).length ? { $unset: unset } : {}) },
      { returnDocument: 'after', runValidators: true }
    );
    if (!r) throw new AppError('Recipient not found', 404);
    return r;
  } catch (err) {
    if ((err as { code?: number }).code === 11000) throw new AppError('This email is already a recipient', 409);
    throw err;
  }
};

export const deleteRecipient = async (id: string): Promise<void> => {
  const res = await NotificationRecipient.deleteOne({ _id: id });
  if (res.deletedCount === 0) throw new AppError('Recipient not found', 404);
};
