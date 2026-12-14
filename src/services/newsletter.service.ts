import crypto from 'crypto';
import { QueryFilter } from 'mongoose';
import {
  NewsletterSubscriber,
  INewsletterSubscriber,
  SubscriberStatus,
} from '../models/newsletterSubscriber.model';
import { ENV } from '../config/env';
import { AppError } from '../utils/AppError';
import { escapeRegex } from '../utils/escapeRegex';
import { pageParams, paginated, Paginated } from '../utils/query';
import { sendNewsletterWelcomeEmail } from './mailer.service';
import type { SubscribeInput, UpdateSubscriberInput } from '../schemas/content.schemas';

const newToken = () => {
  const token = crypto.randomBytes(24).toString('hex');
  return { token, hash: crypto.createHash('sha256').update(token).digest('hex') };
};

const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

export const unsubscribeUrl = (token: string): string =>
  `${ENV.API_PUBLIC_URL}/api/v1/newsletter/unsubscribe?token=${token}`;

/**
 * Subscribes (or re-subscribes) an email. Already-subscribed emails succeed
 * quietly so the form can't be used to probe who is on the list.
 * The unsubscribe token rotates on every (re)subscribe; only its hash is stored.
 */
export const subscribe = async (
  input: SubscribeInput,
  opts: { sendWelcome?: boolean } = {}
): Promise<{ subscriber: INewsletterSubscriber; created: boolean; alreadySubscribed: boolean }> => {
  const existing = await NewsletterSubscriber.findOne({ email: input.email });
  if (existing?.status === 'subscribed') {
    return { subscriber: existing, created: false, alreadySubscribed: true };
  }

  const { token, hash } = newToken();
  let subscriber: INewsletterSubscriber;
  let created = false;
  if (existing) {
    existing.set({
      status: 'subscribed',
      name: input.name ?? existing.name,
      source: input.source ?? existing.source,
      unsubscribeTokenHash: hash,
      subscribedAt: new Date(),
      unsubscribedAt: null,
    });
    subscriber = await existing.save();
  } else {
    try {
      subscriber = await NewsletterSubscriber.create({ ...input, unsubscribeTokenHash: hash });
      created = true;
    } catch (err) {
      // Two submissions at once for the same new email.
      if ((err as { code?: number }).code === 11000) {
        const dup = await NewsletterSubscriber.findOne({ email: input.email });
        if (dup) return { subscriber: dup, created: false, alreadySubscribed: true };
      }
      throw err;
    }
  }

  if (opts.sendWelcome !== false) {
    await sendNewsletterWelcomeEmail({
      to: subscriber.email,
      name: subscriber.name,
      unsubscribeUrl: unsubscribeUrl(token),
    }).catch((e) => console.error('[newsletter] welcome email failed', e));
  }
  return { subscriber, created, alreadySubscribed: false };
};

export const unsubscribeByToken = async (token: string): Promise<INewsletterSubscriber> => {
  const subscriber = await NewsletterSubscriber.findOneAndUpdate(
    { unsubscribeTokenHash: hashToken(token) },
    { $set: { status: 'unsubscribed', unsubscribedAt: new Date() } },
    { returnDocument: 'after' }
  );
  if (!subscriber) throw new AppError('This unsubscribe link is invalid or has expired', 404);
  return subscriber;
};

// ---- Admin ----

const listFilter = (q: { status?: SubscriberStatus; search?: string }) => {
  const filter: QueryFilter<INewsletterSubscriber> = {};
  if (q.status) filter.status = q.status;
  if (q.search) {
    const re = new RegExp(escapeRegex(q.search), 'i');
    filter.$or = [{ email: re }, { name: re }];
  }
  return filter;
};

export const listSubscribers = async (q: {
  status?: SubscriberStatus;
  search?: string;
  page?: number;
  limit?: number;
}): Promise<Paginated<INewsletterSubscriber> & { counts: Record<SubscriberStatus, number> }> => {
  const { page, pageSize, skip } = pageParams(q.page, q.limit, 200);
  const filter = listFilter(q);
  const [items, total, subscribed, unsubscribed] = await Promise.all([
    NewsletterSubscriber.find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize),
    NewsletterSubscriber.countDocuments(filter),
    NewsletterSubscriber.countDocuments({ status: 'subscribed' }),
    NewsletterSubscriber.countDocuments({ status: 'unsubscribed' }),
  ]);
  return { ...paginated(items, total, page, pageSize), counts: { subscribed, unsubscribed } };
};

export const getSubscriber = async (id: string): Promise<INewsletterSubscriber> => {
  const s = await NewsletterSubscriber.findById(id);
  if (!s) throw new AppError('Subscriber not found', 404);
  return s;
};

export const updateSubscriber = async (
  id: string,
  input: UpdateSubscriberInput
): Promise<INewsletterSubscriber> => {
  const s = await getSubscriber(id);
  if (input.name !== undefined) s.name = input.name;
  if (input.status && input.status !== s.status) {
    s.status = input.status;
    if (input.status === 'unsubscribed') s.unsubscribedAt = new Date();
    else {
      s.subscribedAt = new Date();
      s.unsubscribedAt = null;
    }
  }
  return s.save();
};

export const deleteSubscriber = async (id: string): Promise<void> => {
  const res = await NewsletterSubscriber.deleteOne({ _id: id });
  if (res.deletedCount === 0) throw new AppError('Subscriber not found', 404);
};

const csvCell = (v: unknown): string => {
  const s = v instanceof Date ? v.toISOString() : String(v ?? '');
  // Neutralise spreadsheet formulas and quote every cell.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
};

/** CSV of subscribers (optionally one status) for importing into an email tool. */
export const exportSubscribersCsv = async (status?: SubscriberStatus): Promise<string> => {
  const rows = await NewsletterSubscriber.find(listFilter({ status })).sort({ createdAt: 1 }).lean();
  const header = ['email', 'name', 'status', 'source', 'subscribedAt', 'unsubscribedAt'];
  const lines = rows.map((r) =>
    [r.email, r.name, r.status, r.source, r.subscribedAt, r.unsubscribedAt].map(csvCell).join(',')
  );
  return [header.join(','), ...lines].join('\n');
};
