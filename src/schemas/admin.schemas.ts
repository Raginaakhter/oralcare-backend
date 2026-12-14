import { z } from 'zod';
import { CONTACT_STATUSES, CONTACT_PRIORITIES, CONTACT_SOURCES } from '../models/contactMessage.model';
import { EXPENSE_CATEGORIES } from '../models/expense.model';
import { STAFF_EVENTS, BROADCAST_CHANNELS, BROADCAST_AUDIENCES } from '../models/staffNotification.models';
import { imageRef } from './shared.schemas';

const phone = z
  .string()
  .trim()
  .regex(/^\+?[0-9][0-9\s-]{6,18}$/, 'Must be a valid phone number');

// ---- Contact messages ----
export const createContactMessageSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().toLowerCase().email().max(254),
  phone: phone.optional(),
  subject: z.string().trim().min(3).max(200),
  message: z.string().trim().min(5).max(5000),
  orderNumber: z.string().trim().max(40).optional(),
  source: z.enum(CONTACT_SOURCES).default('contact_form'),
  /** Honeypot: real visitors never fill it. */
  website: z.string().max(0, 'Spam detected').optional(),
});

export const contactReplySchema = z.object({
  message: z.string().trim().min(1).max(5000),
  /** Status after replying (default "pending" = waiting for the customer). */
  status: z.enum(CONTACT_STATUSES).optional(),
  sendEmail: z.boolean().default(true),
});

export const updateContactMessageSchema = z
  .object({
    status: z.enum(CONTACT_STATUSES).optional(),
    priority: z.enum(CONTACT_PRIORITIES).optional(),
  })
  .refine((v) => v.status || v.priority, { message: 'Send status and/or priority' });

// ---- Expenses ----
const expenseBase = {
  date: z.coerce.date(),
  title: z.string().trim().min(2).max(200),
  category: z.enum(EXPENSE_CATEGORIES),
  amount: z.number().positive().max(100_000_000),
  paymentMethod: z.string().trim().min(1).max(40).default('cash'),
  reference: z.string().trim().max(120).optional(),
  note: z.string().trim().max(1000).optional(),
  receipt: z.union([z.literal(''), imageRef]).optional(),
};
export const createExpenseSchema = z.object(expenseBase);
export const updateExpenseSchema = z
  .object({
    date: expenseBase.date.optional(),
    title: expenseBase.title.optional(),
    category: expenseBase.category.optional(),
    amount: expenseBase.amount.optional(),
    paymentMethod: z.string().trim().min(1).max(40).optional(),
    reference: z.string().trim().max(120).nullable().optional(),
    note: z.string().trim().max(1000).nullable().optional(),
    receipt: z.union([z.literal(''), imageRef]).nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'At least one field must be provided' });
export type CreateExpenseInput = z.infer<typeof createExpenseSchema>;

// ---- Pages & FAQ ----
export const pageSlugRegex = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const savePageSchema = z.object({
  title: z.string().trim().min(2).max(160),
  body: z.string().max(90_000).default(''),
  metaTitle: z.string().trim().max(160).optional(),
  metaDescription: z.string().trim().max(320).optional(),
  isPublished: z.boolean().default(true),
});

export const createFaqSchema = z.object({
  question: z.string().trim().min(3).max(300),
  answer: z.string().trim().min(1).max(5000),
  category: z.string().trim().max(80).optional(),
  displayOrder: z.number().int().min(0).max(100_000).default(0),
  isActive: z.boolean().default(true),
});
export const updateFaqSchema = z
  .object({
    question: z.string().trim().min(3).max(300).optional(),
    answer: z.string().trim().min(1).max(5000).optional(),
    category: z.string().trim().max(80).nullable().optional(),
    displayOrder: z.number().int().min(0).max(100_000).optional(),
    isActive: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'At least one field must be provided' });

// ---- Notification emails ----
export const createRecipientSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  name: z.string().trim().max(120).optional(),
  events: z.array(z.enum(STAFF_EVENTS)).max(STAFF_EVENTS.length).default(['new_order']),
  isActive: z.boolean().default(true),
});
export const updateRecipientSchema = z
  .object({
    email: z.string().trim().toLowerCase().email().max(254).optional(),
    name: z.string().trim().max(120).nullable().optional(),
    events: z.array(z.enum(STAFF_EVENTS)).max(STAFF_EVENTS.length).optional(),
    isActive: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'At least one field must be provided' });

export const saveEmailTemplateSchema = z.object({
  subject: z.string().trim().min(1).max(250),
  body: z.string().trim().min(1).max(20_000),
  isActive: z.boolean().optional(),
});

export const testEmailTemplateSchema = z.object({
  /** Defaults to the signed-in staff member's email. */
  to: z.string().trim().toLowerCase().email().max(254).optional(),
  /** Test unsaved edits. */
  subject: z.string().trim().min(1).max(250).optional(),
  body: z.string().trim().min(1).max(20_000).optional(),
});

export const createBroadcastSchema = z
  .object({
    title: z.string().trim().min(2).max(200),
    message: z.string().trim().min(2).max(2000),
    link: z.string().trim().max(2048).optional(),
    channel: z.enum(BROADCAST_CHANNELS),
    audience: z.enum(BROADCAST_AUDIENCES),
  })
  .refine((v) => v.audience !== 'newsletter' || v.channel === 'email', {
    message: 'Newsletter subscribers can only be reached by email',
    path: ['channel'],
  });

// ---- Abandoned carts ----
export const remindCartSchema = z.object({
  message: z.string().trim().max(1000).optional(),
});
