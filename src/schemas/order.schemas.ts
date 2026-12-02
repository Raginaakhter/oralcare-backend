import { z } from 'zod';
import {
  ORDER_STATUSES,
  PAYMENT_METHODS,
  SHIPPING_METHOD_CODES,
  COURIER_PROVIDERS,
  SHIPMENT_STATUSES,
  RETURN_REASONS,
  REFUND_METHODS,
} from '../config/order.config';

export const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Must be a valid ObjectId');

const phone = z
  .string()
  .trim()
  .regex(/^\+?[0-9][0-9\s-]{6,18}$/, 'Must be a valid phone number');

export const addressSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  phone,
  email: z.string().trim().email().max(254).optional(),
  addressLine1: z.string().trim().min(3).max(250),
  addressLine2: z.string().trim().max(250).optional(),
  area: z.string().trim().max(120).optional(),
  city: z.string().trim().min(2).max(120),
  district: z.string().trim().max(120).optional(),
  postalCode: z.string().trim().max(20).optional(),
  country: z.string().trim().max(80).default('Bangladesh'),
});

const lineItem = z.object({
  productId: objectId,
  variationId: objectId.nullable().optional(),
  quantity: z.number().int().min(1).max(100),
});

const couponCode = z.string().trim().min(1).max(40);
const shippingMethod = z.enum(SHIPPING_METHOD_CODES);

const orderCommon = {
  shippingAddress: addressSchema,
  billingAddress: addressSchema.optional(),
  shippingMethod,
  paymentMethod: z.enum(PAYMENT_METHODS),
  couponCode: couponCode.optional(),
  customerNote: z.string().trim().max(1000).optional(),
};

// ---- Cart ----
export const addCartItemSchema = lineItem;
export const updateCartItemSchema = z.object({ quantity: z.number().int().min(1).max(100) });

// ---- Customer orders ----
export const placeOrderSchema = z.object(orderCommon);

export const buyNowSchema = z.object({ ...orderCommon, ...lineItem.shape });

export const checkoutSchema = z
  .object({
    source: z.enum(['cart', 'buy_now']).default('cart'),
    items: z.array(lineItem).min(1).max(50).optional(),
    couponCode: couponCode.optional(),
    shippingMethod: shippingMethod.optional(),
    /** Lets the preview include COD charges and limits. */
    paymentMethod: z.enum(PAYMENT_METHODS).optional(),
    /** Shipping district (or city) — used for district delivery charges. */
    district: z.string().trim().max(120).optional(),
  })
  .refine((v) => v.source === 'cart' || (v.items && v.items.length > 0), {
    message: 'items are required when source is "buy_now"',
    path: ['items'],
  });

export const cancelOrderSchema = z.object({
  reason: z.string().trim().min(3).max(500),
});

// ---- Admin orders ----
export const updateStatusSchema = z.object({
  status: z.enum(ORDER_STATUSES),
  note: z.string().trim().max(1000).optional(),
  customerNote: z.string().trim().max(1000).optional(),
});

export const confirmOrderSchema = z.object({
  note: z.string().trim().max(1000).optional(),
});

export const updateOrderInfoSchema = z
  .object({
    billingAddress: addressSchema.optional(),
    customerNote: z.string().trim().max(1000).nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'At least one field must be provided' });

export const updateShippingInfoSchema = z
  .object({
    shippingAddress: addressSchema.optional(),
    shippingMethod: shippingMethod.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'At least one field must be provided' });

export const assignCourierSchema = z.object({
  provider: z.enum(COURIER_PROVIDERS),
  courierName: z.string().trim().max(120).optional(),
  trackingNumber: z.string().trim().min(1).max(100).optional(),
  trackingUrl: z.string().url().max(2048).optional(),
  consignmentId: z.string().trim().max(100).optional(),
  /** Steadfast only: create the consignment through the courier API. */
  createConsignment: z.boolean().default(false),
  note: z.string().trim().max(500).optional(),
});

export const trackingSchema = z.object({
  trackingNumber: z.string().trim().min(1).max(100),
  trackingUrl: z.string().url().max(2048).optional(),
});

export const shipmentEventSchema = z.object({
  status: z.enum(SHIPMENT_STATUSES),
  description: z.string().trim().max(500).optional(),
  location: z.string().trim().max(200).optional(),
  syncOrderStatus: z.boolean().default(true),
});

export const orderNoteSchema = z.object({
  note: z.string().trim().min(1).max(2000),
  visibility: z.enum(['internal', 'customer']).default('internal'),
});

export const reviewCancellationSchema = z.object({
  action: z.enum(['approve', 'reject']),
  note: z.string().trim().max(1000).optional(),
});

// ---- Coupons ----
const couponBase = {
  code: z.string().trim().min(3).max(40).regex(/^[A-Za-z0-9_-]+$/, 'Letters, digits, - and _ only'),
  description: z.string().max(500).optional(),
  discountType: z.enum(['percentage', 'fixed']),
  discountValue: z.number().positive(),
  maxDiscountAmount: z.number().positive().nullable().optional(),
  minOrderAmount: z.number().min(0).default(0),
  startsAt: z.coerce.date().nullable().optional(),
  expiresAt: z.coerce.date().nullable().optional(),
  usageLimit: z.number().int().positive().nullable().optional(),
  usageLimitPerUser: z.number().int().positive().nullable().optional(),
  applicableProducts: z.array(objectId).max(200).default([]),
  applicableCategories: z.array(objectId).max(200).default([]),
  isActive: z.boolean().default(true),
};

