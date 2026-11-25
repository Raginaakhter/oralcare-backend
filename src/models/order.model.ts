import { Schema, model, Document, Types } from 'mongoose';
import {
  ORDER_STATUSES,
  OrderStatus,
  PAYMENT_STATUSES,
  PaymentStatus,
  PAYMENT_METHODS,
  PaymentMethod,
  COURIER_PROVIDERS,
  CourierProvider,
} from '../config/order.config';
import type { UserRole } from './user.model';

export interface IAddress {
  fullName: string;
  phone: string;
  email?: string;
  addressLine1: string;
  addressLine2?: string;
  area?: string;
  city: string;
  district?: string;
  postalCode?: string;
  country: string;
}

export interface IOrderItem {
  _id: Types.ObjectId;
  product: Types.ObjectId;
  variationId?: Types.ObjectId | null;
  productName: string;
  sku: string;
  slug?: string;
  thumbnail?: string;
  variationAttributes?: Record<string, string>;
  unitPrice: number;
  regularPrice: number;
  quantity: number;
  lineTotal: number;
}

export type NoteVisibility = 'internal' | 'customer';

export interface IOrderNote {
  _id: Types.ObjectId;
  note: string;
  visibility: NoteVisibility;
  author?: Types.ObjectId;
  authorRole?: UserRole | 'system';
  createdAt: Date;
}

export interface IOrderCoupon {
  couponId: Types.ObjectId;
  code: string;
  discountType: 'percentage' | 'fixed';
  discountValue: number;
  discountAmount: number;
}

export interface IOrderCourier {
  provider?: CourierProvider;
  name?: string;
  consignmentId?: string;
  trackingNumber?: string;
  trackingUrl?: string;
  assignedAt?: Date;
  assignedBy?: Types.ObjectId;
}

export interface ICancellation {
  reason?: string;
  cancelledBy?: Types.ObjectId;
  cancelledByRole?: UserRole | 'system';
  cancelledAt?: Date;
}

export interface ICancellationRequest {
  status: 'pending' | 'approved' | 'rejected';
  reason: string;
  requestedAt: Date;
  reviewedBy?: Types.ObjectId;
  reviewedAt?: Date;
  reviewNote?: string;
}

export interface IOrderShippingMethod {
  code: string;
  name: string;
  charge: number;
  estimatedDays?: { min: number; max: number };
}

