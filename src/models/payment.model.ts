import { Schema, model, Document, Types } from 'mongoose';
import {
  PAYMENT_METHODS,
  PaymentMethod,
  PAYMENT_PROVIDERS,
  PaymentProvider,
  PAYMENT_STATUSES,
  PaymentStatus,
} from '../config/order.config';

/** One document per payment attempt. */
export interface IPayment extends Document {
  _id: Types.ObjectId;
  order: Types.ObjectId;
  customer: Types.ObjectId;
  method: PaymentMethod;
  provider: PaymentProvider;
  amount: number;
  currency: string;
  status: PaymentStatus;
  /** Our own reference, sent to the gateway (tran_id). */
  transactionId: string;
  /** Reference assigned by the gateway once paid. */
  gatewayTransactionId?: string;
  gatewaySessionId?: string;
  redirectUrl?: string;
  refundedAmount: number;
  paidAt?: Date;
  failedAt?: Date;
  failureReason?: string;
  createdAt: Date;
  updatedAt: Date;
}

const paymentSchema = new Schema<IPayment>(
  {
    order: { type: Schema.Types.ObjectId, ref: 'Order', required: true, index: true },
    customer: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    method: { type: String, enum: PAYMENT_METHODS, required: true },
    provider: { type: String, enum: PAYMENT_PROVIDERS, required: true },
    amount: { type: Number, required: true, min: 0 },
    currency: { type: String, default: 'BDT' },
    status: { type: String, enum: PAYMENT_STATUSES, default: 'unpaid', index: true },
    transactionId: { type: String, required: true, unique: true },
    gatewayTransactionId: { type: String },
    gatewaySessionId: { type: String },
    redirectUrl: { type: String },
    refundedAmount: { type: Number, default: 0, min: 0 },
    paidAt: Date,
    failedAt: Date,
    failureReason: { type: String, maxlength: 500 },
  },
  { timestamps: true, versionKey: false }
);

// A gateway transaction may only ever settle one payment.
paymentSchema.index(
  { provider: 1, gatewayTransactionId: 1 },
  {
    unique: true,
    partialFilterExpression: { gatewayTransactionId: { $type: 'string' } },
  }
);

export const Payment = model<IPayment>('Payment', paymentSchema);
