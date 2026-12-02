import { Request } from 'express';
import { asyncHandler } from '../utils/asyncHandler';
import { AppError } from '../utils/AppError';
import { asString, asPositiveInt, asBool, asDate, asEnumList, isObjectId, requireObjectIdParam } from '../utils/query';
import { User } from '../models/user.model';
import { CONTACT_STATUSES, CONTACT_PRIORITIES, CONTACT_SOURCES, ContactSource } from '../models/contactMessage.model';
import { ADMIN_NOTIFICATION_KINDS, AdminNotificationKind } from '../models/staffNotification.models';
import { ACTIVITY_AREAS } from '../models/activityLog.model';
import { SHIPMENT_STATUSES, COURIER_PROVIDERS } from '../config/order.config';
import * as contact from '../services/contactMessage.service';
import * as carts from '../services/abandonedCart.service';
import * as shipping from '../services/shipping.service';
import * as settings from '../services/settings.service';
import * as alerts from '../services/staffAlert.service';
import * as broadcasts from '../services/broadcast.service';
import * as templates from '../services/emailTemplate.service';
import * as media from '../services/mediaAsset.service';
import * as pages from '../services/page.service';
import * as activity from '../services/activityLog.service';

const paging = (req: Request, limit = 20) => ({
  page: asPositiveInt(req.query.page, 1),
  limit: asPositiveInt(req.query.limit, limit),
});
const range = (req: Request) => ({ from: asDate(req.query.from, 'from'), to: asDate(req.query.to, 'to') });
const id = (req: Request, name: string) => requireObjectIdParam(req.params.id, name);
const actor = (req: Request) => req.user!.id;

// ---------------------------------------------------------------- Contact messages
export const submitContactMessage = asyncHandler(async (req, res) => {
  const { website: _honeypot, ...input } = req.body;
  const msg = await contact.createContactMessage(input, { userId: req.user?.id, ip: req.ip });
  res.status(201).json({
    success: true,
    message: "Thanks! We've received your message and will reply by email soon.",
    data: { id: msg._id, ticketNumber: msg.ticketNumber },
  });
});

export const listContactMessages = asyncHandler(async (req, res) => {
  const source = asString(req.query.source);
  if (source && !CONTACT_SOURCES.includes(source as ContactSource)) throw new AppError('Invalid source', 400);
  res.json({
    success: true,
    data: await contact.listContactMessages({
      status: asEnumList(req.query.status, CONTACT_STATUSES, 'status'),
      priority: asEnumList(req.query.priority, CONTACT_PRIORITIES, 'priority'),
      source: source as ContactSource | undefined,
      search: asString(req.query.search),
      ...paging(req),
    }),
  });
});
export const getContactMessage = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await contact.getContactMessage(id(req, 'message id')) });
});
export const replyContactMessage = asyncHandler(async (req, res) => {
  const m = await contact.replyToContactMessage(id(req, 'message id'), req.body, actor(req));
  const last = m.messages[m.messages.length - 1];
  res.status(201).json({
    success: true,
    message: req.body.sendEmail && !last.emailed ? 'Reply saved, but the email could not be sent' : 'Reply sent',
    data: m,
  });
});
export const updateContactMessage = asyncHandler(async (req, res) => {
  res.json({ success: true, message: 'Message updated', data: await contact.updateContactMessage(id(req, 'message id'), req.body) });
});

// ---------------------------------------------------------------- Abandoned carts
export const listAbandonedCarts = asyncHandler(async (req, res) => {
  const state = asString(req.query.state);
  if (state && !carts.CART_STATES.includes(state as carts.CartState)) {
    throw new AppError('Invalid state', 400, { allowed: carts.CART_STATES });
  }
  res.json({
    success: true,
    data: await carts.listAbandonedCarts({ state: state as carts.CartState | undefined, search: asString(req.query.search), ...paging(req) }),
  });
});
export const remindAbandonedCart = asyncHandler(async (req, res) => {
  res.json({ success: true, message: 'Reminder sent', data: await carts.remindAbandonedCart(id(req, 'cart id'), req.body ?? {}) });
});

// ---------------------------------------------------------------- Shipments & delivery charges
export const listShipments = asyncHandler(async (req, res) => {
  res.json({
    success: true,
    data: await shipping.listShipments({
      status: asEnumList(req.query.status, SHIPMENT_STATUSES, 'status'),
      provider: asEnumList(req.query.provider, COURIER_PROVIDERS, 'provider'),
      search: asString(req.query.search),
      ...range(req),
      ...paging(req),
    }),
  });
});
export const getShippingSettings = asyncHandler(async (_req, res) => {
  res.json({ success: true, data: await settings.getShippingSettings() });
});
export const updateShippingSettings = asyncHandler(async (req, res) => {
  res.json({
    success: true,
    message: 'Delivery charges saved',
    data: await settings.updateShippingSettings(req.body, actor(req)),
  });
});

// ---------------------------------------------------------------- Store settings
export const getSettings = asyncHandler(async (_req, res) => {
  res.json({ success: true, data: await settings.getAllSettings() });
});
export const updateSettingsSection = asyncHandler(async (req, res) => {
  const section = String(req.params.section);
  res.json({
    success: true,
    message: 'Settings saved',
    data: await settings.updateSettingsSection(section, req.body, actor(req)),
  });
});
export const publicSettings = asyncHandler(async (_req, res) => {
  res.json({ success: true, data: await settings.getPublicSettings() });
});