export const createCouponSchema = z
  .object(couponBase)
  .refine((v) => v.discountType !== 'percentage' || v.discountValue <= 100, {
    message: 'Percentage discount cannot exceed 100',
    path: ['discountValue'],
  })
  .refine((v) => !v.startsAt || !v.expiresAt || v.startsAt < v.expiresAt, {
    message: 'expiresAt must be after startsAt',
    path: ['expiresAt'],
  });

export const updateCouponSchema = z
  .object({
    description: couponBase.description,
    discountType: couponBase.discountType.optional(),
    discountValue: couponBase.discountValue.optional(),
    maxDiscountAmount: couponBase.maxDiscountAmount,
    minOrderAmount: z.number().min(0).optional(),
    startsAt: couponBase.startsAt,
    expiresAt: couponBase.expiresAt,
    usageLimit: couponBase.usageLimit,
    usageLimitPerUser: couponBase.usageLimitPerUser,
    applicableProducts: z.array(objectId).max(200).optional(),
    applicableCategories: z.array(objectId).max(200).optional(),
    isActive: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'At least one field must be provided' });

export const validateCouponSchema = z.object({
  code: couponCode,
  source: z.enum(['cart', 'buy_now']).default('cart'),
  items: z.array(lineItem).min(1).max(50).optional(),
});

// ---- Payments ----
export const initializePaymentSchema = z.object({ orderId: objectId });
export const verifyPaymentSchema = z.object({
  provider: z.enum(['mock']).default('mock'),
  payload: z.record(z.string(), z.unknown()),
});

// ---- Shipping ----
export const calculateShippingSchema = z.object({
  shippingMethod,
  source: z.enum(['cart', 'buy_now']).default('cart'),
  items: z.array(lineItem).min(1).max(50).optional(),
  couponCode: couponCode.optional(),
  paymentMethod: z.enum(PAYMENT_METHODS).optional(),
  district: z.string().trim().max(120).optional(),
});

// ---- Returns & refunds ----
export const createReturnSchema = z.object({
  items: z
    .array(
      z.object({
        orderItemId: objectId,
        quantity: z.number().int().min(1).max(100),
      })
    )
    .min(1)
    .max(50),
  reason: z.enum(RETURN_REASONS),
  description: z.string().trim().max(2000).optional(),
  images: z
    .array(
      z
        .string()
        .max(2048)
        .refine((s) => s.startsWith('/uploads/return/') || /^https?:\/\//.test(s), {
          message: 'Image must be an uploaded return image or an http(s) URL',
        })
    )
    .max(5)
    .default([]),
});

export const refundRequestSchema = z.object({
  method: z.enum(REFUND_METHODS),
  accountDetails: z.string().trim().max(300).optional(),
  note: z.string().trim().max(500).optional(),
});

export const updateReturnStatusSchema = z.object({
  status: z.enum(['approved', 'rejected', 'received', 'completed']),
  note: z.string().trim().max(1000).optional(),
  /** On "received": put returned items back into sellable stock. */
  restock: z.boolean().default(true),
});

export const createRefundSchema = z.object({
  orderId: objectId,
  returnId: objectId.optional(),
  amount: z.number().positive().optional(),
  method: z.enum(REFUND_METHODS),
  reason: z.string().trim().min(3).max(1000),
  transactionRef: z.string().trim().max(200).optional(),
  /** Record the refund as already paid out. */
  markCompleted: z.boolean().default(false),
});

export const updateRefundStatusSchema = z.object({
  status: z.enum(['processing', 'completed', 'failed', 'rejected']),
  transactionRef: z.string().trim().max(200).optional(),
  note: z.string().trim().max(1000).optional(),
});

export type AddressInput = z.infer<typeof addressSchema>;
export type LineItemInput = z.infer<typeof lineItem>;
export type PlaceOrderInput = z.infer<typeof placeOrderSchema>;
export type BuyNowInput = z.infer<typeof buyNowSchema>;
export type CheckoutInput = z.infer<typeof checkoutSchema>;
export type AssignCourierInput = z.infer<typeof assignCourierSchema>;
export type ShipmentEventInput = z.infer<typeof shipmentEventSchema>;
export type CreateCouponInput = z.infer<typeof createCouponSchema>;
export type UpdateCouponInput = z.infer<typeof updateCouponSchema>;
export type CreateReturnInput = z.infer<typeof createReturnSchema>;
export type RefundRequestInput = z.infer<typeof refundRequestSchema>;
export type UpdateReturnStatusInput = z.infer<typeof updateReturnStatusSchema>;
export type CreateRefundInput = z.infer<typeof createRefundSchema>;
export type UpdateRefundStatusInput = z.infer<typeof updateRefundStatusSchema>;
