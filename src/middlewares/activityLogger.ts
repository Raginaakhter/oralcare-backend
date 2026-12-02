import { Request, Response, NextFunction } from 'express';
import type { ActivityArea } from '../models/activityLog.model';
import { CUSTOMER_ROLE } from '../config/permissions.config';
import { recordActivity } from '../services/activityLog.service';

/**
 * Records every successful create / update / delete made by a staff member
 * (any signed-in user whose role is not "customer") in the activity log.
 * Mounted once in front of the API routes; sign-in is logged by the auth
 * controller because req.user does not exist yet at that point.
 */

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Requests that are not worth an entry. */
const SKIP = [
  /^\/auth\/(refresh|login|logout|register|verify-email|resend-verification|forgot-password|verify-reset-otp|reset-password)$/,
  /^\/(admin\/)?notifications(\/|$)/,
  /^\/(cart|newsletter|payments\/callback)(\/|$)/,
];

const AREA_BY_RESOURCE: Record<string, ActivityArea> = {
  orders: 'orders',
  returns: 'orders',
  refunds: 'orders',
  shipments: 'orders',
  'pre-orders': 'orders',
  'pre-order-products': 'orders',
  invoices: 'orders',
  'abandoned-carts': 'customers',
  customers: 'customers',
  products: 'catalog',
  categories: 'catalog',
  brands: 'catalog',
  combos: 'marketing',
  offers: 'marketing',
  'flash-sales': 'marketing',
  coupons: 'marketing',
  broadcasts: 'marketing',
  deals: 'marketing',
  banners: 'content',
  footer: 'content',
  uploads: 'content',
  media: 'content',
  blog: 'content',
  looks: 'content',
  testimonials: 'content',
  'instagram-posts': 'content',
  reviews: 'content',
  newsletter: 'content',
  pages: 'content',
  faqs: 'content',
  expenses: 'finance',
  payments: 'finance',
  reports: 'finance',
  'contact-messages': 'support',
  users: 'staff',
  roles: 'staff',
  permissions: 'staff',
  auth: 'auth',
  settings: 'settings',
  shipping: 'settings',
  'notification-recipients': 'settings',
  'email-templates': 'settings',
};

const LABELS: Record<string, string> = {
  'PATCH /orders/:id/status': 'Changed order status',
  'PATCH /orders/:id/confirm': 'Confirmed order',
  'PATCH /orders/:id/cancel': 'Cancelled order',
  'PATCH /orders/:id': 'Edited order',
  'PATCH /orders/:id/shipping': 'Edited order shipping details',
  'POST /orders/:id/courier': 'Assigned courier',
  'PATCH /orders/:id/tracking': 'Updated tracking number',
  'POST /orders/:id/notes': 'Added order note',
  'PATCH /orders/:id/cancellation-request': 'Reviewed cancellation request',
  'POST /orders/:id/shipment/events': 'Added shipment update',
  'POST /orders/:id/shipment/sync': 'Synced shipment',
  'POST /orders/expire-unpaid': 'Expired unpaid orders',
  'PATCH /returns/:id/status': 'Updated return status',
  'POST /refunds': 'Issued refund',
  'PATCH /refunds/:id/status': 'Updated refund status',
  'PATCH /products/:id/stock': 'Adjusted stock',
  'PATCH /products/:id/restore': 'Restored product',
  'POST /products/:id/images': 'Added product image',
  'DELETE /products/:id/images/:id': 'Removed product image',
  'PATCH /products/:id/thumbnail': 'Changed product thumbnail',
  'POST /contact-messages/:id/replies': 'Replied to contact message',
  'PATCH /contact-messages/:id': 'Updated contact message',
  'POST /pre-orders/:id/convert': 'Converted pre-order to order',
  'PATCH /pre-orders/:id/status': 'Changed pre-order status',
  'POST /abandoned-carts/:id/remind': 'Sent abandoned-cart reminder',
  'PUT /shipping/settings': 'Updated delivery charges',
  'POST /auth/change-password': 'Changed own password',
  'PATCH /auth/me': 'Updated own profile',
  'DELETE /auth/sessions/:id': 'Signed out a session',
  'POST /auth/logout-all': 'Signed out of all devices',
  'PUT /email-templates/:key': 'Edited email template',
  'POST /email-templates/:key/test': 'Sent test email',
  'POST /broadcasts': 'Sent broadcast',
  'PATCH /banners/:id/status': 'Changed banner status',
  'POST /uploads/banner': 'Uploaded banner image',
  'POST /uploads/footer': 'Uploaded footer image',
  'POST /uploads/content': 'Uploaded image',
  'POST /uploads/product': 'Uploaded product image',
  'PATCH /reviews/:id': 'Moderated review',
};

