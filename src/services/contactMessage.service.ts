import { QueryFilter, Types } from 'mongoose';
import {
  ContactMessage,
  IContactMessage,
  ContactStatus,
  ContactPriority,
  ContactSource,
  CONTACT_STATUSES,
} from '../models/contactMessage.model';
import { User } from '../models/user.model';
import { ENV } from '../config/env';
import { AppError } from '../utils/AppError';
import { escapeRegex } from '../utils/escapeRegex';
import { generateContactNumber } from '../utils/orderNumbers';
import { pageParams, paginated, Paginated } from '../utils/query';
import { sendEmail, renderEmailLayout } from './mailer.service';
import { alertStaff } from './staffAlert.service';

/** Storefront contact form (POST /contact-messages). */
export const createContactMessage = async (
  input: {
    name: string;
    email: string;
    phone?: string;
    subject: string;
    message: string;
    orderNumber?: string;
    source: ContactSource;
  },
  ctx: { userId?: string; ip?: string }
): Promise<IContactMessage> => {
  const msg = await ContactMessage.create({
    ticketNumber: await generateContactNumber(),
    name: input.name,
    email: input.email,
    phone: input.phone?.replace(/[\s-]/g, ''),
    subject: input.subject,
    source: input.orderNumber && input.source === 'contact_form' ? 'order' : input.source,
    orderNumber: input.orderNumber,
    customer: ctx.userId ? new Types.ObjectId(ctx.userId) : null,
    messages: [{ from: 'customer', text: input.message, at: new Date() }],
    lastMessageAt: new Date(),
    ip: ctx.ip,
  });
  await alertStaff('contact_message', {
    kind: 'support',
    title: `New message: ${input.subject}`,
    body: `${input.name} (${input.email}) wrote: ${input.message.slice(0, 300)}`,
    href: `/admin-dashboard/support?id=${msg._id}`,
    data: { contactMessageId: msg._id.toString(), ticketNumber: msg.ticketNumber },
  });
  return msg;
};

export const listContactMessages = async (q: {
  status?: ContactStatus[];
  priority?: ContactPriority[];
  source?: ContactSource;
  search?: string;
  page?: number;
  limit?: number;
}): Promise<Paginated<Record<string, unknown>> & { counts: Record<string, number> }> => {
  const { page, pageSize, skip } = pageParams(q.page, q.limit);
  const filter: QueryFilter<IContactMessage> = {};
  if (q.priority?.length) filter.priority = { $in: q.priority };
  if (q.source) filter.source = q.source;
  if (q.search) {
    const re = new RegExp(escapeRegex(q.search), 'i');
    filter.$or = [{ ticketNumber: re }, { name: re }, { email: re }, { phone: re }, { subject: re }, { orderNumber: re }];
  }
  const statusFilter = q.status?.length ? { ...filter, status: { $in: q.status } } : filter;
  const [items, total, byStatus] = await Promise.all([
    ContactMessage.find(statusFilter)
      .sort({ status: 1, lastMessageAt: -1 })
      .skip(skip)
      .limit(pageSize)
      .lean(),
    ContactMessage.countDocuments(statusFilter),
    ContactMessage.aggregate<{ _id: ContactStatus; count: number }>([
      { $match: filter },
      { $group: { _id: '$status', count: { $sum: 1 } } },
    ]),
  ]);
  const counts = Object.fromEntries(CONTACT_STATUSES.map((s) => [s, 0]));
  for (const r of byStatus) counts[r._id] = r.count;
  return {
    // The list shows a preview; the full thread comes from GET /:id.
    ...paginated(
      items.map(({ messages, ...m }) => ({
        ...m,
        messageCount: messages.length,
        lastMessage: messages[messages.length - 1] ?? null,
      })),
      total,
      page,
      pageSize
    ),
    counts,
  };
};

export const getContactMessage = async (id: string): Promise<IContactMessage> => {
  const m = await ContactMessage.findById(id).populate('customer', 'fullName email phone');
  if (!m) throw new AppError('Message not found', 404);
  return m;
};

export const replyToContactMessage = async (
  id: string,
  input: { message: string; status?: ContactStatus; sendEmail: boolean },
  actorId: string
): Promise<IContactMessage> => {
  const [m, staff] = await Promise.all([
    ContactMessage.findById(id),
    User.findById(actorId).select('fullName'),
  ]);
  if (!m) throw new AppError('Message not found', 404);

  let emailed = false;
  if (input.sendEmail) {
    const subject = `Re: ${m.subject} [${m.ticketNumber}]`;
    const text = `Hi ${m.name},\n\n${input.message}\n\n— ${staff?.fullName ?? 'Support'}, ${ENV.STORE_NAME}`;
    emailed = await sendEmail({ to: m.email, subject, text, html: renderEmailLayout(subject, text) });
  }
  const status = input.status ?? 'pending';
  m.messages.push({
    from: 'staff',
    text: input.message,
    by: new Types.ObjectId(actorId),
    byName: staff?.fullName,
    emailed,
    at: new Date(),
  });
  m.status = status;
  m.resolvedAt = status === 'resolved' ? new Date() : null;
  m.lastMessageAt = new Date();
  await m.save();
  return m;
};

export const updateContactMessage = async (
  id: string,
  input: { status?: ContactStatus; priority?: ContactPriority }
): Promise<IContactMessage> => {
  const set: Record<string, unknown> = {};
  if (input.priority) set.priority = input.priority;
  if (input.status) {
    set.status = input.status;
    set.resolvedAt = input.status === 'resolved' ? new Date() : null;
  }
  const m = await ContactMessage.findByIdAndUpdate(id, { $set: set }, { returnDocument: 'after' });
  if (!m) throw new AppError('Message not found', 404);
  return m;
};