// ---------------------------------------------------------------- Dashboard notifications
export const listAdminNotifications = asyncHandler(async (req, res) => {
  const kind = asString(req.query.kind);
  if (kind && !ADMIN_NOTIFICATION_KINDS.includes(kind as AdminNotificationKind)) {
    throw new AppError('Invalid kind', 400, { allowed: ADMIN_NOTIFICATION_KINDS });
  }
  res.json({
    success: true,
    data: await alerts.listAdminNotifications(actor(req), {
      kind: kind as AdminNotificationKind | undefined,
      unreadOnly: asBool(req.query.unreadOnly) ?? asBool(req.query.unread),
      ...paging(req, 30),
    }),
  });
});
export const markAdminNotificationRead = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await alerts.markAdminNotificationRead(actor(req), id(req, 'notification id')) });
});
export const markAllAdminNotificationsRead = asyncHandler(async (req, res) => {
  const updated = await alerts.markAllAdminNotificationsRead(actor(req));
  res.json({ success: true, message: `${updated} notification(s) marked as read`, data: { updated } });
});

export const listBroadcasts = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await broadcasts.listBroadcasts(paging(req)) });
});
export const createBroadcast = asyncHandler(async (req, res) => {
  const b = await broadcasts.createBroadcast(req.body, actor(req));
  res.status(201).json({
    success: true,
    message: b.channel === 'push' ? `Sent to ${b.sent} customer(s)` : `Sending to ${b.recipients} recipient(s)`,
    data: b,
  });
});

// ---------------------------------------------------------------- Notification emails
export const listRecipients = asyncHandler(async (_req, res) => {
  res.json({ success: true, data: await broadcasts.listRecipients() });
});
export const createRecipient = asyncHandler(async (req, res) => {
  res.status(201).json({ success: true, message: 'Recipient added', data: await broadcasts.createRecipient(req.body) });
});
export const updateRecipient = asyncHandler(async (req, res) => {
  res.json({ success: true, message: 'Recipient updated', data: await broadcasts.updateRecipient(id(req, 'recipient id'), req.body) });
});
export const deleteRecipient = asyncHandler(async (req, res) => {
  await broadcasts.deleteRecipient(id(req, 'recipient id'));
  res.json({ success: true, message: 'Recipient removed' });
});

export const listEmailTemplates = asyncHandler(async (_req, res) => {
  res.json({ success: true, data: await templates.listTemplates() });
});
export const getEmailTemplate = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await templates.getTemplate(String(req.params.key)) });
});
export const saveEmailTemplate = asyncHandler(async (req, res) => {
  res.json({
    success: true,
    message: 'Template saved',
    data: await templates.saveTemplate(String(req.params.key), req.body, actor(req)),
  });
});
export const testEmailTemplate = asyncHandler(async (req, res) => {
  let to: string | undefined = req.body.to;
  if (!to) to = (await User.findById(actor(req)).select('email'))?.email;
  if (!to) throw new AppError('No email address to send the test to', 400);
  const r = await templates.sendTestTemplate(String(req.params.key), to, { subject: req.body.subject, body: req.body.body });
  if (!r.delivered) throw new AppError('The test email could not be sent. Check the mail settings.', 502);
  res.json({ success: true, message: `Test email sent to ${r.to}`, data: r });
});

// ---------------------------------------------------------------- Media library
export const listMedia = asyncHandler(async (req, res) => {
  res.json({
    success: true,
    data: await media.listMediaAssets({
      folder: asString(req.query.folder),
      search: asString(req.query.search),
      type: asString(req.query.type),
      ...paging(req, 40),
    }),
  });
});

// ---------------------------------------------------------------- Pages & FAQ
export const listPages = asyncHandler(async (_req, res) => {
  res.json({ success: true, data: await pages.listPages() });
});
export const getPageAdmin = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await pages.getPageAdmin(String(req.params.slug)) });
});
export const savePage = asyncHandler(async (req, res) => {
  res.json({ success: true, message: 'Page saved', data: await pages.savePage(String(req.params.slug), req.body, actor(req)) });
});
export const publicPage = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await pages.getPublicPage(String(req.params.slug)) });
});

export const listFaqs = asyncHandler(async (req, res) => {
  res.json({
    success: true,
    data: await pages.listFaqsAdmin({
      search: asString(req.query.search),
      category: asString(req.query.category),
      isActive: asBool(req.query.isActive),
    }),
  });
});
export const createFaq = asyncHandler(async (req, res) => {
  res.status(201).json({ success: true, message: 'FAQ added', data: await pages.createFaq(req.body, actor(req)) });
});
export const updateFaq = asyncHandler(async (req, res) => {
  res.json({ success: true, message: 'FAQ updated', data: await pages.updateFaq(id(req, 'FAQ id'), req.body, actor(req)) });
});
export const deleteFaq = asyncHandler(async (req, res) => {
  await pages.deleteFaq(id(req, 'FAQ id'));
  res.json({ success: true, message: 'FAQ deleted' });
});
export const publicFaqs = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await pages.publicFaqs(asString(req.query.category)) });
});

// ---------------------------------------------------------------- Activity log
export const listActivity = asyncHandler(async (req, res) => {
  const actorId = asString(req.query.actor);
  if (actorId && !isObjectId(actorId)) throw new AppError('Invalid actor id', 400);
  res.json({
    success: true,
    data: await activity.listActivity({
      actor: actorId,
      area: asEnumList(req.query.area, ACTIVITY_AREAS, 'area'),
      search: asString(req.query.search),
      ...range(req),
      ...paging(req, 50),
    }),
  });
});
