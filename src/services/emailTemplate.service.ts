import { Types } from 'mongoose';
import { EmailTemplate } from '../models/staffNotification.models';
import { ENV } from '../config/env';
import { AppError } from '../utils/AppError';
import { TTLCache } from '../utils/cache';
import { sendEmail, renderEmailLayout } from './mailer.service';

/** Placeholders a template may use, e.g. "Hi {{customer_name}}". */
export const TEMPLATE_VARIABLES = [
  'customer_name',
  'order_number',
  'order_total',
  'payment_method',
  'tracking_code',
  'admin_link',
  'store_name',
] as const;
export type TemplateVars = Partial<Record<(typeof TEMPLATE_VARIABLES)[number], string>>;

export const TEMPLATE_DEFAULTS = {
  order_placed: {
    label: 'Order placed (to customer)',
    subject: '{{store_name}}: Order {{order_number}} received',
    body: 'Hi {{customer_name}},\n\nThank you! Your order {{order_number}} (total {{order_total}}) has been placed.\nPayment: {{payment_method}}.\n\nWe will let you know when it ships.',
  },
  order_confirmed: {
    label: 'Order confirmed (to customer)',
    subject: '{{store_name}}: Order {{order_number}} confirmed',
    body: 'Hi {{customer_name}},\n\nYour order {{order_number}} has been confirmed and is being prepared.\nTotal: {{order_total}} ({{payment_method}}).',
  },
  order_shipped: {
    label: 'Order shipped (to customer)',
    subject: '{{store_name}}: Order {{order_number}} is on its way',
    body: 'Hi {{customer_name}},\n\nGood news — your order {{order_number}} has been shipped.\nTracking code: {{tracking_code}}.',
  },
  order_delivered: {
    label: 'Order delivered (to customer)',
    subject: '{{store_name}}: Order {{order_number}} delivered',
    body: 'Hi {{customer_name}},\n\nYour order {{order_number}} has been delivered. Thank you for shopping with us!',
  },
  order_cancelled: {
    label: 'Order cancelled (to customer)',
    subject: '{{store_name}}: Order {{order_number}} cancelled',
    body: 'Hi {{customer_name}},\n\nYour order {{order_number}} has been cancelled.',
  },
  admin_new_order: {
    label: 'New order alert (to staff)',
    subject: 'New order {{order_number}} — {{order_total}}',
    body: '{{customer_name}} placed order {{order_number}} for {{order_total}} ({{payment_method}}).\n\nOpen it: {{admin_link}}',
  },
} as const;
export type TemplateKey = keyof typeof TEMPLATE_DEFAULTS;
export const TEMPLATE_KEYS = Object.keys(TEMPLATE_DEFAULTS) as TemplateKey[];

export const SAMPLE_VARS: TemplateVars = {
  customer_name: 'Rahim Uddin',
  order_number: `${ENV.ORDER_NUMBER_PREFIX}-261201-0001`,
  order_total: `${ENV.CURRENCY} 1,250.00`,
  payment_method: 'Cash on delivery',
  tracking_code: 'SF123456789',
  admin_link: `${ENV.CLIENT_URL}/admin-dashboard/orders`,
  store_name: ENV.STORE_NAME,
};

const assertKey = (key: string): TemplateKey => {
  if (!TEMPLATE_KEYS.includes(key as TemplateKey)) {
    throw new AppError(`Unknown email template "${key}"`, 404, { allowed: TEMPLATE_KEYS });
  }
  return key as TemplateKey;
};

/** Replaces {{var}} placeholders; unknown ones become empty. */
export const renderTemplate = (text: string, vars: TemplateVars): string =>
  text.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_m, name: string) =>
    String((vars as Record<string, string | undefined>)[name] ?? (name === 'store_name' ? ENV.STORE_NAME : ''))
  );

const cache = new TTLCache<{ subject: string; body: string; isActive: boolean } | null>(60_000);

const view = (key: TemplateKey, doc: { subject: string; body: string; isActive: boolean; updatedAt?: Date } | null) => ({
  key,
  label: TEMPLATE_DEFAULTS[key].label,
  subject: doc?.subject ?? TEMPLATE_DEFAULTS[key].subject,
  body: doc?.body ?? TEMPLATE_DEFAULTS[key].body,
  isActive: doc?.isActive ?? true,
  isDefault: !doc,
  updatedAt: doc?.updatedAt ?? null,
  variables: TEMPLATE_VARIABLES.map((v) => `{{${v}}}`),
});

export const listTemplates = async () => {
  const docs = await EmailTemplate.find({ key: { $in: TEMPLATE_KEYS } }).lean();
  const byKey = new Map(docs.map((d) => [d.key, d]));
  return TEMPLATE_KEYS.map((k) => view(k, byKey.get(k) ?? null));
};

export const getTemplate = async (keyRaw: string) => {
  const key = assertKey(keyRaw);
  return view(key, await EmailTemplate.findOne({ key }).lean());
};

export const saveTemplate = async (
  keyRaw: string,
  input: { subject: string; body: string; isActive?: boolean },
  actorId?: string
) => {
  const key = assertKey(keyRaw);
  const doc = await EmailTemplate.findOneAndUpdate(
    { key },
    {
      $set: {
        subject: input.subject,
        body: input.body,
        ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        updatedBy: actorId ? new Types.ObjectId(actorId) : null,
      },
    },
    { returnDocument: 'after', upsert: true }
  ).lean();
  cache.invalidate(key);
  return view(key, doc);
};

/**
 * Rendered subject/text for a template. Returns null when the template is
 * switched off — or, unless `useDefault`, when the admin never edited it (the
 * caller then keeps its built-in wording).
 */
export const renderStoredTemplate = async (
  key: TemplateKey,
  vars: TemplateVars,
  opts: { useDefault?: boolean } = {}
): Promise<{ subject: string; text: string } | null> => {
  const tpl = await cache.wrap(key, async () => {
    const doc = await EmailTemplate.findOne({ key }).lean();
    return doc ? { subject: doc.subject, body: doc.body, isActive: doc.isActive } : null;
  });
  if (tpl && !tpl.isActive) return null;
  if (!tpl && !opts.useDefault) return null;
  const subject = tpl?.subject ?? TEMPLATE_DEFAULTS[key].subject;
  const body = tpl?.body ?? TEMPLATE_DEFAULTS[key].body;
  return { subject: renderTemplate(subject, vars), text: renderTemplate(body, vars) };
};

/** Sends a template filled with sample data (POST /admin/email-templates/:key/test). */
export const sendTestTemplate = async (
  keyRaw: string,
  to: string,
  draft?: { subject?: string; body?: string }
): Promise<{ to: string; subject: string; delivered: boolean }> => {
  const key = assertKey(keyRaw);
  const current = await getTemplate(key);
  const subject = `[TEST] ${renderTemplate(draft?.subject ?? current.subject, SAMPLE_VARS)}`;
  const text = renderTemplate(draft?.body ?? current.body, SAMPLE_VARS);
  const delivered = await sendEmail({ to, subject, text, html: renderEmailLayout(subject, text) });
  return { to, subject, delivered };
};

export const _clearTemplateCache = (): void => cache.invalidate();
