import { Schema, model, Document, Types } from 'mongoose';

const toJSON = {
  transform(_doc: unknown, ret: Record<string, unknown>) {
    delete ret.__v;
    return ret;
  },
};

// ---------------------------------------------------------------------------
// Events staff can be alerted about (dashboard inbox + emails to recipients)
// ---------------------------------------------------------------------------

export const STAFF_EVENTS = [
  'new_order',
  'cancel_request',
  'return_request',
  'payment_failed',
  'low_stock',
  'contact_message',
  'new_review',
  'new_pre_order',
  'daily_summary',
] as const;
export type StaffEvent = (typeof STAFF_EVENTS)[number];

export const ADMIN_NOTIFICATION_KINDS = [
  'order',
  'stock',
  'review',
  'return',
  'payment',
  'support',
  'system',
] as const;
export type AdminNotificationKind = (typeof ADMIN_NOTIFICATION_KINDS)[number];

/** One alert shared by all staff; `readBy` tracks who has seen it. */
export interface IAdminNotification extends Document {
  _id: Types.ObjectId;
  kind: AdminNotificationKind;
  event: StaffEvent | 'broadcast' | 'system';
  title: string;
  body: string;
  /** Dashboard link, e.g. /admin-dashboard/orders/<id>. */
  href?: string;
  data?: Record<string, unknown>;
  readBy: Types.ObjectId[];
  createdAt: Date;
}

const adminNotificationSchema = new Schema<IAdminNotification>(
  {
    kind: { type: String, enum: ADMIN_NOTIFICATION_KINDS, required: true, index: true },
    event: { type: String, required: true },
    title: { type: String, required: true, maxlength: 200 },
    body: { type: String, required: true, maxlength: 2000 },
    href: { type: String, maxlength: 500 },
    data: { type: Schema.Types.Mixed },
    readBy: { type: [{ type: Schema.Types.ObjectId, ref: 'User' }], default: [] },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false }
);
adminNotificationSchema.index({ createdAt: -1 });
// Alerts are kept for 90 days.
adminNotificationSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 86_400 });

export const AdminNotification = model<IAdminNotification>('AdminNotification', adminNotificationSchema);

// ---------------------------------------------------------------------------
// Notification email recipients
// ---------------------------------------------------------------------------

export interface INotificationRecipient extends Document {
  _id: Types.ObjectId;
  email: string;
  name?: string;
  events: StaffEvent[];
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const notificationRecipientSchema = new Schema<INotificationRecipient>(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 254 },
    name: { type: String, trim: true, maxlength: 120 },
    events: { type: [{ type: String, enum: STAFF_EVENTS }], default: [] },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true, toJSON }
);
notificationRecipientSchema.index({ events: 1, isActive: 1 });

export const NotificationRecipient = model<INotificationRecipient>('NotificationRecipient', notificationRecipientSchema);

// ---------------------------------------------------------------------------
// Editable email templates
// ---------------------------------------------------------------------------

export interface IEmailTemplate extends Document {
  _id: Types.ObjectId;
  key: string;
  subject: string;
  body: string;
  isActive: boolean;
  updatedBy?: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const emailTemplateSchema = new Schema<IEmailTemplate>(
  {
    key: { type: String, required: true, unique: true, trim: true },
    subject: { type: String, required: true, trim: true, maxlength: 250 },
    body: { type: String, required: true, maxlength: 20_000 },
    isActive: { type: Boolean, default: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true, toJSON }
);

export const EmailTemplate = model<IEmailTemplate>('EmailTemplate', emailTemplateSchema);

// ---------------------------------------------------------------------------
// Broadcasts (marketing messages to customers)
// ---------------------------------------------------------------------------

export const BROADCAST_CHANNELS = ['email', 'push', 'sms'] as const;
export type BroadcastChannel = (typeof BROADCAST_CHANNELS)[number];
export const BROADCAST_AUDIENCES = ['all_customers', 'newsletter', 'recent_buyers', 'no_orders'] as const;
export type BroadcastAudience = (typeof BROADCAST_AUDIENCES)[number];

export interface IBroadcast extends Document {
  _id: Types.ObjectId;
  title: string;
  message: string;
  link?: string;
  channel: BroadcastChannel;
  audience: BroadcastAudience;
  status: 'sending' | 'sent' | 'failed';
  recipients: number;
  sent: number;
  failed: number;
  createdBy?: Types.ObjectId;
  sentAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const broadcastSchema = new Schema<IBroadcast>(
  {
    title: { type: String, required: true, trim: true, maxlength: 200 },
    message: { type: String, required: true, trim: true, maxlength: 2000 },
    link: { type: String, trim: true, maxlength: 2048 },
    channel: { type: String, enum: BROADCAST_CHANNELS, required: true },
    audience: { type: String, enum: BROADCAST_AUDIENCES, required: true },
    status: { type: String, enum: ['sending', 'sent', 'failed'], default: 'sending' },
    recipients: { type: Number, default: 0 },
    sent: { type: Number, default: 0 },
    failed: { type: Number, default: 0 },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    sentAt: { type: Date, default: null },
  },
  { timestamps: true, toJSON }
);
broadcastSchema.index({ createdAt: -1 });

export const Broadcast = model<IBroadcast>('Broadcast', broadcastSchema);
