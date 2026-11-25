import { Schema, model, Document, Types } from 'mongoose';
import {
  RETURN_STATUSES,
  ReturnStatus,
  RETURN_REASONS,
  ReturnReason,
  REFUND_METHODS,
  RefundMethod,
} from '../config/order.config';

export interface IReturnItem {
  orderItemId: Types.ObjectId;
  product: Types.ObjectId;
  variationId?: Types.ObjectId | null;
  productName: string;
  quantity: number;
  unitPrice: number;
  refundAmount: number;
}

export interface IStatusLogEntry {
  status: string;
  note?: string;
  by?: Types.ObjectId | null;
  role: string;
  at: Date;
}

export interface IOrderReturn extends Document {
  _id: Types.ObjectId;
  returnNumber: string;
  order: Types.ObjectId;
  orderNumber: string;
  customer: Types.ObjectId;
  items: IReturnItem[];
  reason: ReturnReason;
  description?: string;
  images: string[];
  status: ReturnStatus;
  refundAmount: number;
  refundRequested: boolean;
  refundPreference?: { method: RefundMethod; accountDetails?: string; note?: string } | null;
  restocked: boolean;
  adminNote?: string;
  history: IStatusLogEntry[];
  createdAt: Date;
  updatedAt: Date;
}

export const statusLogSchema = new Schema<IStatusLogEntry>(
  {
    status: { type: String, required: true },
    note: { type: String, trim: true, maxlength: 1000 },
    by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    role: { type: String, required: true },
    at: { type: Date, default: Date.now },
  },
  { _id: false }
);

const returnItemSchema = new Schema<IReturnItem>(
  {
    orderItemId: { type: Schema.Types.ObjectId, required: true },
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    variationId: { type: Schema.Types.ObjectId, default: null },
    productName: { type: String, required: true },
    quantity: { type: Number, required: true, min: 1 },
    unitPrice: { type: Number, required: true, min: 0 },
    refundAmount: { type: Number, required: true, min: 0 },
  },
  { _id: false }
);

const orderReturnSchema = new Schema<IOrderReturn>(
  {
    returnNumber: { type: String, required: true, unique: true },
    order: { type: Schema.Types.ObjectId, ref: 'Order', required: true, index: true },
    orderNumber: { type: String, required: true },
    customer: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    items: {
      type: [returnItemSchema],
      validate: {
        validator: (v: unknown[]) => v.length > 0,
        message: 'A return must contain at least one item',
      },
    },
    reason: { type: String, enum: RETURN_REASONS, required: true },
    description: { type: String, trim: true, maxlength: 2000 },
    images: { type: [String], default: [] },
    status: { type: String, enum: RETURN_STATUSES, default: 'requested', index: true },
    refundAmount: { type: Number, required: true, min: 0 },
    refundRequested: { type: Boolean, default: false },
    refundPreference: {
      type: new Schema(
        {
          method: { type: String, enum: REFUND_METHODS },
          accountDetails: { type: String, trim: true, maxlength: 300 },
          note: { type: String, trim: true, maxlength: 500 },
        },
        { _id: false }
      ),
      default: null,
    },
    restocked: { type: Boolean, default: false },
    adminNote: { type: String, trim: true, maxlength: 1000 },
    history: { type: [statusLogSchema], default: [] },
  },
  { timestamps: true, versionKey: false }
);

orderReturnSchema.index({ createdAt: -1 });

export const OrderReturn = model<IOrderReturn>('OrderReturn', orderReturnSchema);