export interface IOrder extends Document {
  _id: Types.ObjectId;
  orderNumber: string;
  customer: Types.ObjectId;
  customerName: string;
  customerEmail: string;
  items: Types.DocumentArray<IOrderItem>;
  currency: string;
  subtotal: number;
  discount: number;
  shippingCharge: number;
  grandTotal: number;
  coupon?: IOrderCoupon | null;
  shippingAddress: IAddress;
  billingAddress: IAddress;
  shippingMethod: IOrderShippingMethod;
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  status: OrderStatus;
  courier?: IOrderCourier;
  customerNote?: string;
  notes: Types.DocumentArray<IOrderNote>;
  cancellation?: ICancellation | null;
  cancellationRequest?: ICancellationRequest | null;
  source: 'cart' | 'buy_now';
  idempotencyKey?: string;
  stockReserved: boolean;
  stockRestored: boolean;
  couponReleased: boolean;
  placedAt: Date;
  confirmedAt?: Date;
  shippedAt?: Date;
  deliveredAt?: Date;
  cancelledAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export const addressSchema = new Schema<IAddress>(
  {
    fullName: { type: String, required: true, trim: true, maxlength: 120 },
    phone: { type: String, required: true, trim: true, maxlength: 20 },
    email: { type: String, trim: true, lowercase: true, maxlength: 254 },
    addressLine1: { type: String, required: true, trim: true, maxlength: 250 },
    addressLine2: { type: String, trim: true, maxlength: 250 },
    area: { type: String, trim: true, maxlength: 120 },
    city: { type: String, required: true, trim: true, maxlength: 120 },
    district: { type: String, trim: true, maxlength: 120 },
    postalCode: { type: String, trim: true, maxlength: 20 },
    country: { type: String, trim: true, maxlength: 80, default: 'Bangladesh' },
  },
  { _id: false }
);

const orderItemSchema = new Schema<IOrderItem>(
  {
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    variationId: { type: Schema.Types.ObjectId, default: null },
    productName: { type: String, required: true },
    sku: { type: String, required: true },
    slug: { type: String },
    thumbnail: { type: String },
    variationAttributes: { type: Schema.Types.Mixed },
    unitPrice: { type: Number, required: true, min: 0 },
    regularPrice: { type: Number, required: true, min: 0 },
    quantity: { type: Number, required: true, min: 1 },
    lineTotal: { type: Number, required: true, min: 0 },
  },
  { _id: true }
);

const orderNoteSchema = new Schema<IOrderNote>(
  {
    note: { type: String, required: true, trim: true, maxlength: 2000 },
    visibility: { type: String, enum: ['internal', 'customer'], default: 'internal' },
    author: { type: Schema.Types.ObjectId, ref: 'User' },
    authorRole: { type: String },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: true }
);

const orderSchema = new Schema<IOrder>(
  {
    orderNumber: { type: String, required: true, unique: true, trim: true },
    customer: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    customerName: { type: String, required: true, trim: true },
    customerEmail: { type: String, required: true, trim: true, lowercase: true },
    items: {
      type: [orderItemSchema],
      validate: {
        validator: (v: unknown[]) => v.length > 0,
        message: 'An order must contain at least one item',
      },
    },
    currency: { type: String, default: 'BDT' },
    subtotal: { type: Number, required: true, min: 0 },
    discount: { type: Number, default: 0, min: 0 },
    shippingCharge: { type: Number, default: 0, min: 0 },
    grandTotal: { type: Number, required: true, min: 0 },
    coupon: {
      type: new Schema<IOrderCoupon>(
        {
          couponId: { type: Schema.Types.ObjectId, ref: 'Coupon' },
          code: String,
          discountType: String,
          discountValue: Number,
          discountAmount: Number,
        },
        { _id: false }
      ),
      default: null,
    },
    shippingAddress: { type: addressSchema, required: true },
    billingAddress: { type: addressSchema, required: true },
    shippingMethod: {
      type: new Schema<IOrderShippingMethod>(
        {
          code: { type: String, required: true },
          name: { type: String, required: true },
          charge: { type: Number, required: true, min: 0 },
          estimatedDays: { min: Number, max: Number },
        },
        { _id: false }
      ),
      required: true,
    },
    paymentMethod: { type: String, enum: PAYMENT_METHODS, required: true },
    paymentStatus: { type: String, enum: PAYMENT_STATUSES, default: 'unpaid' },
    status: { type: String, enum: ORDER_STATUSES, default: 'pending' },
    courier: {
      type: new Schema<IOrderCourier>(
        {
          provider: { type: String, enum: COURIER_PROVIDERS },
          name: String,
          consignmentId: String,
          trackingNumber: String,
          trackingUrl: String,
          assignedAt: Date,
          assignedBy: { type: Schema.Types.ObjectId, ref: 'User' },
        },
        { _id: false }
      ),
      default: undefined,
    },
    customerNote: { type: String, trim: true, maxlength: 1000 },
    notes: { type: [orderNoteSchema], default: [] },
    cancellation: {
      type: new Schema<ICancellation>(
        {
          reason: String,
          cancelledBy: { type: Schema.Types.ObjectId, ref: 'User' },
          cancelledByRole: String,
          cancelledAt: Date,
        },
        { _id: false }
      ),
      default: null,
    },
    cancellationRequest: {
      type: new Schema<ICancellationRequest>(
        {
          status: { type: String, enum: ['pending', 'approved', 'rejected'] },
          reason: String,
          requestedAt: Date,
          reviewedBy: { type: Schema.Types.ObjectId, ref: 'User' },
          reviewedAt: Date,
          reviewNote: String,
        },
        { _id: false }
      ),
      default: null,
    },
    source: { type: String, enum: ['cart', 'buy_now'], required: true },
    idempotencyKey: { type: String },
    stockReserved: { type: Boolean, default: false },
    stockRestored: { type: Boolean, default: false },
    couponReleased: { type: Boolean, default: false },
    placedAt: { type: Date, default: Date.now },
    confirmedAt: Date,
    shippedAt: Date,
    deliveredAt: Date,
    cancelledAt: Date,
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

orderSchema.index({ customer: 1, createdAt: -1 });
orderSchema.index({ status: 1, createdAt: -1 });
orderSchema.index({ paymentStatus: 1, createdAt: -1 });
orderSchema.index({ createdAt: -1 });
orderSchema.index({ 'items.product': 1 });
orderSchema.index({ 'shippingAddress.phone': 1 });
orderSchema.index({ customerEmail: 1 });
orderSchema.index({ 'cancellationRequest.status': 1 });
orderSchema.index(
  { customer: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: 'string' } },
  }
);

export const Order = model<IOrder>('Order', orderSchema);
