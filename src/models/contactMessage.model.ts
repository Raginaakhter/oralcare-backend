import { Schema, model, Document, Types } from 'mongoose';

export const CONTACT_STATUSES = ['open', 'pending', 'resolved'] as const;
export type ContactStatus = (typeof CONTACT_STATUSES)[number];
export const CONTACT_PRIORITIES = ['low', 'normal', 'high'] as const;
export type ContactPriority = (typeof CONTACT_PRIORITIES)[number];
export const CONTACT_SOURCES = ['contact_form', 'email', 'whatsapp', 'order'] as const;
export type ContactSource = (typeof CONTACT_SOURCES)[number];

export interface IContactReply {
  _id: Types.ObjectId;
  from: 'customer' | 'staff';
  text: string;
  by?: Types.ObjectId | null;
  byName?: string;
  emailed?: boolean;
  at: Date;
}

/** A support conversation started from the storefront contact form. */
export interface IContactMessage extends Document {
  _id: Types.ObjectId;
  ticketNumber: string;
  name: string;
  email: string;
  phone?: string;
  subject: string;
  source: ContactSource;
  orderNumber?: string;
  customer?: Types.ObjectId | null;
  status: ContactStatus;
  priority: ContactPriority;
  messages: Types.DocumentArray<IContactReply>;
  lastMessageAt: Date;
  resolvedAt?: Date | null;
  ip?: string;
  createdAt: Date;
  updatedAt: Date;
}

const replySchema = new Schema<IContactReply>(
  {
    from: { type: String, enum: ['customer', 'staff'], required: true },
    text: { type: String, required: true, trim: true, maxlength: 5000 },
    by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    byName: { type: String, trim: true, maxlength: 120 },
    emailed: { type: Boolean, default: false },
    at: { type: Date, default: Date.now },
  },
  { _id: true }
);

const contactMessageSchema = new Schema<IContactMessage>(
  {
    ticketNumber: { type: String, required: true, unique: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    email: { type: String, required: true, trim: true, lowercase: true, maxlength: 254 },
    phone: { type: String, trim: true, maxlength: 20 },
    subject: { type: String, required: true, trim: true, maxlength: 200 },
    source: { type: String, enum: CONTACT_SOURCES, default: 'contact_form' },
    orderNumber: { type: String, trim: true, uppercase: true, maxlength: 40 },
    customer: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    status: { type: String, enum: CONTACT_STATUSES, default: 'open', index: true },
    priority: { type: String, enum: CONTACT_PRIORITIES, default: 'normal', index: true },
    messages: { type: [replySchema], default: [] },
    lastMessageAt: { type: Date, default: Date.now },
    resolvedAt: { type: Date, default: null },
    ip: { type: String, select: false },
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret) {
        delete (ret as Record<string, unknown>).__v;
        return ret;
      },
    },
  }
);
contactMessageSchema.index({ lastMessageAt: -1 });
contactMessageSchema.index({ email: 1 });

export const ContactMessage = model<IContactMessage>('ContactMessage', contactMessageSchema);