const IRREGULAR: Record<string, string> = {
  categories: 'category',
  'flash-sales': 'flash sale',
  faqs: 'FAQ',
  'pre-order-products': 'pre-order product',
  'instagram-posts': 'Instagram post',
  'notification-recipients': 'notification recipient',
  'email-templates': 'email template',
  'contact-messages': 'contact message',
  'abandoned-carts': 'abandoned cart',
  blog: 'blog post',
  footer: 'footer',
  newsletter: 'newsletter subscriber',
  uploads: 'upload',
  settings: 'settings',
  shipping: 'shipping',
};

const singular = (seg: string): string =>
  IRREGULAR[seg] ?? seg.replace(/-/g, ' ').replace(/ies$/, 'y').replace(/(ses|xes)$/, (m) => m.slice(0, -2)).replace(/s$/, '');

const isId = (s: string): boolean => /^[a-f\d]{24}$/i.test(s) || /^\d+$/.test(s);

const TARGET_FIELDS = [
  'orderNumber',
  'preOrderNumber',
  'ticketNumber',
  'refundNumber',
  'returnNumber',
  'invoiceNumber',
  'productName',
  'name',
  'title',
  'question',
  'code',
  'email',
  'slug',
  'key',
];
const META_FIELDS = [
  'status',
  'action',
  'isActive',
  'isPublished',
  'role',
  'visibility',
  'priority',
  'amount',
  'quantity',
  'method',
  'provider',
  'discountPercent',
  'type',
  'channel',
  'audience',
];

interface Described {
  action: string;
  area: ActivityArea;
  target?: string;
  targetId?: string;
}

export const describeRequest = (method: string, rawPath: string): Described => {
  const segs = rawPath.split('/').filter(Boolean);
  if (segs[0] === 'admin') segs.shift();
  const resource = segs[0] ?? '';
  const area = AREA_BY_RESOURCE[resource] ?? 'other';
  const pattern = segs
    .map((s, i) => {
      if (isId(s)) return ':id';
      // Named keys (settings section, template key, page slug) after the resource.
      if (i === 1 && ['settings', 'email-templates', 'pages', 'reports'].includes(resource)) {
        return resource === 'email-templates' ? ':key' : s;
      }
      return s;
    })
    .join('/');
  const ids = segs.filter(isId);
  const targetId = ids[0];

  const known = LABELS[`${method} /${pattern}`];
  if (known) return { action: known, area, targetId };

  if (resource === 'settings' && segs[1]) return { action: `Updated ${segs[1]} settings`, area, target: segs[1] };
  if (resource === 'pages' && segs[1]) return { action: 'Edited page', area, target: segs[1] };

  const rest = segs.slice(1).filter((s) => !isId(s));
  const noun = singular(resource);
  let action: string;
  if (!rest.length) {
    action = `${method === 'POST' ? 'Created' : method === 'DELETE' ? 'Deleted' : 'Updated'} ${noun}`;
  } else {
    const sub = rest.map(singular).join(' ');
    action =
      method === 'POST'
        ? `Added ${noun} ${sub}`
        : method === 'DELETE'
          ? `Removed ${noun} ${sub}`
          : `Updated ${noun} ${sub}`;
  }
  return { action, area, targetId };
};

const pickTarget = (data: unknown): { target?: string; id?: string } => {
  if (!data || typeof data !== 'object') return {};
  const d = data as Record<string, unknown>;
  const inner = (d.order ?? d.item ?? d) as Record<string, unknown>;
  const field = TARGET_FIELDS.find((f) => typeof inner[f] === 'string' && inner[f]);
  const rawId = inner._id ?? inner.id;
  return {
    target: field ? String(inner[field]) : undefined,
    id: rawId ? String(rawId) : undefined,
  };
};

const pickMeta = (body: unknown): Record<string, unknown> | undefined => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return undefined;
  const b = body as Record<string, unknown>;
  const meta = Object.fromEntries(
    META_FIELDS.filter((f) => ['string', 'number', 'boolean'].includes(typeof b[f])).map((f) => [f, b[f]])
  );
  return Object.keys(meta).length ? meta : undefined;
};

export const activityLogger = (req: Request, res: Response, next: NextFunction): void => {
  if (!MUTATING.has(req.method)) return next();
  const path = (req.originalUrl.split('?')[0] ?? '').replace(/^\/api\/v1/, '') || '/';
  if (SKIP.some((re) => re.test(path))) return next();

  let responseBody: unknown;
  const originalJson = res.json.bind(res);
  res.json = (body: unknown) => {
    responseBody = body;
    return originalJson(body);
  };

  res.on('finish', () => {
    const user = req.user;
    if (!user || user.role === CUSTOMER_ROLE || res.statusCode >= 400) return;
    const d = describeRequest(req.method, path);
    const created = pickTarget((responseBody as { data?: unknown } | undefined)?.data);
    void recordActivity({
      actorId: user.id,
      action: d.action,
      area: d.area,
      method: req.method,
      path,
      target: created.target ?? d.target ?? d.targetId ?? created.id,
      targetId: d.targetId ?? created.id,
      statusCode: res.statusCode,
      ip: req.ip,
      userAgent: req.get('user-agent'),
      meta: pickMeta(req.body),
    });
  });
  next();
};
