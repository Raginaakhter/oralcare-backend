import { z } from 'zod';
import { OFFER_TYPES, OFFER_SCOPES } from '../models/promotion.models';
import { PRE_ORDER_STATUSES } from '../models/preOrder.models';
import { PAYMENT_METHODS, SHIPPING_METHOD_CODES } from '../config/order.config';
import { addressSchema, objectId } from './order.schemas';
import { imageRef } from './shared.schemas';

const date = z.coerce.date();
const optImage = z.union([z.literal(''), imageRef]).optional();
const ids = z.array(objectId).max(500);

const checkDates = (v: { startsAt?: Date | null; endsAt?: Date | null }) =>
  !v.startsAt || !v.endsAt || v.startsAt < v.endsAt;
const datesMsg = { message: 'endsAt must be after startsAt', path: ['endsAt'] };

// ---------------------------------------------------------------------------
// Offers
// ---------------------------------------------------------------------------

const offerFields = {
  title: z.string().trim().min(2).max(160),
  description: z.string().trim().max(1000).optional(),
  type: z.enum(OFFER_TYPES),
  value: z.number().min(0).max(10_000_000).default(0),
  maxDiscountAmount: z.number().positive().nullable().optional(),
  appliesTo: z.enum(OFFER_SCOPES).default('all'),
  products: ids.default([]),
  categories: ids.default([]),
  brands: ids.default([]),
  minOrderAmount: z.number().min(0).default(0),
  buyQuantity: z.number().int().min(1).max(100).default(1),
  getQuantity: z.number().int().min(1).max(100).default(1),
  giftProduct: objectId.nullable().optional(),
  giftQuantity: z.number().int().min(1).max(20).default(1),
  startsAt: date.nullable().optional(),
  endsAt: date.nullable().optional(),
  isActive: z.boolean().default(true),
  showBadge: z.boolean().default(true),
  badgeText: z.string().trim().max(60).optional(),
};

type OfferShape = {
  type?: string;
  value?: number;
  appliesTo?: string;
  products?: string[];
  categories?: string[];
  brands?: string[];
  giftProduct?: string | null;
};

const offerRules = <T extends z.ZodType<OfferShape & { startsAt?: Date | null; endsAt?: Date | null }>>(s: T) =>
  s
    .refine((v) => v.type !== 'percent' || v.value === undefined || (v.value > 0 && v.value <= 100), {
      message: 'A percent offer needs a value between 1 and 100',
      path: ['value'],
    })
    .refine((v) => v.type !== 'flat' || v.value === undefined || v.value > 0, {
      message: 'A flat offer needs a value above 0',
      path: ['value'],
    })
    .refine((v) => v.type !== 'free_gift' || v.giftProduct !== null, {
      message: 'Pick the gift product',
      path: ['giftProduct'],
    })
    .refine(
      (v) =>
        !v.appliesTo ||
        v.appliesTo === 'all' ||
        ((v[v.appliesTo as 'products' | 'categories' | 'brands'] ?? []).length > 0 ||
          v[v.appliesTo as 'products' | 'categories' | 'brands'] === undefined),
      { message: 'Pick at least one product, category or brand for this offer', path: ['appliesTo'] }
    )
    .refine(checkDates, datesMsg);

export const createOfferSchema = offerRules(
  z.object(offerFields).refine((v) => v.type !== 'free_gift' || !!v.giftProduct, {
    message: 'Pick the gift product',
    path: ['giftProduct'],
  })
);

export const updateOfferSchema = offerRules(
  z
    .object({
      title: offerFields.title.optional(),
      description: z.string().trim().max(1000).nullable().optional(),
      type: offerFields.type.optional(),
      value: z.number().min(0).max(10_000_000).optional(),
      maxDiscountAmount: offerFields.maxDiscountAmount,
      appliesTo: z.enum(OFFER_SCOPES).optional(),
      products: ids.optional(),
      categories: ids.optional(),
      brands: ids.optional(),
      minOrderAmount: z.number().min(0).optional(),
      buyQuantity: z.number().int().min(1).max(100).optional(),
      getQuantity: z.number().int().min(1).max(100).optional(),
      giftProduct: objectId.nullable().optional(),
      giftQuantity: z.number().int().min(1).max(20).optional(),
      startsAt: date.nullable().optional(),
      endsAt: date.nullable().optional(),
      isActive: z.boolean().optional(),
      showBadge: z.boolean().optional(),
      badgeText: z.string().trim().max(60).nullable().optional(),
    })
    .refine((v) => Object.keys(v).length > 0, { message: 'At least one field must be provided' })
);

// ---------------------------------------------------------------------------
// Combos
// ---------------------------------------------------------------------------

