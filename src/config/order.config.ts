import { ENV } from './env';

// ---------------------------------------------------------------------------
// Order status
// ---------------------------------------------------------------------------

export const ORDER_STATUSES = [
  'pending',
  'confirmed',
  'processing',
  'delivered',
  'cancelled',
  'returned',
  'refunded',
  'failed',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

/**
 * Statuses that were removed from the order flow. Old status-history rows may
 * still contain them, so the history model keeps accepting them.
 * Run `npm run migrate:order-statuses` to move live orders off them.
 */
export const LEGACY_ORDER_STATUSES = ['packed', 'shipped', 'out_for_delivery'] as const;

/**
 * Allowed forward transitions. Anything not listed is rejected.
 * - `processing` covers everything from preparing the parcel until the courier delivers it.
 * - `returned` from processing = parcel came back undelivered (RTO).
 * - `returned` from delivered = all items returned through the returns flow.
 * - `refunded` is only reachable through the refunds flow (never set directly).
 */
export const ORDER_STATUS_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  pending: ['confirmed', 'cancelled', 'failed'],
  confirmed: ['processing', 'cancelled'],
  processing: ['delivered', 'returned', 'cancelled'],
  delivered: ['returned', 'refunded'],
  cancelled: ['refunded'],
  returned: ['refunded'],
  refunded: [],
  failed: [],
};

export const canTransition = (from: OrderStatus, to: OrderStatus): boolean =>
  ORDER_STATUS_TRANSITIONS[from]?.includes(to) ?? false;

/** Stock is still reserved but the parcel has not left the warehouse. */
export const PRE_SHIPMENT_STATUSES: readonly OrderStatus[] = [
  'pending',
  'confirmed',
  'processing',
];
/** Customer may cancel directly. */
export const CUSTOMER_CANCELLABLE_STATUSES: readonly OrderStatus[] = [
  'pending',
  'confirmed',
];
/** Customer must ask; staff approve/reject. */
export const CANCEL_REQUESTABLE_STATUSES: readonly OrderStatus[] = ['processing'];
/** Targets staff may not set via the generic status endpoint. */
export const STAFF_FORBIDDEN_TARGETS: readonly OrderStatus[] = ['refunded'];
/** Statuses in which an order no longer counts towards revenue. */
export const NON_REVENUE_STATUSES: readonly OrderStatus[] = ['cancelled', 'failed'];

// ---------------------------------------------------------------------------
// Payment
// ---------------------------------------------------------------------------

