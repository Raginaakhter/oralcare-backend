import { Schema, model, Document, Types } from 'mongoose';
import { addressSchema, IAddress } from './order.model';
import { PAYMENT_METHODS, PaymentMethod } from '../config/order.config';

const toJSON = {
  transform(_doc: unknown, ret: Record<string, unknown>) {
    delete ret.__v;
    return ret;
  },
};

// ---------------------------------------------------------------------------
// Products open for pre-order
// ---------------------------------------------------------------------------

export interface IPreOrderProduct extends Document {
  _id: Types.ObjectId;
  product: Types.ObjectId;
  variationId?: Types.ObjectId | null;
  /** Pre-order unit price (what the customer pays when converted). */
  price: number;
  /** Advance the customer is asked to pay per unit (informational). */
  deposit: number;
  expectedDate?: Date | null;
  /** Max units that can be booked; 0 = unlimited. */
  limit: number;
  booked: number;
  /** Max units per customer booking; 0 = unlimited. */
  maxPerCustomer: number;
  isOpen: boolean;
  note?: string;
  createdBy?: Types.ObjectId;
  updatedBy?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const preOrderProductSchema = new Schema<IPreOrderProduct>(
  {
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    variationId: { type: Schema.Types.ObjectId, default: null },
    price: { type: Number, required: true, min: 0 },
    deposit: { type: Number, default: 0, min: 0 },
    expectedDate: { type: Date, default: null },
    limit: { type: Number, default: 0, min: 0 },
    booked: { type: Number, default: 0, min: 0 },
    maxPerCustomer: { type: Number, default: 0, min: 0 },
    isOpen: { type: Boolean, default: true },
    note: { type: String, trim: true, maxlength: 1000 },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true, toJSON }
);
preOrderProductSchema.index({ product: 1, variationId: 1 }, { unique: true });
preOrderProductSchema.index({ isOpen: 1 });

export const PreOrderProduct = model<IPreOrderProduct>('PreOrderProduct', preOrderProductSchema);

// ---------------------------------------------------------------------------
// Customer bookings
// ---------------------------------------------------------------------------

export const PRE_ORDER_STATUSES = ['awaiting_stock', 'ready', 'converted', 'cancelled'] as const;
export type PreOrderStatus = (typeof PRE_ORDER_STATUSES)[number];

export interface IPreOrderHistory {
  status: PreOrderStatus | 'converting';
  note?: string;
  by?: Types.ObjectId | null;
  at: Date;
}

export interface IPreOrder extends Document {
  _id: Types.ObjectId;
  preOrderNumber: string;
  preOrderProduct: Types.ObjectId;
  product: Types.ObjectId;
  variationId?: Types.ObjectId | null;
  productName: string;
  customer: Types.ObjectId;
  customerName: string;
  customerEmail: string;
  phone: string;
  quantity: number;
  unitPrice: number;
  /** Deposit for the whole booking. */
  deposit: number;
  expectedDate?: Date | null;
  shippingAddress: IAddress;
  shippingMethod: string;
  paymentMethod: PaymentMethod;
  customerNote?: string;
  /** "converting" only exists for the instant the order is being created. */
  status: PreOrderStatus | 'converting';
  order?: Types.ObjectId | null;
  orderNumber?: string;
  history: IPreOrderHistory[];
  createdAt: Date;
  updatedAt: Date;
}

const historySchema = new Schema<IPreOrderHistory>(
  {
    status: { type: String, required: true },
    note: { type: String, trim: true, maxlength: 500 },
    by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    at: { type: Date, default: Date.now },
  },
  { _id: false }
);

const preOrderSchema = new Schema<IPreOrder>(
  {
    preOrderNumber: { type: String, required: true, unique: true },
    preOrderProduct: { type: Schema.Types.ObjectId, ref: 'PreOrderProduct', required: true, index: true },
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    variationId: { type: Schema.Types.ObjectId, default: null },
    productName: { type: String, required: true },
    customer: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    customerName: { type: String, required: true },
    customerEmail: { type: String, required: true, lowercase: true },
    phone: { type: String, required: true },
    quantity: { type: Number, required: true, min: 1 },
    unitPrice: { type: Number, required: true, min: 0 },
    deposit: { type: Number, default: 0, min: 0 },
    expectedDate: { type: Date, default: null },
    shippingAddress: { type: addressSchema, required: true },
    shippingMethod: { type: String, required: true },
    paymentMethod: { type: String, enum: PAYMENT_METHODS, default: 'cod' },
    customerNote: { type: String, trim: true, maxlength: 1000 },
    status: { type: String, enum: [...PRE_ORDER_STATUSES, 'converting'], default: 'awaiting_stock', index: true },
    order: { type: Schema.Types.ObjectId, ref: 'Order', default: null },
    orderNumber: { type: String },
    history: { type: [historySchema], default: [] },
  },
  { timestamps: true, toJSON }
);
preOrderSchema.index({ createdAt: -1 });

export const PreOrder = model<IPreOrder>('PreOrder', preOrderSchema);