const comboItems = z
  .array(
    z.object({
      product: objectId,
      variationId: objectId.nullable().optional(),
      quantity: z.number().int().min(1).max(100).default(1),
    })
  )
  .min(2, 'A combo needs at least 2 items')
  .max(20);

const comboFields = {
  name: z.string().trim().min(2).max(160),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Lowercase letters, digits and dashes')
    .max(180)
    .optional(),
  description: z.string().trim().max(2000).optional(),
  image: optImage,
  items: comboItems,
  price: z.number().positive().max(10_000_000),
  stock: z.number().int().min(0).nullable().default(null),
  startsAt: date.nullable().optional(),
  endsAt: date.nullable().optional(),
  isActive: z.boolean().default(true),
  displayOrder: z.number().int().min(0).default(0),
};

export const createComboSchema = z.object(comboFields).refine(checkDates, datesMsg);
export const updateComboSchema = z
  .object({
    name: comboFields.name.optional(),
    slug: comboFields.slug,
    description: z.string().trim().max(2000).nullable().optional(),
    image: optImage,
    items: comboItems.optional(),
    price: comboFields.price.optional(),
    stock: z.number().int().min(0).nullable().optional(),
    startsAt: date.nullable().optional(),
    endsAt: date.nullable().optional(),
    isActive: z.boolean().optional(),
    displayOrder: z.number().int().min(0).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'At least one field must be provided' })
  .refine(checkDates, datesMsg);

// ---------------------------------------------------------------------------
// Flash sales
// ---------------------------------------------------------------------------

const flashFields = {
  name: z.string().trim().min(2).max(160),
  description: z.string().trim().max(1000).optional(),
  banner: optImage,
  discountPercent: z.number().min(1).max(95),
  products: z.array(objectId).min(1, 'Add at least one product').max(500),
  startsAt: date,
  endsAt: date,
  stockCap: z.number().int().min(0).default(0),
  isActive: z.boolean().default(true),
};

export const createFlashSaleSchema = z.object(flashFields).refine(checkDates, datesMsg);
export const updateFlashSaleSchema = z
  .object({
    name: flashFields.name.optional(),
    description: z.string().trim().max(1000).nullable().optional(),
    banner: optImage,
    discountPercent: flashFields.discountPercent.optional(),
    products: flashFields.products.optional(),
    startsAt: date.optional(),
    endsAt: date.optional(),
    stockCap: z.number().int().min(0).optional(),
    isActive: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'At least one field must be provided' })
  .refine(checkDates, datesMsg);

// ---------------------------------------------------------------------------
// Pre-orders
// ---------------------------------------------------------------------------

export const createPreOrderProductSchema = z.object({
  product: objectId,
  variationId: objectId.nullable().optional(),
  price: z.number().min(0).max(10_000_000),
  deposit: z.number().min(0).max(10_000_000).default(0),
  expectedDate: date.nullable().optional(),
  limit: z.number().int().min(0).default(0),
  maxPerCustomer: z.number().int().min(0).default(0),
  isOpen: z.boolean().default(true),
  note: z.string().trim().max(1000).optional(),
});

export const updatePreOrderProductSchema = z
  .object({
    price: z.number().min(0).max(10_000_000).optional(),
    deposit: z.number().min(0).max(10_000_000).optional(),
    expectedDate: date.nullable().optional(),
    limit: z.number().int().min(0).optional(),
    maxPerCustomer: z.number().int().min(0).optional(),
    isOpen: z.boolean().optional(),
    note: z.string().trim().max(1000).nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'At least one field must be provided' });

export const createPreOrderSchema = z.object({
  preOrderProductId: objectId,
  quantity: z.number().int().min(1).max(100),
  shippingAddress: addressSchema,
  shippingMethod: z.enum(SHIPPING_METHOD_CODES),
  paymentMethod: z.enum(PAYMENT_METHODS).default('cod'),
  customerNote: z.string().trim().max(1000).optional(),
});

export const updatePreOrderStatusSchema = z.object({
  status: z.enum(PRE_ORDER_STATUSES.filter((s) => s !== 'converted') as ['awaiting_stock', 'ready', 'cancelled']),
  note: z.string().trim().max(500).optional(),
  /** Tell the customer (in-app + email). Default true. */
  notifyCustomer: z.boolean().default(true),
});

export const convertPreOrderSchema = z.object({
  paymentMethod: z.enum(PAYMENT_METHODS).optional(),
  shippingMethod: z.enum(SHIPPING_METHOD_CODES).optional(),
  note: z.string().trim().max(500).optional(),
});

export type CreatePreOrderInput = z.infer<typeof createPreOrderSchema>;