export const PAYMENT_METHODS = ['cod', 'online'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_STATUSES = [
  'unpaid',
  'pending',
  'paid',
  'failed',
  'partially_refunded',
  'refunded',
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const PAYMENT_PROVIDERS = ['cod', 'mock'] as const;
export type PaymentProvider = (typeof PAYMENT_PROVIDERS)[number];

export const PAYMENT_TRANSACTION_TYPES = [
  'initiate',
  'callback',
  'verify',
  'payment_success',
  'payment_failed',
  'cod_collected',
  'refund',
  'cancelled',
] as const;
export type PaymentTransactionType = (typeof PAYMENT_TRANSACTION_TYPES)[number];

// ---------------------------------------------------------------------------
// Shipping
// ---------------------------------------------------------------------------

export interface ShippingMethodDef {
  code: string;
  name: string;
  description: string;
  charge: number;
  estimatedDays: { min: number; max: number };
  codAvailable: boolean;
}

export const SHIPPING_METHODS: readonly ShippingMethodDef[] = [
  {
    code: 'inside_dhaka',
    name: 'Inside Dhaka',
    description: 'Standard delivery within Dhaka city',
    charge: ENV.SHIPPING_INSIDE_DHAKA_CHARGE,
    estimatedDays: { min: 1, max: 2 },
    codAvailable: true,
  },
  {
    code: 'outside_dhaka',
    name: 'Outside Dhaka',
    description: 'Standard delivery outside Dhaka',
    charge: ENV.SHIPPING_OUTSIDE_DHAKA_CHARGE,
    estimatedDays: { min: 3, max: 5 },
    codAvailable: true,
  },
  {
    code: 'express_dhaka',
    name: 'Express (Inside Dhaka)',
    description: 'Same / next day delivery within Dhaka city',
    charge: ENV.SHIPPING_EXPRESS_CHARGE,
    estimatedDays: { min: 0, max: 1 },
    codAvailable: true,
  },
];

export const SHIPPING_METHOD_CODES = SHIPPING_METHODS.map((m) => m.code) as [
  string,
  ...string[],
];

export const findShippingMethod = (code: string): ShippingMethodDef | undefined =>
  SHIPPING_METHODS.find((m) => m.code === code);

export const COURIER_PROVIDERS = [
  'steadfast',
  'pathao',
  'redx',
  'paperfly',
  'sundarban',
  'in_house',
  'other',
] as const;
export type CourierProvider = (typeof COURIER_PROVIDERS)[number];

export const SHIPMENT_STATUSES = [
  'pending',
  'booked',
  'picked_up',
  'in_transit',
  'at_hub',
  'out_for_delivery',
  'delivered',
  'partial_delivered',
  'failed_attempt',
  'on_hold',
  'returned_to_sender',
  'cancelled',
] as const;
export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];

/** When a shipment reaches one of these, the order follows (if the transition is legal). */
export const SHIPMENT_TO_ORDER_STATUS: Partial<Record<ShipmentStatus, OrderStatus>> = {
  delivered: 'delivered',
  returned_to_sender: 'returned',
};

/** Shipment statuses meaning the courier has the parcel (the order's shippedAt is stamped once). */
export const SHIPMENT_IN_TRANSIT_STATUSES: readonly ShipmentStatus[] = [
  'picked_up',
  'in_transit',
  'at_hub',
  'out_for_delivery',
];

/** When the order moves to one of these, a shipment event is recorded automatically. */
export const ORDER_TO_SHIPMENT_STATUS: Partial<Record<OrderStatus, ShipmentStatus>> = {
  delivered: 'delivered',
  returned: 'returned_to_sender',
  cancelled: 'cancelled',
};

// ---------------------------------------------------------------------------
// Returns & refunds
// ---------------------------------------------------------------------------

export const RETURN_STATUSES = [
  'requested',
  'approved',
  'rejected',
  'received',
  'completed',
  'cancelled',
] as const;
export type ReturnStatus = (typeof RETURN_STATUSES)[number];

export const RETURN_STATUS_TRANSITIONS: Record<ReturnStatus, readonly ReturnStatus[]> = {
  requested: ['approved', 'rejected', 'cancelled'],
  approved: ['received', 'rejected'],
  received: ['completed'],
  rejected: [],
  completed: [],
  cancelled: [],
};
/** Returns in these statuses still "hold" item quantities. */
export const ACTIVE_RETURN_STATUSES: readonly ReturnStatus[] = [
  'requested',
  'approved',
  'received',
  'completed',
];

export const RETURN_REASONS = [
  'damaged',
  'defective',
  'wrong_item',
  'not_as_described',
  'expired',
  'changed_mind',
  'other',
] as const;
export type ReturnReason = (typeof RETURN_REASONS)[number];

export const REFUND_STATUSES = [
  'pending',
  'processing',
  'completed',
  'failed',
  'rejected',
] as const;
export type RefundStatus = (typeof REFUND_STATUSES)[number];

export const REFUND_STATUS_TRANSITIONS: Record<RefundStatus, readonly RefundStatus[]> = {
  pending: ['processing', 'completed', 'failed', 'rejected'],
  processing: ['completed', 'failed'],
  failed: ['processing', 'rejected'],
  completed: [],
  rejected: [],
};
export const OPEN_REFUND_STATUSES: readonly RefundStatus[] = ['pending', 'processing'];

export const REFUND_METHODS = [
  'original_payment',
  'bkash',
  'nagad',
  'rocket',
  'bank_transfer',
  'cash',
  'store_credit',
] as const;
export type RefundMethod = (typeof REFUND_METHODS)[number];
