import { Schema, model, Document, Types } from 'mongoose';

export const NOTIFICATION_TYPES = [
  'order_placed',
  'order_confirmed',
  'order_processing',
  'order_packed',
  'order_shipped',
  'order_out_for_delivery',
  'order_delivered',
  'order_cancelled',
  'order_failed',
  'order_returned',
  'order_refunded',
  'order_note',
  'cancellation_approved',
  'cancellation_rejected',
  'payment_received',
  'payment_failed',
  'return_approved',
  'return_rejected',
  'return_received',
  'return_completed',
  'refund_processed',
  'pre_order_placed',
  'pre_order_ready',
  'pre_order_converted',
  'pre_order_cancelled',
  'cart_reminder',
  'broadcast',
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export interface INotification extends Document {
  _id: Types.ObjectId;
  user: Types.ObjectId;
  type: NotificationType;
  title: string;
  message: string;
  order?: Types.ObjectId | null;
  data?: Record<string, unknown>;
  isRead: boolean;
  readAt?: Date | null;
  createdAt: Date;
}

const notificationSchema = new Schema<INotification>(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    type: { type: String, enum: NOTIFICATION_TYPES, required: true },
    title: { type: String, required: true, maxlength: 200 },
    message: { type: String, required: true, maxlength: 2000 },
    order: { type: Schema.Types.ObjectId, ref: 'Order', default: null },
    data: { type: Schema.Types.Mixed },
    isRead: { type: Boolean, default: false },
    readAt: { type: Date, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false }
);

notificationSchema.index({ user: 1, createdAt: -1 });
notificationSchema.index({ user: 1, isRead: 1 });

export const Notification = model<INotification>('Notification', notificationSchema);
