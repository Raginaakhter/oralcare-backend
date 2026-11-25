import { Schema, model, Document, Types } from 'mongoose';
import {
  PAYMENT_TRANSACTION_TYPES,
  PaymentTransactionType,
} from '../config/order.config';

/** Append-only audit log of everything that happened to a payment. */
export interface IPaymentTransaction extends Document {
  _id: Types.ObjectId;
  payment?: Types.ObjectId | null;
  order: Types.ObjectId;
  type: PaymentTransactionType;
  status: string;
  amount?: number;
  provider?: string;
  reference?: string;
  message?: string;
  rawPayload?: unknown;
  performedBy?: Types.ObjectId | null;
  createdAt: Date;
}

const paymentTransactionSchema = new Schema<IPaymentTransaction>(
  {
    payment: { type: Schema.Types.ObjectId, ref: 'Payment', default: null, index: true },
    order: { type: Schema.Types.ObjectId, ref: 'Order', required: true },
    type: { type: String, enum: PAYMENT_TRANSACTION_TYPES, required: true },
    status: { type: String, required: true },
    amount: Number,
    provider: String,
    reference: String,
    message: { type: String, maxlength: 1000 },
    rawPayload: { type: Schema.Types.Mixed, select: false },
    performedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false }
);

paymentTransactionSchema.index({ order: 1, createdAt: 1 });

export const PaymentTransaction = model<IPaymentTransaction>(
  'PaymentTransaction',
  paymentTransactionSchema
);
