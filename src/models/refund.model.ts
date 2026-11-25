import { Schema, model, Document, Types } from 'mongoose';
import {
  REFUND_STATUSES,
  RefundStatus,
  REFUND_METHODS,
  RefundMethod,
} from '../config/order.config';
import { statusLogSchema, IStatusLogEntry } from './orderReturn.model';

export interface IRefund extends Document {
  _id: Types.ObjectId;
  refundNumber: string;
  order: Types.ObjectId;
  payment: Types.ObjectId;
  orderReturn?: Types.ObjectId | null;
  customer: Types.ObjectId;
  amount: number;
  method: RefundMethod;
  status: RefundStatus;
  reason: string;
  transactionRef?: string;
  processedBy?: Types.ObjectId | null;
  completedAt?: Date;
  history: IStatusLogEntry[];
  createdAt: Date;
  updatedAt: Date;
}

const refundSchema = new Schema<IRefund>(
  {
    refundNumber: { type: String, required: true, unique: true },
    order: { type: Schema.Types.ObjectId, ref: 'Order', required: true, index: true },
    payment: { type: Schema.Types.ObjectId, ref: 'Payment', required: true, index: true },
    orderReturn: { type: Schema.Types.ObjectId, ref: 'OrderReturn', default: null },
    customer: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    amount: { type: Number, required: true, min: 0.01 },
    method: { type: String, enum: REFUND_METHODS, required: true },
    status: { type: String, enum: REFUND_STATUSES, default: 'pending', index: true },
    reason: { type: String, required: true, trim: true, maxlength: 1000 },
    transactionRef: { type: String, trim: true, maxlength: 200 },
    processedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    completedAt: Date,
    history: { type: [statusLogSchema], default: [] },
  },
  { timestamps: true, versionKey: false }
);

refundSchema.index({ createdAt: -1 });
// At most one live (not failed/rejected) refund per return.
refundSchema.index(
  { orderReturn: 1 },
  {
    unique: true,
    partialFilterExpression: {
      orderReturn: { $type: 'objectId' },
      status: { $in: ['pending', 'processing', 'completed'] },
    },
  }
);

export const Refund = model<IRefund>('Refund', refundSchema);
