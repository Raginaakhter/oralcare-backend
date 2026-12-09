import { Schema, model, Document, Types } from 'mongoose';
import { ORDER_STATUSES, LEGACY_ORDER_STATUSES, OrderStatus } from '../config/order.config';

/** Old rows may still hold statuses that were removed from the flow. */
const HISTORY_STATUSES = [...ORDER_STATUSES, ...LEGACY_ORDER_STATUSES];

export interface IOrderStatusHistory extends Document {
  _id: Types.ObjectId;
  order: Types.ObjectId;
  fromStatus: OrderStatus | null;
  toStatus: OrderStatus;
  /** Internal note — staff only. */
  note?: string;
  /** Shown to the customer in their timeline. */
  customerNote?: string;
  changedBy?: Types.ObjectId | null;
  changedByRole: string;
  createdAt: Date;
}

const orderStatusHistorySchema = new Schema<IOrderStatusHistory>(
  {
    order: { type: Schema.Types.ObjectId, ref: 'Order', required: true },
    fromStatus: { type: String, enum: [...HISTORY_STATUSES, null], default: null },
    toStatus: { type: String, enum: HISTORY_STATUSES, required: true },
    note: { type: String, trim: true, maxlength: 1000 },
    customerNote: { type: String, trim: true, maxlength: 1000 },
    changedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    changedByRole: { type: String, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false }
);

orderStatusHistorySchema.index({ order: 1, createdAt: 1 });

export const OrderStatusHistory = model<IOrderStatusHistory>(
  'OrderStatusHistory',
  orderStatusHistorySchema
);
